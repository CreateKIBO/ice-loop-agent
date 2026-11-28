"""平台稿服务：渠道账号（本地别名）、从冻结版本派生平台稿、保存、预览、导出图文包与人工作品登记。

边界：
- 一切读写按当前公众号工作区（account_id）隔离；渠道账号属于工作区，平台稿绑定一个渠道账号。
- 首期渠道账号只是本地标签，不保存平台凭据；界面需提示作者在创作者后台手动核对登录的账号。
- 导出包与预览读取同一份快照：导出请求必须带预览时的修订号与指纹，稿件变了就拒绝，避免导出与所见不符。
- 导出不等于已发表；作者在后台发表后登记的作品记为 user_registered。
"""
from __future__ import annotations

import io
import json
import shutil
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from ..documents.schema import DocumentError
from ..domain.types import new_id, now_iso
from . import common, platforms

_SUFFIX = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp'}
PREVIEW_BATCH = 60


class DraftConflict(DocumentError):
    """平台稿已被另一处保存；带回服务端当前稿，界面据此提示并重载。"""

    def __init__(self, server: dict):
        super().__init__('平台稿已在别处更新，请重新载入后再修改')
        self.server = server


def _file_name(text: str) -> str:
    from ..documents.service import _file_name as clean
    return clean(text)


class ChannelService:
    def __init__(self, service: Any, store: Any, account: dict):
        from ..documents.service import DocumentService
        self.service = service
        self.store = store
        self.conn = store.conn
        self.account = account
        self.account_id = account['id']
        self.documents = DocumentService(service, store, account)
        self.assets = self.documents.assets

    # ============================================================ 渠道账号
    @staticmethod
    def _platform(value: Any) -> str:
        return platforms.get(value).key

    def _channel(self, channel_id: Any, *, active: bool = True) -> dict:
        row = self.conn.execute('SELECT * FROM channel_accounts WHERE channel_id=? AND account_id=?',
                                (channel_id, self.account_id)).fetchone() if isinstance(channel_id, str) else None
        if not row:
            raise DocumentError('当前工作区没有这个平台账号，可能已切换公众号')
        value = self._channel_view(row)
        if active and value['state'] != 'active':
            raise DocumentError('这个平台账号已停用，请先恢复或选择其他账号')
        return value

    @staticmethod
    def _channel_view(row: Any) -> dict:
        value = dict(row)
        value['capabilities'] = json.loads(value.pop('capabilities_json') or '[]')
        value['verified'] = False  # 首期只有本地别名：没有平台授权，作者需在后台手动核对
        return value

    def accounts_list(self, params: dict) -> list[dict]:
        platform = params.get('platform')
        query = 'SELECT * FROM channel_accounts WHERE account_id=?'
        args: list = [self.account_id]
        if platform is not None:
            query += ' AND platform=?'
            args.append(self._platform(platform))
        if not params.get('include_archived'):
            query += " AND state='active'"
        rows = self.conn.execute(query + ' ORDER BY created_at, rowid', args).fetchall()
        return [self._channel_view(r) for r in rows]

    def account_save(self, params: dict) -> dict:
        name = params.get('display_name')
        if not isinstance(name, str) or not name.strip() or len(name.strip()) > 30:
            raise DocumentError('账号别名需为 1–30 字')
        note = params.get('note', '')
        if not isinstance(note, str) or len(note) > 200:
            raise DocumentError('备注最多 200 字')
        now = now_iso()
        channel_id = params.get('channel_id')
        with self.store.transaction():
            if channel_id:
                # 改名不重绑历史：交付快照里保留当时的别名。
                self._channel(channel_id, active=False)
                self.conn.execute('UPDATE channel_accounts SET display_name=?, note=?, updated_at=? WHERE channel_id=? AND account_id=?',
                                  (name.strip(), note.strip(), now, channel_id, self.account_id))
            else:
                platform = self._platform(params.get('platform'))
                count = self.conn.execute("SELECT COUNT(*) FROM channel_accounts WHERE account_id=? AND platform=? AND state='active'",
                                          (self.account_id, platform)).fetchone()[0]
                if count >= 20:
                    raise DocumentError('同一平台最多 20 个账号别名')
                channel_id = new_id('chan')
                self.conn.execute('INSERT INTO channel_accounts VALUES (?,?,?,?,?,?,?,?,?)',
                                  (channel_id, self.account_id, platform, name.strip(), note.strip(), '[]', 'active', now, now))
        return self._channel(channel_id, active=False)

    def account_archive(self, params: dict) -> dict:
        channel = self._channel(params.get('channel_id'), active=False)
        state = 'active' if params.get('restore') else 'archived'
        with self.store.transaction():
            self.conn.execute('UPDATE channel_accounts SET state=?, updated_at=? WHERE channel_id=? AND account_id=?',
                              (state, now_iso(), channel['channel_id'], self.account_id))
        return self._channel(channel['channel_id'], active=False)

    # ============================================================ 平台稿
    def _row(self, draft_id: Any) -> dict:
        row = self.conn.execute('SELECT * FROM platform_drafts WHERE draft_id=? AND account_id=?',
                                (draft_id, self.account_id)).fetchone() if isinstance(draft_id, str) else None
        if not row:
            raise DocumentError('当前工作区没有这份平台稿，可能已切换公众号')
        value = dict(row)
        for key, default in (('topics', '[]'), ('images', '[]'), ('notices', '[]'), ('edited', '{}')):
            value[key] = json.loads(value.pop(key + '_json') or default)
        return value

    def _resolve(self, images: list[dict]) -> list[dict]:
        out = []
        for image in images:
            try:
                resource = self.assets.resource(image['resource_id'])
                path = self.assets.checked_path(resource)
                if resource['mime'] not in _SUFFIX:
                    raise ValueError('unsupported')
                out.append({'ok': True, 'path': path, 'sha256': resource['sha256'], 'mime': resource['mime'],
                            'width': resource['width'], 'height': resource['height'], 'size': resource['size']})
            except (ValueError, OSError):
                out.append({'ok': False})
        return out

    def _source_status(self, draft: dict) -> dict:
        document = self.documents.docs.get(draft['document_id'])
        source = self.documents.docs.version(draft['document_id'], draft['source_version_id'], content=False)
        head = document.get('head_version') or {}
        outdated = bool(head) and head['version_id'] != draft['source_version_id'] \
            and head['content_hash'] != draft['source_content_hash']
        return {'version_id': source['version_id'], 'created_at': source['created_at'], 'title': source['title'],
                'latest_version_id': head.get('version_id'), 'latest_created_at': head.get('created_at'),
                'outdated': outdated and head.get('version_id') != draft.get('ignored_version_id'),
                'ignored': outdated and head.get('version_id') == draft.get('ignored_version_id'),
                'unversioned_changes': bool(document['unversioned_changes']), 'document_revision': document['revision'],
                'document_title': document['title'], 'document_lifecycle': document['lifecycle']}

    def _view(self, draft: dict, *, history: bool = True) -> dict:
        spec = platforms.get(draft['platform'])
        channel = self._channel(draft['channel_id'], active=False)
        resolved = self._resolve(draft['images'])
        snap = common.snapshot(draft, channel, resolved, spec)
        issues = common.check(draft, resolved, spec)
        public = {k: v for k, v in draft.items() if k != 'account_id'}
        view = {**public, 'channel': channel, 'platform_label': spec.label, 'spec': platforms.public(spec),
                'issues': issues, 'complete': not any(i['severity'] == 'error' for i in issues),
                'fingerprint': common.fingerprint(snap), 'text': common.compose_text(draft['body'], draft['topics']),
                'captions': common.captions_text(draft['images']),
                'counts': {'title': len(draft['title']), 'body': len(common.compose_text(draft['body'], draft['topics'])),
                           'images': len(draft['images']), 'topics': len(draft['topics'])},
                'image_status': [{'position': p, 'ok': r['ok'], 'width': r.get('width'), 'height': r.get('height'),
                                  'mime': r.get('mime'), 'size': r.get('size')} for p, r in enumerate(resolved, start=1)],
                'rules': spec.rules, 'rules_version': spec.rules_version, 'creator_url': spec.creator_url,
                'source': self._source_status(draft)}
        if history:
            view['deliveries'] = self._deliveries(draft['draft_id'])
            view['publications'] = self._publications(draft['draft_id'])
        return view

    def drafts_list(self, params: dict) -> list[dict]:
        document_id = self.documents._id(params)
        self.documents.docs._row(document_id)
        rows = self.conn.execute(
            "SELECT d.draft_id, d.platform, d.channel_id, d.title, d.revision, d.source_version_id, d.updated_at, d.created_at,"
            " c.display_name AS channel_name, c.state AS channel_state,"
            " (SELECT COUNT(*) FROM platform_deliveries x WHERE x.draft_id=d.draft_id AND x.account_id=d.account_id) AS deliveries,"
            " (SELECT COUNT(*) FROM platform_publications p WHERE p.draft_id=d.draft_id AND p.account_id=d.account_id AND p.state='active') AS publications"
            " FROM platform_drafts d JOIN channel_accounts c ON c.channel_id=d.channel_id AND c.account_id=d.account_id"
            " WHERE d.account_id=? AND d.document_id=? AND d.state='active' ORDER BY d.updated_at DESC, d.rowid DESC",
            (self.account_id, document_id)).fetchall()
        return [dict(r) for r in rows]

    def draft_create(self, params: dict) -> dict:
        platform = self._platform(params.get('platform', 'xiaohongshu'))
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
            version = self.documents.docs.version(origin['document_id'], origin['source_version_id'])
        else:
            version = self.documents._frozen_version(params)
        derived = spec.derive(version['content'], version['title'])
        edited: dict = {}
        if origin is not None:
            copied = {'title': origin['title'], 'topics': origin['topics'],
                      'images': [{**i, 'aspect': i['aspect'] if i['aspect'] in spec.aspects else 'original'} for i in origin['images']]}
            edited = {k: True for k, v in copied.items() if v != derived[k]}
            derived.update(copied)
            source_label = platforms.get(origin['platform']).label
            derived['notices'].insert(0, {'block_id': '', 'kind': 'copied',
                                          'message': f'标题、话题与图片顺序复制自{source_label}稿「{origin["title"] or "无标题"}」；{spec.body_label}按{spec.label}重新生成'})
        derived['images'] = self._usable(derived)
        now = now_iso()
        draft_id = new_id('pdraft')
        with self.store.transaction():
            count = self.conn.execute("SELECT COUNT(*) FROM platform_drafts WHERE account_id=? AND document_id=? AND state='active'",
                                      (self.account_id, version['document_id'])).fetchone()[0]
            if count >= 30:
                raise DocumentError('一篇文章最多保留 30 份平台稿，请先归档不用的稿件')
            self.conn.execute('INSERT INTO platform_drafts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (draft_id, self.account_id, version['document_id'], platform, channel['channel_id'],
                               version['version_id'], version['content_hash'], None, 1, derived['title'], derived['body'],
                               json.dumps(derived['topics'], ensure_ascii=False), json.dumps(derived['images'], ensure_ascii=False),
                               json.dumps(derived['notices'], ensure_ascii=False), json.dumps(edited), 'active', now, now))
        return self._view(self._row(draft_id))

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
            if not changed:
                return {**self._view(draft), 'changed': []}
            edited = {**draft['edited'], **{k: True for k in changed}}
            self._write(draft['draft_id'], {**changed, 'edited': edited})
        return {**self._view(self._row(draft['draft_id'])), 'changed': sorted(changed)}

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
            self._write(draft['draft_id'], {'state': 'active' if params.get('restore') else 'archived'})
        return {'draft_id': draft['draft_id'], 'state': self._row(draft['draft_id'])['state']}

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

    # ------------------------------------------------ 母稿更新：逐份对照、选择采纳
    def source_compare(self, params: dict) -> dict:
        draft = self._row(params.get('draft_id'))
        version = self.documents._frozen_version({'document_id': draft['document_id'], 'base_revision': params.get('base_revision')})
        spec = platforms.get(draft['platform'])
        derived = spec.derive(version['content'], version['title'])
        derived['images'] = self._usable(derived)
        base = self.documents.docs.version(draft['document_id'], draft['source_version_id'])
        before = spec.derive(base['content'], base['title'])
        return {'draft_id': draft['draft_id'], 'revision': draft['revision'], 'version_id': version['version_id'],
                'version_created_at': version['created_at'], 'same_source': version['version_id'] == draft['source_version_id']
                or version['content_hash'] == draft['source_content_hash'],
                'candidate': {k: derived[k] for k in ('title', 'body', 'images')}, 'notices': derived['notices'],
                'current': {k: draft[k] for k in ('title', 'body', 'images')}, 'edited': draft['edited'],
                'changed': {k: [i['resource_id'] for i in before[k]] != [i['resource_id'] for i in derived[k]]
                            if k == 'images' else before[k] != derived[k] for k in ('title', 'body', 'images')}}

    def source_adopt(self, params: dict) -> dict:
        fields = params.get('fields')
        if not isinstance(fields, list) or not fields or not set(fields) <= {'title', 'body', 'images'}:
            raise DocumentError('请选择要采纳的内容：标题、正文或图片')
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            version = self.documents.docs.version(draft['document_id'], str(params.get('version_id', '')))
            derived = platforms.get(draft['platform']).derive(version['content'], version['title'])
            derived['images'] = self._usable(derived)
            values: dict = {'source_version_id': version['version_id'], 'source_content_hash': version['content_hash'],
                            'ignored_version_id': None}
            edited = dict(draft['edited'])
            if 'title' in fields:
                values['title'] = derived['title']
                edited.pop('title', None)
            if 'body' in fields:
                values['body'] = derived['body']
                values['notices'] = derived['notices']
                edited.pop('body', None)
            if 'images' in fields:
                # 保留作者为同一张原图设定的裁切比例（按出现先后对应）。
                aspects: dict[str, list[str]] = {}
                for image in draft['images']:
                    aspects.setdefault(image['resource_id'], []).append(image['aspect'])
                images = []
                for image in derived['images']:
                    kept = aspects.get(image['resource_id'])
                    images.append({**image, 'aspect': kept.pop(0) if kept else image['aspect']})
                values['images'] = images
                edited.pop('images', None)
            values['edited'] = edited
            self._write(draft['draft_id'], values)
        return self._view(self._row(draft['draft_id']))

    def source_ignore(self, params: dict) -> dict:
        """继续使用旧版本：不再提示这一次母稿更新（之后再有新版本仍会提示）。"""
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            self._check_revision(draft, params.get('revision'))
            version = self.documents.docs.version(draft['document_id'], str(params.get('version_id', '')), content=False)
            self.conn.execute('UPDATE platform_drafts SET ignored_version_id=? WHERE draft_id=? AND account_id=?',
                              (version['version_id'], draft['draft_id'], self.account_id))
        return self._view(self._row(draft['draft_id']))

    # ============================================================ 交付
    def _frozen(self, params: dict) -> tuple[dict, dict, list[dict], dict, str]:
        """按预览时的修订号与指纹重建快照；不一致就拒绝（导出 = 所见）。"""
        draft = self._row(params.get('draft_id'))
        if params.get('revision') != draft['revision']:
            raise DocumentError('平台稿已更新，请等待保存完成并刷新预览后再交付')
        channel = self._channel(draft['channel_id'])
        resolved = self._resolve(draft['images'])
        snap = common.snapshot(draft, channel, resolved, platforms.get(draft['platform']))
        digest = common.fingerprint(snap)
        if params.get('fingerprint') != digest:
            raise DocumentError('预览已过期（图片或内容有变化），请刷新预览后再交付')
        return draft, channel, resolved, snap, digest

    def _record(self, draft: dict, snap: dict, digest: str, kind: str, destination: str = '') -> str:
        delivery_id = new_id('pdlv')
        with self.store.transaction():
            self.conn.execute('INSERT INTO platform_deliveries VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (delivery_id, self.account_id, draft['document_id'], draft['draft_id'], draft['revision'],
                               draft['platform'], draft['channel_id'], draft['source_version_id'], kind, digest,
                               json.dumps(snap, ensure_ascii=False), destination, now_iso()))
        return delivery_id

    def delivery_record(self, params: dict) -> dict:
        if params.get('kind') != 'copy_text':
            raise DocumentError('交付记录类型无效')
        draft, _channel, _resolved, snap, digest = self._frozen(params)
        return {'delivery_id': self._record(draft, snap, digest, 'copy_text'), 'fingerprint': digest, 'document_id': draft['document_id']}

    def export_package(self, params: dict) -> dict:
        from ..export.bundle import _assert_no_links, _cleanup_owned_staging, _file_sha256, _tree_hashes
        from ..paths import assert_not_c_drive
        destination = params.get('destination')
        if not isinstance(destination, str) or not destination.strip() or not Path(destination).is_absolute():
            raise DocumentError('请先通过目录选择器选择导出位置')
        destination = Path(destination)
        assert_not_c_drive(destination)
        _assert_no_links(destination)
        destination = destination.resolve()
        if destination.exists():
            raise DocumentError('导出目录已存在；为避免覆盖请使用新的导出目录')
        draft, channel, resolved, snap, digest = self._frozen(params)
        spec = platforms.get(draft['platform'])
        blocking = [i for i in common.check(draft, resolved, spec) if i['severity'] == 'error']
        if blocking:
            raise DocumentError('还不能导出：' + '；'.join(i['message'] for i in blocking))
        token = uuid4().hex
        staging = destination.parent / (destination.name + '-staging-' + token)
        identity = None
        files = []
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            _assert_no_links(destination.parent)
            staging.mkdir()
            stat = staging.stat()
            identity = (stat.st_dev, stat.st_ino)
            (staging / '.ice-export-owner').write_text(token, encoding='ascii')
            image_dir = staging / '图片'
            image_dir.mkdir()
            for position, (image, item) in enumerate(zip(draft['images'], resolved), start=1):
                label = '封面' if position == 1 else _file_name(image['caption'] or '图片')
                record = {'position': position, 'resource_id': image['resource_id'], 'aspect': image['aspect'],
                          'source_sha256': item['sha256'], 'source_mime': item['mime'], 'cover': position == 1}
                if _file_sha256(item['path']) != item['sha256']:
                    raise DocumentError(f'第 {position} 张图片在导出期间发生变化，请重新导出')
                box = common.crop_box(item['width'], item['height'], image['aspect'])
                if box is None:
                    name = f'{position:02d}-{label}{_SUFFIX[item["mime"]]}'
                    shutil.copyfile(item['path'], image_dir / name)  # 原图字节，不重压缩
                    if _file_sha256(image_dir / name) != item['sha256']:
                        raise DocumentError(f'第 {position} 张图片复制后校验失败')
                    record.update(derived=False)
                else:
                    name, size = self._crop(item, box, image_dir, f'{position:02d}-{label}')
                    record.update(derived=True, crop_box=list(box), width=size[0], height=size[1])
                record.update(file='图片/' + name, sha256=_file_sha256(image_dir / name))
                files.append(record)
            for name, text in spec.export_texts(draft).items():
                (staging / name).write_text(text, encoding='utf-8', newline='\n')
            manifest = {'format': spec.package_version, 'platform': draft['platform'], 'fingerprint': digest,
                        'rules_version': spec.rules_version, 'exported_at': now_iso(),
                        'workspace_account_id': self.account_id,
                        'channel': {'channel_id': channel['channel_id'], 'display_name': channel['display_name'],
                                    'verified': False, 'note': '本地别名：请在创作者后台手动核对当前登录的账号'},
                        'draft': {'draft_id': draft['draft_id'], 'revision': draft['revision']},
                        'source': {'document_id': draft['document_id'], 'version_id': draft['source_version_id'],
                                   'content_hash': draft['source_content_hash']},
                        'images': files, 'notices': draft['notices'], 'files': _tree_hashes(staging),
                        'note': '导出不等于已发表；在创作者后台发表后，请回到应用登记作品链接与时间。'}
            (staging / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n',
                                                   encoding='utf-8', newline='\n')
            _assert_no_links(staging)
            if destination.exists():
                raise DocumentError('导出目录在提交前已存在，请选择新目录')
            staging.rename(destination)
            (destination / '.ice-export-owner').unlink()
        finally:
            if identity is not None:
                _cleanup_owned_staging(staging, destination.parent, token, identity)
        delivery_id = self._record(draft, snap, digest, 'export', str(destination))
        return {'destination': str(destination), 'delivery_id': delivery_id, 'fingerprint': digest, 'document_id': draft['document_id'],
                'images': len(files), 'derived_images': sum(1 for f in files if f['derived'])}

    @staticmethod
    def _crop(item: dict, box: tuple, folder: Path, stem: str) -> tuple[str, tuple[int, int]]:
        """裁切输出派生文件；原图保持不变。PNG 保持 PNG，其余输出高质量 JPEG。"""
        from PIL import Image
        with Image.open(item['path']) as source:
            cropped = source.crop(box)
            buffer = io.BytesIO()
            if item['mime'] == 'image/png':
                cropped.save(buffer, 'PNG', optimize=True)
                suffix = '.png'
            else:
                cropped.convert('RGB').save(buffer, 'JPEG', quality=92)
                suffix = '.jpg'
            size = cropped.size
        name = stem + suffix
        (folder / name).write_bytes(buffer.getvalue())
        return name, size

    def _deliveries(self, draft_id: str) -> list[dict]:
        rows = self.conn.execute('SELECT delivery_id, draft_revision, kind, fingerprint, source_version_id, destination, created_at,'
                                 ' channel_id, snapshot_json FROM platform_deliveries WHERE account_id=? AND draft_id=?'
                                 ' ORDER BY created_at DESC, rowid DESC LIMIT 30', (self.account_id, draft_id)).fetchall()
        out = []
        for row in rows:
            value = {k: row[k] for k in row.keys() if k != 'snapshot_json'}
            snap = json.loads(row['snapshot_json'])
            value.update(channel_name=snap.get('channel_name', ''), title=snap.get('title', ''), images=len(snap.get('images') or []))
            out.append(value)
        return out

    # ============================================================ 作品登记
    def _publications(self, draft_id: str) -> list[dict]:
        rows = self.conn.execute('SELECT * FROM platform_publications WHERE account_id=? AND draft_id=?'
                                 ' ORDER BY published_at DESC, rowid DESC', (self.account_id, draft_id)).fetchall()
        return [{k: r[k] for k in r.keys() if k != 'account_id'} for r in rows]

    def publication_register(self, params: dict) -> dict:
        draft = self._row(params.get('draft_id'))
        delivered = self.conn.execute('SELECT delivery_id FROM platform_deliveries WHERE account_id=? AND draft_id=?'
                                      ' ORDER BY created_at DESC, rowid DESC', (self.account_id, draft['draft_id'])).fetchall()
        if not delivered:
            raise DocumentError('这份平台稿还没有复制或导出过，请先交付再登记作品')
        delivery_id = params.get('delivery_id') or delivered[0]['delivery_id']
        if delivery_id not in {r['delivery_id'] for r in delivered}:
            raise DocumentError('交付记录与平台稿不一致')
        url = params.get('url', '')
        if not isinstance(url, str) or len(url) > 2000 or (url.strip() and not url.strip().startswith(('https://', 'http://'))):
            raise DocumentError('作品链接需为 http(s) 地址，可留空')
        published_at = params.get('published_at') or now_iso()
        try:
            datetime.fromisoformat(str(published_at))
        except ValueError:
            raise DocumentError('发表时间格式无效') from None
        note = params.get('note', '')
        if not isinstance(note, str) or len(note) > 500:
            raise DocumentError('备注最多 500 字')
        delivery = self.conn.execute('SELECT channel_id FROM platform_deliveries WHERE delivery_id=?', (delivery_id,)).fetchone()
        record_id = new_id('ppub')
        with self.store.transaction():
            self.conn.execute('INSERT INTO platform_publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (record_id, self.account_id, draft['document_id'], draft['draft_id'], delivery_id,
                               draft['platform'], delivery['channel_id'], url.strip(), str(published_at), note.strip(),
                               'user_registered', 'active', now_iso()))
        return next(r for r in self._publications(draft['draft_id']) if r['record_id'] == record_id)

    def publication_withdraw(self, params: dict) -> dict:
        record_id = params.get('record_id')
        row = self.conn.execute('SELECT draft_id FROM platform_publications WHERE record_id=? AND account_id=?',
                                (record_id, self.account_id)).fetchone() if isinstance(record_id, str) else None
        if not row:
            raise DocumentError('作品登记不存在')
        with self.store.transaction():
            self.conn.execute("UPDATE platform_publications SET state='withdrawn' WHERE record_id=? AND account_id=?",
                              (record_id, self.account_id))
        return next(r for r in self._publications(row['draft_id']) if r['record_id'] == record_id)
