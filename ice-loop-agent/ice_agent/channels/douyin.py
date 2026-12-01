"""抖音图集（图文作品）：以图片叙事为主，作品描述只取摘要或开头段落，逐图写简短说明。

- 逐图说明默认取图注；没有图注时取紧跟图片的那段文字的第一句。说明写进「图片说明.txt」和预览，
  作者决定是否贴进描述——抖音图文本身没有逐图文字字段（未实测，以后台为准）。
- 平台规范不鼓励纯文字截图，图集以原图与现场说明为主；没有图片时阻断导出。
- 数值规则来自公开资料、未登录实测：只提示，不阻断。
"""
from __future__ import annotations

import re

from . import common
from .common import STORE_CAPTION_MAX, STORE_TITLE_MAX, Spec, captions_text, compose_text

RULES = {
    'title_max': {'value': 20, 'kind': 'hint', 'source': '抖音创作者中心图文发布页（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'body_max': {'value': 1000, 'kind': 'hint', 'source': '抖音创作者中心作品描述（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'images_max': {'value': 35, 'kind': 'hint', 'source': '抖音创作者中心图文上传（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'images_min': {'value': 1, 'kind': 'required', 'source': '图集需要至少一张图片；平台规范不鼓励纯文字截图', 'checked': '2026-11-28'},
    'topics_max': {'value': 5, 'kind': 'hint', 'source': '产品建议：抖音话题宜少而准', 'checked': '2026-11-28'},
    'caption_max': {'value': 30, 'kind': 'hint', 'source': '产品建议：逐图说明一句话', 'checked': '2026-11-28'},
}
DESCRIPTION_TARGET = 300
DESCRIPTION_PARAGRAPHS = 2
_SENTENCE = re.compile(r'^(.+?[。！？!?；;])')


def _first_sentence(text: str) -> str:
    line = text.strip().splitlines()[0] if text.strip() else ''
    match = _SENTENCE.match(line)
    return (match.group(1) if match else line)[:STORE_CAPTION_MAX]


def derive(content: dict, title: str) -> dict:
    parts = common.read_blocks(content)

    def caption(index: int, part: dict) -> str:
        if part['caption']:
            return part['caption']
        following = next((p for p in parts[index + 1:] if p['type'] != 'missing'), None)
        if following and following['type'] == 'text' and following['kind'] in ('paragraph', 'list', 'callout'):
            return _first_sentence(following['text'])
        return ''

    summary = ((content.get('info') or {}).get('summary') or '').strip()
    used: list[str] = []
    if summary:
        description = summary
    else:
        # 开头最多 2 段叙述，累计约 300 字为止（不切断段落）；其余步骤交给逐图说明。
        for part in parts:
            if part['type'] == 'text' and part['kind'] == 'paragraph':
                if used and (len(used) >= DESCRIPTION_PARAGRAPHS
                             or len('\n\n'.join(used + [part['text']])) > DESCRIPTION_TARGET):
                    break
                used.append(part['text'])
        description = '\n\n'.join(used)
    total = sum(1 for p in parts if p['type'] == 'text' and p['text'])
    notices = []
    if total:
        notices.append({'block_id': '', 'kind': 'summary',
                        'message': ('作品描述取自文章摘要' if summary else f'作品描述只取了开头 {len(used)} 段')
                        + f'；母稿共 {total} 段文字，其余步骤可写进逐图说明或删去'})
    labels = {'code': '代码块', 'raw': '表格/原件', 'quote': '引用'}
    for part in parts:  # 每个没进入描述的特殊块单独说明，并附原文，便于“制图”加入图集
        if part['type'] == 'text' and part['kind'] in labels and part['text'] and part['text'] not in used:
            notices.append({'block_id': part['block_id'], 'kind': part['kind'],
                            'message': f"{labels[part['kind']]}没有进入作品描述；需要展示时可以制成图卡加入图集",
                            'excerpt': part['text'][:2000], 'in_body': False})
    notices.extend(common.missing_notices(parts))
    return {'title': title.strip()[:STORE_TITLE_MAX], 'body': description, 'topics': [],
            'images': common.ordered_images(content, parts, caption), 'notices': notices}


def export_texts(draft: dict) -> dict[str, str]:
    text = compose_text(draft['body'], draft['topics'])
    captions = captions_text(draft['images'])
    return {'标题.txt': draft['title'] + '\n', '作品描述.txt': draft['body'].rstrip() + '\n',
            '话题.txt': ' '.join('#' + t for t in draft['topics']) + '\n',
            '图片说明.txt': (captions or '（没有逐图说明）') + '\n',
            '发布文案.txt': '【作品标题】\n' + draft['title'] + '\n\n【作品描述（含话题，可整段粘贴）】\n' + text + '\n'
                            + ('\n【逐图说明（按需贴入描述）】\n' + captions + '\n' if captions else '')}


SPEC = Spec(key='douyin', label='抖音', package_version='douyin-pack-1', rules_version='douyin-rules-2026-11-28',
            rules=RULES, creator_url='https://creator.douyin.com/creator-micro/content/upload',
            aspects=('original', '9:16', '3:4', '1:1'), preview_ratio='9 / 16', body_label='作品描述',
            derive=derive, export_texts=export_texts,
            caption_hint='逐图说明写进「图片说明.txt」与预览；抖音图文没有逐图文字栏，可按需贴进描述')
