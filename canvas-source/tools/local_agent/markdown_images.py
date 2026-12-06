"""Source-bound, image-only reads for Markdown previews; no sibling file grants."""
import base64
import io
import ntpath
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET

from PIL import Image

from .artifact_access import file_identity, open_registered_file
from .direct_path_metadata import inspect_path
from .workspace import DOWNLOAD_LIMIT
from .markdown_sources import markdown_source


def resolve_image_reference(source, reference):
    if not isinstance(reference, str) or not reference or len(reference) > 8192:
        raise ValueError('图片地址无效。')
    if re.search(r'[\x00-\x1f\x7f]', reference) or re.search(r'%(?![0-9a-fA-F]{2})', reference):
        raise ValueError('图片地址无效。')
    value = re.split(r'[?#]', reference, maxsplit=1)[0]
    if re.match(r'^[A-Za-z]:[\\/]', value):
        path = unquote(value, encoding='utf-8', errors='strict')
    else:
        parts = urlsplit(value)
        if parts.scheme == 'file':
            if parts.netloc not in ('', 'localhost'):
                raise ValueError('此主机不支持网络图片路径。')
            path = unquote(parts.path, encoding='utf-8', errors='strict')
            if re.match(r'^/[A-Za-z]:/', path):
                path = path[1:]
        elif parts.scheme or parts.netloc:
            raise ValueError('此入口只读取本地图片。')
        else:
            path = unquote(parts.path, encoding='utf-8', errors='strict')
    if not path or re.search(r'[\x00-\x1f\x7f]', path) or path.startswith(('\\\\', '//')):
        raise ValueError('图片路径无效。')
    if path.startswith('/'):
        raise ValueError('此 POSIX 图片路径不属于当前 Windows 主机。')
    if not ntpath.isabs(path):
        path = ntpath.join(str(source.parent), path)
    return Path(ntpath.normpath(path))


def image_mime(raw):
    # Preserve exact image bytes. A .png suffix cannot turn arbitrary text into
    # a resource read, and SVG is returned only to an image element, never HTML.
    try:
        with Image.open(io.BytesIO(raw)) as image:
            mime = Image.MIME.get(image.format)
            image.verify()
        if mime and mime.startswith('image/'):
            return mime
    except Image.DecompressionBombError:
        raise ValueError('图片像素尺寸过大，请在本地查看。') from None
    except (OSError, ValueError, SyntaxError):
        pass
    if b'<!DOCTYPE' in raw.upper() or b'<!ENTITY' in raw.upper():
        raise ValueError('图片内容无法安全显示。')
    try:
        element = ET.fromstring(raw)
    except (ET.ParseError, ValueError):
        raise ValueError('此资源不是可识别的图片。') from None
    if element.tag not in ('svg', '{http://www.w3.org/2000/svg}svg'):
        raise ValueError('此资源不是可识别的图片。')
    return 'image/svg+xml'


class MarkdownImages:
    def __init__(self, workspace, folders, direct_paths):
        self.workspace, self.folders, self.direct_paths = workspace, folders, direct_paths
        self.service = workspace.service

    def read(self, owner, conversation_id, source, reference, revision, cancel=None):
        def current():
            if cancel is not None and cancel.is_set():
                raise ValueError('图片读取已取消。')
        current()
        with markdown_source(self.workspace, self.folders, self.direct_paths, owner,
                conversation_id, source, revision, current) as (path, binding, verify):
            target = resolve_image_reference(path, reference)
            metadata = inspect_path(str(target), self.direct_paths.policy)
            if not metadata or metadata.get('kind') != 'file' or Path(metadata['absolute_path']) != target:
                raise ValueError('图片文件不存在或已改变。')
            if metadata['identity']['st_size'] > DOWNLOAD_LIMIT:
                raise ValueError('图片超过 50 MiB，请在本地查看。')
            with open_registered_file(target, metadata['identity']) as stream:
                raw = stream.read(DOWNLOAD_LIMIT + 1)
                if len(raw) > DOWNLOAD_LIMIT:
                    raise ValueError('图片超过 50 MiB，请在本地查看。')
                mime = image_mime(raw)
            verify()
            return {'reference': reference, 'source_revision': revision, 'mime_type': mime,
                    'size': len(raw), 'contents_base64': base64.b64encode(raw).decode('ascii')}
