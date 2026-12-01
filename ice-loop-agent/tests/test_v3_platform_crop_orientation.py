"""Offline author path from an EXIF-oriented preview to the exported package."""
import base64
import io
import json
from unittest.mock import patch

from PIL import Image

from ice_agent.documents.schema import DocumentError
from tests.test_v3_platform_drafts import Fixture, image


class TestOrientedCrops(Fixture):
    def photo(self, orientation, fmt='PNG'):
        # Four unequal-color quadrants distinguish flips as well as rotations.
        with Image.new('RGB', (120, 80), (218, 30, 26)) as photo:
            photo.paste((23, 180, 47), (60, 0, 120, 40))
            photo.paste((31, 62, 189), (0, 40, 60, 80))
            photo.paste((215, 192, 38), (60, 40, 120, 80))
            exif = Image.Exif()
            exif[274] = orientation
            encoded = io.BytesIO()
            photo.save(encoded, fmt, exif=exif)
        data = encoded.getvalue()
        return self.docs.import_image_bytes(data, '方向样图'), data

    def create(self, photos, platform, aspect):
        doc = self.docs.create({'kind': 'blank', 'title': '方向样稿'})
        nodes = [image(resource['resource_id'], str(index)) for index, resource in enumerate(photos)]
        saved = self.docs.save_working({'document_id': doc['document_id'], 'base_revision': 1,
                                        'content': {'schema': 1, 'doc': {'type': 'doc', 'content': nodes}}})
        draft = self.channels.draft_create({'document_id': doc['document_id'], 'base_revision': saved['revision'],
                                            'platform': platform, 'channel_id': self.alias(platform=platform)['channel_id']})
        return self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                         'fields': {'images': [{**i, 'aspect': aspect} for i in draft['images']]}})

    def export(self, draft, folder):
        target = self.root / folder
        ref = {k: draft[k] for k in ('draft_id', 'revision', 'fingerprint')}
        receipt = self.channels.export_package({**ref, 'destination': str(target)})
        manifest = json.loads((target / 'manifest.json').read_text('utf-8'))
        self.assertEqual(manifest['fingerprint'], draft['fingerprint'])
        verify = self.channels.verify_package({**ref, 'delivery_id': receipt['delivery_id']})
        self.assertEqual(verify['status'], 'intact')
        return target, manifest['images'], receipt

    def test_eight_png_orientations_match_visible_preview_pixels(self):
        photos = [self.photo(i)[0] for i in range(1, 9)]
        draft = self.create(photos, 'xiaohongshu', '3:4')
        previews = self.channels.images({'resource_ids': [p['resource_id'] for p in photos]})
        target, files, _ = self.export(draft, 'xhs')
        for orientation, (preview, record, status) in enumerate(zip(previews, files, draft['image_status']), 1):
            with self.subTest(orientation=orientation):
                source_size = (80, 120) if orientation >= 5 else (120, 80)
                box = (0, 6, 80, 113) if orientation >= 5 else (30, 0, 90, 80)
                thumb = base64.b64decode(preview['preview'].split(',')[1])
                with Image.open(io.BytesIO(thumb)) as visible, Image.open(target / record['file']) as result:
                    self.assertEqual(visible.size, source_size)
                    expected = visible.convert('RGB').crop(box)
                    self.assertEqual(result.size, expected.size)
                    self.assertEqual(result.convert('RGB').tobytes(), expected.tobytes())
                    self.assertIn(result.getexif().get(274), (None, 1))
                self.assertEqual((preview['width'], preview['height']), source_size)
                self.assertEqual((status['width'], status['height']), source_size)
                self.assertEqual(record['crop_box'], list(box))

    def test_legacy_phone_jpeg_cropped_and_original_in_same_douyin_package(self):
        from PIL import ImageChops, ImageStat
        asset, raw = self.photo(6, 'JPEG')
        asset.pop('exif_orientation', None)  # Pre-v3.41 asset metadata
        self.channels.assets.save_resource(asset)
        draft = self.create([asset, asset], 'douyin', '9:16')
        first, second = draft['images']
        draft = self.channels.draft_save({'draft_id': draft['draft_id'], 'revision': draft['revision'],
                                         'fields': {'images': [first, {**second, 'aspect': 'original'}]}})
        target, (crop, original), _ = self.export(draft, 'dy')
        self.assertEqual(crop['crop_box'], [6, 0, 74, 120])
        self.assertEqual((crop['width'], crop['height']), (68, 120))
        self.assertEqual(crop['source_orientation'], 6)
        self.assertEqual(crop['crop_space'], 'display_pixels')
        preview, = self.channels.images({'resource_ids': [asset['resource_id']]})
        with Image.open(io.BytesIO(base64.b64decode(preview['preview'].split(',')[1]))) as thumb:
            expected = thumb.convert('RGB').crop(tuple(crop['crop_box']))
        with Image.open(target / crop['file']) as actual:
            self.assertLess(max(ImageStat.Stat(ImageChops.difference(expected, actual)).mean), 4)
            self.assertIn(actual.getexif().get(274), (None, 1))
        self.assertEqual((target / original['file']).read_bytes(), raw)
        self.assertFalse(original['derived'])
        self.assertEqual(self.channels.assets.checked_path(asset).read_bytes(), raw)

    def test_only_affected_crops_invalidate_old_preview_and_preserve_history(self):
        rotated, raw = self.photo(2)
        plain, _ = self.photo(1)
        draft = self.create([rotated, plain], 'douyin', '1:1')
        ref = {k: draft[k] for k in ('draft_id', 'revision', 'fingerprint')}
        _, _, _, snap, _ = self.channels._frozen(ref)
        self.assertEqual(snap['images'][0]['crop_orientation'], 2)
        self.assertNotIn('crop_orientation', snap['images'][1])
        # Reproduce the old coordinate system and freeze a complete earlier package.
        def encoded_geometry(resource, path):
            return resource['width'], resource['height'], 1
        with patch('ice_agent.channels.service.display_geometry', encoded_geometry):
            old_draft = self.channels.draft_get(ref)
            _, old_files, history = self.export(old_draft, 'old')
        old_digest = old_draft['fingerprint']
        self.assertNotEqual(old_digest, draft['fingerprint'])
        with self.assertRaisesRegex(DocumentError, '刷新预览'):
            self.channels.export_package({**ref, 'fingerprint': old_digest, 'destination': str(self.root / 'stale')})
        self.assertFalse((self.root / 'stale').exists())
        _, new_files, _ = self.export(draft, 'current')
        self.assertNotEqual(new_files[0]['sha256'], old_files[0]['sha256'])
        self.assertEqual(new_files[1]['sha256'], old_files[1]['sha256'])
        check = self.channels.verify_package({'draft_id': draft['draft_id'], 'delivery_id': history['delivery_id']})
        self.assertEqual(check['status'], 'intact')
        self.assertEqual(self.channels.draft_get(ref)['deliveries'][1]['fingerprint'], old_digest)
        changed = self.channels.draft_save({**ref, 'fields': {'images': [
            {**draft['images'][0], 'aspect': 'original'}, draft['images'][1]]}})
        _, _, _, snapshot, _ = self.channels._frozen({k: changed[k] for k in ref})
        self.assertTrue(all('crop_orientation' not in i for i in snapshot['images']))
        with patch('ice_agent.channels.service.display_geometry', encoded_geometry):
            self.assertEqual(self.channels.draft_get(ref)['fingerprint'], changed['fingerprint'])
        self.assertEqual(self.channels.assets.checked_path(rotated).read_bytes(), raw)

    def test_webp_mirror_and_rotation(self):
        asset, _ = self.photo(7, 'WEBP')
        draft = self.create([asset], 'douyin', '1:1')
        target, (record,), _ = self.export(draft, 'webp')
        self.assertEqual(record['crop_box'], [0, 20, 80, 100])
        preview, = self.channels.images({'resource_ids': [asset['resource_id']]})
        with Image.open(io.BytesIO(base64.b64decode(preview['preview'].split(',')[1]))) as visible:
            expected = visible.convert('RGB').crop(tuple(record['crop_box']))
        with Image.open(target / record['file']) as actual:
            self.assertEqual((actual.format, actual.size), ('JPEG', (80, 80)))
            for point in ((12, 12), (68, 12), (12, 68), (68, 68)):
                self.assertTrue(all(abs(a - b) < 8 for a, b in zip(actual.getpixel(point), expected.getpixel(point))))

    def test_replaced_source_after_preview_commits_no_partial_package(self):
        asset, _ = self.photo(6)
        draft = self.create([asset], 'douyin', '3:4')
        ref = {k: draft[k] for k in ('draft_id', 'revision', 'fingerprint')}
        frozen = self.channels._frozen(ref)
        path = self.channels.assets.checked_path(asset)
        # The managed source changes between verifying the preview and decoding the crop.
        path.write_bytes(self.photo(2)[1])
        with patch.object(self.channels, '_frozen', return_value=frozen), self.assertRaisesRegex(DocumentError, '第 1 张'):
            self.channels.export_package({**ref, 'destination': str(self.root / 'changed')})
        self.assertEqual(list(self.root.glob('changed*')), [])
        self.assertEqual(self.channels.draft_get(ref)['deliveries'], [])
