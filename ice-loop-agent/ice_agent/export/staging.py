"""导出目录的安全暂存（文章图文包、平台图文包共用）。

流程：校验目标（绝对路径、非 C 盘、不经过链接、尚不存在）→ 在同级建 `<名称>-staging-<token>` 并写所有权标记 →
调用方写文件 → 提交前复核 → 改名为目标并删除标记。任何一步失败都只清理本次创建且身份未变的暂存目录，
不会删除别人的目录；目标目录已存在时拒绝覆盖。
"""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path
from typing import Iterator
from uuid import uuid4

from ..paths import assert_not_c_drive
from .bundle import _assert_no_links, _cleanup_owned_staging

OWNER_MARKER = '.ice-export-owner'


def checked_destination(value: object, error: type[Exception] = ValueError) -> Path:
    """校验界面经目录选择器得到的导出目标，返回规范化后的绝对路径。"""
    if not isinstance(value, str) or not value.strip():
        raise error('请先通过目录选择器选择导出位置')
    destination = Path(value)
    if not destination.is_absolute():
        raise error('导出目录必须使用绝对路径（请通过界面目录选择器获取）')
    assert_not_c_drive(destination)
    _assert_no_links(destination)
    destination = destination.resolve()
    if destination.exists():
        raise error('导出目录已存在；为避免覆盖请使用新的导出目录')
    return destination


@contextmanager
def owned_staging(destination: Path, error: type[Exception] = ValueError) -> Iterator[Path]:
    """产出暂存目录；with 块正常结束才提交为 destination，异常时清理暂存并原样抛出。"""
    token = uuid4().hex
    staging = destination.parent / (destination.name + '-staging-' + token)
    identity: tuple[int, int] | None = None
    try:
        destination.parent.mkdir(parents=True, exist_ok=True)
        _assert_no_links(destination.parent)
        staging.mkdir()
        stat = staging.stat()
        identity = (stat.st_dev, stat.st_ino)
        (staging / OWNER_MARKER).write_text(token, encoding='ascii')
        yield staging
        _assert_no_links(staging)
        if destination.exists():
            raise error('导出目录在提交前已存在，请选择新目录')
        staging.rename(destination)
        (destination / OWNER_MARKER).unlink()
    finally:
        if identity is not None:
            _cleanup_owned_staging(staging, destination.parent, token, identity)
