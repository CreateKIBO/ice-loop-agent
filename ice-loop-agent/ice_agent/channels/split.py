"""超长拆篇：先给按段落切分的分页方案，作者确认后第 1 篇留在本稿、其余各成一份新平台稿。"""
from __future__ import annotations

import re

from ..documents.schema import DocumentError
from . import common

class SplitMixin:

    # ------------------------------------------------ 超长拆篇：先给分页方案，作者确认后再拆
    def _split_parts(self, draft: dict) -> tuple[list[str], int]:
        rules = self.rules_for(draft['platform'], draft['channel_id'])
        tags = len(common.compose_text('', draft['topics'])) + 2
        limit = max(20, rules['body_max']['value'] - tags)  # 严格按（实测）上限切分
        units: list[str] = []
        for paragraph in [p for p in draft['body'].split('\n\n') if p.strip()]:
            while len(paragraph) > limit:  # 单段超长：在句末处切开，找不到句末就按字数切
                cut = max((paragraph.rfind(mark, 0, limit) for mark in '。！？!?；;\n'), default=-1)
                cut = cut + 1 if cut > limit // 2 else limit
                units.append(paragraph[:cut].strip())
                paragraph = paragraph[cut:].strip()
            if paragraph:
                units.append(paragraph)
        parts: list[str] = []
        for unit in units:
            if parts and len(parts[-1]) + 2 + len(unit) <= limit:
                parts[-1] += '\n\n' + unit
            else:
                parts.append(unit)
        return parts, limit

    def split_plan(self, params: dict) -> dict:
        draft = self._row(params.get('draft_id'))
        parts, limit = self._split_parts(draft)
        plan_id = common.fingerprint({'draft': draft['draft_id'], 'revision': draft['revision'], 'parts': parts})
        return {'draft_id': draft['draft_id'], 'revision': draft['revision'], 'limit': limit, 'plan_id': plan_id,
                'parts': [{'index': n, 'chars': len(p), 'paragraphs': p.count('\n\n') + 1, 'start': p[:60], 'end': p[-40:]}
                          for n, p in enumerate(parts, start=1)]}

    def draft_split(self, params: dict) -> dict:
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            plan = self.split_plan({'draft_id': draft['draft_id']})
            if params.get('plan_id') != plan['plan_id']:
                raise DocumentError('分页方案已过期，请重新查看后再确认')
            parts, _ = self._split_parts(draft)
            if len(parts) < 2:
                raise DocumentError('正文没有超过上限，不需要拆篇')
            if len(parts) > 9:
                raise DocumentError('需要拆成 9 篇以上，请先删减正文')
            base = re.sub(r'（\d+/\d+）$', '', draft['title']).strip()
            title = lambda n: f'{base}（{n}/{len(parts)}）'[:common.STORE_TITLE_MAX]
            self._write(draft['draft_id'], {'title': title(1), 'body': parts[0],
                                            'edited': {**draft['edited'], 'title': True, 'body': True}})
            created = []
            for n, part in enumerate(parts[1:], start=2):
                notices = [{'block_id': '', 'kind': 'split',
                            'message': f'由「{base or "无标题"}」按段落拆出的第 {n}/{len(parts)} 篇；图片从原稿复制，请为这一篇挑选图片'}]
                created.append(self._insert(draft['document_id'], draft['platform'], draft['channel_id'], draft['source_version_id'],
                                            draft['source_content_hash'],
                                            {'title': title(n), 'body': part, 'topics': draft['topics'], 'images': draft['images'],
                                             'notices': notices}, {'title': True, 'body': True, 'images': True}))
        return {'draft': self._view(self._row(draft['draft_id'])), 'created': created}
