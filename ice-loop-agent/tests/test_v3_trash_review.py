"""Offline deletion review and platform evidence, including independent RPC connections."""
from concurrent.futures import ThreadPoolExecutor
import sqlite3

from ice_agent.application.channels import ChannelsHandler
from ice_agent.application.documents import DocumentsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_douyin_handoff import Platform
from tests.test_v3_platform_drafts import Fixture


class TestTrashReview(Fixture):
    def setUp(self):
        super().setUp()
        self.service._account = lambda: self.account
        self.rpc = DocumentsHandler(self.service).handle
        self.all = {'all_trashed': True}

    def bin(self, title):
        item = self.docs.create({'kind': 'blank', 'title': title})['document_id']
        self.docs.trash({'document_id': item})
        return item

    def review(self, scope):
        return self.rpc('documents.delete_preview', scope)

    def confirm(self, scope, plan):
        return self.rpc('documents.delete_reviewed', {**scope, 'plan_id': plan['plan_id']})

    def album(self):
        doc, revision = self.tutorial()
        draft = self.channels.draft_create({'document_id': doc, 'base_revision': revision, 'platform': 'douyin',
                                            'channel_id': self.alias(platform='douyin')['channel_id']})
        args = {k: draft[k] for k in ('draft_id', 'revision', 'fingerprint', 'channel_id')}
        args['delivery_id'] = self.channels.export_package({**args, 'destination': str(self.root / 'package')})['delivery_id']
        self.service.douyin_h5_adapter = Platform()
        self.docs.trash({'document_id': doc})
        return doc, args

    def test_all_changes_even_at_same_count_and_selected_scope_isolated(self):
        first, second = self.bin('同名'), self.bin('同名')
        initial = self.review(self.all)
        self.docs.restore_trashed({'document_id': first})
        third = self.bin('同名')
        with self.assertRaisesRegex(DocumentError, '重新核对'):
            self.confirm(self.all, initial)
        self.assertEqual({r['document_id'] for r in self.review(self.all)['items']}, {second, third})
        scope = {'document_ids': [second]}
        reviewed = self.review(scope)
        self.bin('之后移入')
        self.assertEqual(self.confirm(scope, reviewed)['deleted'], [second])
        with self.assertRaises(DocumentError):
            self.confirm(scope, reviewed)  # duplicate confirmation cannot delete the next item
        self.assertEqual(self.docs.get({'document_id': third})['lifecycle'], 'trashed')

    def test_requires_review_for_this_scope_and_workspace(self):
        item = self.bin('甲')
        plan = self.review(self.all)
        with self.assertRaises(DocumentError):
            self.rpc('documents.delete_reviewed', self.all)
        with self.assertRaises(DocumentError):
            self.confirm({'document_ids': [item]}, plan)
        for invalid in ({'document_ids': []}, {'document_ids': [item] * 2 + ['unknown']},
                        {**self.all, 'document_ids': [item]}):
            with self.assertRaises(DocumentError):
                self.review(invalid)
        self.account = {'id': 'acct-b'}
        other = self.rpc('documents.create', {'kind': 'blank', 'title': '乙'})['document_id']
        self.rpc('documents.trash', {'document_id': other})
        with self.assertRaisesRegex(DocumentError, '重新核对'):
            self.confirm(self.all, plan)
        self.assertEqual([r['document_id'] for r in self.review(self.all)['items']], [other])

    def test_restoring_then_retrashing_same_article_requires_new_review(self):
        item = self.bin('同一篇')
        old = self.review(self.all)
        self.docs.restore_trashed({'document_id': item})
        self.docs.trash({'document_id': item})
        self.assertEqual(self.review(self.all)['items'], old['items'])
        with self.assertRaisesRegex(DocumentError, '重新核对'):
            self.confirm(self.all, old)

    def test_storage_failure_rolls_back_entire_confirmation(self):
        scope = {'document_ids': [self.bin('普通草稿'), self.bin('故障样本')]}
        plan = self.review(scope)
        self.store.conn.execute("""CREATE TRIGGER refuse_last BEFORE DELETE ON documents
                                   WHEN OLD.title='故障样本' BEGIN SELECT RAISE(ABORT, 'fixture'); END""")
        self.store.conn.commit()
        with self.assertRaises(sqlite3.IntegrityError):
            self.confirm(scope, plan)
        self.assertEqual(self.review(scope), plan)
        for doc in scope['document_ids']:
            self.assertTrue(self.docs.versions({'document_id': doc}))

    def test_inflight_submission_cannot_be_erased_while_receipt_arrives(self):
        doc, args = self.album()
        plain = self.bin('一起清理')
        old = self.review(self.all)
        adapter = self.service.douyin_h5_adapter
        adapter.release.clear()
        h5 = ChannelsHandler(self.service).handle
        with ThreadPoolExecutor(1) as pool:
            pending = pool.submit(h5, 'channels.h5_start', args)
            try:
                self.assertTrue(adapter.entered.wait(5))
                with self.assertRaisesRegex(DocumentError, '重新核对'):
                    self.confirm(self.all, old)
                fresh = self.review(self.all)
                result = self.confirm(self.all, fresh)
                self.assertEqual(result['deleted'], [plain])
                self.assertEqual(result['kept'][0]['document_id'], doc)
            finally:
                adapter.release.set()
            op = pending.result()
        self.assertEqual(op['status'], 'waiting')
        adapter.status = 'published'
        receipt = h5('channels.h5_check', {'op_id': op['op_id']})
        self.assertEqual(receipt['work_id'], 'work-42')
        retained = self.docs.delete_forever(self.all)
        reason = retained['kept'][0]['reason']
        self.assertIn('平台已确认发布', reason)
        listing = self.docs.list({'lifecycle': 'trashed'})['documents']
        self.assertEqual(listing[0]['delete_reason'], reason)
        self.assertFalse(listing[0]['published'])
        self.assertEqual(self.channels.verify_package(args)['status'], 'intact')

    def test_only_closed_without_publication_releases_handoff_hold(self):
        doc, args = self.album()
        self.service.douyin_h5_adapter.status = 'timeout'
        h5 = ChannelsHandler(self.service).handle
        op = h5('channels.h5_start', args)
        self.assertEqual(op['status'], 'needs_check')
        held = self.review(self.all)
        self.assertIn('待核对', held['items'][0]['reason'])
        self.service.douyin_h5_adapter.status = 'expired'
        h5('channels.h5_check', {'op_id': op['op_id']})
        with self.assertRaises(DocumentError):
            self.confirm(self.all, held)
        src = self.channels.publication_register(args)
        self.assertIn('已登记平台作品', self.review(self.all)['items'][0]['reason'])
        self.channels.publication_withdraw({'record_id': src['record_id']})
        self.assertEqual(self.confirm(self.all, self.review(self.all))['deleted'], [doc])

    def test_running_platform_proposal_is_kept_until_worker_finishes(self):
        doc, args = self.album()
        self.store.conn.execute(
            "INSERT INTO platform_proposals(proposal_id,account_id,draft_id,document_id,platform,base_revision,"
            "base_json,fields_json,status,created_at) VALUES('proposal',?,?,?,'douyin',1,'{}','[]','generating','')",
            (self.account['id'], args['draft_id'], doc))
        self.store.conn.commit()
        old = self.review(self.all)
        self.assertIn('改编建议', old['items'][0]['reason'])
        self.store.conn.execute("UPDATE platform_proposals SET status='failed' WHERE proposal_id='proposal'")
        self.store.conn.commit()
        with self.assertRaises(DocumentError):
            self.confirm(self.all, old)
        self.assertEqual(self.confirm(self.all, self.review(self.all))['deleted'], [doc])

    def test_all_over_200_and_two_concurrent_confirmations(self):
        ids = {self.bin(str(i)) for i in range(201)}
        with self.assertRaises(DocumentError):
            self.review({'document_ids': list(ids)})
        plan = self.review(self.all)
        def confirm_once():
            try:
                return set(self.confirm(self.all, plan)['deleted'])
            except DocumentError as exc:
                self.assertIn('重新核对', str(exc))
                return set()
        with ThreadPoolExecutor(2) as pool:
            a, b = pool.map(lambda _: confirm_once(), range(2))
        self.assertEqual(a | b, ids)
        self.assertFalse(a & b)
