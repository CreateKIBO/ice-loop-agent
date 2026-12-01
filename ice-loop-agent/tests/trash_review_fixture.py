"""Stdio bridge for the offline trash-review UI test, with disposable documents."""
import json
import sys

from ice_agent.application.documents import DocumentsHandler
from tests.test_v3_platform_drafts import Fixture


def main():
    fixture = Fixture()
    fixture.setUp()
    try:
        fixture.service._account = lambda: fixture.account
        rpc = DocumentsHandler(fixture.service).handle
        def add(title):
            item = fixture.docs.create({'kind': 'blank', 'title': title})
            fixture.docs.trash({'document_id': item['document_id']})
        add('普通草稿')
        doc, revision = fixture.tutorial()
        draft = fixture.channels.draft_create({'document_id': doc, 'base_revision': revision,
                                               'channel_id': fixture.alias()['channel_id']})
        fixture.channels.delivery_record({**draft, 'kind': 'copy_text'})
        fixture.channels.publication_register({'draft_id': draft['draft_id']})
        fixture.docs.trash({'document_id': doc})
        print(json.dumps({'account': fixture.account['id']}))
        for line in sys.stdin:
            method, params = json.loads(line)
            try:
                value = add('另一窗口移入') if method == 'test.add' else rpc(method, params)
                print(json.dumps({'value': value}))
            except ValueError as error:
                print(json.dumps({'error': str(error)}))
    finally:
        fixture.tearDown()


if __name__ == '__main__':
    main()
