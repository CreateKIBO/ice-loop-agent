"""v3.33 报告剩余事项：后台实测规则（按账号、硬限制才阻断）、超长拆篇、原文段落、转换原文、图卡入库，
以及工程验收：旧库升级保留公众号数据、导出写入中断后重试。临时夹具，不访问网络。"""
from __future__ import annotations

import base64
import io
import json
import sqlite3
import unittest
from contextlib import closing
from unittest import mock

from PIL import Image

from ice_agent.channels.common import STORE_IMAGES_MAX
from ice_agent.channels.service import ChannelService
from ice_agent.documents.schema import DocumentError
from ice_agent.documents.service import DocumentService
from ice_agent.domain.store import Store

from tests.test_v3_platform_drafts import Fixture, para, png


def card_png(size=(1080, 1440)) -> str:
    buffer = io.BytesIO()
    Image.new('RGB', size, (250, 240, 230)).save(buffer, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode()


class TestRules(Fixture):
    def test_measured_rules_per_account_and_hard_limit_blocks(self):
        document_id, revision = self.tutorial()
        main, second = self.alias('主号'), self.alias('小号')
        a = self.channels.draft_create({'document_id': document_id, 'channel_id': main['channel_id'], 'base_revision': revision})
        b = self.channels.draft_create({'document_id': document_id, 'channel_id': second['channel_id'], 'base_revision': revision})
        self.assertEqual(a['rules']['title_max']['kind'], 'hint')
        # 全部账号：实测标题 7 字（只提示）；主号：实测 6 字且为硬限制（阻断导出）
        self.channels.rules_save({'platform': 'xiaohongshu', 'key': 'title_max', 'value': 7, 'note': '后台输入框', 'checked_at': '2026-12-01'})
        rules = self.channels.rules_save({'platform': 'xiaohongshu', 'channel_id': main['channel_id'], 'key': 'title_max',
                                          'value': 6, 'hard': True})['rules']
        self.assertEqual((rules['title_max']['value'], rules['title_max']['hard'], rules['title_max']['scope']), (6, True, '主号'))
        a = self.channels.draft_get({'draft_id': a['draft_id']})
        b = self.channels.draft_get({'draft_id': b['draft_id']})
        self.assertFalse(a['complete'])
        self.assertIn('后台实测上限 6', next(i['message'] for i in a['issues'] if i['kind'] == 'title_long'))
        self.assertTrue(b['complete'])  # 小号沿用全部账号的实测值（7，只提示）
        self.assertEqual(next(i for i in b['issues'] if i['kind'] == 'title_long')['severity'], 'warning')
        self.assertIn('+measured-', a['rules_version'])
        with self.assertRaises(DocumentError):
            self.channels.export_package({'draft_id': a['draft_id'], 'revision': a['revision'], 'fingerprint': a['fingerprint'],
                                          'destination': str(self.root / 'blocked')})
        # 实测值变化会改变快照指纹（旧预览不能再导出）
        before = b['fingerprint']
        self.channels.rules_save({'platform': 'xiaohongshu', 'key': 'title_max', 'value': None})
        self.assertNotEqual(self.channels.draft_get({'draft_id': b['draft_id']})['fingerprint'], before)
        for bad in ({'key': 'images_min', 'value': 2}, {'key': 'title_max', 'value': 0}, {'key': 'nope', 'value': 3},
                    {'key': 'title_max', 'value': 5, 'channel_id': self.alias('抖音', platform='douyin')['channel_id']}):
            with self.assertRaises(DocumentError):
                self.channels.rules_save({'platform': 'xiaohongshu', **bad})
        other = ChannelService(self.service, self.store, {'id': 'acct-b'})
        self.assertEqual(other.rules_get({'platform': 'xiaohongshu'})['rules']['title_max']['kind'], 'hint')


class TestSplitAndSources(Fixture):
    def test_split_plan_then_confirm(self):
        created = self.docs.create({'kind': 'blank', 'title': '一年记'})
        content = {'schema': 1, 'style': {}, 'doc': {'type': 'doc', 'content': [para(f'第{n}段：' + '观察与记录。' * 60) for n in range(1, 6)]}}
        saved = self.docs.save_working({'document_id': created['document_id'], 'base_revision': 1, 'content': content})
        channel = self.alias()
        draft = self.channels.draft_create({'document_id': created['document_id'], 'channel_id': channel['channel_id'],
                                            'base_revision': saved['revision']})
        self.assertIn('拆篇', next(i['message'] for i in draft['issues'] if i['kind'] == 'body_long'))
        plan = self.channels.split_plan({'draft_id': draft['draft_id']})
        self.assertGreaterEqual(len(plan['parts']), 2)
        self.assertTrue(all(p['chars'] <= plan['limit'] for p in plan['parts']))
        with self.assertRaises(DocumentError):  # 方案过期
            self.channels.draft_split({'draft_id': draft['draft_id'], 'revision': 1, 'plan_id': 'stale'})
        result = self.channels.draft_split({'draft_id': draft['draft_id'], 'revision': 1, 'plan_id': plan['plan_id']})
        n = len(plan['parts'])
        self.assertEqual(result['draft']['title'], f'一年记（1/{n}）')
        self.assertEqual(len(result['created']), n - 1)
        bodies = [result['draft']['body']] + [self.channels.draft_get({'draft_id': d})['body'] for d in result['created']]
        self.assertEqual('\n\n'.join(bodies), draft['body'])  # 不丢字、不重复
        second = self.channels.draft_get({'draft_id': result['created'][0]})
        self.assertEqual(second['title'], f'一年记（2/{n}）')
        self.assertEqual(second['source_version_id'], draft['source_version_id'])
        self.assertEqual(second['notices'][0]['kind'], 'split')
        self.assertTrue(all(i['kind'] != 'body_long' for i in second['issues']))

    def test_source_paragraphs_and_excerpts(self):
        document_id, revision = self.tutorial()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': self.alias()['channel_id'], 'base_revision': revision})
        paragraphs = self.channels.source_paragraphs({'draft_id': draft['draft_id']})
        self.assertEqual(paragraphs[0]['kind'], 'heading')
        self.assertIn('换盆后第二天浇水。', [p['text'] for p in paragraphs])
        code = next(n for n in draft['notices'] if n['kind'] == 'code')
        self.assertEqual((code['excerpt'], code['in_body']), ('water(day=3)', True))
        self.assertIn(code['excerpt'], draft['body'])  # “略去”= 界面从正文删去这段原文

    def test_card_source_preserves_code_indentation_and_marks_excerpts(self):
        created = self.docs.create({'kind': 'blank', 'title': '图卡原文'})
        code = '    first()  \n\n\tsecond()\n'
        content = {'schema': 1, 'style': {}, 'doc': {'type': 'doc', 'content': [
            {'type': 'codeBlock', 'content': [{'type': 'text', 'text': code}]}, para('章' * 4001)]}}
        doc = created['document_id']
        saved = self.docs.save_working({'document_id': doc, 'base_revision': 1, 'content': content})
        draft = self.channels.draft_create({'document_id': doc, 'channel_id': self.alias()['channel_id'], 'base_revision': saved['revision']})
        snippet, long_text = self.channels.source_paragraphs({'draft_id': draft['draft_id']})
        self.assertEqual((snippet['text'], snippet['truncated']), (code, False))
        self.assertEqual((long_text['text'], long_text['truncated']), ('章' * 4000, True))

    def test_card_import_is_a_derived_resource(self):
        card = self.channels.card_import({'data_url': card_png(), 'name': '标题封面卡', 'template': 'cover'})
        self.assertEqual((card['width'], card['height']), (1080, 1440))
        self.assertEqual(card['source']['kind'], 'card')
        self.assertEqual(card['source']['label'], '图卡模板')
        for bad in ({'template': 'poster'}, {'data_url': 'data:image/jpeg;base64,AAAA'}, {'data_url': 'data:image/png;base64,@@'}):
            with self.assertRaises(DocumentError):
                self.channels.card_import({'data_url': card_png(), 'template': 'text', **bad})

    def test_card_sequence_survives_save_reopen_and_numbered_export(self):
        doc, rev = self.tutorial()
        for platform, height in (('xiaohongshu', 1440), ('douyin', 1920)):
            with self.subTest(platform=platform):
                draft = self.channels.draft_create({'document_id': doc, 'base_revision': rev, 'platform': platform,
                                                    'channel_id': self.alias(platform=platform)['channel_id']})
                self.assertEqual(draft['spec']['stored_images_max'], STORE_IMAGES_MAX)
                cards, originals = [], []
                for number, color in enumerate(('red', 'green', 'blue'), start=1):
                    source = png(color, (1080, height))
                    caption = f'步骤（{number}/3）'
                    result = self.channels.card_import({'data_url': source, 'template': 'table', 'name': caption})
                    cards.append({'resource_id': result['resource_id'], 'aspect': 'original', 'caption': caption})
                    originals.append(base64.b64decode(source.split(',', 1)[1]))
                self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                          'fields': {'images': cards + draft['images']}})
                reopened = self.channels.draft_get({'draft_id': draft['draft_id']})
                self.assertEqual(reopened['images'], cards + draft['images'])
                self.assertEqual(reopened['body'], draft['body'])
                folder = self.root / platform
                self.channels.export_package({'draft_id': draft['draft_id'], 'revision': reopened['revision'],
                                              'fingerprint': reopened['fingerprint'], 'destination': str(folder)})
                files = json.loads((folder / 'manifest.json').read_text(encoding='utf-8'))['images'][:3]
                self.assertEqual([f['position'] for f in files], [1, 2, 3])
                self.assertEqual([f['resource_id'] for f in files], [c['resource_id'] for c in cards])
                self.assertEqual([(folder / f['file']).read_bytes() for f in files], originals)


class TestEngineeringAcceptance(Fixture):
    def test_export_interrupted_then_retry(self):
        document_id, revision = self.tutorial()
        draft = self.channels.draft_create({'document_id': document_id, 'channel_id': self.alias()['channel_id'], 'base_revision': revision})
        target = self.root / 'exports' / 'interrupted'
        import shutil as real
        calls = {'n': 0}

        def flaky(src, dst):
            calls['n'] += 1
            if calls['n'] == 3:
                raise OSError('磁盘已满（模拟）')
            return real.copyfile(src, dst)
        with mock.patch('ice_agent.channels.delivery.shutil.copyfile', side_effect=flaky):
            with self.assertRaises(OSError):
                self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 1, 'fingerprint': draft['fingerprint'],
                                              'destination': str(target)})
        self.assertFalse(target.exists())
        self.assertEqual([p.name for p in target.parent.iterdir()], [])  # 没有残留的暂存目录
        self.assertEqual(self.channels.draft_get({'draft_id': draft['draft_id']})['deliveries'], [])  # 失败不记交付
        result = self.channels.export_package({'draft_id': draft['draft_id'], 'revision': 1, 'fingerprint': draft['fingerprint'],
                                               'destination': str(target)})
        self.assertEqual(result['images'], 4)
        self.assertEqual(len(self.channels.draft_get({'draft_id': draft['draft_id']})['deliveries']), 1)

    def test_upgrade_from_schema_30_keeps_wechat_data(self):
        document_id, revision = self.tutorial()
        rendered = self.docs.render_delivery({'document_id': document_id, 'base_revision': revision})
        exported = self.docs.export_bundle({'document_id': document_id, 'version_id': rendered['version_id'],
                                            'destination': str(self.root / 'wechat-bundle')})
        self.docs.register_publication({'document_id': document_id, 'version_id': rendered['version_id'], 'url': 'https://mp.weixin.qq.com/s/x'})
        self.store.conn.execute("INSERT INTO wechat_drafts VALUES ('acct-a', ?, 'wx-app', 'MEDIA1', ?, 'hash', '', '2026-11-01')",
                                (document_id, rendered['version_id']))
        self.store.conn.commit()
        self.store.close()
        with closing(sqlite3.connect(self.runtime / 'app.db')) as db:  # 合成 v30 旧库：去掉 31 及之后的表与记录
            for table in ('platform_split_receipts', 'douyin_handoffs', 'platform_rule_overrides', 'platform_field_tests', 'platform_proposals', 'platform_publications',
                          'platform_deliveries', 'platform_drafts', 'channel_accounts'):
                db.execute(f'DROP TABLE {table}')
            db.execute('DELETE FROM schema_migrations WHERE version>=31')
            db.execute('PRAGMA user_version=30')
            db.commit()
        self.store = Store(self.runtime / 'app.db')  # 重新打开即升级
        self.assertEqual(self.store.conn.execute('PRAGMA user_version').fetchone()[0], 38)
        docs = DocumentService(self.service, self.store, self.account)
        channels = ChannelService(self.service, self.store, self.account)
        self.assertEqual(docs.publications({'document_id': document_id})[0]['delivery_id'], exported['delivery_id'])
        self.assertEqual(self.store.conn.execute('SELECT media_id FROM wechat_drafts WHERE document_id=?', (document_id,)).fetchone()[0], 'MEDIA1')
        channel = channels.account_save({'platform': 'xiaohongshu', 'display_name': '升级后新建'})
        draft = channels.draft_create({'document_id': document_id, 'channel_id': channel['channel_id']})
        self.assertEqual(draft['source_version_id'], rendered['version_id'])  # 复用已有冻结版本，不新增版本
        self.assertEqual(docs.render_delivery({'document_id': document_id, 'version_id': rendered['version_id']})['delivery_hash'],
                         rendered['delivery_hash'])  # 既有微信交付结果不变


if __name__ == '__main__':
    unittest.main()
