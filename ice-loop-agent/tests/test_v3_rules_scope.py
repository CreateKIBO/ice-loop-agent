"""Measured rule scope follows stored IDs, with optimistic checks for managed edits."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from ice_agent.application.channels import ChannelsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestRulesScope(Fixture):
    def setUp(self):
        super().setUp()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle
        self.channel = self.alias('全部账号')['channel_id']
        self.scope = {'platform': 'xiaohongshu', 'channel_id': self.channel, 'key': 'title_max'}

    def save(self, value, **patch):
        return self.rpc('channels.rules_save', {**self.scope, 'value': value, **patch})

    def read(self, **patch):
        return self.rpc('channels.rules_get', {**self.scope, **patch})

    def test_same_alias_as_platform_scope_can_remove_just_its_override(self):
        self.save(20, channel_id='', note='平台记录')
        self.save(10, note='账号记录', hard=True)
        data = self.read()
        general = data['overrides']['all']['title_max']
        private = data['overrides']['channel']['title_max']
        self.assertEqual((general['value'], private['value'], data['rules']['title_max']['value']), (20, 10, 10))
        self.assertEqual(private['note'], '账号记录')
        self.save(None, expected_override=private)
        result = self.read()
        self.assertEqual(result['overrides']['channel'], {})
        self.assertEqual(result['overrides']['all']['title_max'], general)
        self.assertEqual(result['rules']['title_max']['value'], 20)
        with self.assertRaises(DocumentError):
            self.read(platform='douyin')
        self.account = {'id': 'second-workspace'}
        with self.assertRaises(DocumentError):
            self.read()

    def test_stale_delete_and_parallel_edits_do_not_overwrite_winner(self):
        current = self.save(10)['overrides']['channel']['title_max']
        ready = Barrier(2)

        def edit(value):
            ready.wait(timeout=5)
            try:
                self.save(value, expected_override=current)
                return value
            except DocumentError as error:
                self.assertIn('已变化', str(error))
                return None

        with ThreadPoolExecutor(2) as pool:
            winners = [value for value in pool.map(edit, [11, 12]) if value is not None]
        self.assertEqual(len(winners), 1)
        with self.assertRaisesRegex(DocumentError, '已变化'):
            self.save(None, expected_override=current)
        with self.assertRaisesRegex(DocumentError, '已变化'):
            self.save(19, expected_override=None)
        self.assertEqual(self.read()['rules']['title_max']['value'], winners[0])

    def test_updating_hidden_platform_default_keeps_current_draft_fingerprint(self):
        self.save(20, channel_id='')
        self.save(10)
        doc, revision = self.tutorial()
        draft = self.channels.draft_create({'document_id': doc, 'base_revision': revision, 'channel_id': self.channel})
        key = {'draft_id': draft['draft_id']}
        before = self.read()['overrides']['all']['title_max']
        self.save(25, channel_id='', expected_override=before)
        self.assertEqual(self.channels.draft_get(key)['fingerprint'], draft['fingerprint'])
        self.save(None)
        refreshed = self.channels.draft_get(key)
        self.assertEqual(refreshed['rules']['title_max']['value'], 25)
        self.assertNotEqual(refreshed['fingerprint'], draft['fingerprint'])
