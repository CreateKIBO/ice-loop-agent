"""Frozen source review, real channel RPC and temporary versioned documents."""
import json

from ice_agent.application.channels import ChannelsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture, image, para


class TestSourceUpdates(Fixture):
    def setUp(self):
        super().setUp()
        self.doc, self.rev = self.tutorial()
        self.service._account = lambda: self.account

    def rpc(self, method, **params):
        return ChannelsHandler(self.service).handle('channels.' + method, params)

    def source(self):
        return self.docs.get({'document_id': self.doc})['content']

    def freeze(self, content, title=None):
        result = self.docs.save_working({'document_id': self.doc, 'base_revision': self.rev,
                                         'content': content, 'title': title})
        self.rev = result['revision']
        return self.docs.commit_version({'document_id': self.doc, 'base_revision': self.rev})['version_id']

    def create(self, platform='xiaohongshu'):
        return self.rpc('draft_create', document_id=self.doc, base_revision=self.rev, platform=platform,
                        channel_id=self.alias(platform=platform)['channel_id'])

    def compare(self, draft):
        return self.rpc('source_compare', draft_id=draft['draft_id'], base_revision=self.rev)

    def adopt(self, plan, *fields, **overrides):
        request = {k: plan[k] for k in ('draft_id', 'revision', 'version_id', 'comparison_id')}
        return self.rpc('source_adopt', **{**request, **overrides}, fields=list(fields))

    def test_title_only_version_visible_ignorable_and_reversible(self):
        draft = self.create()
        title = draft['title']
        self.freeze(self.source(), '仅更名')
        current = self.rpc('draft_get', draft_id=draft['draft_id'])
        self.assertTrue(current['source']['outdated'])
        plan = self.compare(draft)
        self.assertFalse(plan['same_source'])
        self.assertEqual(plan['changed'], {'title': True, 'images': False, 'body': False})
        ignored = self.rpc('source_ignore', draft_id=draft['draft_id'], revision=draft['revision'],
                           version_id=plan['version_id'])
        self.assertTrue(ignored['source']['ignored'])
        with self.assertRaisesRegex(DocumentError, '重新对照'):
            self.adopt(plan, 'title')
        self.freeze(self.source(), title)
        self.assertTrue(self.compare(draft)['same_source'])
        self.assertFalse(self.rpc('draft_get', draft_id=draft['draft_id'])['source']['outdated'])

    def test_caption_only_change_with_repeats_and_crops_in_both_platforms(self):
        content = self.source()
        images = [b for b in content['doc']['content'] if b['type'] == 'articleImage']
        repeated = images[0]['attrs']['resourceId']
        content['doc']['content'].append(image(repeated, '末图'))
        self.freeze(content)
        drafts = []
        for platform in ('xiaohongshu', 'douyin'):
            draft = self.create(platform)
            crops = draft['images']
            crops[0]['aspect'], crops[-1]['aspect'] = '1:1', '3:4'
            drafts.append(self.rpc('draft_save', draft_id=draft['draft_id'], revision=draft['revision'],
                                   fields={'images': crops, 'title': '平台专用标题', 'topics': ['原话题']}))

        content['doc']['content'][-1]['attrs']['caption'] = '修正后的末图说明'
        self.freeze(content)
        for draft in drafts:
            with self.subTest(platform=draft['platform']):
                ref = {k: draft[k] for k in ('draft_id', 'revision', 'fingerprint')}
                delivered = self.rpc('delivery_record', **ref, kind='copy_text')
                plan = self.compare(draft)
                self.assertEqual(plan['changed'], {'images': True, 'title': False, 'body': False})
                self.assertTrue(plan['edited']['images'])
                candidate = plan['candidate']['images']
                self.assertEqual([(i['aspect'], i['caption']) for i in candidate if i['resource_id'] == repeated],
                                 [('1:1', '换盆前'), ('3:4', '修正后的末图说明')])
                saved = self.adopt(plan, 'images')
                self.assertEqual(saved['images'], candidate)
                for key in ('title', 'body', 'topics'):
                    self.assertEqual(saved[key], draft[key])
                self.assertEqual(saved['source_version_id'], plan['version_id'])
                history = self.store.conn.execute('SELECT snapshot_json FROM platform_deliveries WHERE delivery_id=?',
                                                  (delivered['delivery_id'],)).fetchone()
                self.assertEqual(json.loads(history[0])['images'][-1]['caption'], '末图')
                with self.assertRaises(DocumentError):
                    self.adopt(plan, 'images')

    def test_douyin_implicit_caption_changes_when_following_sentence_changes(self):
        content = self.source()
        content['doc']['content'] = [image(self.images[0]['resource_id'], ''), para('修正前。后续。')]
        self.freeze(content)
        draft = self.create('douyin')
        content['doc']['content'][1] = para('修正后。后续。')
        self.freeze(content)
        plan = self.compare(draft)
        self.assertTrue(plan['changed']['images'])
        self.assertEqual(plan['candidate']['images'][0]['caption'], '修正后。')
        saved = self.adopt(plan, 'images')
        self.assertEqual(saved['images'], plan['candidate']['images'])
        self.assertEqual(saved['body'], draft['body'])

    def test_new_frozen_head_or_platform_revision_requires_new_comparison(self):
        draft = self.create()
        self.freeze(self.source(), '甲版标题')
        plan = self.compare(draft)
        self.freeze(self.source(), '乙版标题')
        with self.assertRaisesRegex(DocumentError, '重新对照'):
            self.adopt(plan, 'title')
        plan = self.compare(draft)
        local = self.rpc('draft_save', draft_id=draft['draft_id'], revision=draft['revision'], fields={'title': '作者后改'})
        for revision in (draft['revision'], local['revision']):
            with self.assertRaises(DocumentError):
                self.adopt(plan, 'title', revision=revision)
        current = self.rpc('draft_get', draft_id=draft['draft_id'])
        self.assertEqual((current['title'], current['source_version_id']), ('作者后改', draft['source_version_id']))
        latest = self.compare(draft)
        self.assertEqual(self.adopt(latest, 'title')['title'], '乙版标题')

    def test_resource_disappears_after_preview(self):
        draft = self.create()
        content = self.source()
        pic = next(b for b in content['doc']['content'] if b['type'] == 'articleImage')
        pic['attrs']['caption'] = '新图注'
        self.freeze(content)
        plan = self.compare(draft)
        with self.store.transaction():  # Simulate a missing resource in the synthetic workspace.
            self.store.conn.execute('DELETE FROM publication_resources WHERE account_id=? AND resource_id=?',
                                    (self.account['id'], pic['attrs']['resourceId']))
        with self.assertRaisesRegex(DocumentError, '重新对照'):
            self.adopt(plan, 'images')
        refreshed = self.compare(draft)
        self.assertNotEqual(plan['comparison_id'], refreshed['comparison_id'])
        saved = self.adopt(refreshed, 'images')
        self.assertEqual(saved['images'], refreshed['candidate']['images'])
        self.assertIn('image_unavailable', [n['kind'] for n in saved['notices']])
        with self.assertRaises(DocumentError):
            self.rpc('source_paragraphs', draft_id=draft['draft_id'], source_version_id=draft['source_version_id'])
