"""母稿冻结版本与平台稿的对照、逐项采纳和忽略。"""
from collections import defaultdict, deque

from ..documents.schema import DocumentError
from . import common, platforms

FIELDS = ('title', 'body', 'images')
IMAGE_NOTICES = {'image_unavailable', 'images_truncated'}


def _same_source(a: dict, b: dict) -> bool:
    # Document versions hash the structured body; the title is stored separately.
    return a['title'] == b['title'] and a['content_hash'] == b['content_hash']


class SourceUpdatesMixin:
    def _source_status(self, draft: dict) -> dict:
        document = self.documents.docs.get(draft['document_id'])
        source = self.documents.docs.version(draft['document_id'], draft['source_version_id'], content=False)
        head = document.get('head_version') or {}
        outdated = bool(head) and not _same_source(source, head)
        return {'version_id': source['version_id'], 'created_at': source['created_at'], 'title': source['title'],
                'latest_version_id': head.get('version_id'), 'latest_created_at': head.get('created_at'),
                'outdated': outdated and head.get('version_id') != draft.get('ignored_version_id'),
                'ignored': outdated and head.get('version_id') == draft.get('ignored_version_id'),
                'unversioned_changes': bool(document['unversioned_changes']), 'document_revision': document['revision'],
                'document_title': document['title'], 'document_lifecycle': document['lifecycle']}

    def _comparison(self, draft: dict, version: dict) -> dict:
        spec = platforms.get(draft['platform'])
        base = self.documents.docs.version(draft['document_id'], draft['source_version_id'])
        before = spec.derive(base['content'], base['title'])
        derived = spec.derive(version['content'], version['title'])
        usable = self._usable(derived)
        changed = {key: before[key] != derived[key] for key in FIELDS}
        before_body_limits = [n for n in before['notices'] if n['kind'] == 'body_truncated']
        after_body_limits = [n for n in derived['notices'] if n['kind'] == 'body_truncated']
        if before_body_limits != after_body_limits:
            changed['body'] = True
        # A change past the local capacity can alter the omission report while
        # leaving every retained image identical.
        before_notices = [n for n in before['notices'] if n['kind'] in IMAGE_NOTICES]
        after_notices = [n for n in derived['notices'] if n['kind'] in IMAGE_NOTICES]
        if before_notices != after_notices:
            changed['images'] = True
        # The same resource may appear more than once, with distinct author-selected crops.
        aspects = defaultdict(deque)
        for image in draft['images']:
            aspects[image['resource_id']].append(image['aspect'])
        images = []
        for image in usable:
            kept = aspects[image['resource_id']]
            images.append({**image, 'aspect': kept.popleft() if kept else image['aspect']})
        candidate = {'title': derived['title'], 'body': derived['body'], 'images': images}
        comparison_id = common.fingerprint({
            'draft_id': draft['draft_id'], 'revision': draft['revision'], 'version_id': version['version_id'],
            'ignored_version_id': draft['ignored_version_id'], 'candidate': candidate, 'notices': derived['notices'],
        })
        return {'draft_id': draft['draft_id'], 'revision': draft['revision'], 'version_id': version['version_id'],
                'version_created_at': version['created_at'], 'same_source': _same_source(base, version),
                'current': {key: draft[key] for key in FIELDS}, 'candidate': candidate, 'edited': draft['edited'],
                'changed': changed, 'notices': derived['notices'], 'comparison_id': comparison_id}

    def source_compare(self, params: dict) -> dict:
        draft = self._row(params.get('draft_id'))
        version = self.documents._frozen_version({'document_id': draft['document_id'],
                                                  'base_revision': params.get('base_revision')})
        return self._comparison(draft, version)

    def source_adopt(self, params: dict) -> dict:
        fields = params.get('fields')
        if not isinstance(fields, list) or not fields or any(key not in FIELDS for key in fields):
            raise DocumentError('请选择要采纳的内容：标题、正文或图片')
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            if draft['state'] != 'active':
                raise DocumentError('平台稿已归档，请先恢复')
            version = self.documents.docs.version(draft['document_id'], str(params.get('version_id', '')))
            comparison = self._comparison(draft, version)
            # Legacy callers explicitly select a frozen version. The desktop review also binds its preview.
            if 'comparison_id' in params:
                head_id = self.documents.docs._row(draft['document_id'])['head_version_id']
                if head_id != version['version_id'] or params['comparison_id'] != comparison['comparison_id']:
                    raise DocumentError('母稿版本或对照内容已变化，请重新对照后再采纳')
            values = {key: comparison['candidate'][key] for key in fields}
            values.update(source_version_id=version['version_id'], source_content_hash=version['content_hash'],
                          ignored_version_id=None, edited={k: v for k, v in draft['edited'].items() if k not in fields})
            if 'body' in fields or 'images' in fields:
                text_notices = comparison['notices'] if 'body' in fields else draft['notices']
                image_notices = comparison['notices'] if 'images' in fields else draft['notices']
                values['notices'] = ([n for n in text_notices if n['kind'] not in IMAGE_NOTICES]
                                     + [n for n in image_notices if n['kind'] in IMAGE_NOTICES])
            self._write(draft['draft_id'], values)
            updated = self._row(draft['draft_id'])
        return self._view(updated)

    def source_ignore(self, params: dict) -> dict:
        """继续使用旧版本：不再提示这一次母稿更新（之后再有新版本仍会提示）。"""
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            version = self.documents.docs.version(draft['document_id'], str(params.get('version_id', '')), content=False)
            self.conn.execute('UPDATE platform_drafts SET ignored_version_id=? WHERE draft_id=? AND account_id=?',
                              (version['version_id'], draft['draft_id'], self.account_id))
        return self._view(self._row(draft['draft_id']))
