"""离线端到端：只凭原交付记录核对实际图文包。"""
import hashlib
import json
import os
from unittest import skipUnless

from ice_agent.application.channels import ChannelsHandler
from ice_agent.application.documents import DocumentsHandler
from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture


class TestPackageVerification(Fixture):
    def setUp(self):
        super().setUp()
        self.document, self.revision = self.tutorial()
        self.service._account = lambda: self.account

    def export(self, platform, name):
        channel = self.alias(platform=platform)
        draft = self.channels.draft_create({'platform': platform, 'document_id': self.document,
                                           'channel_id': channel['channel_id'], 'base_revision': self.revision})
        draft['images'][0]['aspect'] = '3:4'
        draft = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                          'fields': {'images': draft['images']}})
        args = {key: draft[key] for key in ('draft_id', 'revision', 'fingerprint')}
        folder = self.root / name
        result = self.channels.export_package({**args, 'destination': str(folder)})
        return folder, {**args, 'delivery_id': result['delivery_id']}

    def verify(self, args):
        return ChannelsHandler(self.service).handle('channels.verify_package', args)

    def test_each_platform_and_repeat_verification(self):
        for platform in ('douyin', 'xiaohongshu'):
            with self.subTest(platform=platform):
                folder, args = self.export(platform, platform)
                self.channels.draft_save({**args, 'fields': {'title': '后续工作副本'}})
                result = self.verify(args)
                self.assertEqual(result['status'], 'intact')
                self.assertEqual(result['matched'], sum(p.is_file() for p in folder.rglob('*')))
                title = folder / '标题.txt'
                original = title.read_bytes()
                title.write_bytes(bytes(len(original)))
                self.assertEqual(self.verify(args)['issues'], [{'kind': 'changed', 'path': '标题.txt'}])
                title.write_bytes(original)
                self.assertEqual(self.verify(args), result)

    def test_rewritten_manifest_cannot_hide_changes(self):
        folder, args = self.export('douyin', 'bundle')
        manifest = folder / 'manifest.json'
        meta = json.loads(manifest.read_bytes())
        image = meta['images'][0]['file']
        (folder / image).write_bytes(b'other')
        meta['files'][image] = hashlib.sha256(b'other').hexdigest()
        manifest.write_text(json.dumps(meta), encoding='utf-8')
        (folder / '作品描述.txt').unlink()
        (folder / '图片' / 'extra.png').write_bytes(b'extra')
        result = self.verify(args)
        self.assertEqual(result['status'], 'different')
        self.assertCountEqual([(i['kind'], i['path']) for i in result['issues']],
                              [('changed', image), ('changed', 'manifest.json'), ('missing', '作品描述.txt'),
                               ('extra', '图片/extra.png')])
        self.assertEqual((folder / image).read_bytes(), b'other')
        self.assertEqual(self.store.conn.execute('SELECT COUNT(*) FROM douyin_handoffs').fetchone()[0], 0)

    def test_extra_entries_are_bounded_and_not_traversed(self):
        folder, args = self.export('xiaohongshu', 'bundle')
        for n in range(21):
            nested = folder / str(n)
            nested.mkdir()
            (nested / 'inside.txt').write_bytes(b'unrelated')
        issues = self.verify(args)['issues']
        extras = [entry['path'] for entry in issues if entry['kind'] == 'extra']
        self.assertEqual(len(extras), 20)
        self.assertTrue(all(path.isdigit() for path in extras))
        self.assertIn({'kind': 'more_extra', 'path': '.'}, issues)

    def test_old_delivery_and_moved_folder(self):
        folder, args = self.export('xiaohongshu', 'bundle')
        folder.rename(self.root / 'elsewhere')
        self.assertEqual(self.verify(args)['status'], 'missing_directory')
        with self.store.transaction():
            self.store.conn.execute('UPDATE platform_deliveries SET package_evidence_json=NULL WHERE delivery_id=?',
                                    (args['delivery_id'],))
        self.assertEqual(self.verify(args)['status'], 'no_evidence')

    def test_relocated_package_uses_original_evidence_and_preserves_history(self):
        folder, args = self.export('xiaohongshu', 'bundle')
        original = self.verify(args)
        moved = folder.rename(self.root / 'relocated')
        handler = ChannelsHandler(self.service)
        selected = {**args, 'directory': str(moved), 'account_id': self.account['id']}

        def verify_selected(**changes):
            return handler.handle('channels.verify_package_at', {**selected, **changes})

        self.assertEqual(verify_selected(), original)
        self.assertEqual(self.verify(selected)['status'], 'missing_directory')
        (moved / '标题.txt').unlink()
        self.assertEqual(verify_selected()['issues'], [{'kind': 'missing', 'path': '标题.txt'}])
        self.assertEqual(self.store.conn.execute(
            'SELECT delivery_id,destination FROM platform_deliveries').fetchall()[0][:],
            (args['delivery_id'], str(folder)))
        for invalid in (None, '', 'relative', 1, str(moved / '..' / moved.name)):
            with self.subTest(invalid=invalid), self.assertRaisesRegex(DocumentError, '目录'):
                verify_selected(directory=invalid)
        with self.assertRaises(DocumentError):
            verify_selected(draft_id='other-draft')
        with self.assertRaises(ValueError):
            verify_selected(account_id='other-workspace')

    def test_same_snapshot_in_two_folders(self):
        first, args = self.export('douyin', 'first')
        second = self.channels.export_package({**args, 'destination': str(self.root / 'second')})
        self.assertEqual(args['fingerprint'], second['fingerprint'])
        (first / 'manifest.json').unlink()
        self.assertEqual(self.verify(args)['status'], 'different')
        self.assertEqual(self.verify({**args, 'delivery_id': second['delivery_id']})['status'], 'intact')

    def test_verify_historical_export_beyond_recent_list_while_archived(self):
        folder, args = self.export('douyin', 'earliest')
        newest = self.channels.export_package({**args, 'destination': str(self.root / 'newest')})
        for _ in range(30):
            self.channels.delivery_record({**args, 'kind': 'copy_text'})
        self.channels.draft_archive(args)
        draft = self.channels.draft_get(args)
        self.channels.account_archive({'channel_id': draft['channel_id']})
        self.assertNotIn(args['delivery_id'], {row['delivery_id'] for row in draft['deliveries']})
        documents = DocumentsHandler(self.service)
        scope = {'document_id': self.document, 'version_id': draft['source_version_id']}
        page = documents.handle('documents.version_deliveries', scope)
        self.assertNotIn(args['delivery_id'], {row['delivery_id'] for row in page['items']})
        older = documents.handle('documents.version_deliveries', {**scope, 'before': page['next_cursor']})
        old_row = next(row for row in older['items'] if row['delivery_id'] == args['delivery_id'])
        new_row = next(row for row in older['items'] if row['delivery_id'] == newest['delivery_id'])
        self.assertEqual(old_row['fingerprint'], new_row['fingerprint'])
        (folder / 'manifest.json').unlink()
        self.assertEqual(self.verify(old_row)['issues'], [{'kind': 'missing', 'path': 'manifest.json'}])
        self.assertEqual(self.verify(new_row)['status'], 'intact')
        moved = folder.rename(self.root / 'archive-relocated')
        selected = ChannelsHandler(self.service).handle('channels.verify_package_at', {**old_row, 'directory': str(moved)})
        self.assertEqual(selected['issues'], [{'kind': 'missing', 'path': 'manifest.json'}])
        self.account = {'id': 'another-workspace'}
        with self.assertRaises(DocumentError):
            self.verify(old_row)

    def test_synthetic_v35_upgrade_preserves_original_record(self):
        folder, args = self.export('douyin', 'bundle')
        with self.store.transaction():
            self.store.conn.execute('ALTER TABLE platform_deliveries DROP COLUMN package_evidence_json')
            self.store.conn.execute('DROP INDEX idx_platform_draft_request')
            self.store.conn.execute('ALTER TABLE platform_drafts DROP COLUMN creation_request_hash')
            self.store.conn.execute('ALTER TABLE platform_drafts DROP COLUMN creation_request_id')
            self.store.conn.execute('DROP TABLE platform_split_receipts')
            self.store.conn.execute('DELETE FROM schema_migrations WHERE version>35')
            self.store.conn.execute('PRAGMA user_version=35')
        self.assertEqual(self.verify(args)['status'], 'no_evidence')
        row = self.store.conn.execute('SELECT fingerprint,destination FROM platform_deliveries WHERE delivery_id=?',
                                      (args['delivery_id'],)).fetchone()
        self.assertEqual(tuple(row), (args['fingerprint'], str(folder)))
        new = self.channels.export_package({**args, 'destination': str(self.root / 'new')})
        self.assertEqual(self.verify({**args, 'delivery_id': new['delivery_id']})['status'], 'intact')

    def test_corrupt_or_unusable_local_evidence(self):
        _, args = self.export('xiaohongshu', 'bundle')
        for data in ('{', '{}', '{"manifest.json":null}', json.dumps({
                'manifest.json': {'size': 0, 'sha256': '0' * 64}, '../outside': {'size': 0, 'sha256': '0' * 64}})):
            with self.store.transaction():
                self.store.conn.execute('UPDATE platform_deliveries SET package_evidence_json=? WHERE delivery_id=?',
                                        (data, args['delivery_id']))
            self.assertEqual(self.verify(args)['status'], 'invalid_evidence')

    def test_requires_matching_workspace_draft_and_export(self):
        folder, args = self.export('douyin', 'first')
        second, other = self.export('douyin', 'second')
        (folder / '标题.txt').unlink()
        self.assertEqual(self.verify({**args, 'destination': str(second)})['status'], 'different')
        copied = self.channels.delivery_record({**args, 'kind': 'copy_text'})
        for wrong in ({'delivery_id': copied['delivery_id']}, {'draft_id': other['draft_id']}):
            with self.assertRaises(DocumentError):
                self.verify({**args, **wrong})
        self.service._account = lambda: {'id': 'other'}
        with self.assertRaises(DocumentError):
            self.verify(args)

    @skipUnless(os.name == 'posix', 'Linux symlink and FIFO fixtures')
    def test_unsafe_paths_and_unexpected_directories(self):
        folder, args = self.export('douyin', 'bundle')
        images = folder / '图片'
        elsewhere = self.root / 'outside'
        images.rename(elsewhere)
        images.symlink_to(elsewhere, target_is_directory=True)
        title = folder / '标题.txt'
        title.unlink()
        os.mkfifo(title)
        (folder / 'extra').symlink_to(elsewhere, target_is_directory=True)
        issues = self.verify(args)['issues']
        self.assertCountEqual([(i['kind'], i['path']) for i in issues],
                              [('unsafe', '图片'), ('unsafe', '标题.txt'), ('extra', 'extra')])
        moved = self.root / 'moved'
        folder.rename(moved)
        folder.symlink_to(moved, target_is_directory=True)
        self.assertEqual(self.verify(args)['status'], 'unsafe_directory')
        alternate = ChannelsHandler(self.service).handle('channels.verify_package_at', {**args, 'directory': str(folder)})
        self.assertEqual(alternate['status'], 'unsafe_directory')
