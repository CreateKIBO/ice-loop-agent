"""v3.31 平台稿可选 AI 改编与试用统计：建议不直接改稿、逐项采纳、编造数字提示、过期保护、工作区隔离。

模型用假实现代替；走真实 ChannelsHandler（含后台提交与试用记录旁路）。不访问网络。
"""
from __future__ import annotations

import unittest
from types import SimpleNamespace

from ice_agent.application.channels import ChannelsHandler
from ice_agent.channels import adapt as adapt_module
from ice_agent.channels.adapt import PlatformAdapt, numbers
from ice_agent.documents.schema import DocumentError
from ice_agent.documents.trial import TrialLog

from tests.test_v3_platform_drafts import Fixture


class FakeRouter:
    def __init__(self, reply):
        self.reply, self.requests, self.cancelled = reply, [], None

    def generate(self, request, max_attempts=1):
        self.requests.append(request)
        data = self.reply(request) if callable(self.reply) else self.reply
        return SimpleNamespace(json=data, model_id='fake-model', usage={'input': 10})


class AdaptFixture(Fixture):
    def setUp(self):
        super().setUp()
        self.router = FakeRouter({'notes': '更口语', 'title': '换盆四步，新手也稳', 'body': '换盆其实不难！\n\n浸水半小时，剪掉腐根。',
                                  'topics': ['#阳台种植', '新手养花']})
        engine = SimpleNamespace(router=self.router)
        self.service.workers = SimpleNamespace(submit=lambda fn, *args: fn(*args))
        self.service._account = lambda: self.account
        self.service._app = lambda account_id, skill_selection=None: (
            engine, SimpleNamespace(profile={}), __import__('ice_agent.domain.store', fromlist=['Store']).Store(self.runtime / 'app.db'))
        self.handler = ChannelsHandler(self.service)

    def call(self, method, **params):
        return self.handler.handle(method, params)

    def note(self):
        document_id, revision = self.tutorial()
        channel = self.alias()
        return self.call('channels.draft_create', document_id=document_id, channel_id=channel['channel_id'], base_revision=revision)


class TestAdapt(AdaptFixture):
    def test_numbers_extracts_digits_and_chinese_quantities(self):
        self.assertEqual(numbers('第3天浇水，浸水半小时，三天后，50%'), {'3', '三', '50'})

    def test_suggestion_is_proposal_then_per_field_adoption(self):
        draft = self.note()
        proposal = self.call('channels.adapt_start', draft_id=draft['draft_id'], revision=draft['revision'],
                             fields=['title', 'body', 'topics'], instruction='口语一点')
        self.assertEqual(proposal['status'], 'ready')
        self.assertEqual(proposal['result']['topics'], ['阳台种植', '新手养花'])
        request = self.router.requests[0]
        self.assertEqual(request.node, 'platform_adapt')
        self.assertIn('严禁编造', request.system)
        self.assertIn('先把旧盆浸水半小时', request.context['source_article'])
        # 建议不改稿
        self.assertEqual(self.call('channels.draft_get', draft_id=draft['draft_id'])['title'], '阳台香草换盆记录')
        result = self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=draft['revision'], fields=['title', 'topics'])
        self.assertEqual(result['draft']['title'], '换盆四步，新手也稳')
        self.assertEqual(result['draft']['topics'], ['阳台种植', '新手养花'])
        self.assertEqual(result['draft']['body'], draft['body'])  # 没选的不动
        self.assertTrue(result['draft']['edited']['title'])
        self.assertEqual(result['proposal']['status'], 'applied')
        with self.assertRaises(DocumentError):  # 已处理过
            self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=result['draft']['revision'], fields=['body'])

    def test_invented_numbers_are_flagged(self):
        draft = self.note()
        self.router.reply = {'body': '坚持 7 天，成活率 90%，换盆后第二天浇水。', 'title': '三周见效'}
        proposal = self.call('channels.adapt_start', draft_id=draft['draft_id'], revision=1, fields=['title', 'body'])
        self.assertIn('7', proposal['checks']['body'][0])
        self.assertIn('90', proposal['checks']['body'][0])
        self.assertNotIn('第二', ''.join(proposal['checks']['body']))
        self.assertIn('三', proposal['checks']['title'][0])

    def test_stale_field_is_refused_and_other_fields_still_apply(self):
        draft = self.note()
        proposal = self.call('channels.adapt_start', draft_id=draft['draft_id'], revision=1, fields=['title', 'body'])
        saved = self.call('channels.draft_save', draft_id=draft['draft_id'], revision=1, fields={'title': '作者自己改的标题'})
        listed = self.call('channels.adapt_list', draft_id=draft['draft_id'])
        self.assertEqual(listed[0]['stale'], {'title': True, 'body': False})
        with self.assertRaises(DocumentError):
            self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=saved['revision'], fields=['title'])
        with self.assertRaises(DocumentError):  # 修订号也要一致
            self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=1, fields=['body'])
        applied = self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=saved['revision'], fields=['body'])
        self.assertEqual(applied['draft']['title'], '作者自己改的标题')
        self.assertIn('换盆其实不难', applied['draft']['body'])

    def test_douyin_captions_and_field_rules(self):
        document_id, revision = self.tutorial()
        channel = self.alias('抖音号', platform='douyin')
        album = self.call('channels.draft_create', document_id=document_id, channel_id=channel['channel_id'],
                          platform='douyin', base_revision=revision)
        self.router.reply = {'captions': [{'position': 2, 'caption': '抖掉旧土，看清根系'}, {'position': 9, 'caption': '越界'}]}
        proposal = self.call('channels.adapt_start', draft_id=album['draft_id'], revision=1, fields=['captions'])
        self.assertEqual(proposal['result']['captions'], ['换盆前', '抖掉旧土，看清根系', '操作', '成品'])
        applied = self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=1, fields=['captions'])
        self.assertEqual([i['caption'] for i in applied['draft']['images']], ['换盆前', '抖掉旧土，看清根系', '操作', '成品'])
        self.assertEqual([i['resource_id'] for i in applied['draft']['images']], [i['resource_id'] for i in album['images']])
        note = self.note()
        with self.assertRaises(DocumentError):  # 小红书没有逐图说明
            self.call('channels.adapt_start', draft_id=note['draft_id'], revision=1, fields=['captions'])

    def test_failures_pending_and_isolation(self):
        draft = self.note()
        self.router.reply = lambda request: (_ for _ in ()).throw(RuntimeError('模型未配置'))
        failed = self.call('channels.adapt_start', draft_id=draft['draft_id'], revision=1, fields=['title'])
        self.assertEqual((failed['status'], failed['error']), ('failed', '模型未配置'))
        # 后台丢失的“生成中”建议在启动恢复时如实标为中断，并允许重新发起
        held = PlatformAdapt(self.service, self.store, self.account, submit=lambda *a: None)
        pending = held.start({'draft_id': draft['draft_id'], 'revision': 1, 'fields': ['title']})
        self.assertEqual(pending['status'], 'generating')
        with self.assertRaises(DocumentError):
            held.start({'draft_id': draft['draft_id'], 'revision': 1, 'fields': ['body']})
        adapt_module.release(pending['proposal_id'])
        self.assertEqual(held.list({'draft_id': draft['draft_id']})[0]['status'], 'generating')
        adapt_module.recover_platform_adaptations(self.store)
        self.assertEqual(held.list({'draft_id': draft['draft_id']})[0]['status'], 'failed')
        other = PlatformAdapt(self.service, self.store, {'id': 'acct-b'})
        with self.assertRaises(DocumentError):
            other.get({'proposal_id': pending['proposal_id']})
        with self.assertRaises(DocumentError):
            other.start({'draft_id': draft['draft_id'], 'revision': 1, 'fields': ['title']})


class TestTrialPlatformStats(AdaptFixture):
    def test_trial_report_counts_platform_rework(self):
        log = TrialLog(self.store, self.account)
        log.start({'label': '两平台样稿', 'include_titles': True})
        draft = self.note()
        saved = self.call('channels.draft_save', draft_id=draft['draft_id'], revision=1, fields={'title': '改一次'})
        unchanged = self.call('channels.draft_save', draft_id=draft['draft_id'], revision=saved['revision'], fields={'title': '改一次'})
        self.assertEqual(unchanged['changed'], [])
        images = list(reversed(saved['images']))
        saved = self.call('channels.draft_save', draft_id=draft['draft_id'], revision=saved['revision'], fields={'images': images})
        self.call('channels.delivery_record', draft_id=draft['draft_id'], revision=saved['revision'],
                  fingerprint=saved['fingerprint'], kind='copy_text')
        self.call('channels.publication_register', draft_id=draft['draft_id'], url='https://www.xiaohongshu.com/explore/x')
        self.call('channels.draft_save', draft_id=draft['draft_id'], revision=saved['revision'], fields={'body': '正文样本-不应出现在报告'})
        proposal = self.call('channels.adapt_start', draft_id=draft['draft_id'], revision=saved['revision'] + 1, fields=['title', 'topics'])
        self.call('channels.adapt_apply', proposal_id=proposal['proposal_id'], revision=saved['revision'] + 1, fields=['topics'])
        report = log.report({})
        row = report['platform_drafts'][0]
        self.assertEqual((row['platform'], row['saves'], row['image_saves'], row['publications'], row['after_publication']),
                         ('xiaohongshu', 3, 1, 1, 1))
        self.assertEqual(row['adapt'], '1/2')
        self.assertIsNotNone(row['to_delivery'])
        self.assertIn('## 多平台图文', report['markdown'])
        self.assertIn('小红书稿 1（', report['markdown'])
        self.assertNotIn('正文样本-不应出现在报告', report['markdown'])  # 不记正文


class TestRpcRoutes(unittest.TestCase):
    def test_adapt_methods_routed(self):
        from ice_agent.application import dispatch_handlers
        self.assertIsNotNone(dispatch_handlers(SimpleNamespace(), 'channels.adapt_start', {}))


if __name__ == '__main__':
    unittest.main()
