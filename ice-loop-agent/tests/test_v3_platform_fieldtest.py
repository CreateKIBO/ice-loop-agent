"""v3.32 平台后台实测：三份样稿、绑定交付快照的逐项记录、返工统计与两平台对照报告。临时夹具，不访问网络。"""
from __future__ import annotations

import unittest
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from ice_agent.application.channels import ChannelsHandler

from ice_agent.channels.fieldtest import FieldTests
from ice_agent.channels.service import ChannelService
from ice_agent.documents.schema import DocumentError

from tests.test_v3_platform_drafts import Fixture


class TestFieldTests(Fixture):
    def setUp(self):
        super().setUp()
        self.field = FieldTests(self.channels)

    def test_samples_cover_stage_a_cases(self):
        created = self.field.samples_create({})['documents']
        self.assertEqual([d['kind'] for d in created], ['tutorial', 'longform', 'mixed'])
        channel = self.alias()
        drafts = {d['kind']: self.channels.draft_create({'document_id': d['document_id'], 'channel_id': channel['channel_id']})
                  for d in created}
        tutorial = drafts['tutorial']
        self.assertEqual(len(tutorial['images']), 4)
        self.assertEqual(tutorial['images'][0]['caption'], '成品：一周后冒出新叶')  # 指定封面放第一张
        self.assertTrue(tutorial['complete'])
        self.assertEqual([i['kind'] for i in drafts['longform']['issues'] if i['severity'] == 'error'], ['no_image'])
        self.assertIn('body_long', [i['kind'] for i in drafts['longform']['issues']])
        self.assertEqual({n['kind'] for n in drafts['mixed']['notices']}, {'raw', 'quote', 'code', 'image_slot'})
        self.assertEqual(len(drafts['mixed']['images']), 2)
        sizes = {(s['width'], s['height']) for s in tutorial['image_status']}
        self.assertTrue(any(w > h for w, h in sizes) and any(w < h for w, h in sizes))  # 横竖都有，便于看裁切
        meta = self.docs.get({'document_id': created[0]['document_id']})['meta']
        self.assertEqual(meta['platform_sample']['kind'], 'tutorial')

    def _delivered(self, platform='xiaohongshu', name='主号', document_id=None, revision=None):
        if document_id is None:
            document_id, revision = self.tutorial()
        channel = self.alias(name, platform=platform)
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'],
                                            'platform': platform, 'base_revision': revision})
        self.channels.delivery_record({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                       'fingerprint': draft['fingerprint'], 'kind': 'copy_text'})
        return document_id, draft

    def test_record_binds_snapshot_and_validates(self):
        document_id, revision = self.tutorial()
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'], 'base_revision': revision})
        with self.assertRaises(DocumentError):  # 没有交付不能记录
            self.field.create({'draft_id': draft['draft_id']})
        self.channels.delivery_record({'draft_id': draft['draft_id'], 'revision': 1, 'fingerprint': draft['fingerprint'], 'kind': 'copy_text'})
        record = self.field.create({'draft_id': draft['draft_id']})
        self.assertEqual(record['snapshot']['images'], 4)
        self.assertEqual(record['progress'], {'done': 0, 'total': 20})
        self.assertNotIn('F11', [i['code'] for i in record['items']])
        # 之后改稿不影响已绑定的快照
        self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': 1, 'fields': {'title': '后来改了'}})
        saved = self.field.save({'record_id': record['record_id'], 'items': {'F01': {'backend': 'pass', 'phone': 'pass'},
                                                                              'F07': {'backend': 'fail', 'note': '后台把 3:4 又裁成 1:1'}},
                                 'numbers': {'minutes': 12, 'recropped_images': 1}, 'environment': {'os': 'Windows 11'},
                                 'notes': '整体可用'})
        self.assertEqual(saved['snapshot']['title'], '阳台香草换盆记录')
        self.assertEqual(saved['progress']['done'], 3)
        self.assertEqual(saved['numbers'], {'minutes': 12, 'recropped_images': 1})
        for bad in ({'items': {'F99': {'backend': 'pass'}}}, {'items': {'F01': {'backend': 'ok'}}},
                    {'numbers': {'minutes': -1}}, {'numbers': {'minutes': True}}, {'numbers': {'unknown': 1}},
                    {'environment': {'os': 'x' * 200}}, {'environment': {'secret': 'x'}}):
            with self.assertRaises(DocumentError):
                self.field.save({'record_id': record['record_id'], **bad})
        other = FieldTests(ChannelService(self.service, self.store, {'id': 'acct-b'}))
        with self.assertRaises(DocumentError):
            other.save({'record_id': record['record_id'], 'notes': 'x'})
        with self.assertRaises(DocumentError):
            other.report({'document_id': document_id})

    def test_explicit_delivery_resumes_existing_checklist_across_connections(self):
        doc, draft = self._delivered()
        draft_id = draft['draft_id']
        older = self.channels._deliveries(draft_id)[0]
        newer_id = self.channels.delivery_record({**draft, 'kind': 'copy_text'})['delivery_id']
        newer = self.channels._deliveries(draft_id)[0]
        self.assertEqual(older['fingerprint'], newer['fingerprint'])
        args = {'draft_id': draft_id, 'delivery_id': older['delivery_id']}
        self.service._account = lambda: self.account
        handler = ChannelsHandler(self.service)
        together = Barrier(2)

        def start(_):
            together.wait(timeout=5)
            return handler.handle('channels.field_test_create', args)

        with ThreadPoolExecutor(2) as pool:
            first, second = pool.map(start, range(2))
        self.assertEqual(first['record_id'], second['record_id'])
        self.assertEqual(len(self.field.list({'draft_id': draft_id})), 1)
        note = '原交付的核对结果'
        self.field.save({'record_id': first['record_id'], 'notes': note})
        self.assertEqual(self.field.create(args)['notes'], note)
        other = self.field.create({**args, 'delivery_id': newer_id})
        self.assertNotEqual(other['record_id'], first['record_id'])
        self.assertEqual(other['notes'], '')
        report = self.field.report({'record_id': first['record_id']})['markdown']
        self.assertIn(older['delivery_id'], report)
        self.assertIn(note, report)
        self.assertNotIn(newer_id, report)
        _, unrelated = self._delivered(document_id=doc, revision=None)
        for patch in ({'draft_id': unrelated['draft_id']}, {'delivery_id': []}, {'delivery_id': ''}):
            with self.assertRaises(DocumentError):
                self.field.create({**args, **patch})
        self.account = {'id': 'acct-b'}
        with self.assertRaises(DocumentError):
            handler.handle('channels.field_test_create', args)

    def test_resumes_paginated_delivery_outside_recent_checklists(self):
        _, draft = self._delivered()
        draft_id = draft['draft_id']
        original = self.channels._deliveries(draft_id)[0]
        args = {'draft_id': draft_id, 'delivery_id': original['delivery_id']}
        saved = self.field.create(args)
        self.field.save({'record_id': saved['record_id'], 'notes': '历史实测记录'})
        for _ in range(30):
            delivery_id = self.channels.delivery_record({**draft, 'kind': 'copy_text'})['delivery_id']
            self.field.create({**args, 'delivery_id': delivery_id})

        self.service._account = lambda: self.account
        rpc = ChannelsHandler(self.service).handle
        current = rpc('channels.draft_get', {'draft_id': draft_id})
        self.assertNotIn(original['delivery_id'], {item['delivery_id'] for item in current['deliveries']})
        self.assertNotIn(saved['record_id'], {row['record_id'] for row in self.field.list(args)})
        first = rpc('channels.draft_deliveries', {'draft_id': draft_id})
        older = rpc('channels.draft_deliveries', {'draft_id': draft_id, 'before': first['next_cursor']})
        self.assertEqual(older['items'], [original])
        resumed = rpc('channels.field_test_create', args)
        self.assertEqual(resumed['record_id'], saved['record_id'])
        self.assertEqual(resumed['notes'], '历史实测记录')
        self.assertEqual(resumed['snapshot']['fingerprint'], first['items'][0]['fingerprint'])
        self.assertEqual(self.store.conn.execute('SELECT COUNT(*) FROM platform_field_tests').fetchone()[0], 31)

    def test_two_platform_report_lists_reuse_and_rework(self):
        document_id, note = self._delivered()
        _, album = self._delivered('douyin', '抖音号', document_id=document_id, revision=None)
        a = self.field.create({'draft_id': note['draft_id']})
        b = self.field.create({'draft_id': album['draft_id']})
        self.assertIn('F11', [i['code'] for i in b['items']])
        everything = {code: {'backend': 'pass', 'phone': 'pass'} for code in [i['code'] for i in a['items']]}
        self.field.save({'record_id': a['record_id'], 'items': everything, 'numbers': {'minutes': 8}})
        self.field.save({'record_id': b['record_id'], 'items': {**everything, 'F04': {'backend': 'partial', 'note': '话题要手动重选'},
                                                                 'F11': {'backend': 'pass', 'phone': 'pass'}},
                         'numbers': {'minutes': 15, 'text_edits': 2}})
        report = self.field.report({'document_id': document_id})
        self.assertEqual(report['records'], 2)
        self.assertIn('F01 标题粘贴后完整，没有被截断', report['reuse'])
        self.assertNotIn('F04 话题被识别为可点击话题', report['reuse'])
        self.assertEqual(report['rework'], ['抖音·F04 话题被识别为可点击话题：话题要手动重选'])
        self.assertIn('| F11 | 逐图说明贴进描述后可读 | — |', report['markdown'])
        self.assertIn('实际用时（分钟） 15', report['markdown'])
        single = self.field.report({'record_id': a['record_id']})
        self.assertEqual(single['records'], 1)
        self.assertEqual(len(self.field.list({'draft_id': note['draft_id']})), 1)


if __name__ == '__main__':
    unittest.main()
