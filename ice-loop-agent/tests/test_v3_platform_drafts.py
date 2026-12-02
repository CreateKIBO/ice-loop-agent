"""v3.29 多平台图文（首期小红书图文笔记）后端回归。

一篇四图教程 → 从冻结版本派生笔记 → 独立改标题/顺序/裁切 → 预览指纹 → 导出编号图文包 → 人工登记；
覆盖工作区（公众号）隔离、同平台双账号、并发保存、母稿更新逐份采纳、缺图与转换说明。
全部使用临时夹具与自建图片；不访问网络。
"""
from __future__ import annotations

import base64
import io
import json
import unittest
from contextlib import closing, contextmanager
from unittest.mock import patch
from types import SimpleNamespace

from PIL import Image

from ice_agent.channels import common, douyin, xiaohongshu as xhs
from ice_agent.channels.service import ChannelService
from ice_agent.documents.schema import DocumentError, normalize
from ice_agent.documents.service import DocumentService
from ice_agent.domain.store import Store

from tests import temp_dir


def png(color, size=(120, 80)) -> str:
    buffer = io.BytesIO()
    Image.new('RGB', size, color).save(buffer, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode()


def para(text):
    return {'type': 'paragraph', 'content': [{'type': 'text', 'text': text}]}


def image(resource_id, caption):
    return {'type': 'articleImage', 'attrs': {'resourceId': resource_id, 'caption': caption}}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.root = temp_dir('v3-platform-')
        self.runtime = self.root / 'runtime'
        self.runtime.mkdir()
        self.store = Store(self.runtime / 'app.db')
        self.service = SimpleNamespace(runtime=self.runtime)
        self.account = {'id': 'acct-a'}
        self.docs = DocumentService(self.service, self.store, self.account)
        self.channels = ChannelService(self.service, self.store, self.account)

    def tearDown(self):
        self.store.close()

    def tutorial(self):
        """《阳台香草换盆记录》：六段文字 + 四张照片 + 一段代码 + 一个未配图图位。"""
        colors = [(200, 60, 60), (60, 160, 60), (60, 60, 200), (200, 180, 40)]
        names = ['换盆前', '根系', '操作', '成品']
        self.images = [self.docs.image_import_data({'data_url': png(c), 'name': n}) for c, n in zip(colors, names)]
        ids = [i['resource_id'] for i in self.images]
        created = self.docs.create({'kind': 'blank', 'title': '阳台香草换盆记录'})
        content = {'schema': 1, 'style': {}, 'doc': {'type': 'doc', 'content': [
            {'type': 'heading', 'attrs': {'level': 2}, 'content': [{'type': 'text', 'text': '准备材料'}]},
            {'type': 'bulletList', 'content': [
                {'type': 'listItem', 'content': [para('陶盆一个')]}, {'type': 'listItem', 'content': [para('营养土')]}]},
            image(ids[0], '换盆前'), para('先把旧盆浸水半小时。'), image(ids[1], '根系'),
            para('轻轻抖落旧土，剪掉腐根。'), image(ids[2], '操作'),
            {'type': 'codeBlock', 'content': [{'type': 'text', 'text': 'water(day=3)'}]},
            para('换盆后第二天浇水。'), image(ids[3], '成品'),
            {'type': 'imageSlot', 'attrs': {'figureNo': 5, 'caption': '一周后'}},
            para('一周后新叶冒头。')]}}
        saved = self.docs.save_working({'document_id': created['document_id'], 'base_revision': 1, 'content': content})
        self.document_id = created['document_id']
        return created['document_id'], saved['revision']

    def alias(self, name='主号', platform='xiaohongshu', channels=None):
        return (channels or self.channels).account_save({'platform': platform, 'display_name': name})


class TestDerive(unittest.TestCase):
    def test_derive_keeps_order_and_explains_conversions(self):
        content = normalize({'schema': 1, 'style': {}, 'info': {'coverResourceId': 'resource-cover'}, 'doc': {'type': 'doc', 'content': [
            para('第一段'), image('resource-a', '甲'), {'type': 'blockquote', 'content': [para('名言')]},
            {'type': 'orderedList', 'content': [{'type': 'listItem', 'content': [para('一')]}, {'type': 'listItem', 'content': [para('二')]}]},
            {'type': 'rawHtml', 'attrs': {'html': '<table><tr><td>格子</td></tr></table>'}},
            {'type': 'runOutput', 'attrs': {'runRef': 'run-1'}}, image('resource-cover', '封面图')]}})
        note = xhs.derive(content, '标题')
        self.assertEqual([i['resource_id'] for i in note['images']], ['resource-cover', 'resource-a'])
        self.assertIn('「名言」', note['body'])
        self.assertIn('1. 一\n2. 二', note['body'])
        self.assertIn('格子', note['body'])
        self.assertEqual({n['kind'] for n in note['notices']}, {'quote', 'raw', 'run_output'})

    def test_topics_and_images_normalize(self):
        self.assertEqual(common.normalize_topics(['#园艺', '园艺 ', '【阳台】', '']), ['园艺', '阳台'])
        with self.assertRaises(DocumentError):
            common.normalize_images([{'resource_id': 'resource-a', 'aspect': '9:16'}], xhs.SPEC.aspects)
        self.assertEqual(common.normalize_images([{'resource_id': 'resource-a', 'aspect': '9:16'}], douyin.SPEC.aspects)[0]['aspect'], '9:16')
        self.assertEqual(common.crop_box(1200, 800, '3:4'), (300, 0, 900, 800))
        self.assertEqual(common.crop_box(600, 1200, '1:1'), (0, 300, 600, 900))
        self.assertEqual(common.crop_box(900, 1200, '9:16'), (112, 0, 787, 1200))
        self.assertIsNone(common.crop_box(10, 10, 'original'))


class TestSaveReceipt(Fixture):
    def test_acknowledges_own_revision_after_competing_commit(self):
        doc, revision = self.tutorial()
        draft = self.channels.draft_create({'document_id': doc, 'base_revision': revision,
                                           'channel_id': self.alias()['channel_id']})
        ref = {'draft_id': draft['draft_id']}
        transaction = self.store.transaction
        with closing(Store(self.runtime / 'app.db')) as second:
            peer = ChannelService(self.service, second, self.account)

            @contextmanager
            def commit_then_peer_writes():
                with transaction():
                    yield
                peer.draft_save({**ref, 'revision': 2, 'fields': {'title': '另一窗口的标题'}})

            with patch.object(self.store, 'transaction', commit_then_peer_writes):
                ack = self.channels.draft_save({**ref, 'revision': 1, 'fields': {'title': '本次写入'}})
        self.assertEqual((ack['revision'], ack['title']), (2, '本次写入'))
        conflict = self.channels.draft_save({**ref, 'revision': ack['revision'], 'fields': {'title': '回执期间继续输入'}})
        self.assertTrue(conflict['conflict'])
        self.assertEqual((conflict['server']['revision'], conflict['server']['title']), (3, '另一窗口的标题'))


class TestXiaohongshuNote(Fixture):
    def test_four_image_note_end_to_end(self):
        document_id, revision = self.tutorial()
        main = self.alias('香草日记')
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': main['channel_id'], 'base_revision': revision})
        self.assertEqual(draft['title'], '阳台香草换盆记录')
        self.assertEqual(len(draft['images']), 4)
        self.assertIn('· 陶盆一个', draft['body'])
        self.assertIn('water(day=3)', draft['body'])  # 代码保留为文字，并写明转换
        self.assertEqual({n['kind'] for n in draft['notices']}, {'code', 'image_slot'})
        self.assertTrue(draft['complete'])
        self.assertFalse(draft['channel']['verified'])
        # 母稿已冻结为版本；平台稿记住来源版本
        self.assertFalse(draft['source']['unversioned_changes'])
        self.assertFalse(draft['source']['outdated'])

        # 改成「封面 + 步骤 + 心得」：换封面（成品照放第一张）、改标题、加话题、封面 3:4
        ids = [i['resource_id'] for i in self.images]
        images = [{'resource_id': ids[3], 'caption': '成品', 'aspect': '3:4'}] + \
                 [{'resource_id': r, 'caption': c} for r, c in zip(ids[:3], ['换盆前', '根系', '操作'])]
        saved = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'], 'fields': {
            'title': '香草换盆四步走', 'topics': ['#阳台种植', '香草'], 'images': images}})
        self.assertEqual(saved['revision'], 2)
        self.assertEqual(saved['edited'], {'title': True, 'topics': True, 'images': True})
        self.assertTrue(saved['text'].endswith('#阳台种植 #香草'))
        stale = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': 1, 'fields': {'title': '旧窗口'}})
        self.assertTrue(stale['conflict'])
        self.assertEqual(stale['server']['title'], '香草换盆四步走')

        # 预览指纹必须与导出一致；稿件变了就拒绝导出
        with self.assertRaises(DocumentError):
            self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 2, 'fingerprint': draft['fingerprint'],
                                          'destination': str(self.root / 'stale')})
        target = self.root / 'exports' / 'xhs'
        exported = self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 2,
                                                 'fingerprint': saved['fingerprint'], 'destination': str(target)})
        self.assertEqual(exported['images'], 4)
        self.assertEqual(exported['derived_images'], 1)
        names = sorted(p.name for p in (target / '图片').iterdir())
        self.assertEqual(names, ['01-封面.png', '02-换盆前.png', '03-根系.png', '04-操作.png'])
        with Image.open(target / '图片' / '01-封面.png') as cover:
            self.assertEqual(cover.size, (60, 80))  # 120×80 居中裁成 3:4，原图不变
        self.assertEqual((target / '标题.txt').read_text(encoding='utf-8').strip(), '香草换盆四步走')
        self.assertEqual((target / '话题.txt').read_text(encoding='utf-8').strip(), '#阳台种植 #香草')
        manifest = json.loads((target / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['fingerprint'], saved['fingerprint'])
        self.assertEqual(manifest['source']['version_id'], draft['source_version_id'])
        self.assertEqual([i['position'] for i in manifest['images']], [1, 2, 3, 4])
        self.assertTrue(manifest['images'][0]['derived'])
        self.assertEqual(manifest['images'][1]['sha256'], manifest['images'][1]['source_sha256'])  # 原图字节
        self.assertFalse(any(p.name.endswith('-staging-') for p in target.parent.iterdir()))
        with self.assertRaises(DocumentError):  # 不覆盖已有目录
            self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 2,
                                          'fingerprint': saved['fingerprint'], 'destination': str(target)})

        # 人工登记：绑定交付；版本历史能看到小红书用了哪一版
        record = self.channels.publication_register({'draft_id': draft['draft_id'], 'url': 'https://www.xiaohongshu.com/explore/abc',
                                                     'note': '首发'})
        self.assertEqual(record['source'], 'user_registered')
        self.assertEqual(record['delivery_id'], exported['delivery_id'])
        versions = self.docs.versions({'document_id': document_id})
        used = next(v for v in versions if v['version_id'] == draft['source_version_id'])
        self.assertEqual(used['platform_uses'], [{'platform': 'xiaohongshu', 'channel_name': '香草日记', 'channel_id': main['channel_id'],
                                                 'published': True, 'deliveries': 1, 'platform_confirmed': False}])
        self.assertFalse(used['published'])  # 公众号发布登记不受影响
        # 已登记作品的文章不能被永久删除
        self.docs.trash({'document_id': document_id})
        result = self.docs.delete_forever({'document_ids': [document_id]})
        self.assertEqual(result['deleted'], [])
        self.assertIn('平台作品', result['kept'][0]['reason'])
        self.channels.publication_withdraw({'record_id': record['record_id']})
        self.assertEqual(self.docs.delete_forever({'document_ids': [document_id]})['deleted'], [document_id])
        self.assertEqual(self.store.conn.execute('SELECT COUNT(*) FROM platform_drafts').fetchone()[0], 0)

    def test_copy_delivery_and_registration_requires_delivery(self):
        document_id, revision = self.tutorial()
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'], 'base_revision': revision})
        with self.assertRaises(DocumentError):
            self.channels.publication_register({'draft_id': draft['draft_id']})
        copied = self.channels.delivery_record({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                                'fingerprint': draft['fingerprint'], 'kind': 'copy_text'})
        self.assertEqual(copied['fingerprint'], draft['fingerprint'])
        view = self.channels.draft_get({'draft_id': draft['draft_id']})
        self.assertEqual([d['kind'] for d in view['deliveries']], ['copy_text'])
        with self.assertRaises(DocumentError):
            self.channels.publication_register({'draft_id': draft['draft_id'], 'url': 'javascript:alert(1)'})

    def test_no_image_and_missing_image_block_export_not_copy(self):
        created = self.docs.create({'kind': 'blank', 'title': '纯文字长稿'})
        saved = self.docs.save_working({'document_id': created['document_id'], 'base_revision': 1,
                                        'content': {'schema': 1, 'style': {}, 'doc': {'type': 'doc', 'content': [para('只有文字')]}}})
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': created['document_id'], 'channel_id': channel['channel_id'],
                                            'base_revision': saved['revision']})
        self.assertFalse(draft['complete'])
        self.assertEqual([i['kind'] for i in draft['issues'] if i['severity'] == 'error'], ['no_image'])
        self.channels.delivery_record({'draft_id': draft['draft_id'], 'revision': 1, 'fingerprint': draft['fingerprint'], 'kind': 'copy_text'})
        with self.assertRaises(DocumentError):
            self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 1, 'fingerprint': draft['fingerprint'],
                                          'destination': str(self.root / 'none')})
        # 图片文件被改动：定位到对应位置
        extra = self.docs.image_import_data({'data_url': png((1, 2, 3)), 'name': '后补'})
        saved = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': 1,
                                          'fields': {'images': [{'resource_id': extra['resource_id']}]}})
        self.assertTrue(saved['complete'])
        path = self.docs.assets.resource(extra['resource_id'])['file_path']
        with open(path, 'ab') as stream:
            stream.write(b'tamper')
        broken = self.channels.draft_get({'draft_id': draft['draft_id']})
        self.assertEqual([(i['kind'], i['position']) for i in broken['issues'] if i['severity'] == 'error'], [('image_missing', 1)])

    def test_source_update_adopt_per_field_keeps_platform_title_and_crop(self):
        document_id, revision = self.tutorial()
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'], 'base_revision': revision})
        images = [dict(i, aspect='1:1') if n == 0 else i for n, i in enumerate(draft['images'])]
        draft = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': 1,
                                          'fields': {'title': '小红书专用标题', 'images': images}})
        exported_version = draft['source_version_id']
        # 母稿修正“换盆后第三天浇水”并保存为新版本
        current = self.docs.get({'document_id': document_id})
        for block in current['content']['doc']['content']:
            if block['type'] == 'paragraph' and '第二天' in json.dumps(block, ensure_ascii=False):
                block['content'][0]['text'] = '换盆后第三天浇水。'
        working = self.docs.save_working({'document_id': document_id, 'base_revision': current['revision'], 'content': current['content']})
        self.docs.commit_version({'document_id': document_id, 'base_revision': working['revision'], 'note': '修正浇水时间'})
        view = self.channels.draft_get({'draft_id': draft['draft_id']})
        self.assertTrue(view['source']['outdated'])
        compare = self.channels.source_compare({'draft_id': draft['draft_id'], 'base_revision': working['revision']})
        self.assertEqual(compare['changed'], {'title': False, 'body': True, 'images': False})
        self.assertIn('第三天', compare['candidate']['body'])
        adopted = self.channels.source_adopt({'draft_id': draft['draft_id'], 'revision': view['revision'],
                                              'version_id': compare['version_id'], 'fields': ['body', 'images']})
        self.assertEqual(adopted['title'], '小红书专用标题')
        self.assertIn('第三天', adopted['body'])
        self.assertEqual(adopted['images'][0]['aspect'], '1:1')
        self.assertFalse(adopted['source']['outdated'])
        self.assertNotEqual(adopted['source_version_id'], exported_version)
        # 另一份稿选择继续使用旧版本：不再提示这一次更新
        other = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'],
                                            'version_id': exported_version})
        self.assertTrue(other['source']['outdated'])
        kept = self.channels.source_ignore({'draft_id': other['draft_id'], 'revision': other['revision'],
                                            'version_id': other['source']['latest_version_id']})
        self.assertFalse(kept['source']['outdated'])
        self.assertTrue(kept['source']['ignored'])
        self.assertEqual(kept['source_version_id'], exported_version)

    def test_workspace_isolation_and_two_accounts_same_platform(self):
        document_id, revision = self.tutorial()
        first, second = self.alias('同名'), self.alias('同名')
        self.assertNotEqual(first['channel_id'], second['channel_id'])
        a = self.channels.draft_create({'document_id': document_id, 'channel_id': first['channel_id'], 'base_revision': revision})
        b = self.channels.draft_create({'document_id': document_id, 'channel_id': second['channel_id'], 'base_revision': revision})
        self.channels.draft_save({'draft_id': b['draft_id'], 'revision': 1, 'fields': {'title': '二号的标题'}})
        self.assertEqual(self.channels.draft_get({'draft_id': a['draft_id']})['title'], '阳台香草换盆记录')
        self.assertEqual(len(self.channels.drafts_list({'document_id': document_id})), 2)
        # 改名不重绑历史
        self.channels.delivery_record({'draft_id': a['draft_id'], 'revision': 1, 'fingerprint': a['fingerprint'], 'kind': 'copy_text'})
        self.channels.account_save({'channel_id': first['channel_id'], 'display_name': '改名后'})
        history = self.channels.draft_get({'draft_id': a['draft_id']})['deliveries']
        self.assertEqual(history[0]['channel_name'], '同名')
        # 另一个公众号工作区看不到、改不了
        other = ChannelService(self.service, self.store, {'id': 'acct-b'})
        self.assertEqual(other.accounts_list({'platform': 'xiaohongshu'}), [])
        for call in (lambda: other.draft_get({'draft_id': a['draft_id']}),
                     lambda: other.draft_save({'draft_id': a['draft_id'], 'revision': 1, 'fields': {'title': 'x'}}),
                     lambda: other.draft_create({'document_id': document_id, 'channel_id': first['channel_id']}),
                     lambda: other.account_save({'channel_id': first['channel_id'], 'display_name': '劫持'})):
            with self.assertRaises(DocumentError):
                call()
        # 只能使用当前工作区的素材
        foreign = DocumentService(self.service, self.store, {'id': 'acct-b'}).image_import_data({'data_url': png((9, 9, 9)), 'name': 'B'})
        with self.assertRaises(ValueError):
            self.channels.draft_save({'draft_id': a['draft_id'], 'revision': 1,
                                      'fields': {'images': [{'resource_id': foreign['resource_id']}]}})
        # 停用的账号不能新建稿件；账号不能跨平台使用
        self.channels.account_archive({'channel_id': second['channel_id']})
        with self.assertRaises(DocumentError):
            self.channels.draft_create({'document_id': document_id, 'channel_id': second['channel_id']})
        with self.assertRaises(DocumentError):
            self.channels.draft_create({'document_id': document_id, 'channel_id': first['channel_id'], 'platform': 'douyin'})
        with self.assertRaises(DocumentError):
            self.alias('未知', platform='weibo')

    def test_same_photo_twice_numbers_by_position(self):
        document_id, revision = self.tutorial()
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id'], 'base_revision': revision})
        first = draft['images'][0]
        saved = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': 1,
                                          'fields': {'images': draft['images'] + [dict(first, caption='再看一眼')]}})
        target = self.root / 'twice'
        self.channels.export_package({'draft_id': draft['draft_id'], 'revision': saved['revision'],
                                      'fingerprint': saved['fingerprint'], 'destination': str(target)})
        names = sorted(p.name for p in (target / '图片').iterdir())
        self.assertEqual(names[0], '01-封面.png')
        self.assertEqual(names[-1], '05-再看一眼.png')


class TestDouyinAlbum(Fixture):
    def test_same_master_to_douyin_album(self):
        document_id, revision = self.tutorial()
        douyin_account = self.alias('香草抖音', platform='douyin')
        album = self.channels.draft_create({'document_id': document_id, 'channel_id': douyin_account['channel_id'],
                                            'platform': 'douyin', 'base_revision': revision})
        self.assertEqual(album['platform'], 'douyin')
        self.assertEqual(album['spec']['body_label'], '作品描述')
        # 作品描述只取开头段落，并说明其余内容去向；逐图说明取图注
        self.assertIn('先把旧盆浸水半小时', album['body'])
        self.assertNotIn('一周后新叶冒头', album['body'])
        self.assertEqual({n['kind'] for n in album['notices']}, {'summary', 'code', 'image_slot'})
        code = next(n for n in album['notices'] if n['kind'] == 'code')
        self.assertEqual((code['excerpt'], code['in_body']), ('water(day=3)', False))  # 可制成图卡
        self.assertEqual([i['caption'] for i in album['images']], ['换盆前', '根系', '操作', '成品'])
        # 9:16 只在抖音可用；小红书拒绝
        images = [dict(i, aspect='9:16', caption=i['caption'] + '：第一步') if n == 0 else i for n, i in enumerate(album['images'])]
        saved = self.channels.draft_save({'draft_id': album['draft_id'], 'revision': 1,
                                          'fields': {'images': images, 'topics': ['阳台种植']}})
        self.assertEqual(saved['images'][0]['aspect'], '9:16')
        self.assertIn('01  换盆前：第一步', saved['captions'])
        target = self.root / 'douyin'
        exported = self.channels.export_package({'draft_id': album['draft_id'], 'revision': saved['revision'],
                                                 'fingerprint': saved['fingerprint'], 'destination': str(target)})
        self.assertEqual(exported['derived_images'], 1)
        self.assertEqual(sorted(p.name for p in target.iterdir() if p.is_file()),
                         ['manifest.json', '作品描述.txt', '发布文案.txt', '图片说明.txt', '标题.txt', '话题.txt'])
        self.assertIn('逐图说明', (target / '发布文案.txt').read_text(encoding='utf-8'))
        with Image.open(target / '图片' / '01-封面.png') as cover:
            self.assertEqual(cover.size, (45, 80))  # 120×80 居中裁成 9:16
        manifest = json.loads((target / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual((manifest['format'], manifest['platform']), ('douyin-pack-1', 'douyin'))

    def test_start_douyin_from_xiaohongshu_draft_and_history_per_platform(self):
        document_id, revision = self.tutorial()
        xhs_account, dy_account = self.alias('红薯号'), self.alias('抖音号', platform='douyin')
        note = self.channels.draft_create({'document_id': document_id, 'channel_id': xhs_account['channel_id'], 'base_revision': revision})
        ids = [i['resource_id'] for i in note['images']]
        note = self.channels.draft_save({'draft_id': note['draft_id'], 'revision': 1, 'fields': {
            'title': '四步换盆', 'topics': ['香草'],
            'images': [{'resource_id': ids[3], 'aspect': '3:4'}] + [{'resource_id': r} for r in ids[:3]]}})
        # 母稿之后又改了：抖音稿仍沿用小红书稿的来源版本，二者可对照
        current = self.docs.get({'document_id': document_id})
        current['content']['doc']['content'].append(para('新增的一段'))
        self.docs.save_working({'document_id': document_id, 'base_revision': current['revision'], 'content': current['content']})
        album = self.channels.draft_create({'document_id': document_id, 'channel_id': dy_account['channel_id'],
                                            'platform': 'douyin', 'from_draft_id': note['draft_id']})
        self.assertEqual(album['source_version_id'], note['source_version_id'])
        self.assertEqual(album['title'], '四步换盆')
        self.assertEqual(album['topics'], ['香草'])
        self.assertEqual([i['resource_id'] for i in album['images']], [ids[3]] + ids[:3])
        self.assertEqual(album['images'][0]['aspect'], '3:4')  # 两个平台都支持的比例保留
        self.assertEqual(album['notices'][0]['kind'], 'copied')
        self.assertTrue(album['edited']['title'])
        self.assertNotIn('新增的一段', album['body'])
        # 各自交付、各自登记；版本历史分别显示
        for draft in (note, album):
            self.channels.delivery_record({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                           'fingerprint': draft['fingerprint'], 'kind': 'copy_text'})
        self.channels.publication_register({'draft_id': album['draft_id'], 'url': 'https://www.douyin.com/note/1'})
        uses = next(v for v in self.docs.versions({'document_id': document_id}) if v['version_id'] == note['source_version_id'])['platform_uses']
        self.assertEqual(sorted((u['platform'], u['channel_name'], u['published']) for u in uses),
                         [('douyin', '抖音号', True), ('xiaohongshu', '红薯号', False)])
        other = self.docs.create({'kind': 'blank', 'title': '另一篇'})
        with self.assertRaises(DocumentError):
            self.channels.draft_create({'document_id': other['document_id'], 'channel_id': dy_account['channel_id'],
                                        'platform': 'douyin', 'from_draft_id': note['draft_id']})


class TestRpc(unittest.TestCase):
    def test_methods_registered_and_heavy_routed(self):
        from ice_agent.application import dispatch_handlers
        from ice_agent.desktop_service import HEAVY_METHODS
        self.assertIsNotNone(dispatch_handlers(SimpleNamespace(), 'channels.draft_get', {}))
        self.assertIn('channels.export_package', HEAVY_METHODS)


class TestSamePlatformCopy(Fixture):
    def test_copy_keeps_saved_content_but_starts_new_delivery_history(self):
        doc, rev = self.tutorial()
        primary, alternate = self.alias('主号'), self.alias('副号')
        origin = self.channels.draft_create({'document_id': doc, 'base_revision': rev, 'channel_id': primary['channel_id']})
        pictures = [dict(i, aspect='3:4', caption='按原稿图序') for i in reversed(origin['images'])]
        saved = self.channels.draft_save({**origin, 'fields': {
            'title': '作者改稿', 'body': '完整保留的正文', 'topics': ['香草'], 'images': pictures}})
        self.channels.delivery_record({**saved, 'kind': 'copy_text'})
        self.channels.publication_register({'draft_id': saved['draft_id']})
        args = {'document_id': doc, 'channel_id': alternate['channel_id'], 'from_draft_id': saved['draft_id']}
        with self.assertRaisesRegex(DocumentError, '起点稿件已更新'):
            self.channels.draft_create({**args, 'from_draft_revision': origin['revision']})
        copied = self.channels.draft_create({**args, 'from_draft_revision': saved['revision']})
        for field in ('title', 'body', 'topics', 'images', 'source_version_id', 'edited'):
            self.assertEqual(copied[field], saved[field])
        self.assertEqual((copied['revision'], copied['channel_id']), (1, alternate['channel_id']))
        self.assertNotEqual(copied['draft_id'], saved['draft_id'])
        self.assertEqual(copied['deliveries'], [])
        self.assertEqual(copied['publications'], [])
        self.channels.draft_save({**copied, 'fields': {'body': '副号自己的正文'}})
        self.assertEqual(self.channels.draft_get(saved)['body'], saved['body'])

    def test_origin_changes_during_preparation_reject_insertion(self):
        doc, rev = self.tutorial()
        account = self.alias()
        origin = self.channels.draft_create({'document_id': doc, 'base_revision': rev, 'channel_id': account['channel_id']})
        usable = self.channels._usable

        def prepare(derived):
            self.channels.draft_archive(origin)
            return usable(derived)

        with patch.object(self.channels, '_usable', prepare):
            with self.assertRaisesRegex(DocumentError, '起点稿件已更新或归档'):
                self.channels.draft_create({'document_id': doc, 'channel_id': account['channel_id'],
                                            'from_draft_id': origin['draft_id'], 'from_draft_revision': origin['revision']})
        self.assertEqual(self.channels.drafts_list({'document_id': doc}), [])


if __name__ == '__main__':
    unittest.main()
