"""Stdio fixture for the browser source review test. All data is synthetic."""
import json
import sys

from ice_agent.application.channels import ChannelsHandler
from tests.test_v3_platform_drafts import Fixture, para


def main():
    fixture = Fixture()
    fixture.setUp()
    try:
        doc, revision = fixture.tutorial()
        ref = {'document_id': doc}
        source = fixture.docs.get(ref)['content']
        paragraph = para('观察记录。' * 65 + '旧结论')
        source['doc']['content'].extend([paragraph, para('旧版附注')])
        saved = fixture.docs.save_working({**ref, 'base_revision': revision, 'content': source})
        draft = fixture.channels.draft_create({**ref, 'base_revision': saved['revision'],
                                               'channel_id': fixture.alias()['channel_id']})
        draft['images'][0]['aspect'] = '3:4'
        fixture.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                     'fields': {'images': draft['images']}})
        next(b for b in source['doc']['content'] if b['type'] == 'articleImage')['attrs']['caption'] = '新封面图注'
        paragraph['content'][0]['text'] = paragraph['content'][0]['text'].replace('旧结论', '新结论')
        source['doc']['content'][-1] = para('新版附注')
        fixture.service._account = lambda: fixture.account
        handler = ChannelsHandler(fixture.service)

        def freeze(title):
            current = fixture.docs.get(ref)
            saved = fixture.docs.save_working({**ref, 'base_revision': current['revision'], 'content': source, 'title': title})
            fixture.docs.commit_version({**ref, 'base_revision': saved['revision']})
            return saved['revision']

        print(json.dumps({'revision': freeze('母稿甲'), 'account': fixture.account['id'], 'draft_id': draft['draft_id']}))
        for line in sys.stdin:
            method, params = json.loads(line)
            try:
                if method == 'test.long_body':
                    source['doc']['content'].insert(0, para('长' * 20010))
                    value = freeze('母稿丙')
                else:
                    value = freeze('母稿乙') if method == 'test.freeze' else handler.handle(method, params)
                print(json.dumps({'value': value}))
            except ValueError as exc:
                print(json.dumps({'error': str(exc)}))
    finally:
        fixture.tearDown()


if __name__ == '__main__':
    main()
