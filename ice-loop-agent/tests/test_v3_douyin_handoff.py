"""Offline adapter and independent SQLite connections exercising the actual H5 RPC."""
from concurrent.futures import ThreadPoolExecutor
from threading import Event

from ice_agent.application.channels import ChannelsHandler
from ice_agent.channels.handoff import recover_handoffs
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class Platform:
    def __init__(self):
        self.submissions = []
        self.cancel_count = 0
        self.status = 'waiting'
        self.patch = {}
        self.entered, self.release = Event(), Event()
        self.release.set()

    def subject(self, account, channel):
        return 'remote-' + channel

    def reply(self, op):
        if self.status == 'timeout':
            raise TimeoutError
        return {**{k: op[k] for k in ('op_id', 'channel_id', 'subject_id', 'fingerprint')},
                'status': self.status, 'receipt_id': 'receipt-1', 'work_id': 'work-42',
                'closed_without_publication': self.status in ('cancelled', 'expired'), **self.patch}

    def submit(self, op, snapshot):
        self.submissions.append((op, snapshot))
        self.entered.set()
        assert self.release.wait(5)
        return self.reply(op)

    def cancel(self, op):
        self.cancel_count += 1
        return self.reply(op)

    def query(self, op):
        return self.reply(op)


class TestHandoff(Fixture):
    def setUp(self):
        super().setUp()
        document, revision = self.tutorial()
        channel = self.alias(platform='douyin')
        self.draft = self.channels.draft_create({'platform': 'douyin', 'document_id': document, 'base_revision': revision,
                                                'channel_id': channel['channel_id']})
        self.args = {k: self.draft[k] for k in ('draft_id', 'channel_id', 'fingerprint', 'revision')}
        self.args['delivery_id'] = self.export('first')
        self.platform = Platform()
        self.service._account = lambda: self.account
        self.service.douyin_h5_adapter = self.platform

    def export(self, name):
        return self.channels.export_package({**self.args, 'destination': str(self.root / name)})['delivery_id']

    def rpc(self, name, **params):
        return ChannelsHandler(self.service).handle('channels.h5_' + name, params)

    def start(self, **changes):
        return self.rpc('start', **{**self.args, **changes})

    def test_two_connections_and_reexport_dispatch_once(self):
        self.platform.release.clear()
        with ThreadPoolExecutor(1) as pool:
            first = pool.submit(self.start)
            self.assertTrue(self.platform.entered.wait(5))
            concurrent = self.start()
            self.assertEqual(concurrent['status'], 'starting')
            self.platform.release.set()
            self.assertEqual(first.result()['op_id'], concurrent['op_id'])
        same = self.start(delivery_id=self.export('second'))
        self.assertEqual((same['op_id'], same['delivery_id']), (concurrent['op_id'], self.args['delivery_id']))
        self.assertEqual(len(self.platform.submissions), 1)

    def test_handed_then_confirmed_with_bound_platform_work(self):
        self.platform.status = 'handed_off'
        op = self.start()
        key = {'op_id': op['op_id']}
        self.assertEqual(op['status'], 'handed_off')
        self.assertFalse(op['work_id'])
        self.platform.status = 'published'
        for field in ('channel_id', 'fingerprint', 'subject_id', 'op_id', 'receipt_id', 'work_id'):
            self.platform.patch = {field: ''}
            self.assertEqual(self.rpc('check', **key)['status'], 'needs_check', field)
        self.platform.patch = {}
        published = self.rpc('check', **key)
        self.assertEqual((published['status'], published['work_id']), ('published', 'work-42'))
        self.platform.status = 'expired'
        self.assertEqual(self.rpc('check', **key), published)
        self.assertEqual(self.start(), published)
        self.assertEqual(len(self.platform.submissions), 1)

    def test_cancel_terminal(self):
        op = self.start()
        self.platform.status = 'cancelled'
        for _ in range(2):
            self.assertEqual(self.rpc('cancel', op_id=op['op_id'])['status'], 'cancelled')
        self.assertEqual(self.start()['op_id'], op['op_id'])
        self.assertEqual((len(self.platform.submissions), self.platform.cancel_count), (1, 1))

    def test_expiry_requires_authoritative_closure(self):
        op = self.start()
        self.platform.status = 'expired'
        self.platform.patch = {'closed_without_publication': False}
        self.assertEqual(self.rpc('check', op_id=op['op_id'])['status'], 'needs_check')
        self.platform.patch = {}
        self.assertEqual(self.rpc('check', op_id=op['op_id'])['status'], 'expired')
        self.assertEqual(self.start()['status'], 'expired')
        self.assertEqual(len(self.platform.submissions), 1)

    def test_timeout_and_crash_recovery_only_query(self):
        self.platform.status = 'timeout'
        op = self.start()
        self.assertEqual(op['status'], 'needs_check')
        self.assertEqual(op['reason'], 'timeout')
        for phase in ('starting', 'cancelling'):
            with self.store.transaction():
                self.store.conn.execute('UPDATE douyin_handoffs SET status=?', (phase,))
            recover_handoffs(self.store)
            self.assertEqual(self.start()['status'], 'needs_check')
        self.platform.status = 'handed_off'
        self.assertEqual(self.rpc('check', op_id=op['op_id'])['status'], 'handed_off')
        self.assertEqual(len(self.platform.submissions), 1)

    def test_admission_snapshot_and_workspace(self):
        del self.service.douyin_h5_adapter
        with self.assertRaises(DocumentError):
            self.start()
        self.assertEqual(self.rpc('history', draft_id=self.args['draft_id']), {'available': False, 'operations': []})
        self.service.douyin_h5_adapter = self.platform
        copy_id = self.channels.delivery_record({**self.args, 'kind': 'copy_text'})['delivery_id']
        for change in ({'delivery_id': copy_id}, {'channel_id': 'other'}, {'fingerprint': 'stale'}):
            with self.assertRaises(DocumentError):
                self.start(**change)
        op = self.start()
        self.account = {'id': 'other-workspace'}
        with self.assertRaises(DocumentError):
            self.rpc('check', op_id=op['op_id'])
        with self.assertRaises(DocumentError):
            self.start()
        self.assertEqual(len(self.platform.submissions), 1)

    def test_interruption_after_dispatch_keeps_reservation(self):
        def interrupted(op, snapshot):
            self.platform.submissions.append((op, snapshot))
            raise SystemExit('simulate sidecar exit before receipt is stored')
        self.platform.submit = interrupted
        with self.assertRaises(SystemExit):
            self.start()
        op = self.rpc('history', draft_id=self.args['draft_id'])['operations'][0]
        self.assertEqual(op['status'], 'starting')
        recover_handoffs(self.store)
        self.assertEqual(self.start()['op_id'], op['op_id'])
        self.platform.status = 'published'
        self.assertEqual(self.rpc('check', op_id=op['op_id'])['status'], 'published')
        self.assertEqual(len(self.platform.submissions), 1)

    def test_late_query_cannot_overwrite_cancellation(self):
        op = self.start()
        entered, release = Event(), Event()
        def delayed_query(operation):
            reply = self.platform.reply(operation)
            entered.set()
            assert release.wait(5)
            return reply
        self.platform.query = delayed_query
        with ThreadPoolExecutor(1) as pool:
            late = pool.submit(self.rpc, 'check', op_id=op['op_id'])
            self.assertTrue(entered.wait(5))
            self.platform.status = 'cancelled'
            cancelled = self.rpc('cancel', op_id=op['op_id'])
            release.set()
            self.assertEqual(late.result(), cancelled)
        self.assertEqual(len(self.platform.submissions), 1)

    def test_verified_terminal_can_arrive_after_concurrent_timeout(self):
        op = self.start()
        entered, release = Event(), Event()
        def query(operation):
            if entered.is_set():
                raise TimeoutError
            reply = self.platform.reply(operation)
            entered.set()
            assert release.wait(5)
            return reply
        self.platform.status = 'published'
        self.platform.query = query
        with ThreadPoolExecutor(1) as pool:
            pending = pool.submit(self.rpc, 'check', op_id=op['op_id'])
            self.assertTrue(entered.wait(5))
            self.assertEqual(self.rpc('check', op_id=op['op_id'])['status'], 'needs_check')
            release.set()
            self.assertEqual(pending.result()['status'], 'published')
        self.assertEqual(len(self.platform.submissions), 1)
