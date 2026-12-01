"""Offline platform adaptation lifecycle through real RPCs and independent SQLite connections."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event
from unittest.mock import Mock, patch

from ice_agent.channels import common
from ice_agent.channels.adapt import PlatformAdapt, release
from ice_agent.desktop_service import DesktopService
from ice_agent.documents.schema import DocumentError
from tests import REPO
from tests.test_v3_platform_adapt import AdaptFixture


class TestAdaptLifecycle(AdaptFixture):
    def setUp(self):
        super().setUp()
        self.draft = self.note()
        self.args = {'draft_id': self.draft['draft_id'], 'revision': 1, 'fields': ['title']}
        self.jobs = []
        self.service.workers.submit = lambda fn, *args: self.jobs.append((fn, args))

    def run_next(self):
        fn, args = self.jobs.pop(0)
        fn(*args)

    def start(self):
        return self.call('channels.adapt_start', **self.args)

    def test_simultaneous_requests_dispatch_once(self):
        barrier = Barrier(2)
        read_blocks = common.read_blocks

        def concurrent_read(content):
            barrier.wait(5)
            return read_blocks(content)

        def start(_):
            try:
                return self.start()['status']
            except DocumentError as error:
                self.assertIn('正在生成', str(error))
                return 'busy'

        with patch.object(common, 'read_blocks', concurrent_read), ThreadPoolExecutor(2) as pool:
            self.assertCountEqual(pool.map(start, range(2)), ['generating', 'busy'])
        self.assertEqual(len(self.jobs), 1)
        self.run_next()
        self.assertEqual(len(self.router.requests), 1)
        listed = self.call('channels.adapt_list', draft_id=self.args['draft_id'])
        self.assertEqual([p['status'] for p in listed], ['ready'])

    def test_save_during_preparation_refuses_stale_request(self):
        read_blocks = common.read_blocks

        def change_draft(content):
            self.call('channels.draft_save', draft_id=self.args['draft_id'], revision=1, fields={'body': '新正文'})
            return read_blocks(content)

        with patch.object(common, 'read_blocks', change_draft), self.assertRaisesRegex(DocumentError, '已更新'):
            self.start()
        self.assertFalse(self.jobs)
        self.assertEqual(self.call('channels.adapt_list', draft_id=self.args['draft_id']), [])

    def test_cancel_between_commit_and_dispatch(self):
        # A second connection reads and cancels before the first registers its worker event.
        transaction = self.store.transaction

        @contextmanager
        def cancel_after_commit():
            with transaction():
                yield
            row, = self.call('channels.adapt_list', draft_id=self.args['draft_id'])
            self.assertEqual(row['status'], 'generating')
            self.call('channels.adapt_cancel', proposal_id=row['proposal_id'])

        submit = lambda *args: self.service.workers.submit(self.handler._adapt_worker, self.account, *args)
        adapt = PlatformAdapt(self.service, self.store, self.account, submit=submit)
        with patch.object(self.store, 'transaction', cancel_after_commit):
            self.assertEqual(adapt.start(self.args)['status'], 'cancelled')
        with patch.object(self.service, '_app') as app:
            self.run_next()
            app.assert_not_called()
        self.assertEqual(self.router.requests, [])

    def test_queued_cancel_then_explicit_retry(self):
        old = self.start()
        self.call('channels.adapt_cancel', proposal_id=old['proposal_id'])
        new = self.start()
        with patch.object(self.service, '_app') as app:
            self.run_next()
            app.assert_not_called()
        self.run_next()
        self.assertEqual(len(self.router.requests), 1)
        self.assertEqual(self.call('channels.adapt_get', proposal_id=old['proposal_id'])['status'], 'cancelled')
        self.assertEqual(self.call('channels.adapt_get', proposal_id=new['proposal_id'])['status'], 'ready')

    def test_inflight_reply_cannot_overwrite_cancellation_or_next_request(self):
        entered, finish = Event(), Event()

        def reply(request):
            entered.set()
            self.assertTrue(finish.wait(5))
            return {'title': '迟到的建议'}

        self.router.reply = reply
        old = self.start()
        with ThreadPoolExecutor(1) as pool:
            worker = pool.submit(self.run_next)
            try:
                self.assertTrue(entered.wait(5))
                self.call('channels.adapt_cancel', proposal_id=old['proposal_id'])
                new = self.start()
            finally:
                finish.set()
            worker.result()
        old = self.call('channels.adapt_get', proposal_id=old['proposal_id'])
        self.assertEqual((old['status'], old['result']), ('cancelled', {}))
        self.assertEqual(self.call('channels.adapt_get', proposal_id=new['proposal_id'])['status'], 'generating')
        self.run_next()

    def test_restart_releases_trash_hold_before_opening_adaptation_panel(self):
        ready = self.start()
        self.run_next()
        ready = self.call('channels.adapt_get', proposal_id=ready['proposal_id'])
        pending = self.start()
        release(pending['proposal_id'])  # old process is gone
        self.docs.trash({'document_id': self.draft['document_id']})
        scope = {'all_trashed': True}
        self.assertIn('改编建议', self.docs.delete_preview(scope)['items'][0]['reason'])
        with patch('concurrent.futures.ThreadPoolExecutor.submit') as submit:
            service = DesktopService(REPO, self.runtime, self.root / 'articles', auto_consumer=False)
            service.close()
            submit.assert_not_called()
        self.assertFalse(self.docs.delete_preview(scope)['items'][0]['reason'])
        row = self.call('channels.adapt_get', proposal_id=pending['proposal_id'])
        self.assertEqual(row['status'], 'failed')
        self.assertIn('重启', row['error'])
        self.assertTrue(row['finished_at'])
        self.assertEqual(self.call('channels.adapt_get', proposal_id=ready['proposal_id']), ready)

    def test_queue_failure_allows_new_request(self):
        with patch.object(self.service.workers, 'submit', Mock(side_effect=RuntimeError('测试队列已关闭'))):
            failed = self.start()
        self.assertEqual((failed['status'], failed['error']), ('failed', '测试队列已关闭'))
        self.assertEqual(self.start()['status'], 'generating')
        self.run_next()
