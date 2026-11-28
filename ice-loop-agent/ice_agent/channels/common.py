"""平台稿通用纯函数：读取母稿结构化块、规范化可编辑字段、检查、快照与指纹、居中裁切。

各平台（小红书、抖音……）只决定怎样组合正文/描述、有哪些规则与导出文件；
母稿里不能原样进入平台稿的内容一律给出转换说明，不静默丢段。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable

from ..documents.schema import DocumentError, iter_blocks, plain_text_of
from ..domain.types import sha256_json

STORE_TITLE_MAX = 100
STORE_BODY_MAX = 20000
STORE_TOPICS_MAX = 30
STORE_TOPIC_MAX = 40
STORE_IMAGES_MAX = 35
STORE_CAPTION_MAX = 100
_TOPIC_STRIP = re.compile(r'[#＃\s\[\]【】]+')


@dataclass(frozen=True)
class Spec:
    """一个投稿平台的规格。rules 里 kind=hint 只提示（公开资料、未实测），required 阻断导出。"""
    key: str
    label: str
    package_version: str
    rules_version: str
    rules: dict
    creator_url: str
    aspects: tuple[str, ...]
    preview_ratio: str
    body_label: str
    derive: Callable[[dict, str], dict]
    export_texts: Callable[[dict], dict[str, str]]
    caption_hint: str = ''
    extra: dict = field(default_factory=dict)


# ------------------------------------------------------------------ 读取母稿
def _text(node: dict) -> str:
    return re.sub(r'[ \t]+\n', '\n', plain_text_of(node)).strip()


def _list_lines(node: dict, ordered: bool) -> list[str]:
    lines = []
    for index, item in enumerate(node.get('content') or [], start=1):
        text = re.sub(r'\s*\n\s*', ' ', _text(item))
        if text:
            lines.append((f'{index}. ' if ordered else '· ') + text)
    return lines


def read_blocks(content: dict) -> list[dict]:
    """把母稿顶层块读成有序片段：text（kind 标明来源类型）或 image；不认识的类型也留下说明。"""
    out: list[dict] = []
    for node in content['doc']['content']:
        kind = node.get('type')
        attrs = node.get('attrs') or {}
        block_id = attrs.get('id', '')
        if kind in ('paragraph', 'heading', 'callout'):
            text = _text(node)
            if text:
                out.append({'type': 'text', 'kind': kind, 'text': text, 'block_id': block_id})
        elif kind in ('bulletList', 'orderedList'):
            lines = _list_lines(node, kind == 'orderedList')
            if lines:
                out.append({'type': 'text', 'kind': 'list', 'text': '\n'.join(lines), 'block_id': block_id})
        elif kind == 'blockquote':
            text = _text(node)
            if text:
                out.append({'type': 'text', 'kind': 'quote', 'text': '「' + text + '」', 'block_id': block_id})
        elif kind == 'codeBlock':
            text = _text(node)
            if text:
                out.append({'type': 'text', 'kind': 'code', 'text': text, 'block_id': block_id})
        elif kind in ('rawHtml', 'rawBlock'):
            out.append({'type': 'text', 'kind': 'raw', 'text': _text(node), 'block_id': block_id})
        elif kind == 'articleImage':
            out.append({'type': 'image', 'resource_id': attrs['resourceId'], 'caption': attrs.get('caption', ''), 'block_id': block_id})
        elif kind == 'imageGroup':
            for item in attrs.get('images') or []:
                out.append({'type': 'image', 'resource_id': item['resourceId'], 'caption': item.get('caption', ''), 'block_id': block_id})
        elif kind == 'imageSlot':
            out.append({'type': 'missing', 'kind': 'image_slot', 'block_id': block_id,
                        'label': str(attrs.get('caption') or attrs.get('figureNo'))})
        elif kind == 'runOutput':
            out.append({'type': 'missing', 'kind': 'run_output', 'block_id': block_id, 'label': ''})
    # 列表、引用内部的图片（深层）按出现顺序补在后面，避免漏图。
    top = {id(n) for n in content['doc']['content']}
    for node in iter_blocks(content):
        if id(node) not in top and node.get('type') == 'articleImage':
            attrs = node.get('attrs') or {}
            out.append({'type': 'image', 'resource_id': attrs['resourceId'], 'caption': attrs.get('caption', ''),
                        'block_id': attrs.get('id', '')})
    return out


def ordered_images(content: dict, parts: list[dict], caption: Callable[[int, dict], str] | None = None) -> list[dict]:
    """图片按母稿顺序；母稿指定的封面放第一张（它若也在正文里，移到首位而不是重复）。"""
    images = []
    for index, part in enumerate(parts):
        if part['type'] == 'image':
            text = caption(index, part) if caption else part['caption']
            images.append({'resource_id': part['resource_id'], 'caption': text[:STORE_CAPTION_MAX], 'aspect': 'original'})
    cover = ((content.get('info') or {}).get('coverResourceId') or '')
    if cover:
        existing = next((i for i, image in enumerate(images) if image['resource_id'] == cover), None)
        first = images.pop(existing) if existing is not None else {'resource_id': cover, 'caption': '封面', 'aspect': 'original'}
        images.insert(0, first)
    return images[:STORE_IMAGES_MAX]


def missing_notices(parts: list[dict]) -> list[dict]:
    notices = []
    for part in parts:
        if part['type'] != 'missing':
            continue
        if part['kind'] == 'image_slot':
            notices.append({'block_id': part['block_id'], 'kind': 'image_slot',
                            'message': f"图位「{part['label']}」尚未配图，没有进入平台稿图片"})
        else:
            notices.append({'block_id': part['block_id'], 'kind': 'run_output',
                            'message': '运行输出没有转换，请手动补充文字、截图或略去'})
    return notices


# ------------------------------------------------------------------ 可编辑字段
def normalize_topics(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > STORE_TOPICS_MAX:
        raise DocumentError(f'话题最多 {STORE_TOPICS_MAX} 个')
    out: list[str] = []
    for item in value:
        if not isinstance(item, str):
            raise DocumentError('话题格式无效')
        topic = _TOPIC_STRIP.sub('', item)
        if not topic:
            continue
        if len(topic) > STORE_TOPIC_MAX:
            raise DocumentError(f'单个话题最多 {STORE_TOPIC_MAX} 字')
        if topic not in out:
            out.append(topic)
    return out


def normalize_images(value: Any, aspects: tuple[str, ...]) -> list[dict]:
    """有序图片：第一张即封面。同一原图可以出现在不同位置（按出现位置编号）。"""
    if not isinstance(value, list) or len(value) > STORE_IMAGES_MAX:
        raise DocumentError(f'一篇平台稿最多 {STORE_IMAGES_MAX} 张图片')
    out = []
    for item in value:
        if not isinstance(item, dict):
            raise DocumentError('图片格式无效')
        resource = item.get('resource_id')
        if not isinstance(resource, str) or not resource.startswith('resource-') or len(resource) > 80:
            raise DocumentError('图片缺少有效资源引用')
        aspect = item.get('aspect', 'original')
        if aspect not in aspects:
            raise DocumentError('这个平台不支持该裁切比例：' + '、'.join('原图' if a == 'original' else a for a in aspects))
        caption = item.get('caption', '')
        if not isinstance(caption, str):
            raise DocumentError('图片说明格式无效')
        if len(caption.strip()) > STORE_CAPTION_MAX:
            raise DocumentError(f'单张图片说明最多 {STORE_CAPTION_MAX} 字')
        out.append({'resource_id': resource, 'caption': caption.strip(), 'aspect': aspect})
    return out


def normalize_fields(params: dict, spec: Spec) -> dict:
    """规范化作者可编辑的字段；只返回请求里出现的字段。"""
    out: dict = {}
    if 'title' in params:
        title = params['title']
        if not isinstance(title, str) or len(title.strip()) > STORE_TITLE_MAX:
            raise DocumentError(f'标题最多 {STORE_TITLE_MAX} 字')
        out['title'] = title.strip()
    if 'body' in params:
        body = params['body']
        if not isinstance(body, str) or len(body) > STORE_BODY_MAX:
            raise DocumentError(f'正文最多 {STORE_BODY_MAX} 字')
        out['body'] = body.replace('\r\n', '\n').rstrip()
    if 'topics' in params:
        out['topics'] = normalize_topics(params['topics'])
    if 'images' in params:
        out['images'] = normalize_images(params['images'], spec.aspects)
    return out


def compose_text(body: str, topics: list[str]) -> str:
    """复制到正文/描述框的内容：正文 + 话题（# 开头，空格分隔）。标题单独复制。"""
    tags = ' '.join('#' + topic for topic in topics)
    return (body.rstrip() + ('\n\n' + tags if tags else '')).strip()


def captions_text(images: list[dict]) -> str:
    lines = [f'{n:02d}  {image["caption"]}' for n, image in enumerate(images, start=1) if image.get('caption')]
    return '\n'.join(lines)


# ------------------------------------------------------------------ 检查、快照
def check(draft: dict, resolved: list[dict], spec: Spec) -> list[dict]:
    """error 阻断导出（复制文案不受影响）；hint 规则只给 warning。"""
    issues: list[dict] = []
    rules = spec.rules

    def issue(severity: str, kind: str, message: str, position: int = 0) -> None:
        issues.append({'severity': severity, 'kind': kind, 'message': message, 'position': position})

    if not draft['title']:
        issue('warning', 'title_empty', '还没有标题；可以不填，但有标题更容易被点开')
    elif len(draft['title']) > rules['title_max']['value']:
        issue('warning', 'title_long', f"标题 {len(draft['title'])} 字，超过建议的 {rules['title_max']['value']} 字（以创作后台实测为准）")
    body_len = len(compose_text(draft['body'], draft['topics']))
    if not draft['body'].strip():
        issue('warning', 'body_empty', f'{spec.body_label}为空')
    elif body_len > rules['body_max']['value']:
        issue('warning', 'body_long', f"{spec.body_label}含话题 {body_len} 字，超过建议的 {rules['body_max']['value']} 字；可删改或拆成两篇（以创作后台实测为准）")
    if len(draft['topics']) > rules['topics_max']['value']:
        issue('warning', 'topics_many', f"话题 {len(draft['topics'])} 个，建议不超过 {rules['topics_max']['value']} 个")
    if not draft['images']:
        issue('error', 'no_image', f'{spec.label}图文至少需要 1 张图片：请从本文图片或素材库选图；纯文字也可以先复制文案')
    elif len(draft['images']) > rules['images_max']['value']:
        issue('warning', 'images_many', f"共 {len(draft['images'])} 张图，超过建议的 {rules['images_max']['value']} 张（以创作后台实测为准）")
    caption_max = rules.get('caption_max', {}).get('value')
    for position, (image, item) in enumerate(zip(draft['images'], resolved), start=1):
        if not item.get('ok'):
            issue('error', 'image_missing', f'第 {position} 张图片的文件缺失或已改变，请重新选择', position)
        elif caption_max and len(image.get('caption', '')) > caption_max:
            issue('warning', 'caption_long', f'第 {position} 张图的说明超过建议的 {caption_max} 字', position)
    return issues


def snapshot(draft: dict, channel: dict, resolved: list[dict], spec: Spec) -> dict:
    """交付快照：预览与导出读取同一份；更换任何字段、顺序、说明或裁切都会得到不同指纹。"""
    return {'format': spec.package_version, 'rules_version': spec.rules_version, 'platform': spec.key,
            'draft_id': draft['draft_id'], 'draft_revision': draft['revision'],
            'channel_id': channel['channel_id'], 'channel_name': channel['display_name'],
            'document_id': draft['document_id'], 'source_version_id': draft['source_version_id'],
            'source_content_hash': draft['source_content_hash'],
            'title': draft['title'], 'body': draft['body'], 'topics': list(draft['topics']),
            'images': [{'position': position, 'resource_id': image['resource_id'], 'aspect': image['aspect'],
                        'caption': image['caption'], 'sha256': item.get('sha256', ''), 'mime': item.get('mime', '')}
                       for position, (image, item) in enumerate(zip(draft['images'], resolved), start=1)]}


def fingerprint(value: dict) -> str:
    return sha256_json(value)


def crop_box(width: int, height: int, aspect: str) -> tuple[int, int, int, int] | None:
    """居中裁切框（与预览的 object-fit: cover 居中一致）；original 返回 None。"""
    if aspect == 'original':
        return None
    a, b = (int(v) for v in aspect.split(':'))
    target = a / b
    if width / height > target:
        new_width = max(1, round(height * target))
        left = (width - new_width) // 2
        return left, 0, left + new_width, height
    new_height = max(1, round(width / target))
    top = (height - new_height) // 2
    return 0, top, width, top + new_height
