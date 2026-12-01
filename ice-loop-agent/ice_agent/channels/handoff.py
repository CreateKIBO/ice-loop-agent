"""Local H5 contract. Only a trusted, injected adapter can supply remote evidence."""
from __future__ import annotations

import json
from typing import Protocol

from ..documents.schema import DocumentError
from ..domain.types import new_id, now_iso


class HandoffAdapter(Protocol):
    def subject(self, account_id: str, channel_id: str) -> str: ...
    def submit(self, operation: dict, snapshot: dict) -> dict: ...
    def query(self, operation: dict) -> dict: ...
    def cancel(self, operation: dict) -> dict: ...


TERMINAL = {'published', 'cancelled', 'expired'}


def recover_handoffs(store):
    # Called once at engine startup. Read-side refreshes never interrupt a live request.
    with store.transaction():
        store.conn.execute("UPDATE douyin_handoffs SET status='needs_check',reason='interrupted',revision=revision+1,updated_at=?"
                           " WHERE status IN ('starting','cancelling')", (now_iso(),))


class Handoffs:
    def __init__(self, channels, adapter: HandoffAdapter | None = None):
        self.channels = channels
        self.store = channels.store
        self.account_id = channels.account_id
        self.adapter = adapter

    def history(self, params):
        draft = self.channels._row(params.get('draft_id'))
        rows = self.store.conn.execute("SELECT * FROM douyin_handoffs WHERE account_id=? AND draft_id=?"
                                       " ORDER BY updated_at DESC,rowid DESC", (self.account_id, draft['draft_id']))
        return {'available': self.adapter is not None, 'operations': [dict(row) for row in rows]}

    def start(self, params):
        with self.store.transaction():
            delivery = self.store.conn.execute(
                "SELECT * FROM platform_deliveries WHERE account_id=? AND draft_id=? AND delivery_id=?"
                " AND fingerprint=? AND channel_id=? AND platform='douyin' AND kind='export'",
                (self.account_id, params.get('draft_id'), params.get('delivery_id'),
                 params.get('fingerprint'), params.get('channel_id'))).fetchone()
            if not delivery:
                raise DocumentError('请选择当前账号已导出的抖音快照')
            key = (self.account_id, delivery['channel_id'], delivery['fingerprint'])
            existing = self.store.conn.execute('SELECT * FROM douyin_handoffs WHERE account_id=? AND channel_id=?'
                                               ' AND fingerprint=?', key).fetchone()
            if existing:
                return dict(existing)
            self.channels._channel(delivery['channel_id'])
            if not self.adapter:
                raise DocumentError('H5 投稿尚待平台准入，可使用已导出的图文包')
            # Local authorized binding supplied by the adapter, never a UI alias.
            subject = self.adapter.subject(self.account_id, delivery['channel_id'])
            if not isinstance(subject, str) or not subject.strip():
                raise DocumentError('目标抖音账号尚未核验')
            snapshot = json.loads(delivery['snapshot_json'])
            op_id = new_id('h5op')
            self.store.conn.execute(
                "INSERT INTO douyin_handoffs(op_id,account_id,document_id,draft_id,delivery_id,channel_id,"
                "channel_name,fingerprint,subject_id,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'starting',?)",
                (op_id, self.account_id, delivery['document_id'], delivery['draft_id'], delivery['delivery_id'],
                 delivery['channel_id'], snapshot['channel_name'], delivery['fingerprint'], subject, now_iso()))
            op = self._get(op_id)
        return self._call(op, self.adapter.submit, snapshot)

    def _get(self, op_id):
        row = self.store.conn.execute('SELECT * FROM douyin_handoffs WHERE account_id=? AND op_id=?',
                                      (self.account_id, op_id)).fetchone()
        if not row:
            raise DocumentError('当前工作区没有这条交接记录')
        return dict(row)

    def check(self, params):
        op = self._get(params.get('op_id'))
        if op['status'] in TERMINAL or op['status'] in ('starting', 'cancelling') or not self.adapter:
            return op
        return self._call(op, self.adapter.query)

    def cancel(self, params):
        with self.store.transaction():
            op = self._get(params.get('op_id'))
            if op['status'] != 'waiting' or not self.adapter:
                return op
            self._write(op, 'cancelling')
            op = self._get(op['op_id'])
        return self._call(op, self.adapter.cancel)

    def _write(self, op, status, receipt='', work='', reason=''):
        self.store.conn.execute('UPDATE douyin_handoffs SET status=?,receipt_id=?,work_id=?,reason=?,updated_at=?,'
                                'handed_at=COALESCE(handed_at,?),revision=revision+1 WHERE account_id=? AND op_id=? AND revision=?',
                                (status, receipt or op['receipt_id'], work, reason, now_iso(),
                                 now_iso() if status == 'handed_off' else None, self.account_id,
                                 op['op_id'], op['revision']))

    def _call(self, op, method, *args):
        reason = 'unverified'
        try:
            event = method(op.copy(), *args)
        except TimeoutError:
            reason, event = 'timeout', None
        except Exception:  # A transport failure cannot establish the outcome.
            reason, event = 'transport', None
        with self.store.transaction():
            current = self._get(op['op_id'])
            status, receipt, work = self._outcome(current, event)
            if current['status'] in TERMINAL:
                return current
            # A concurrent observation may supersede progress, but a verified final
            # receipt can still settle an open operation after an earlier timeout.
            if current['revision'] != op['revision'] and status not in TERMINAL:
                return current
            self._write(current, status, receipt, work, reason if status == 'needs_check' else '')
            return self._get(op['op_id'])

    @staticmethod
    def _outcome(op, event):
        unknown = ('needs_check', '', '')
        if not isinstance(event, dict) or any(event.get(k) != op[k] for k in
                                              ('op_id', 'channel_id', 'fingerprint', 'subject_id')):
            return unknown
        receipt = event.get('receipt_id')
        if not isinstance(receipt, str) or not receipt.strip() or (op['receipt_id'] and op['receipt_id'] != receipt):
            return unknown
        state = event.get('status')
        if state == 'published':
            work = event.get('work_id')
            return (state, receipt, work) if isinstance(work, str) and work.strip() else unknown
        if state in ('cancelled', 'expired') and event.get('closed_without_publication') is True:
            return state, receipt, ''
        if state == 'handed_off' or (state == 'waiting' and not op['handed_at']):
            return state, receipt, ''
        return unknown
