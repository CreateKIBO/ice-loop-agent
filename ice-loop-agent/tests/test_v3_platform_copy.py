"""Copy preflight returns the checked draft text without producing delivery evidence."""
from ice_agent.application.channels import ChannelsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestPlatformCopy(Fixture):
    def setUp(self):
        super().setUp()
        document, revision = self.tutorial()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle
        self.draft = self.channels.draft_create({'document_id': document, 'base_revision': revision,
                                                 'channel_id': self.alias()['channel_id']})
        self.scope = {k: self.draft[k] for k in ('draft_id', 'fingerprint', 'revision')}

    def copy(self, **overrides):
        return self.rpc('channels.copy_payload', {**self.scope, 'mode': 'text', **overrides})

    def test_preflight_uses_server_text_without_creating_receipt(self):
        self.assertEqual(self.copy(text='忽略渲染层内容'),
                         {'text': self.draft['text'], 'fingerprint': self.draft['fingerprint']})
        self.assertEqual(self.copy(mode='title')['text'], self.draft['title'])
        self.assertEqual(self.channels._deliveries(self.draft['draft_id']), [])
        self.rpc('channels.delivery_record', {**self.scope, 'kind': 'copy_text'})
        self.assertEqual(len(self.channels._deliveries(self.draft['draft_id'])), 1)

    def test_rejects_stale_or_other_workspace_and_stopped_account(self):
        for kw in ({'revision': 0}, {'fingerprint': 'old'}, {'account_id': 'other'}, {'mode': 'html'}):
            with self.subTest(kw=kw), self.assertRaises((DocumentError, ValueError)):
                self.copy(**kw)
        self.channels.account_archive(self.draft)
        with self.assertRaisesRegex(DocumentError, '已停用'):
            self.copy()
        self.channels.account_archive({**self.draft, 'restore': True})
        self.channels.draft_archive(self.scope)
        with self.assertRaisesRegex(DocumentError, '已归档'):
            self.copy(revision=self.draft['revision'] + 1)
        self.assertEqual(self.channels._deliveries(self.draft['draft_id']), [])
