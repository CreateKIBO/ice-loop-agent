"""Local account lifecycle preserves delivery evidence and validates admission under concurrency."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch

from ice_agent.application.channels import ChannelsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestChannelAccounts(Fixture):
    def setUp(self):
        super().setUp()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle

    def test_same_name_accounts_keep_distinct_history_and_draft_assignment(self):
        doc, rev = self.tutorial()
        first, second = self.alias('同名'), self.alias('同名')
        args = {'document_id': doc, 'channel_id': first['channel_id'], 'base_revision': rev}
        draft = self.channels.draft_create(args)
        self.channels.delivery_record({**draft, 'kind': 'copy_text'})
        key = {'channel_id': first['channel_id']}
        self.rpc('channels.account_save', {**key, 'display_name': '同名', 'note': '本地备注'})
        self.assertEqual(self.rpc('channels.account_save', {**key, 'display_name': '改名后'})['note'], '本地备注')
        self.rpc('channels.account_archive', key)
        self.assertEqual([r['channel_id'] for r in self.rpc('channels.accounts_list', {})], [second['channel_id']])
        with self.assertRaisesRegex(DocumentError, '已停用'):
            self.rpc('channels.draft_create', args)
        k = {'draft_id': draft['draft_id']}
        current = self.rpc('channels.draft_get', k)
        self.assertEqual(current['channel']['display_name'], '改名后')
        self.assertEqual(current['deliveries'][0]['channel_name'], '同名')
        with self.assertRaisesRegex(DocumentError, '已停用'):
            self.rpc('channels.delivery_record', {**current, 'kind': 'copy_text'})
        self.account = {'id': 'other'}
        with self.assertRaises(DocumentError):
            self.rpc('channels.account_archive', {**key, 'restore': True})
        self.account = {'id': 'acct-a'}
        restored = self.rpc('channels.account_archive', {**key, 'restore': True})
        self.assertEqual(restored['channel_id'], first['channel_id'])
        current = self.rpc('channels.draft_get', k)
        self.rpc('channels.delivery_record', {**current, 'kind': 'copy_text'})
        self.assertEqual([r['channel_name'] for r in self.rpc('channels.draft_get', k)['deliveries']], ['改名后', '同名'])

    def test_only_one_parallel_restore_can_take_last_slot(self):
        rows = [self.alias(f'账号 {i}') for i in range(20)]
        for row in rows[:2]:
            self.channels.account_archive(row)
        self.alias('新账号')
        self.alias('抖音', platform='douyin')
        ready = Barrier(2)

        def restore(row):
            ready.wait(timeout=5)
            try:
                return self.rpc('channels.account_archive', {'channel_id': row['channel_id'], 'restore': True})['state']
            except DocumentError as error:
                self.assertIn('20 个有效账号别名', str(error))
                return 'full'

        with ThreadPoolExecutor(2) as pool:
            self.assertCountEqual(pool.map(restore, rows[:2]), ['active', 'full'])
        self.assertEqual(len(self.rpc('channels.accounts_list', {'platform': 'xiaohongshu'})), 20)

    def test_draft_setup_rechecks_account_after_source_preparation(self):
        doc, rev = self.tutorial()
        row = self.alias()
        build = self.channels.documents._frozen_version

        def prepare(params):
            version = build(params)
            self.rpc('channels.account_archive', {'channel_id': row['channel_id']})
            return version

        with patch.object(self.channels.documents, '_frozen_version', prepare):
            with self.assertRaisesRegex(DocumentError, '已停用'):
                self.channels.draft_create({'document_id': doc, 'base_revision': rev, 'channel_id': row['channel_id']})
        self.assertEqual(self.channels.drafts_list({'document_id': doc}), [])
