"""Frozen account attribution, bound receipts and stable pagination through document RPC."""
from ice_agent.application.channels import ChannelsHandler
from ice_agent.application.documents import DocumentsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_douyin_handoff import Platform
from tests.test_v3_platform_drafts import Fixture


class TestVersionDeliveries(Fixture):
    def setUp(self):
        super().setUp()
        self.doc, self.rev = self.tutorial()
        self.service._account = lambda: self.account
        self.rpc = DocumentsHandler(self.service).handle

    def draft(self, platform='xiaohongshu'):
        channel = self.alias('同名', platform=platform)
        return self.channels.draft_create({'platform': platform, 'channel_id': channel['channel_id'],
                                           'document_id': self.doc, 'base_revision': self.rev})

    def copy(self, draft):
        return self.channels.delivery_record({**draft, 'kind': 'copy_text'})['delivery_id']

    def summary(self, draft):
        versions = self.rpc('documents.versions', {'document_id': self.doc})
        return next(v for v in versions if v['version_id'] == draft['source_version_id'])

    def page(self, draft, **extra):
        return self.rpc('documents.version_deliveries', {'document_id': self.doc, 'version_id': draft['source_version_id'],
                                                         **extra})

    def test_names_are_frozen_and_registrations_do_not_merge_across_accounts(self):
        a, b = self.draft(), self.draft()
        first, other = self.copy(a), self.copy(b)
        registered = self.channels.publication_register({'draft_id': a['draft_id'], 'delivery_id': first})
        uses = {u['channel_id']: u for u in self.summary(a)['platform_uses']}
        self.assertTrue(uses[a['channel_id']]['published'])
        self.assertFalse(uses[b['channel_id']]['published'])
        self.channels.account_save({'channel_id': a['channel_id'], 'display_name': '改名后'})
        self.assertTrue(all(u['channel_name'] == '同名' for u in self.summary(a)['platform_uses']))
        self.channels.publication_withdraw({'record_id': registered['record_id']})
        self.assertFalse(any(u['published'] for u in self.summary(a)['platform_uses']))
        # Two manual declarations on a single delivery still represent just one delivery.
        self.channels.publication_register({'draft_id': a['draft_id'], 'delivery_id': first})
        current = self.channels.draft_save({'draft_id': a['draft_id'], 'revision': a['revision'],
                                            'fields': {'title': '改稿后'}})
        latest = self.copy(current)
        self.channels.account_archive({'channel_id': a['channel_id']})
        rows = self.page(a)['items']
        self.assertEqual([(r['delivery_id'], r['channel_name'], r['registered'], r['withdrawn']) for r in rows],
                         [(latest, '改名后', 0, 0), (other, '同名', 0, 0), (first, '同名', 1, 1)])
        self.assertEqual((rows[0]['title'], rows[0]['draft_revision']), ('改稿后', current['revision']))
        self.assertEqual((rows[-1]['title'], rows[-1]['fingerprint']), (a['title'], a['fingerprint']))
        self.assertEqual(self.summary(a)['platform_uses'][0]['deliveries'], 2)

    def test_receipt_belongs_to_one_export_even_when_fingerprints_match(self):
        draft = self.draft('douyin')
        first, again = [self.channels.export_package({**draft, 'destination': str(self.root / name)})['delivery_id']
                        for name in ('first', 'again')]
        self.service.douyin_h5_adapter = adapter = Platform()
        h5 = ChannelsHandler(self.service).handle
        adapter.status = 'handed_off'
        op = h5('channels.h5_start', {**draft, 'delivery_id': first})
        self.assertFalse(self.summary(draft)['platform_uses'][0]['platform_confirmed'])
        self.assertEqual([r['handoff_status'] for r in self.page(draft)['items']], [None, 'handed_off'])
        adapter.status = 'published'
        h5('channels.h5_check', {'op_id': op['op_id']})
        self.channels.publication_register({'draft_id': draft['draft_id'], 'delivery_id': again})
        newest, older = self.page(draft)['items']
        self.assertEqual(newest['fingerprint'], older['fingerprint'])
        self.assertEqual((newest['registered'], newest['handoff_status']), (1, None))
        self.assertEqual((older['registered'], older['handoff_status'], older['work_id']), (0, 'published', 'work-42'))
        summary = self.summary(draft)
        self.assertFalse(summary['published'])
        self.assertTrue(summary['platform_uses'][0]['platform_confirmed'])

    def test_multiple_pages_are_stable_across_intervening_delivery(self):
        draft = self.draft()
        ids = [self.copy(draft) for _ in range(41)]
        page = self.page(draft)
        self.assertEqual(len(page['items']), 20)
        seen = [r['delivery_id'] for r in page['items']]
        added = self.copy(draft)
        while page['next_cursor'] is not None:
            page = self.page(draft, before=page['next_cursor'])
            seen.extend(r['delivery_id'] for r in page['items'])
        self.assertEqual(seen, ids[::-1])
        self.assertEqual(self.page(draft)['items'][0]['delivery_id'], added)

    def test_draft_history_pages_remain_scoped_and_stable_after_new_delivery(self):
        draft, other = self.draft(), self.draft()
        oldest = self.channels.export_package({**draft, 'destination': str(self.root / 'oldest')})['delivery_id']
        ids = [oldest] + [self.copy(draft) for _ in range(60)]
        foreign = self.copy(other)
        scope = {'draft_id': draft['draft_id']}
        rpc = ChannelsHandler(self.service).handle

        def history(**params):
            return rpc('channels.draft_deliveries', {**scope, **params})

        latest = self.channels.draft_get(scope)['deliveries']
        page = history()
        self.assertEqual(page['items'], latest)
        self.assertEqual(len(latest), 30)
        added = self.copy(draft)
        self.channels.draft_archive(draft)
        self.channels.account_archive({'channel_id': draft['channel_id']})
        seen = [row['delivery_id'] for row in page['items']]
        while page['next_cursor'] is not None:
            page = history(before=page['next_cursor'])
            seen.extend(row['delivery_id'] for row in page['items'])
        self.assertEqual(seen, ids[::-1])
        self.assertEqual(history()['items'][0]['delivery_id'], added)
        self.assertEqual(page['items'][0]['destination'], str(self.root / 'oldest'))
        for cursor in (foreign, '', [], 'unknown'):
            with self.subTest(cursor=cursor), self.assertRaisesRegex(DocumentError, '分页位置'):
                history(before=cursor)
        self.account = {'id': 'acct-b'}
        with self.assertRaises(DocumentError):
            history()

    def test_version_document_workspace_and_cursor_scope(self):
        a = self.draft()
        cursor = self.copy(a)
        working = self.docs.get({'document_id': self.doc})
        self.rev = self.docs.save_working({'document_id': self.doc, 'base_revision': self.rev,
                                           'title': '另一版本', 'content': working['content']})['revision']
        b = self.draft()
        self.assertEqual(self.page(b), {'items': [], 'next_cursor': None})
        other = self.docs.create({'kind': 'blank', 'title': '另一篇'})
        for params in ({'version_id': b['source_version_id'], 'before': cursor}, {'before': ''}, {'before': []},
                       {'version_id': 'missing'}, {'document_id': other['document_id']}):
            with self.subTest(params=params), self.assertRaises(DocumentError):
                self.page(a, **params)
        self.account = {'id': 'acct-b'}
        with self.assertRaises(DocumentError):
            self.page(a)
