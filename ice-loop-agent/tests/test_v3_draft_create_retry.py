"""Safe replay of one platform draft creation across RPC connections and restarts."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from ice_agent.application.channels import ChannelsHandler
from ice_agent.documents.schema import DocumentError
from ice_agent.documents.trial import TrialLog
from tests.test_v3_platform_drafts import Fixture


class TestCreateRetry(Fixture):
    def setUp(self):
        super().setUp()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle
        document, revision = self.tutorial()
        self.params = {'document_id': document, 'base_revision': revision, 'channel_id': self.alias()['channel_id']}

    def create(self, **patch):
        return self.rpc('channels.draft_create', {**self.params, **patch})

    def test_concurrent_replay_creates_and_counts_once(self):
        origin = self.create()
        trial = TrialLog(self.store, self.account)
        trial.start({'label': '并发确认'})
        start = Barrier(2)

        def send(_):
            start.wait(timeout=5)
            return self.create(request_id='same-request', from_draft_id=origin['draft_id'],
                               from_draft_revision=origin['revision'])

        with ThreadPoolExecutor(2) as pool:
            a, b = pool.map(send, range(2))
        self.assertEqual(a['draft_id'], b['draft_id'])
        self.assertEqual(sum(bool(result.get('replayed')) for result in (a, b)), 1)
        self.assertEqual(self.store.conn.execute(
            "SELECT count(*) FROM trial_events WHERE kind='platform_draft'").fetchone()[0], 1)
        self.assertEqual(len(self.channels.drafts_list(self.params)), 2)

    def test_replay_uses_original_identity_even_after_source_or_state_changes(self):
        original = self.create(request_id='original')
        new = self.create(request_id='separate-confirmation')
        self.assertNotEqual(original['draft_id'], new['draft_id'])
        self.channels.draft_archive(original)
        self.channels.account_archive(self.params)
        replayed = self.create(request_id='original')
        self.assertEqual((replayed['state'], replayed['draft_id']), ('archived', original['draft_id']))
        self.assertTrue(replayed['replayed'])
        self.assertNotIn('creation_request_hash', replayed)
        for changed in ({'base_revision': 0}, {'channel_id': 'wrong'}, {'from_draft_id': new['draft_id']}):
            with self.assertRaisesRegex(DocumentError, '目标或起点已变化'):
                self.create(request_id='original', **changed)
        self.account = {'id': 'other'}
        with self.assertRaises(DocumentError):
            self.create(request_id='original')

    def test_upgrade_preserves_existing_drafts_and_admits_new_requests(self):
        original = self.create()
        with self.store.transaction():
            self.store.conn.execute('DROP INDEX idx_platform_draft_request')
            self.store.conn.execute('ALTER TABLE platform_drafts DROP COLUMN creation_request_hash')
            self.store.conn.execute('ALTER TABLE platform_drafts DROP COLUMN creation_request_id')
            self.store.conn.execute('DROP TABLE platform_split_receipts')
            self.store.conn.execute('DELETE FROM schema_migrations WHERE version>=37')
            self.store.conn.execute('PRAGMA user_version=36')
        self.assertEqual(self.rpc('channels.draft_get', original)['draft_id'], original['draft_id'])
        created = self.create(request_id='after-upgrade')
        self.assertEqual(self.create(request_id='after-upgrade')['draft_id'], created['draft_id'])
