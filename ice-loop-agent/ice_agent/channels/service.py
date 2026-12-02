"""平台稿服务：渠道账号（本地别名）、从冻结版本派生平台稿、保存、预览、导出图文包与人工作品登记。

边界：
- 一切读写按当前公众号工作区（account_id）隔离；渠道账号属于工作区，平台稿绑定一个渠道账号。
- 首期渠道账号只是本地标签，不保存平台凭据；界面需提示作者在创作者后台手动核对登录的账号。
- 导出包与预览读取同一份快照：导出请求必须带预览时的修订号与指纹，稿件变了就拒绝，避免导出与所见不符。
- 导出不等于已发表；作者在后台发表后登记的作品记为 user_registered。
"""
from __future__ import annotations

import base64
import binascii
import json
import re
from typing import Any

from ..documents.schema import DocumentError
from ..domain.types import new_id, now_iso, sha256_json
from ..image_memory import display_geometry
from . import common, platforms
from .accounts import AccountsMixin
from .common import IMAGE_SUFFIX
from .delivery import DeliveryMixin
from .rules import RulesMixin
from .source_updates import SourceUpdatesMixin
from .split import SplitMixin

PREVIEW_BATCH = 60


class DraftConflict(DocumentError):
    """平台稿已被另一处保存；带回服务端当前稿，界面据此提示并重载。"""

    def __init__(self, server: dict):
        super().__init__('平台稿已在别处更新，请重新载入后再修改')
        self.server = server


class ChannelService(AccountsMixin, RulesMixin, SplitMixin, DeliveryMixin, SourceUpdatesMixin):
    """平台稿服务门面：账号、规则、拆篇、交付与登记分在各自模块（mixin），这里是平台稿本身。"""

    def __init__(self, service: Any, store: Any, account: dict):
        from ..documents.service import DocumentService
        self.service = service
        self.store = store
        self.conn = store.conn
        self.account = account
        self.account_id = account['id']
        self.documents = DocumentService(service, store, account)
        self.assets = self.documents.assets

    # ============================================================ 平台稿
    def _row(self, draft_id: Any) -> dict:
        row = self.conn.execute('SELECT * FROM platform_drafts WHERE draft_id=? AND account_id=?',
                                (draft_id, self.account_id)).fetchone() if isinstance(draft_id, str) else None
        if not row:
            raise DocumentError('当前工作区没有这份平台稿，可能已切换公众号')
        value = dict(row)
        value.pop('creation_request_id', None)
        value.pop('creation_request_hash', None)
        for key, default in (('topics', '[]'), ('images', '[]'), ('notices', '[]'), ('edited', '{}')):
            value[key] = json.loads(value.pop(key + '_json') or default)
        return value

    def _resolve(self, images: list[dict]) -> list[dict]:
        out = []
        for image in images:
            try:
                resource = self.assets.resource(image['resource_id'])
                path = self.assets.checked_path(resource)
                if resource['mime'] not in IMAGE_SUFFIX:
                    raise ValueError('unsupported')
                width, height, orientation = display_geometry(resource, path)
                out.append({'ok': True, 'path': path, 'sha256': resource['sha256'], 'mime': resource['mime'],
                            'width': width, 'height': height, 'orientation': orientation, 'size': resource['size']})
            except (ValueError, OSError):
                out.append({'ok': False})
        return out

    def _view(self, draft: dict, *, history: bool = True) -> dict:
        spec = platforms.get(draft['platform'])
        channel = self._channel(draft['channel_id'], active=False)
        resolved = self._resolve(draft['images'])
        rules = self.rules_for(draft['platform'], draft['channel_id'])
        snap = common.snapshot(draft, channel, resolved, spec, rules)
        issues = common.check(draft, resolved, spec, rules)
        public = {k: v for k, v in draft.items() if k != 'account_id'}
        view = {**public, 'channel': channel, 'platform_label': spec.label, 'spec': platforms.public(spec),
                'issues': issues, 'complete': not any(i['severity'] == 'error' for i in issues),
                'fingerprint': common.fingerprint(snap), 'text': common.compose_text(draft['body'], draft['topics']),
                'captions': common.captions_text(draft['images']),
                'counts': {'title': len(draft['title']), 'body': len(common.compose_text(draft['body'], draft['topics'])),
                           'images': len(draft['images']), 'topics': len(draft['topics'])},
                'image_status': [{'position': p, 'ok': r['ok'], 'width': r.get('width'), 'height': r.get('height'),
                                  'mime': r.get('mime'), 'size': r.get('size')} for p, r in enumerate(resolved, start=1)],
                'rules': rules, 'rules_version': common.rules_version(spec, rules), 'creator_url': spec.creator_url,
                'source': self._source_status(draft)}
        if history:
            view['deliveries'] = self._deliveries(draft['draft_id'])
            view['publications'] = self._publications(draft['draft_id'])
        return view

    def drafts_list(self, params: dict) -> list[dict]:
        document_id = self.documents._id(params)
        self.documents.docs._row(document_id)
        state = params.get('state', 'active')
        if state not in ('active', 'archived'):
            raise DocumentError('稿件状态无效')
        rows = self.conn.execute(
            "SELECT d.draft_id, d.platform, d.channel_id, d.title, d.revision, d.source_version_id, d.updated_at, d.created_at,"
            " c.display_name AS channel_name, c.state AS channel_state,"
            " (SELECT COUNT(*) FROM platform_deliveries x WHERE x.draft_id=d.draft_id AND x.account_id=d.account_id) AS deliveries,"
            " (SELECT COUNT(*) FROM platform_publications p WHERE p.draft_id=d.draft_id AND p.account_id=d.account_id AND p.state='active') AS publications"
            " FROM platform_drafts d JOIN channel_accounts c ON c.channel_id=d.channel_id AND c.account_id=d.account_id"
            " WHERE d.account_id=? AND d.document_id=? AND d.state=? ORDER BY d.updated_at DESC, d.rowid DESC",
            (self.account_id, document_id, state)).fetchall()
        return [dict(r) for r in rows]

    def _created_draft(self, request_id: str | None, signature: str) -> str | None:
        if request_id is None:
            return None
        row = self.conn.execute(
            'SELECT draft_id, creation_request_hash FROM platform_drafts WHERE account_id=? AND creation_request_id=?',
            (self.account_id, request_id)).fetchone()
        if row is None:
            return None
        if row['creation_request_hash'] != signature:
            raise DocumentError('同一创建请求的目标或起点已变化，请开始新的创建操作')
        return row['draft_id']

    def draft_create(self, params: dict) -> dict:
        platform = self._platform(params.get('platform', 'xiaohongshu'))
        request_id = params.get('request_id')
        if 'request_id' in params and (not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', request_id)):
            raise DocumentError('创建请求标识无效')
        signature = sha256_json([platform, *(params.get(key) for key in (
            'document_id', 'channel_id', 'base_revision', 'version_id', 'from_draft_id', 'from_draft_revision'))])
        existing = self._created_draft(request_id, signature)
        if existing:
            return {**self._view(self._row(existing)), 'replayed': True}
        channel = self._channel(params.get('channel_id'))
        if channel['platform'] != platform:
            raise DocumentError('所选账号不属于目标平台')
        # 与交付相同：先保存当前编辑并冻结来源版本。
        spec = platforms.get(platform)
        origin = self._row(params['from_draft_id']) if params.get('from_draft_id') else None
        if origin is not None:
            # 以另一份平台稿为起点：沿用它的来源版本，复制标题、话题与图片顺序/说明，描述按本平台重新生成。
            if origin['document_id'] != params.get('document_id'):
                raise DocumentError('只能以同一篇文章的平台稿为起点')
            expected = params.get('from_draft_revision', origin['revision'])
            if origin['state'] != 'active' or type(expected) is not int or expected != origin['revision']:
                raise DocumentError('起点稿件已更新或归档，请刷新后再选择')
            version = self.documents.docs.version(origin['document_id'], origin['source_version_id'])
        else:
            version = self.documents._frozen_version(params)
        same_platform = origin is not None and origin['platform'] == platform
        if same_platform:
            derived = {key: origin[key] for key in ('title', 'body', 'topics', 'images')}
            derived['notices'] = [
                {'block_id': '', 'kind': 'copied', 'message': f'完整复制自「{origin["title"] or "无标题"}」第 {origin["revision"]} 版'},
                *(n for n in origin['notices'] if n['kind'] != 'copied'),
            ]
            edited = dict(origin['edited'])
        else:
            derived = spec.derive(version['content'], version['title'])
            edited = {}
            if origin is not None:
                copied = {'title': origin['title'], 'topics': origin['topics'],
                          'images': [{**i, 'aspect': i['aspect'] if i['aspect'] in spec.aspects else 'original'} for i in origin['images']]}
                edited = {k: True for k, v in copied.items() if v != derived[k]}
                derived.update(copied)
                derived['notices'] = [n for n in derived['notices'] if n['kind'] != 'images_truncated']
                source_label = platforms.get(origin['platform']).label
                derived['notices'].insert(0, {'block_id': '', 'kind': 'copied',
                                              'message': f'标题、话题与图片顺序复制自{source_label}稿「{origin["title"] or "无标题"}」；{spec.body_label}按{spec.label}重新生成'})
        derived['images'] = self._usable(derived)
        with self.store.transaction():
            existing = self._created_draft(request_id, signature)
            if not existing:
                self._channel(channel['channel_id'])
                if origin is not None:
                    latest = self._row(origin['draft_id'])
                    if latest['state'] != 'active' or latest['revision'] != origin['revision']:
                        raise DocumentError('起点稿件已更新或归档，请刷新后再选择')
                draft_id = self._insert(version['document_id'], platform, channel['channel_id'], version['version_id'],
                                        version['content_hash'], derived, edited)
                if request_id is not None:
                    self.conn.execute(
                        'UPDATE platform_drafts SET creation_request_id=?, creation_request_hash=? WHERE draft_id=? AND account_id=?',
                        (request_id, signature, draft_id, self.account_id))
        if existing:
            return {**self._view(self._row(existing)), 'replayed': True}
        return self._view(self._row(draft_id))

    def _active_draft_count(self, document_id: str) -> int:
        return self.conn.execute(
            "SELECT COUNT(*) FROM platform_drafts WHERE account_id=? AND document_id=? AND state='active'",
            (self.account_id, document_id)).fetchone()[0]

    def _insert(self, document_id: str, platform: str, channel_id: str, version_id: str, content_hash: str,
                fields: dict, edited: dict) -> str:
        """调用方负责事务。一篇文章最多保留 30 份有效平台稿。"""
        if self._active_draft_count(document_id) >= common.MAX_ACTIVE_DRAFTS:
            raise DocumentError(f'一篇文章最多保留 {common.MAX_ACTIVE_DRAFTS} 份平台稿，请先归档不用的稿件')
        now = now_iso()
        draft_id = new_id('pdraft')
        self.conn.execute('INSERT INTO platform_drafts (draft_id,account_id,document_id,platform,channel_id,source_version_id,'
                          'source_content_hash,ignored_version_id,revision,title,body,topics_json,images_json,notices_json,'
                          'edited_json,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                          (draft_id, self.account_id, document_id, platform, channel_id, version_id, content_hash, None, 1,
                           fields['title'], fields['body'], json.dumps(fields['topics'], ensure_ascii=False),
                           json.dumps(fields['images'], ensure_ascii=False), json.dumps(fields['notices'], ensure_ascii=False),
                           json.dumps(edited), 'active', now, now))
        return draft_id

    # ------------------------------------------------ 原文段落（供作者插入正文）
    def source_paragraphs(self, params: dict) -> list[dict]:
        draft = self._row(params.get('draft_id'))
        if params.get('source_version_id', draft['source_version_id']) != draft['source_version_id']:
            raise DocumentError('平台稿的来源版本已变化，请重新载入')
        version = self.documents.docs.version(draft['document_id'], draft['source_version_id'])
        return [{'block_id': p['block_id'], 'kind': p['kind'], 'text': p['text'][:4000], 'truncated': len(p['text']) > 4000}
                for p in common.read_blocks(version['content']) if p['type'] == 'text' and p['text']][:300]

    # ------------------------------------------------ 图卡：界面用 canvas 按模板绘制，这里只入库为派生图片
    def card_import(self, params: dict) -> dict:
        template = params.get('template')
        if template not in ('cover', 'text', 'table'):
            raise DocumentError('图卡模板无效')
        match = re.match(r'^data:image/png;base64,([A-Za-z0-9+/=]+)$', str(params.get('data_url', ''))[:30_000_000])
        if not match:
            raise DocumentError('图卡图片格式无效')
        try:
            data = base64.b64decode(match.group(1), validate=True)
        except (binascii.Error, ValueError):
            raise DocumentError('图卡图片数据无效') from None
        name = str(params.get('name') or '图卡').strip()[:80] or '图卡'
        resource = self.documents.import_image_bytes(data, name, {'kind': 'card', 'template': template, 'original_name': name})
        return self.documents._image_view(resource)

    def _usable(self, derived: dict) -> list[dict]:
        """派生时跳过当前工作区里已不存在的图片，并在转换说明里写明，不静默丢图。"""
        images = []
        for image in derived['images']:
            try:
                self.assets.resource(image['resource_id'])
                images.append(image)
            except ValueError:
                derived['notices'].append({'block_id': '', 'kind': 'image_unavailable',
                                           'message': f"图片「{image['caption'] or image['resource_id']}」在素材库中已不存在，没有加入"})
        return images

    def draft_get(self, params: dict) -> dict:
        return self._view(self._row(params.get('draft_id')))

    def _check_revision(self, draft: dict, revision: Any) -> None:
        if type(revision) is not int or revision != draft['revision']:
            raise DraftConflict(self._view(draft, history=False))

    def draft_save(self, params: dict) -> dict:
        try:
            return self._save(params)
        except DraftConflict as conflict:
            return {'conflict': True, 'message': str(conflict), 'server': conflict.server}

    def _save(self, params: dict) -> dict:
        draft_spec = platforms.get(self._row(params.get('draft_id'))['platform'])
        fields = common.normalize_fields(params.get('fields') if isinstance(params.get('fields'), dict) else {}, draft_spec)
        for image in fields.get('images', []):
            self.assets.resource(image['resource_id'])  # 只能使用当前工作区的素材
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            if draft['state'] != 'active':
                raise DocumentError('平台稿已归档，请先恢复')
            self._check_revision(draft, params.get('revision'))
            changed = {k: v for k, v in fields.items() if draft[k] != v}
            if changed:
                edited = {**draft['edited'], **{k: True for k in changed}}
                self._write(draft['draft_id'], {**changed, 'edited': edited})
                # Capture our own revision before unlocking. A later writer must get a separate receipt.
                draft = self._row(draft['draft_id'])
        return {**self._view(draft), 'changed': sorted(changed)}

    def _write(self, draft_id: str, values: dict) -> None:
        columns, args = [], []
        for key, value in values.items():
            column = key + '_json' if key in ('topics', 'images', 'notices', 'edited') else key
            columns.append(column + '=?')
            args.append(json.dumps(value, ensure_ascii=False) if column.endswith('_json') else value)
        self.conn.execute(f"UPDATE platform_drafts SET {', '.join(columns)}, revision=revision+1, updated_at=?"
                          ' WHERE draft_id=? AND account_id=?', (*args, now_iso(), draft_id, self.account_id))

    def draft_archive(self, params: dict) -> dict:
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            state = 'active' if params.get('restore') else 'archived'
            if state != draft['state']:
                if state == 'active' and self._active_draft_count(draft['document_id']) >= common.MAX_ACTIVE_DRAFTS:
                    raise DocumentError(f'一篇文章最多保留 {common.MAX_ACTIVE_DRAFTS} 份平台稿，请先归档一份再恢复')
                self._write(draft['draft_id'], {'state': state})
            return {'draft_id': draft['draft_id'], 'state': state}

    # ------------------------------------------------ 图片预览与可选素材
    def images(self, params: dict) -> list[dict]:
        ids = params.get('resource_ids')
        if not isinstance(ids, list) or len(ids) > PREVIEW_BATCH or not all(isinstance(i, str) for i in ids):
            raise DocumentError(f'一次最多读取 {PREVIEW_BATCH} 张图片预览')
        out = []
        for resource_id in dict.fromkeys(ids):
            try:
                out.append(self.documents._image_view(self.assets.resource(resource_id)))
            except ValueError:
                out.append({'resource_id': resource_id, 'ok': False, 'preview': ''})
        return out

    def source_images(self, params: dict) -> list[dict]:
        """可选原图：来源版本里出现的图片（按正文顺序，去重）。素材库另由 documents.images_library 提供。"""
        draft = self._row(params.get('draft_id'))
        version = self.documents.docs.version(draft['document_id'], draft['source_version_id'])
        seen: dict[str, dict] = {}
        for image in platforms.get(draft['platform']).derive(version['content'], version['title'])['images']:
            seen.setdefault(image['resource_id'], image)
        return list(seen.values())
