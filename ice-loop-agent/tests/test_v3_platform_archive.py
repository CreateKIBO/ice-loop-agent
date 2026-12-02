"""Archive/reopen the same platform draft with its frozen delivery history."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from ice_agent.application.channels import ChannelsHandler
from ice_agent.channels import common
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestArchive(Fixture):
    def setUp(self):
        super().setUp()
        self.document_id, self.revision = self.tutorial()
        self.channel = self.alias()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle

    def create(self):
        return self.rpc('channels.draft_create', {'document_id': self.document_id,
                                                  'channel_id': self.channel['channel_id'], 'base_revision': self.revision})

    def state(self, draft, restore=False):
        return self.rpc('channels.draft_archive', {'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                                   'restore': restore})

    def get(self, draft):
        return self.rpc('channels.draft_get', {'draft_id': draft['draft_id']})

    def test_restore_preserves_same_draft_and_delivery_evidence(self):
        original = self.create()
        folder = self.root / 'package'
        evidence = self.rpc('channels.export_package', {**original, 'destination': str(folder)})
        key = {'draft_id': original['draft_id'], 'delivery_id': evidence['delivery_id']}
        registration = self.rpc('channels.publication_register', key)
        self.state(original)
        self.assertEqual(self.rpc('channels.drafts_list', {'document_id': self.document_id}), [])
        query = {'document_id': self.document_id, 'state': 'archived'}
        row, = self.rpc('channels.drafts_list', query)
        self.assertEqual((row['draft_id'], row['deliveries'], row['publications']), (original['draft_id'], 1, 1))
        archived = self.get(row)
        self.assertEqual(self.rpc('channels.verify_package', key)['status'], 'intact')
        for method, args in [('channels.delivery_record', {'kind': 'copy_text'}),
                             ('channels.export_package', {'destination': str(self.root / 'forbidden')})]:
            with self.assertRaisesRegex(DocumentError, '请先恢复'):
                self.rpc(method, {**archived, **args})
        self.assertFalse((self.root / 'forbidden').exists())
        with self.assertRaises(DocumentError):
            self.state(original, restore=True)
        self.state(row, restore=True)
        restored = self.get(row)
        for key_name in ('draft_id', 'title', 'body', 'images', 'source_version_id', 'channel_id'):
            self.assertEqual(restored[key_name], original[key_name])
        self.assertEqual(restored['publications'], [registration])
        self.assertEqual(restored['deliveries'][0]['delivery_id'], evidence['delivery_id'])
        self.assertEqual(self.rpc('channels.drafts_list', query), [])

    def test_concurrent_restores_respect_last_slot(self):
        archived = []
        for _ in range(2):
            draft = self.create()
            self.state(draft)
            archived.append(self.get(draft))
        together = Barrier(2)

        def restore(row):
            together.wait(timeout=5)
            try:
                return self.state(row, restore=True)['state']
            except DocumentError as error:
                self.assertIn('请先归档一份再恢复', str(error))
                return 'full'

        with patch.object(common, 'MAX_ACTIVE_DRAFTS', 1), ThreadPoolExecutor(2) as pool:
            self.assertCountEqual(list(pool.map(restore, archived)), ['active', 'full'])
        self.assertEqual(len(self.rpc('channels.drafts_list', {'document_id': self.document_id})), 1)
        self.assertEqual(len(self.rpc('channels.drafts_list', {'document_id': self.document_id, 'state': 'archived'})), 1)

    def test_archive_scope_is_workspace_and_article(self):
        draft = self.create()
        self.state(draft)
        other = self.docs.create({'kind': 'blank', 'title': '另一篇'})
        self.assertEqual(self.rpc('channels.drafts_list', {'document_id': other['document_id'], 'state': 'archived'}), [])
        with self.assertRaisesRegex(DocumentError, '状态无效'):
            self.rpc('channels.drafts_list', {'document_id': self.document_id, 'state': []})
        row = self.get(draft)
        self.account = {'id': 'other'}
        with self.assertRaises(DocumentError):
            self.state(row, restore=True)
        with self.assertRaises(DocumentError):
            self.rpc('channels.drafts_list', {'document_id': self.document_id, 'state': 'archived'})
