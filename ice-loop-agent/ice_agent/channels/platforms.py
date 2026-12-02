"""投稿平台注册表：新增平台只需提供一个 Spec（派生、规则、裁切比例、导出文件）。"""
from __future__ import annotations

from ..documents.schema import DocumentError
from .common import STORE_BODY_MAX, STORE_IMAGES_MAX, STORE_TOPIC_MAX, STORE_TOPICS_MAX, Spec
from .douyin import SPEC as DOUYIN
from .xiaohongshu import SPEC as XIAOHONGSHU

SPECS: dict[str, Spec] = {spec.key: spec for spec in (XIAOHONGSHU, DOUYIN)}


def get(platform: object) -> Spec:
    if not isinstance(platform, str) or platform not in SPECS:
        raise DocumentError('请选择目标平台（小红书或抖音）')
    return SPECS[platform]


def public(spec: Spec) -> dict:
    """界面需要的平台信息（不含函数）。"""
    return {'key': spec.key, 'label': spec.label, 'rules': spec.rules, 'rules_version': spec.rules_version,
            'creator_url': spec.creator_url, 'aspects': list(spec.aspects), 'preview_ratio': spec.preview_ratio,
            'body_label': spec.body_label, 'caption_hint': spec.caption_hint, 'stored_images_max': STORE_IMAGES_MAX, 'stored_body_max': STORE_BODY_MAX,
            'stored_topics_max': STORE_TOPICS_MAX, 'stored_topic_max': STORE_TOPIC_MAX}
