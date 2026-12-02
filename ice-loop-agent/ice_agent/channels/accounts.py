"""渠道账号（本地别名）：属于当前公众号工作区；首期不保存平台凭据，作者需在创作者后台手动核对登录的账号。"""
from __future__ import annotations

import json
from typing import Any

from ..documents.schema import DocumentError
from ..domain.types import new_id, now_iso
from . import platforms

class AccountsMixin:

    # ============================================================ 渠道账号
    @staticmethod
    def _platform(value: Any) -> str:
        return platforms.get(value).key

    def _channel(self, channel_id: Any, *, active: bool = True) -> dict:
        row = self.conn.execute('SELECT * FROM channel_accounts WHERE channel_id=? AND account_id=?',
                                (channel_id, self.account_id)).fetchone() if isinstance(channel_id, str) else None
        if not row:
            raise DocumentError('当前工作区没有这个平台账号，可能已切换公众号')
        value = self._channel_view(row)
        if active and value['state'] != 'active':
            raise DocumentError('这个平台账号已停用，请先恢复或选择其他账号')
        return value

    @staticmethod
    def _channel_view(row: Any) -> dict:
        value = dict(row)
        value['capabilities'] = json.loads(value.pop('capabilities_json') or '[]')
        value['verified'] = False  # 首期只有本地别名：没有平台授权，作者需在后台手动核对
        return value

    def accounts_list(self, params: dict) -> list[dict]:
        platform = params.get('platform')
        query = 'SELECT * FROM channel_accounts WHERE account_id=?'
        args: list = [self.account_id]
        if platform is not None:
            query += ' AND platform=?'
            args.append(self._platform(platform))
        if not params.get('include_archived'):
            query += " AND state='active'"
        rows = self.conn.execute(query + ' ORDER BY created_at, rowid', args).fetchall()
        return [self._channel_view(r) for r in rows]

    def account_save(self, params: dict) -> dict:
        name = params.get('display_name')
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 30:
            raise DocumentError('账号别名需为 1–30 字')
        note = params.get('note', '')
        if not isinstance(note, str) or len(note) > 200:
            raise DocumentError('备注最多 200 字')
        now = now_iso()
        channel_id = params.get('channel_id')
        with self.store.transaction():
            if channel_id:
                # 改名不重绑历史：交付快照里保留当时的别名。
                current = self._channel(channel_id, active=False)
                if 'note' not in params:
                    note = current['note']
                self.conn.execute('UPDATE channel_accounts SET display_name=?, note=?, updated_at=? WHERE channel_id=? AND account_id=?',
                                  (name.strip(), note.strip(), now, channel_id, self.account_id))
            else:
                platform = self._platform(params.get('platform'))
                self._check_channel_capacity(platform)
                channel_id = new_id('chan')
                self.conn.execute('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?,?,?)',
                                  (channel_id, self.account_id, platform, name.strip(), note.strip(), '[]', 'active', now, now))
        return self._channel(channel_id, active=False)

    def _check_channel_capacity(self, platform: str) -> None:
        count = self.conn.execute(
            "SELECT COUNT(*) FROM channel_accounts WHERE account_id=? AND platform=? AND state='active'",
            (self.account_id, platform)).fetchone()[0]
        if count >= 20:
            raise DocumentError('同一平台最多 20 个有效账号别名，请先停用一个')

    def account_archive(self, params: dict) -> dict:
        state = 'active' if params.get('restore') else 'archived'
        with self.store.transaction():
            channel = self._channel(params.get('channel_id'), active=False)
            if channel['state'] == state:
                return channel
            if state == 'active':
                self._check_channel_capacity(channel['platform'])
            self.conn.execute('UPDATE channel_accounts SET state=?, updated_at=? WHERE channel_id=? AND account_id=?',
                              (state, now_iso(), channel['channel_id'], self.account_id))
            return self._channel(channel['channel_id'], active=False)
