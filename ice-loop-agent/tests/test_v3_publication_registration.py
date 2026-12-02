"""Manual registration pins a concrete receipt and deduplicates one confirmation, not one work."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from ice_agent.application.channels import ChannelsHandler
from ice_agent.application.documents import DocumentsHandler
from ice_agent.documents.schema import DocumentError
from ice_agent.documents.trial import TrialLog
from tests.test_v3_platform_drafts import Fixture


class TestRegistration(Fixture):
    def setUp(self):
        super().setUp()
        self.service._account = lambda: self.account
        self.rpc = ChannelsHandler(self.service).handle
        self.document, self.rev = self.tutorial()
        self.draft = self.new_draft()
        first = self.copy(self.draft)
        self.request = {'draft_id': self.draft['draft_id'], 'delivery_id': first, 'request_id': 'confirmation-1',
                        'url': '', 'note': '作者补登', 'published_at': '2026-12-02T09:15:00Z'}

    def new_draft(self):
        return self.channels.draft_create({'document_id': self.document, 'base_revision': self.rev,
                                           'channel_id': self.alias()['channel_id']})

    def copy(self, draft):
        return self.rpc('channels.delivery_record', {**draft, 'kind': 'copy_text'})['delivery_id']

    def register(self, **changes):
        return self.rpc('channels.publication_register', {**self.request, **changes})

    def test_same_confirmation_in_two_connections_is_counted_once(self):
        TrialLog(self.store, self.account).start({})
        together = Barrier(2)

        def send(_):
            together.wait(timeout=5)
            return self.register()

        with ThreadPoolExecutor(2) as pool:
            first, second = pool.map(send, range(2))
        self.assertEqual(first['record_id'], second['record_id'])
        self.assertEqual(sum(bool(r.get('replayed')) for r in (first, second)), 1)
        self.assertEqual(self.register()['registered_at'], first['registered_at'])
        self.assertEqual(len(self.channels._publications(self.draft['draft_id'])), 1)
        self.assertEqual(self.store.conn.execute("SELECT count(*) FROM trial_events WHERE kind='platform_publication'").fetchone()[0], 1)

    def test_replay_preserves_withdrawal_and_separate_work(self):
        old = self.register()
        self.rpc('channels.publication_withdraw', {'record_id': old['record_id']})
        replay = self.register()
        self.assertEqual((replay['record_id'], replay['state']), (old['record_id'], 'withdrawn'))
        second = self.register(request_id='confirmation-2')
        self.assertEqual(second['state'], 'active')
        self.assertNotEqual(second['record_id'], old['record_id'])

    def test_frozen_form_and_same_fingerprint_keep_original_delivery(self):
        # Push the first receipt off the draft's 30-row summary.
        later = [self.copy(self.draft) for _ in range(31)]
        self.assertNotIn(self.request['delivery_id'], [r['delivery_id'] for r in self.channels._deliveries(self.draft['draft_id'])])
        old = self.register()
        self.assertEqual((old['delivery_id'], old['channel_id'], old['source']),
                         (self.request['delivery_id'], self.draft['channel_id'], 'user_registered'))
        read = DocumentsHandler(self.service).handle
        query = {'document_id': self.document, 'version_id': self.draft['source_version_id']}
        first_page = read('documents.version_deliveries', query)
        rest = read('documents.version_deliveries', {**query, 'before': first_page['next_cursor']})
        rows = first_page['items'] + rest['items']
        self.assertEqual({r['fingerprint'] for r in rows}, {self.draft['fingerprint']})
        self.assertEqual([r['delivery_id'] for r in rows if r['registered']], [old['delivery_id']])
        # A legacy caller still explicitly gets a new registration on the latest receipt.
        legacy = self.rpc('channels.publication_register', {'draft_id': self.draft['draft_id']})
        self.assertEqual(legacy['delivery_id'], later[-1])

    def test_changed_payload_or_invalid_scope_never_retargets(self):
        old = self.register()
        other = self.new_draft()
        theirs = self.copy(other)
        for delta in ({'delivery_id': self.copy(self.draft)}, {'note': '另一些备注'}, {'url': 'https://example.invalid/a'},
                      {'published_at': '2026-12-03'}, {'draft_id': other['draft_id'], 'delivery_id': theirs},
                      {'delivery_id': theirs}, {'request_id': []}, {'delivery_id': ''}, {'published_at': None}):
            with self.subTest(delta=delta), self.assertRaises(DocumentError):
                self.register(**delta)
        self.assertEqual(self.channels._publications(self.draft['draft_id']), [old])
        self.assertEqual(self.channels._publications(other['draft_id']), [])
        self.account = {'id': 'another-workspace'}
        with self.assertRaises(DocumentError):
            self.register()

    def test_request_id_is_scoped_to_workspace(self):
        first = self.register()
        self.account = {'id': 'second-workspace'}
        docs = DocumentsHandler(self.service).handle
        doc = docs('documents.create', {'kind': 'blank', 'title': '另一篇文章'})
        channel = self.rpc('channels.account_save', {'platform': 'douyin', 'display_name': '另一账号'})
        draft = self.rpc('channels.draft_create', {'document_id': doc['document_id'], 'base_revision': doc['revision'],
                                                    'platform': 'douyin', 'channel_id': channel['channel_id']})
        second = self.register(draft_id=draft['draft_id'], delivery_id=self.copy(draft))
        self.assertNotEqual(first['record_id'], second['record_id'])
        self.assertEqual(second['channel_id'], draft['channel_id'])
        with self.assertRaises(DocumentError):
            self.rpc('channels.publication_withdraw', {'record_id': first['record_id']})
