"""Bound full-size pixel buffers across callers, without holding SQL/network locks.

Only pure image/file work belongs in this gate. Database writes and model IO
must happen outside it, since an image review can validate while holding SQL.
"""
import base64
import hashlib
import io
import threading
from functools import lru_cache, wraps

IMAGE_DECODE_GATE = threading.RLock()


def serialized_image_decode(function):
    @wraps(function)
    def bounded(*args, **kwargs):
        with IMAGE_DECODE_GATE:
            return function(*args, **kwargs)
    return bounded


def exif_orientation(image):
    value = image.getexif().get(274, 1)
    return value if isinstance(value, int) and 1 <= value <= 8 else 1


@lru_cache(maxsize=256)
@serialized_image_decode
def _legacy_geometry(checked_path, sha256):
    # The verified digest is part of the cache key. Only scalar metadata is retained.
    from PIL import Image
    data = checked_path.read_bytes()
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError('配图资源文件已改变，请重新导入')
    with Image.open(io.BytesIO(data)) as image:
        return image.width, image.height, exif_orientation(image)


def display_geometry(resource, checked_path):
    """Full-size dimensions in the displayed thumbnail's coordinate system."""
    width, height = resource.get('width'), resource.get('height')
    orientation = resource.get('exif_orientation')
    if None in (width, height, orientation):
        width, height, orientation = _legacy_geometry(checked_path, resource['sha256'])
    if orientation in (5, 6, 7, 8):
        width, height = height, width
    return width, height, orientation


@serialized_image_decode
def thumbnail_data_url(path):
    from PIL import Image, ImageOps
    with Image.open(path) as source:
        # Resize before copying/expanding full-size pixels. JPEG thumbnail() can also
        # use decoder draft scaling while the source remains lazily opened.
        orientation = exif_orientation(source)
        source.thumbnail((700, 1000) if orientation in (5, 6, 7, 8) else (1000, 700))
        with ImageOps.exif_transpose(source) as oriented:
            with oriented.convert('RGBA') as image:
                output = io.BytesIO()
                image.save(output,format='PNG')
    return 'data:image/png;base64,'+base64.b64encode(output.getvalue()).decode('ascii')
