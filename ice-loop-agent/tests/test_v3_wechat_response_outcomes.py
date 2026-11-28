"""v3.28: malformed acknowledgements must never allow blind duplicate draft writes."""
import io
import json
import unittest
from unittest import mock

from ice_agent.wechat import client as wx
from ice_agent.documents.schema import DocumentError
from tests.test_v3_wechat_drafts import Base


class ResponseParsing(unittest.TestCase):
    def setUp(self):
        wx._TOKENS.clear()

    def client(self, response):
        def transport(method, url, **kwargs):
            return {'access_token': 'TEST', 'expires_in': 7200} if 'stable_token' in url else response
        return wx.WeChatClient('wx'+'a'*16, 'test', transport)

    def test_broken_json_and_non_object_json_are_unknown(self):
        for raw in (b'{', b'\xff', b'null', b'[]', b'"ok"', b'42'):
            with self.subTest(raw=raw), mock.patch('urllib.request.urlopen', return_value=io.BytesIO(raw)):
                with self.assertRaises(wx.WeChatError) as caught:
                    wx.urllib_transport('POST', wx.BASE+'/cgi-bin/draft/add', body=b'{}')
                self.assertEqual(caught.exception.outcome, 'unknown')

    def test_custom_transport_invalid_shapes_fail_closed(self):
        for value in (None, [], 7, 'ok', {'errcode': 'bad'}, {'errcode': '--1'}, {'errcode': '²'}, {'errcode': True}, {'errcode': 0.5}):
            with self.subTest(value=value), self.assertRaises(wx.WeChatError) as caught:
                self.client(value).draft_add({})
            self.assertEqual(caught.exception.outcome, 'unknown')

    def test_add_requires_a_nonempty_string_media_id(self):
        for value in (None, '', '   ', [], ['ID'], 12, {'id': 'x'}):
            with self.subTest(value=value), self.assertRaises(wx.WeChatError) as caught:
                self.client({'media_id': value}).draft_add({})
            self.assertEqual(caught.exception.outcome, 'unknown')

    def test_update_requires_an_explicit_success_acknowledgement(self):
        with self.assertRaises(wx.WeChatError) as caught:
            self.client({}).draft_update('ID', {})
        self.assertEqual(caught.exception.outcome, 'unknown')
        for value in ({'errcode': 0}, {'errcode': '0'}):
            self.client(value).draft_update('ID', {})

    def test_malformed_remote_draft_is_not_treated_as_deleted(self):
        for value in ({}, {'news_item': None}, {'news_item': []}, {'news_item': 'bad'}, {'news_item': [None]}):
            with self.subTest(value=value), self.assertRaises(wx.WeChatError):
                self.client(value).draft_get('ID')
        self.assertIsNone(self.client({'errcode': 40007}).draft_get('missing'))

    def test_token_decode_failure_is_failed_without_write_uncertainty(self):
        with mock.patch('urllib.request.urlopen', return_value=io.BytesIO(b'{')):
            with self.assertRaises(wx.WeChatError) as caught:
                wx.WeChatClient('wx'+'b'*16, 'test').token()
        self.assertEqual(caught.exception.outcome, 'failed')


class WriteReconciliation(Base):
    def test_failed_readback_requires_confirmation_before_overwriting(self):
        self.configure(); document_id=self.article()
        self.fake.fail['/cgi-bin/draft/get']='network'
        created=self.sync(document_id)
        self.assertTrue(created['warnings'])
        before=len(self.fake.updates)
        result=self.sync(document_id)
        self.assertTrue(result.get('conflict'))
        self.assertTrue(result.get('unverified'))
        self.assertEqual(len(self.fake.updates),before)
        self.assertEqual(self.sync(document_id,mode='overwrite')['action'],'updated')

    def test_group_failed_readback_requires_confirmation(self):
        self.configure(); ids=[self.article('甲'),self.article('乙')]
        for document_id in ids:
            revision=self.call('documents.get',document_id=document_id)['revision']
            self.call('documents.commit_version',document_id=document_id,base_revision=revision)
        self.fake.fail['/cgi-bin/draft/get']='network'
        self.call('wechat.group_sync',document_ids=ids)
        before=len(self.fake.updates)
        result=self.call('wechat.group_sync',document_ids=ids)
        self.assertTrue(result.get('conflict'))
        self.assertTrue(result.get('unverified'))
        self.assertEqual(len(self.fake.updates),before)
        self.assertEqual(self.call('wechat.group_sync',document_ids=ids,mode='overwrite')['action'],'updated')

    def test_missing_update_ack_blocks_the_next_write(self):
        self.configure(); document_id=self.article()
        self.sync(document_id)
        self.edit(document_id, '修改后的正文')
        self.fake.fail['/cgi-bin/draft/update']={}
        with self.assertRaisesRegex(DocumentError, '结果未知'):
            self.sync(document_id)
        writes_before=self.fake.calls.count('/cgi-bin/draft/update')
        result=self.sync(document_id)
        self.assertTrue(result['needs_check'])
        self.assertEqual(self.fake.calls.count('/cgi-bin/draft/update'), writes_before)

    def test_bad_remote_read_does_not_recreate_a_draft(self):
        self.configure(); document_id=self.article(); self.sync(document_id)
        self.fake.fail['/cgi-bin/draft/get']={}
        before=self.fake.calls.count('/cgi-bin/draft/add')
        with self.assertRaises((DocumentError, wx.WeChatError)):
            self.sync(document_id)
        self.assertEqual(self.fake.calls.count('/cgi-bin/draft/add'),before)


if __name__=='__main__':
    unittest.main()
