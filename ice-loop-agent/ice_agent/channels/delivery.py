"""交付与作品登记：复制/导出时冻结快照（导出 = 所见），图文包经安全暂存提交；作品由作者登记（user_registered）。"""
from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
from datetime import datetime
from pathlib import Path

from ..documents.schema import DocumentError
from ..domain.types import new_id, now_iso, sha256_json
from ..image_memory import serialized_image_decode
from . import common, platforms
from .common import IMAGE_SUFFIX, safe_file_name

DELIVERY_PAGE_SIZE = 30


class DeliveryMixin:

    # ============================================================ 交付
    def _frozen(self, params: dict) -> tuple[dict, dict, list[dict], dict, str]:
        """按预览时的修订号与指纹重建快照；不一致就拒绝（导出 = 所见）。"""
        draft = self._row(params.get('draft_id'))
        if draft['state'] != 'active':
            raise DocumentError('平台稿已归档，请先恢复后再交付')
        if params.get('revision') != draft['revision']:
            raise DocumentError('平台稿已更新，请等待保存完成并刷新预览后再交付')
        channel = self._channel(draft['channel_id'])
        resolved = self._resolve(draft['images'])
        snap = common.snapshot(draft, channel, resolved, platforms.get(draft['platform']),
                               self.rules_for(draft['platform'], draft['channel_id']))
        digest = common.fingerprint(snap)
        if params.get('fingerprint') != digest:
            raise DocumentError('预览已过期（图片或内容有变化），请刷新预览后再交付')
        return draft, channel, resolved, snap, digest

    def _record(self, draft: dict, snap: dict, digest: str, kind: str, destination: str = '',
                evidence: dict | None = None) -> str:
        delivery_id = new_id('pdlv')
        with self.store.transaction():
            self.conn.execute('INSERT INTO platform_deliveries (delivery_id,account_id,document_id,draft_id,draft_revision,'
                              'platform,channel_id,source_version_id,kind,fingerprint,snapshot_json,destination,created_at,'
                              'package_evidence_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (delivery_id, self.account_id, draft['document_id'], draft['draft_id'], draft['revision'],
                               draft['platform'], draft['channel_id'], draft['source_version_id'], kind, digest,
                               json.dumps(snap, ensure_ascii=False), destination, now_iso(),
                               json.dumps(evidence, ensure_ascii=False) if evidence is not None else None))
        return delivery_id

    def copy_payload(self, params: dict) -> dict:
        mode = params.get('mode')
        if mode not in ('title', 'text'):
            raise DocumentError('复制类型无效')
        _draft, _channel, _resolved, snap, digest = self._frozen(params)
        text = snap['title'] if mode == 'title' else common.compose_text(snap['body'], snap['topics'])
        return {'text': text, 'fingerprint': digest}

    def delivery_record(self, params: dict) -> dict:
        if params.get('kind') != 'copy_text':
            raise DocumentError('交付记录类型无效')
        draft, _channel, _resolved, snap, digest = self._frozen(params)
        return {'delivery_id': self._record(draft, snap, digest, 'copy_text'), 'fingerprint': digest, 'document_id': draft['document_id']}

    def export_package(self, params: dict) -> dict:
        from ..export.bundle import _file_sha256
        from ..export.staging import checked_destination, owned_staging
        destination = checked_destination(params.get('destination'), DocumentError)
        draft, channel, resolved, snap, digest = self._frozen(params)
        spec = platforms.get(draft['platform'])
        blocking = [i for i in common.check(draft, resolved, spec, self.rules_for(draft['platform'], draft['channel_id']))
                    if i['severity'] == 'error']
        if blocking:
            raise DocumentError('还不能导出：' + '；'.join(i['message'] for i in blocking))
        files = []
        evidence = {}
        with owned_staging(destination, DocumentError) as staging:
            image_dir = staging / '图片'
            image_dir.mkdir()
            for position, (image, item) in enumerate(zip(draft['images'], resolved), start=1):
                label = '封面' if position == 1 else safe_file_name(image['caption'] or '图片')
                record = {'position': position, 'resource_id': image['resource_id'], 'aspect': image['aspect'],
                          'source_sha256': item['sha256'], 'source_mime': item['mime'], 'cover': position == 1}
                box = common.crop_box(item['width'], item['height'], image['aspect'])
                if box is None:
                    name = f'{position:02d}-{label}{IMAGE_SUFFIX[item["mime"]]}'
                    shutil.copyfile(item['path'], image_dir / name)  # 原图字节，不重压缩
                    record.update(derived=False)
                else:
                    name, size = self._crop(item, box, image_dir, f'{position:02d}-{label}', position)
                    record.update(derived=True, crop_box=list(box), width=size[0], height=size[1],
                                  crop_space='display_pixels', source_orientation=item['orientation'])
                record.update(file='图片/' + name, sha256=_file_sha256(image_dir / name))
                if not record['derived'] and record['sha256'] != item['sha256']:
                    raise DocumentError(f'第 {position} 张图片复制后校验失败')
                files.append(record)
                evidence[record['file']] = {'sha256': record['sha256'], 'size': (image_dir / name).stat().st_size}
            for name, text in spec.export_texts(draft).items():
                data = text.encode('utf-8')
                (staging / name).write_bytes(data)
                evidence[name] = {'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data)}
            manifest = {'format': spec.package_version, 'platform': draft['platform'], 'fingerprint': digest,
                        'rules_version': snap['rules_version'], 'exported_at': now_iso(),
                        'workspace_account_id': self.account_id,
                        'channel': {'channel_id': channel['channel_id'], 'display_name': channel['display_name'],
                                    'verified': False, 'note': '本地别名：请在创作者后台手动核对当前登录的账号'},
                        'draft': {'draft_id': draft['draft_id'], 'revision': draft['revision']},
                        'source': {'document_id': draft['document_id'], 'version_id': draft['source_version_id'],
                                   'content_hash': draft['source_content_hash']},
                        'images': files, 'notices': draft['notices'], 'files': {name: item['sha256'] for name, item in evidence.items()},
                        'note': '导出不等于已发表；在创作者后台发表后，请回到应用登记作品链接与时间。'}
            data = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
            (staging / 'manifest.json').write_bytes(data)
            evidence['manifest.json'] = {'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data)}
        delivery_id = self._record(draft, snap, digest, 'export', str(destination), evidence)
        return {'destination': str(destination), 'delivery_id': delivery_id, 'fingerprint': digest, 'document_id': draft['document_id'],
                'images': len(files), 'derived_images': sum(1 for f in files if f['derived'])}

    @staticmethod
    @serialized_image_decode
    def _crop(item: dict, box: tuple, folder: Path, stem: str, position: int) -> tuple[str, tuple[int, int]]:
        """裁切输出派生文件；原图保持不变。PNG 保持 PNG，其余输出高质量 JPEG。"""
        from PIL import Image, ImageOps
        # Verify the exact bytes the decoder will consume, even if the asset changes mid-export.
        with item['path'].open('rb') as stream:
            data = stream.read(item['size'] + 1)
        if hashlib.sha256(data).hexdigest() != item['sha256']:
            raise DocumentError(f'第 {position} 张图片在导出期间发生变化，请重新导出')
        with Image.open(io.BytesIO(data)) as source:
            if item['orientation'] != 1:
                ImageOps.exif_transpose(source, in_place=True)
            cropped = source.crop(box)
            if item['mime'] == 'image/png':
                name = stem + '.png'
                cropped.save(folder / name, 'PNG', optimize=True)
            else:
                name = stem + '.jpg'
                cropped.convert('RGB').save(folder / name, 'JPEG', quality=92)
            return name, cropped.size

    def verify_package(self, params: dict) -> dict:
        return self._verify_package(params)

    def verify_package_at(self, params: dict) -> dict:
        directory = params.get('directory')
        if not isinstance(directory, str) or '\x00' in directory:
            raise DocumentError('请选择有效的本地图文包目录')
        root = Path(directory)
        if not root.is_absolute() or '..' in root.parts:
            raise DocumentError('请选择有效的本地图文包目录')
        return self._verify_package(params, root)

    def _verify_package(self, params: dict, directory: Path | None = None) -> dict:
        from .package_verification import verify
        row = self.conn.execute(
            "SELECT destination,package_evidence_json FROM platform_deliveries"
            " WHERE account_id=? AND draft_id=? AND delivery_id=? AND kind='export'",
            (self.account_id, params.get('draft_id'), params.get('delivery_id'))).fetchone()
        if not row:
            raise DocumentError('当前工作区没有这份稿件的图文包交付记录')
        if row['package_evidence_json'] is None:
            return {'status': 'no_evidence', 'matched': 0, 'issues': []}
        return verify(directory if directory is not None else Path(row['destination']), row['package_evidence_json'])

    def draft_deliveries(self, params: dict) -> dict:
        draft = self._row(params.get('draft_id'))
        return self._delivery_page(draft['draft_id'], params.get('before'))

    def _deliveries(self, draft_id: str) -> list[dict]:
        return self._delivery_page(draft_id)['items']

    def _delivery_page(self, draft_id: str, before: str | None = None) -> dict:
        scope = 'account_id=? AND draft_id=?'
        params = (self.account_id, draft_id)
        if before is not None:
            cursor = self.conn.execute(
                'SELECT created_at, rowid FROM platform_deliveries WHERE ' + scope + ' AND delivery_id=?',
                (*params, before),
            ).fetchone() if isinstance(before, str) else None
            if cursor is None:
                raise DocumentError('交付分页位置无效，请重新展开交付记录')
            scope += ' AND (created_at, rowid) < (?, ?)'
            params = (*params, *cursor)
        rows = self.conn.execute(
            'SELECT delivery_id, draft_revision, kind, fingerprint, source_version_id, destination, created_at,'
            ' channel_id, snapshot_json FROM platform_deliveries WHERE ' + scope +
            ' ORDER BY created_at DESC, rowid DESC LIMIT ?', (*params, DELIVERY_PAGE_SIZE + 1),
        ).fetchall()
        items = []
        for row in rows[:DELIVERY_PAGE_SIZE]:
            value = {k: row[k] for k in row.keys() if k != 'snapshot_json'}
            snap = json.loads(row['snapshot_json'])
            value.update(channel_name=snap.get('channel_name', ''), title=snap.get('title', ''), images=len(snap.get('images') or []))
            items.append(value)
        return {'items': items, 'next_cursor': items[-1]['delivery_id'] if len(rows) > DELIVERY_PAGE_SIZE else None}

    # ============================================================ 作品登记
    def _publications(self, draft_id: str) -> list[dict]:
        rows = self.conn.execute('SELECT * FROM platform_publications WHERE account_id=? AND draft_id=?'
                                 ' ORDER BY published_at DESC, rowid DESC', (self.account_id, draft_id)).fetchall()
        return [{k: r[k] for k in r.keys() if k != 'account_id'} for r in rows]

    def publication_register(self, params: dict) -> dict:
        request_id = params.get('request_id')
        delivery_id = params.get('delivery_id')
        published_at = params.get('published_at')
        if delivery_id is not None and not isinstance(delivery_id, str):
            raise DocumentError('交付记录与平台稿不一致')
        if 'request_id' in params:
            if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}', request_id):
                raise DocumentError('登记请求标识无效')
            if not delivery_id or not isinstance(published_at, str) or not published_at:
                raise DocumentError('请指定本次登记的交付和发表时间')
        url = params.get('url', '')
        if not isinstance(url, str) or len(url) > 2000 or (url.strip() and not url.strip().startswith(('https://', 'http://'))):
            raise DocumentError('作品链接需为 http(s) 地址，可留空')
        published_at = published_at or now_iso()
        try:
            datetime.fromisoformat(str(published_at))
        except ValueError:
            raise DocumentError('发表时间格式无效') from None
        note = params.get('note', '')
        if not isinstance(note, str) or len(note) > 500:
            raise DocumentError('备注最多 500 字')
        # Older callers may omit the delivery. Resolve their latest receipt under the same write lock.
        record_id = 'ppub-' + sha256_json([self.account_id, request_id]) if request_id else new_id('ppub')
        with self.store.transaction():
            draft = self._row(params.get('draft_id'))
            scope = 'SELECT delivery_id, channel_id FROM platform_deliveries WHERE account_id=? AND draft_id=?'
            args = (self.account_id, draft['draft_id'])
            if not delivery_id:
                delivery = self.conn.execute(scope + ' ORDER BY created_at DESC, rowid DESC LIMIT 1', args).fetchone()
            else:
                delivery = self.conn.execute(scope + ' AND delivery_id=?', (*args, delivery_id)).fetchone()
            if not delivery:
                raise DocumentError('交付记录与平台稿不一致' if delivery_id else '这份平台稿还没有复制或导出过，请先交付再登记作品')
            fields = {'draft_id': draft['draft_id'], 'delivery_id': delivery['delivery_id'], 'url': url.strip(),
                      'published_at': str(published_at), 'note': note.strip()}
            lookup = 'SELECT * FROM platform_publications WHERE account_id=? AND record_id=?'
            key = (self.account_id, record_id)
            existing = self.conn.execute(lookup, key).fetchone() if request_id else None
            if existing:
                if any(existing[k] != v for k, v in fields.items()):
                    raise DocumentError('同一登记请求的交付或填写内容已变化，请核对原登记')
                return {**{k: existing[k] for k in existing.keys() if k != 'account_id'}, 'replayed': True}
            self.conn.execute('INSERT INTO platform_publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
                              (record_id, self.account_id, draft['document_id'], fields['draft_id'], fields['delivery_id'],
                               draft['platform'], delivery['channel_id'], fields['url'], fields['published_at'], fields['note'],
                               'user_registered', 'active', now_iso()))
            row = self.conn.execute(lookup, key).fetchone()
            return {k: row[k] for k in row.keys() if k != 'account_id'}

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
