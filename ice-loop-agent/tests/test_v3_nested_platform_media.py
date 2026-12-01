"""从规范化母稿派生，核对嵌套图文的阅读顺序与真实离线导出。"""
import hashlib
import json
import unittest

from ice_agent.application.channels import ChannelsHandler
from ice_agent.channels import common, douyin, xiaohongshu
from ice_agent.documents.schema import image_refs, normalize
from tests.test_v3_platform_drafts import Fixture, image, para


def group(*items, caption=''):
    return {'type': 'imageGroup', 'attrs': {'images': [{'resourceId': r, 'caption': c} for r, c in items],
                                           'caption': caption}}


def article(*nodes, cover=''):
    return normalize({'schema': 1, 'info': {'coverResourceId': cover},
                      'doc': {'type': 'doc', 'content': list(nodes)}})


def ordered(start, *items):
    return {'type': 'orderedList', 'attrs': {'start': start},
            'content': [{'type': 'listItem', 'content': item} for item in items]}


def quote(*nodes):
    return {'type': 'blockquote', 'content': list(nodes)}


A, B, C, D = [f'resource-{letter}' for letter in 'ABCD']


class TestNestedProjection(unittest.TestCase):
    def test_four_image_regression(self):
        content = article(quote(image(A, ''), para('邻近的说明。下一句。'), group((B, '乙'), (C, '丙'))),
                          image(D, '尾图'))
        for spec in (xiaohongshu.SPEC, douyin.SPEC):
            draft = spec.derive(content, '四图')
            self.assertEqual([i['resource_id'] for i in draft['images']], [A, B, C, D])
            self.assertEqual([i['caption'] for i in draft['images']],
                             ['邻近的说明。' if spec.key == 'douyin' else '', '乙', '丙', '尾图'])

    def test_caption_boundaries_and_missing_notices(self):
        content = article(ordered(7, [para('步骤甲'), image(A, ''), {'type': 'imageSlot', 'attrs': {'figureNo': 9}},
                                      para('这个段落属于空图位。')],
                                  [para('步骤乙'), image(B, ''), {'type': 'horizontalRule'}, para('新的段落。')],
                                  [para('步骤丙'), image(C, ''), {'type': 'runOutput'}, para('运行解释。')],
                                  [para('步骤丁'), image(D, ''), para('正确的相邻说明！第二句。')]))
        draft = douyin.derive(content, '边界')
        self.assertEqual([i['caption'] for i in draft['images']], ['', '', '', '正确的相邻说明！'])
        self.assertEqual([n['kind'] for n in draft['notices'] if n['kind'] in ('image_slot', 'run_output')],
                         ['image_slot', 'run_output'])
        note = xiaohongshu.derive(content, '列表')
        for number, text in enumerate(['步骤甲', '步骤乙', '步骤丙', '步骤丁'], 7):
            self.assertEqual(note['body'].count(f'{number}. {text}'), 1)

    def test_container_composition_matches_document_image_traversal(self):
        # All these shapes are supported by the stored document schema.
        wrappers = [lambda nodes: quote(*nodes), lambda nodes: ordered(2, [para('条目'), *nodes]),
                    lambda nodes: {'type': 'callout', 'attrs': {'title': '提示'},
                                   'content': [ordered(5, [para('内层'), *nodes])] }]
        for outer in wrappers:
            for inner in wrappers:
                content = article(image(A, '前'), outer([image(B, '中'), inner([group((A, '再现'), (C, '丙'))])]),
                                  image(D, '后'))
                expected = [(i['resourceId'], i['caption']) for i in image_refs(content)]
                for spec in (xiaohongshu.SPEC, douyin.SPEC):
                    images = spec.derive(content, '嵌套')['images']
                    self.assertEqual([(i['resource_id'], i['caption']) for i in images], expected)
                    self.assertEqual(len(images), 5)

    def test_cover_promoted_before_capacity_is_applied(self):
        content = article(quote(*[image(A, f'重复 {n}') for n in range(common.STORE_IMAGES_MAX)],
                                group((C, '丙'), (D, '末尾封面'))), cover=D)
        for spec in (xiaohongshu.SPEC, douyin.SPEC):
            draft = spec.derive(content, '容量')
            self.assertEqual(len(draft['images']), common.STORE_IMAGES_MAX)
            self.assertEqual(draft['images'][0]['caption'], '末尾封面')
            self.assertEqual(draft['images'][-1]['caption'], '重复 33')
            notices = [n for n in draft['notices'] if n['kind'] == 'images_truncated']
            self.assertEqual(len(notices), 1)
            self.assertIn('其余 2 张', notices[0]['message'])
            exact = spec.derive(article(*[image(A, '') for _ in range(common.STORE_IMAGES_MAX)]), '刚好满')
            self.assertFalse(any(n['kind'] == 'images_truncated' for n in exact['notices']))


class TestNestedExport(Fixture):
    def test_overflow_notice_follows_reviewed_images(self):
        doc, rev = self.tutorial()
        asset = self.images[0]['resource_id']
        source = article(quote(*[image(asset, '现场') for _ in range(common.STORE_IMAGES_MAX)]))
        ref = {'document_id': doc}
        saved = self.docs.save_working({**ref, 'base_revision': rev, 'content': source})
        draft = self.channels.draft_create({**ref, 'channel_id': self.alias()['channel_id'],
                                            'base_revision': saved['revision']})
        source['doc']['content'][0]['content'].append(group((asset, '额外甲'), (asset, '额外乙')))
        saved = self.docs.save_working({**ref, 'base_revision': saved['revision'], 'content': source})
        plan = self.channels.source_compare({'draft_id': draft['draft_id'], 'base_revision': saved['revision']})
        self.assertEqual(plan['candidate']['images'], draft['images'])
        self.assertTrue(plan['changed']['images'])
        stored = self.channels.draft_get({'draft_id': draft['draft_id']})
        self.assertEqual((stored['notices'], stored['revision']), (draft['notices'], draft['revision']))
        adopted = self.channels.source_adopt({**{k: plan[k] for k in ('draft_id', 'revision', 'version_id', 'comparison_id')},
                                              'fields': ['images']})
        self.assertIn('images_truncated', [n['kind'] for n in adopted['notices']])
        # A cross-platform copy uses the author's explicit selection, not the full mother manuscript.
        copied = self.channels.draft_create({**ref, 'from_draft_id': draft['draft_id'], 'platform': 'douyin',
                                             'channel_id': self.alias(platform='douyin')['channel_id']})
        self.assertEqual(copied['images'], adopted['images'])
        self.assertNotIn('images_truncated', [n['kind'] for n in copied['notices']])

    def test_end_to_end_with_group_cover_duplicate_and_original_bytes(self):
        doc, revision = self.tutorial()
        a, b, c, d = [i['resource_id'] for i in self.images]
        content = article(para('导语'), ordered(3, [para('准备'), image(a, ''), para('先认准根系。再换盆。'),
                                                   quote(group((b, '并排左'), (c, '并排右'), caption='两盆对比'))]),
                          image(a, '同图再次出现'), image(d, '完成'), cover=c)
        saved = self.docs.save_working({'document_id': doc, 'base_revision': revision, 'content': content})
        self.service._account = lambda: self.account
        handler = ChannelsHandler(self.service)
        for platform in ('xiaohongshu', 'douyin'):
            with self.subTest(platform=platform):
                draft = handler.handle('channels.draft_create', {'document_id': doc, 'base_revision': saved['revision'],
                                       'platform': platform, 'channel_id': self.alias(platform=platform)['channel_id']})
                expected = [c, a, b, a, d]
                self.assertEqual([i['resource_id'] for i in draft['images']], expected)
                captions = ['并排右', '先认准根系。' if platform == 'douyin' else '', '并排左', '同图再次出现', '完成']
                self.assertEqual([i['caption'] for i in draft['images']], captions)
                if platform == 'xiaohongshu':
                    self.assertEqual(draft['body'].count('两盆对比'), 1)
                else:
                    self.assertTrue(any(n.get('excerpt') == '两盆对比' for n in draft['notices']))
                path = self.root / platform
                ref = {k: draft[k] for k in ('draft_id', 'fingerprint', 'revision')}
                receipt = handler.handle('channels.export_package', {**ref, 'destination': str(path)})
                manifest = json.loads((path / 'manifest.json').read_text(encoding='utf-8'))
                self.assertEqual([i['resource_id'] for i in manifest['images']], expected)
                for number, record in enumerate(manifest['images'], start=1):
                    self.assertEqual(record['position'], number)
                    self.assertEqual(record['cover'], number == 1)
                    self.assertTrue(record['file'].startswith(f'图片/{number:02d}-'))
                    self.assertEqual(hashlib.sha256((path / record['file']).read_bytes()).hexdigest(),
                                     self.docs.assets.resource(record['resource_id'])['sha256'])
                status = handler.handle('channels.verify_package', {**ref, 'delivery_id': receipt['delivery_id']})
                self.assertEqual(status['status'], 'intact')
                source = handler.handle('channels.source_images', {'draft_id': draft['draft_id']})
                self.assertEqual([i['resource_id'] for i in source], [c, a, b, d])
