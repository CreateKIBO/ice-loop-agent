"""小红书图文笔记：完整正文进入笔记，图片按母稿顺序，第一张为封面。

数值规则来自公开资料、未登录实测：只提示，不阻断；唯一阻断是没有图片或图片文件失效。
"""
from __future__ import annotations

from . import common
from .common import STORE_BODY_MAX, STORE_TITLE_MAX, Spec, compose_text

RULES = {
    'title_max': {'value': 20, 'kind': 'hint', 'source': '小红书创作服务平台发布页（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'body_max': {'value': 1000, 'kind': 'hint', 'source': '小红书创作服务平台发布页（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'images_max': {'value': 18, 'kind': 'hint', 'source': '小红书创作服务平台图文上传（公开资料，未登录实测）', 'checked': '2026-11-28'},
    'images_min': {'value': 1, 'kind': 'required', 'source': '图文笔记需要至少一张图片', 'checked': '2026-11-28'},
    'topics_max': {'value': 10, 'kind': 'hint', 'source': '产品建议：话题过多影响阅读', 'checked': '2026-11-28'},
}
_CONVERTED = {'quote': '引用已转为带引号的普通文字',
              'code': '代码块已保留为纯文字；笔记不支持代码排版，可改为截图或删去',
              'raw': '表格/未支持模块或只读原件已转为文字；需要原样展示时请制图后加入图片'}


def derive(content: dict, title: str) -> dict:
    """首版笔记：完整正文（标题、列表、引用、代码都转成纯文字），只用原文与资源顺序，作者可随后删改。"""
    parts = common.read_blocks(content)
    paragraphs, notices = [], []
    end = 0
    for part in parts:
        if part['type'] != 'text':
            continue
        if part['text']:
            end += len(part['text']) + (2 if paragraphs else 0)
            paragraphs.append(part['text'])
        if part['kind'] in _CONVERTED:
            # excerpt：转成文字后放进正文的原样内容，作者可以“略去”（从正文删掉）或“制图”（做成图卡）。
            message = _CONVERTED[part['kind']]
            in_body = bool(part['text']) and end <= STORE_BODY_MAX
            if part['text'] and not in_body:
                message = '此段超出正文的本地保留范围，母稿中可查看完整内容。'
            notices.append({'block_id': part['block_id'], 'kind': part['kind'], 'message': message,
                            'excerpt': part['text'][:2000], 'in_body': in_body})
    notices.extend(common.missing_notices(parts))
    body = common.bound_source_body('\n\n'.join(paragraphs), notices, '正文')
    return {'title': title.strip()[:STORE_TITLE_MAX], 'body': body,
            'topics': [], 'images': common.ordered_images(content, parts, notices=notices), 'notices': notices}


def export_texts(draft: dict) -> dict[str, str]:
    text = compose_text(draft['body'], draft['topics'])
    return {'标题.txt': draft['title'] + '\n', '正文.txt': draft['body'].rstrip() + '\n',
            '话题.txt': ' '.join('#' + t for t in draft['topics']) + '\n',
            '发布文案.txt': '【标题】\n' + draft['title'] + '\n\n【正文（含话题，可整段粘贴）】\n' + text + '\n'}


SPEC = Spec(key='xiaohongshu', label='小红书', package_version='xhs-pack-1', rules_version='xhs-rules-2026-11-28',
            rules=RULES, creator_url='https://creator.xiaohongshu.com/publish/publish',
            aspects=('original', '3:4', '1:1', '4:3'), preview_ratio='3 / 4', body_label='正文',
            derive=derive, export_texts=export_texts)
