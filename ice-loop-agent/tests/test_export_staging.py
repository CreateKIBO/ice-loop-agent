"""导出暂存公用模块：成功才提交、出错清理本次暂存、提交前目标被占用时拒绝且不动别人的目录。"""
from __future__ import annotations

import unittest

from ice_agent.documents.schema import DocumentError
from ice_agent.export.staging import OWNER_MARKER, checked_destination, owned_staging

from tests import temp_dir


class TestOwnedStaging(unittest.TestCase):
    def setUp(self):
        self.root = temp_dir('export-staging-')

    def test_commit_and_marker_removed(self):
        target = checked_destination(str(self.root / 'out'))
        with owned_staging(target) as staging:
            (staging / 'a.txt').write_text('ok', encoding='utf-8')
        self.assertEqual(sorted(p.name for p in target.iterdir()), ['a.txt'])
        self.assertFalse((target / OWNER_MARKER).exists())

    def test_error_cleans_only_own_staging(self):
        target = self.root / 'failed'
        neighbour = self.root / 'someone-else'
        neighbour.mkdir()
        with self.assertRaises(RuntimeError):
            with owned_staging(target) as staging:
                (staging / 'half.txt').write_text('x', encoding='utf-8')
                raise RuntimeError('写到一半')
        self.assertEqual([p.name for p in self.root.iterdir()], ['someone-else'])

    def test_destination_taken_before_commit(self):
        target = self.root / 'raced'
        with self.assertRaises(DocumentError):
            with owned_staging(target, DocumentError) as staging:
                (staging / 'a.txt').write_text('x', encoding='utf-8')
                target.mkdir()
                (target / 'theirs.txt').write_text('keep', encoding='utf-8')
        self.assertEqual([p.name for p in target.iterdir()], ['theirs.txt'])
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ['raced'])

    def test_checked_destination_rules(self):
        (self.root / 'exists').mkdir()
        for bad in ('', 'relative/path', str(self.root / 'exists'), None):
            with self.assertRaises(DocumentError):
                checked_destination(bad, DocumentError)


if __name__ == '__main__':
    unittest.main()
