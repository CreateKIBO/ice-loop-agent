"""Actual channel RPC, frozen four-image sources, two platforms and independent connections."""
import random
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

from ice_agent.application.channels import ChannelsHandler
from ice_agent.channels.common import compose_text
from ice_agent.channels.split import _pages
from ice_agent.channels.service import ChannelService
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestSplitBudget(Fixture):
    def setUp(self):
        super().setUp()
        self.doc, self.rev = self.tutorial()
        self.service._account = lambda: self.account

    def rpc(self, name, **params):
        return ChannelsHandler(self.service).handle('channels.' + name, params)

    def draft(self, platform='xiaohongshu', body='甲' * 30, title='连载', topics=None):
        channel = self.alias(platform=platform)
        draft = self.rpc('draft_create', document_id=self.doc, base_revision=self.rev,
                         platform=platform, channel_id=channel['channel_id'])
        return self.rpc('draft_save', draft_id=draft['draft_id'], revision=draft['revision'],
                        fields={'title': title, 'body': body, 'topics': topics or []})

    def rule(self, draft, value, key='body_max', hard=True):
        self.rpc('rules_save', platform=draft['platform'], channel_id=draft['channel_id'],
                 key=key, value=value, hard=hard)

    def plan(self, draft):
        return self.rpc('split_plan', draft_id=draft['draft_id'])

    def apply(self, plan):
        return self.rpc('draft_split', **{k: plan[k] for k in ('draft_id', 'revision', 'plan_id')})

    def test_real_counts_titles_and_exports_for_both_platforms(self):
        for platform in ('xiaohongshu', 'douyin'):
            with self.subTest(platform=platform):
                draft = self.draft(platform, body='  甲甲甲。\n\n\n  乙乙乙\t丙丙丙丙！    丁丁🙂丁丁丁丁丁丁',
                                   topics=['园艺'], title='长' * 100)
                self.rule(draft, 12)
                self.rule(draft, 9, key='title_max')
                plan = self.plan(draft)
                self.assertEqual((plan['overhead'], plan['limit'], plan['target_kind']), (5, 7, 'hard'))
                result = self.apply(plan)
                pages = [result['draft']] + [self.rpc('draft_get', draft_id=i) for i in result['created']]
                self.assertGreater(len(pages), 1)
                self.assertEqual(len(pages), len(plan['parts']))
                reconstructed = ''
                for index, (page, preview) in enumerate(zip(pages, plan['parts']), start=1):
                    self.assertEqual(page['title'], '长' * 4 + f'（{index}/{len(pages)}）')
                    self.assertEqual(preview['title'], page['title'])
                    self.assertEqual(preview['total_chars'], len(page['text']))
                    self.assertLessEqual(len(page['text']), 12)
                    for key in ('images', 'topics', 'source_version_id', 'channel_id'):
                        self.assertEqual(page[key], draft[key])
                    folder = self.root / f'{platform}-{index}'
                    self.rpc('export_package', draft_id=page['draft_id'], revision=page['revision'],
                             fingerprint=page['fingerprint'], destination=str(folder))
                    text_file = '正文.txt' if platform == 'xiaohongshu' else '作品描述.txt'
                    self.assertEqual((folder / text_file).read_text(), page['body'] + '\n')
                    if index > 1:
                        reconstructed += page['notices'][0]['separator_before']
                    reconstructed += page['body']
                self.assertEqual(reconstructed, draft['body'])

    def test_twelve_character_regression(self):
        draft = self.draft(topics=['测试'])
        self.rule(draft, 12)
        plan = self.plan(draft)
        self.assertEqual([p['total_chars'] for p in plan['parts']], [12, 12, 12, 12, 7])
        result = self.apply(plan)
        self.assertEqual(len(result['draft']['text']), 12)
        self.assertTrue(result['draft']['complete'])
        self.assertEqual(len(result['created']), 4)

    def test_no_topics_no_overhead_and_exact_boundary(self):
        draft = self.draft(body='甲' * 10)
        self.rule(draft, 10, hard=False)
        plan = self.plan(draft)
        self.assertEqual((plan['overhead'], plan['limit'], plan['target_kind']), (0, 10, 'suggested'))
        self.assertEqual(len(plan['parts']), 1)
        with self.assertRaisesRegex(DocumentError, '不需要拆篇'):
            self.apply(plan)

    def test_topics_can_exhaust_budget_including_empty_body(self):
        for body in ('长段', ''):
            draft = self.draft(body=body, topics=['甲乙丙丁'])
            self.rule(draft, 4)
            plan = self.plan(draft)
            self.assertIn('话题', plan['blocked_reason'])
            self.assertEqual(plan['parts'], [])
            with self.assertRaisesRegex(DocumentError, '删减话题'):
                self.apply(plan)
            view = self.rpc('draft_get', draft_id=draft['draft_id'])
            self.assertEqual(view['revision'], draft['revision'])
            self.assertIn('body_long', [issue['kind'] for issue in view['issues']])

    def test_nine_pages_allowed_ten_blocked_and_title_needs_room(self):
        draft = self.draft(body='甲' * 19)
        self.rule(draft, 2)
        self.assertIn('超过 9 篇', self.plan(draft)['blocked_reason'])
        draft = self.rpc('draft_save', draft_id=draft['draft_id'], revision=draft['revision'], fields={'body': '甲' * 18})
        self.rule(draft, 4, key='title_max')
        blocked = self.plan(draft)
        with self.assertRaisesRegex(DocumentError, '序号'):
            self.apply(blocked)
        self.rule(draft, None, key='title_max')
        result = self.apply(self.plan(draft))
        self.assertEqual(len(result['created']), 8)

    def test_rule_only_change_invalidates_same_pages(self):
        draft = self.draft(body='甲甲甲甲甲\n\n乙乙乙乙乙')
        self.rule(draft, 7)
        before = self.plan(draft)
        self.rule(draft, 8)
        after = self.plan(draft)
        self.assertEqual(before['parts'], after['parts'])
        self.assertNotEqual(before['plan_id'], after['plan_id'])
        with self.assertRaisesRegex(DocumentError, '过期'):
            self.apply(before)
        self.assertEqual(self.rpc('draft_get', draft_id=draft['draft_id'])['body'], draft['body'])

    def test_capacity_lost_after_preview_then_recovered(self):
        draft = self.draft(body='甲' * 11)
        self.rule(draft, 5)
        with self.store.transaction():
            for _ in range(27):
                self.channels._insert(self.doc, draft['platform'], draft['channel_id'], draft['source_version_id'],
                                      draft['source_content_hash'], draft, {})
        plan = self.plan(draft)
        self.assertEqual(len(plan['parts']), 3)
        extra = self.rpc('draft_create', document_id=self.doc, channel_id=draft['channel_id'])
        with self.assertRaisesRegex(DocumentError, '名额不足'):
            self.apply(plan)
        self.assertIn('名额不足', self.plan(draft)['blocked_reason'])
        self.assertEqual(self.rpc('draft_get', draft_id=draft['draft_id'])['revision'], draft['revision'])
        self.rpc('draft_archive', draft_id=extra['draft_id'], revision=extra['revision'])
        self.assertEqual(len(self.apply(self.plan(draft))['created']), 2)

    def test_partial_write_rolls_back_and_competing_confirms_apply_once(self):
        draft = self.draft()
        self.rule(draft, 10)
        plan = self.plan(draft)
        insert = ChannelService._insert
        writes = 0

        def interrupt_second(*args):
            nonlocal writes
            writes += 1
            if writes == 2:
                raise DocumentError('模拟写入中断')
            return insert(*args)

        with mock.patch.object(ChannelService, '_insert', interrupt_second):
            with self.assertRaisesRegex(DocumentError, '模拟写入中断'):
                self.apply(plan)
        self.assertEqual(len(self.rpc('drafts_list', document_id=self.doc)), 1)
        self.assertEqual(self.plan(draft), plan)

        self.assertIsNone(self.rpc('split_result', draft_id=plan['draft_id'], revision=plan['revision'],
                                   plan_id=plan['plan_id']))
        self.assertEqual(len(self.rpc('drafts_list', document_id=self.doc)), 1)
        with ThreadPoolExecutor(2) as pool:
            calls = [pool.submit(self.apply, plan) for _ in range(2)]
            first, second = [call.result() for call in calls]
        self.assertEqual(first['created'], second['created'])
        self.assertCountEqual([first['replayed'], second['replayed']], [False, True])
        self.assertEqual(len(first['created']), 2)
        self.assertEqual(len(self.rpc('drafts_list', document_id=self.doc)), 3)

    def test_upgrade_from_37_and_delete_receipt_with_document(self):
        draft = self.draft()
        self.rule(draft, 10)
        with self.store.transaction():
            self.store.conn.execute('DROP TABLE platform_split_receipts')
            self.store.conn.execute('DELETE FROM schema_migrations WHERE version=38')
            self.store.conn.execute('PRAGMA user_version=37')
        plan = self.plan(draft)
        result = self.apply(plan)
        self.assertEqual(self.apply(plan)['created'], result['created'])
        self.docs.trash({'document_id': self.doc})
        self.assertEqual(self.docs.delete_forever({'all_trashed': True})['deleted'], [self.doc])
        rows = self.store.conn.execute('SELECT COUNT(*) FROM platform_split_receipts').fetchone()
        self.assertEqual(rows[0], 0)

    def test_check_returns_original_children_and_current_draft(self):
        draft = self.draft()
        self.rule(draft, 10)
        plan = self.plan(draft)
        result = self.apply(plan)
        current = self.rpc('draft_save', draft_id=draft['draft_id'], revision=result['draft']['revision'],
                           fields={'title': '拆篇之后修改的标题'})
        self.rule(draft, 6)
        args = {key: plan[key] for key in ('draft_id', 'revision', 'plan_id')}
        recovered = self.rpc('split_result', **args)
        self.assertTrue(recovered['replayed'])
        self.assertEqual(recovered['created'], result['created'])
        self.assertEqual(recovered['draft']['revision'], current['revision'])
        self.assertEqual(recovered['draft']['title'], current['title'])
        self.assertIsNone(self.rpc('split_result', **{**args, 'revision': current['revision']}))
        self.assertEqual(len(self.rpc('drafts_list', document_id=self.doc)), 3)
        self.account = {'id': 'another-workspace'}
        with self.assertRaises(DocumentError):
            self.rpc('split_result', **args)


class TestPageBoundaries(unittest.TestCase):
    def test_budget_and_exact_reconstruction(self):
        rng = random.Random(37)
        for _ in range(10000):
            body = ''.join(rng.choices('乙 abc。！？🙂 🥝\t\n\n\n', k=rng.randrange(1, 110)))
            limit = rng.randint(1, 40)
            pages = list(_pages(body, limit))
            if not body.strip():
                self.assertFalse(pages)
                continue
            self.assertEqual(''.join(sep + page for sep, page in pages), body)
            self.assertTrue(all(page.strip() and len(compose_text(page, ['话'])) <= limit + 4 for _, page in pages))
