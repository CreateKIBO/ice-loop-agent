"""长稿拆篇。预览与事务内确认使用同一组分页与有效规则。"""
from __future__ import annotations

import json
import re
from collections.abc import Iterator
from itertools import islice

from ..documents.schema import DocumentError
from . import common

MAX_PARTS = 9
_NONSPACE = re.compile(r'\S')
_SENTENCE_END = re.compile(r'[。！？!?；;\n]')


def _pages(body: str, limit: int) -> Iterator[tuple[str, str]]:
    """Return (separator_before, body) slices; concatenating the pairs recovers the source."""
    if not body.strip():
        return
    pos = 0
    separator = ''
    first = _NONSPACE.search(body).start()
    while pos < len(body):
        end = min(first + limit, len(body))
        if end == len(body) or not _NONSPACE.search(body, end):
            yield separator, body[pos:]
            return
        # Prefer whole paragraphs, then a sentence ending in the second half of the budget.
        boundary = body.rfind('\n\n', first + 1, end + 2)
        if boundary < 0:
            boundary = end
            for match in _SENTENCE_END.finditer(body, first + limit // 2, end):
                boundary = match.end()
        page = body[pos:boundary].rstrip()
        yield separator, page
        following = _NONSPACE.search(body, boundary).start()
        separator = body[pos + len(page):following]
        pos = first = following


class SplitMixin:
    def _split_plan(self, draft: dict) -> tuple[dict, list[tuple[str, str]]]:
        self._channel(draft['channel_id'])
        if draft['state'] != 'active':
            raise DocumentError('平台稿已归档，请先恢复')
        rules = self.rules_for(draft['platform'], draft['channel_id'])
        body_rule, title_rule = rules['body_max'], rules['title_max']
        # Use the same composition as copy/export, including separators only when tags exist.
        overhead = len(common.compose_text('字', draft['topics'])) - 1
        target = body_rule['value']
        limit = max(0, target - overhead)
        parts = list(islice(_pages(draft['body'], limit), MAX_PARTS + 1)) if limit else []
        title_limit = common.STORE_TITLE_MAX
        if title_rule.get('hard'):
            title_limit = min(title_limit, title_rule['value'])
        count = len(parts)
        reason = ''
        if not limit and len(common.compose_text(draft['body'], draft['topics'])) > target:
            reason = '话题和分隔符已用完每篇的字数预算，请先删减话题。'
        elif count > MAX_PARTS:
            reason = f'按当前方案需要超过 {MAX_PARTS} 篇，请先缩短正文或删减话题。'
        elif count > 1:
            suffix_length = len(f'（1/{count}）')
            if title_limit < suffix_length:
                reason = '标题硬上限不足以容纳拆篇序号，请先核对标题规则。'
            elif self._active_draft_count(draft['document_id']) + count - 1 > common.MAX_ACTIVE_DRAFTS:
                reason = f'本文的平台稿名额不足，还需新建 {count - 1} 份，请先归档不用的平台稿。'

        base = re.sub(r'（\d+/\d+）$', '', draft['title']).strip()
        rows = []
        if not reason:
            for index, (_, page) in enumerate(parts, start=1):
                suffix = f'（{index}/{count}）'
                title = base[:title_limit - len(suffix)] + suffix if count > 1 else draft['title']
                rows.append({'index': index, 'title': title, 'chars': len(page.strip()),
                             'total_chars': len(common.compose_text(page, draft['topics'])),
                             'paragraphs': page.count('\n\n') + 1, 'start': page[:60], 'end': page[-40:],
                             'excerpt': page if len(page) <= 100 else page[:60] + '…' + page[-40:]})
        plan_id = common.fingerprint({'draft': draft['draft_id'], 'revision': draft['revision'],
                                      'body_rule': body_rule, 'title_rule': title_rule,
                                      'pages': parts, 'preview': rows, 'blocked_reason': reason})
        return ({'draft_id': draft['draft_id'], 'revision': draft['revision'], 'limit': limit, 'target': target,
                 'target_kind': 'hard' if body_rule.get('hard') else 'suggested', 'overhead': overhead,
                 'plan_id': plan_id, 'blocked_reason': reason, 'parts': rows}, parts)

    def split_plan(self, params: dict) -> dict:
        plan, _ = self._split_plan(self._row(params.get('draft_id')))
        return plan

    def _split_receipt(self, draft: dict, params: dict) -> list[str] | None:
        plan_id, revision = params.get('plan_id'), params.get('revision')
        if not isinstance(plan_id, str) or type(revision) is not int:
            return None
        row = self.conn.execute(
            'SELECT base_revision, created_json FROM platform_split_receipts'
            ' WHERE account_id=? AND draft_id=? AND plan_id=?',
            (self.account_id, draft['draft_id'], plan_id),
        ).fetchone()
        return json.loads(row['created_json']) if row and row['base_revision'] == revision else None

    def split_result(self, params: dict) -> dict | None:
        draft = self._row(params.get('draft_id'))
        created = self._split_receipt(draft, params)
        if created is None:
            return None
        return {'draft': self._view(self._row(draft['draft_id'])), 'created': created, 'replayed': True}

    def draft_split(self, params: dict) -> dict:
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            receipt = self._split_receipt(draft, params)
            if receipt is not None:
                return {'draft': self._view(draft), 'created': receipt, 'replayed': True}
            self._check_revision(draft, params.get('revision'))
            plan, parts = self._split_plan(draft)
            if plan['blocked_reason']:
                raise DocumentError(plan['blocked_reason'])
            if params.get('plan_id') != plan['plan_id']:
                raise DocumentError('分页方案已过期，请重新查看后再确认')
            if len(parts) < 2:
                raise DocumentError('正文没有超过上限，不需要拆篇')
            rows = plan['parts']
            self._write(draft['draft_id'], {'title': rows[0]['title'], 'body': parts[0][1],
                                            'edited': {**draft['edited'], 'title': True, 'body': True}})
            created = []
            for row, (separator, body) in zip(rows[1:], parts[1:]):
                notices = [{'block_id': '', 'kind': 'split', 'separator_before': separator,
                            'message': f'由「{draft["title"] or "无标题"}」按段落拆出的第 {row["index"]}/{len(parts)} 篇；图片从原稿复制，请为这一篇挑选图片'}]
                created.append(self._insert(draft['document_id'], draft['platform'], draft['channel_id'], draft['source_version_id'],
                                            draft['source_content_hash'],
                                            {'title': row['title'], 'body': body, 'topics': draft['topics'], 'images': draft['images'],
                                             'notices': notices}, {'title': True, 'body': True, 'images': True}))
            self.conn.execute(
                'INSERT INTO platform_split_receipts (account_id, document_id, draft_id, plan_id, base_revision, created_json)'
                ' VALUES (?, ?, ?, ?, ?, ?)',
                (self.account_id, draft['document_id'], draft['draft_id'], plan['plan_id'], draft['revision'], json.dumps(created)),
            )
        return {'draft': self._view(self._row(draft['draft_id'])), 'created': created, 'replayed': False}
