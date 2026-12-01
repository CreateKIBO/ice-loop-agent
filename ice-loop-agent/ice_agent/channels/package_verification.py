"""Compare one recorded export to its local files. Never take paths from the on-disk manifest."""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from collections import defaultdict
from pathlib import Path

from ..export.bundle import _assert_no_links


def _linked(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _file_status(path: Path, expected: dict) -> str:
    try:
        _assert_no_links(path.parent)
        before = path.lstat()
        if _linked(before) or not stat.S_ISREG(before.st_mode):
            return 'unsafe'
        if before.st_size != expected['size']:
            return 'changed'
        flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0) | getattr(os, 'O_BINARY', 0)
        with os.fdopen(os.open(path, flags), 'rb') as stream:
            opened = os.fstat(stream.fileno())
            if not os.path.samestat(before, opened) or not stat.S_ISREG(opened.st_mode):
                return 'unsafe'
            digest = hashlib.sha256()
            left = expected['size']
            while left:
                block = stream.read(min(left, 1024 * 1024))
                if not block:
                    return 'changed'
                digest.update(block)
                left -= len(block)
            if stream.read(1) or digest.hexdigest() != expected['sha256']:
                return 'changed'
            _assert_no_links(path.parent)
            after = path.lstat()
            if not os.path.samestat(opened, after) or before.st_mtime_ns != after.st_mtime_ns:
                return 'changed'
        return 'matched'
    except FileNotFoundError:
        return 'missing'
    except OSError:
        return 'unreadable'


def verify(root: Path, evidence_json: str) -> dict:
    result = {'status': 'intact', 'matched': 0, 'issues': []}
    # Each platform currently emits top-level texts and one image directory.
    try:
        evidence = json.loads(evidence_json)
    except (ValueError, TypeError):
        evidence = None
    invalid = {**result, 'status': 'invalid_evidence'}
    if not isinstance(evidence, dict) or 'manifest.json' not in evidence:
        return invalid
    directories = defaultdict(dict)
    for relative, expected in evidence.items():
        directory, _, name = relative.rpartition('/')
        if (directory not in ('', '图片') or relative.startswith('/') or name in ('', '.', '..')
                or re.search(r'[<>:"\\|?*\x00-\x1f]', name)
                or not isinstance(expected, dict) or type(expected.get('size')) is not int or expected['size'] < 0
                or not isinstance(expected.get('sha256'), str) or not re.fullmatch('[0-9a-f]{64}', expected['sha256'])):
            return invalid
        directories[directory][name] = expected
    folders = set(directories) - {''}

    def issue(kind: str, relative: str) -> None:
        result['status'] = 'different'
        result['issues'].append({'kind': kind, 'path': relative})

    if not root.is_absolute() or str(root).startswith(('//', '\\\\')):
        return {**result, 'status': 'unsafe_directory'}
    for folder, expected in sorted(directories.items()):
        path = root / folder
        try:
            _assert_no_links(path.parent)
            before = path.lstat()
            if _linked(before) or not stat.S_ISDIR(before.st_mode):
                if not folder:
                    return {**result, 'status': 'unsafe_directory'}
                issue('unsafe', folder)
                continue
            for name, item in sorted(expected.items()):
                kind = _file_status(path / name, item)
                if kind == 'matched':
                    result['matched'] += 1
                else:
                    issue(kind, (Path(folder) / name).as_posix())
            allowed = set(expected) if folder else set(expected) | folders
            extras = 0
            _assert_no_links(path)
            with os.scandir(path) as entries:
                for entry in entries:
                    if entry.name in allowed:
                        continue
                    if extras == 20:
                        issue('more_extra', folder or '.')
                        break
                    issue('extra', (Path(folder) / entry.name).as_posix())
                    extras += 1
            if not os.path.samestat(before, path.lstat()):
                issue('changed', folder or '.')
        except FileNotFoundError:
            if not folder:
                return {**result, 'status': 'missing_directory'}
            issue('missing', folder)
        except OSError:
            if not folder:
                return {**result, 'status': 'unreadable_directory'}
            issue('unreadable', folder)
    return result
