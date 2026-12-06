"""Optional image icons from saved custom-handler records, never launch inputs.

Only the backend passes configuredIcon here. Missing/invalid images return None
so consumers retain the packaged VS Code fallback and the handler stays usable.
"""
from __future__ import annotations

import base64
from contextlib import ExitStack
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
from urllib.parse import unquote, urlsplit
import xml.etree.ElementTree as ET

if __name__ == '__main__' and not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    __package__ = 'tools.local_agent'

from .artifact_access import _windows_open, file_identity, open_registered_file, validate_local_artifact
from .file_target_icons import _png

INPUT_LIMIT = 2 * 1024 * 1024
PIXEL_LIMIT = 4_000_000
SVG_LIMIT = 256 * 1024
SVG_TIMEOUT = 5
_APPS = frozenset(('android-studio.png', 'antigravity.png', 'cmder.png', 'cursor.png',
    'file-explorer.png', 'intellij.png', 'microsoft-terminal.png', 'phpstorm.png',
    'pycharm.png', 'rider.png', 'sublime-text.png', 'terminal.png', 'vscode-insiders.png',
    'vscode.png', 'webstorm.png', 'webstorm.svg', 'zed.png', 'bbedit.png', 'devin.svg',
    'emacs.png', 'finder.png', 'ghostty.png', 'goland.png', 'iterm2.png', 'kitty.png',
    'rustrover.png', 'textmate.png', 'warp.png', 'windsurf.png', 'xcode.png'))
_MIMES = {'png': 'PNG', 'jpeg': 'JPEG', 'jpg': 'JPEG', 'gif': 'GIF', 'webp': 'WEBP',
          'bmp': 'BMP', 'x-icon': 'ICO', 'vnd.microsoft.icon': 'ICO'}
_SVG_NS = 'http://www.w3.org/2000/svg'
_XLINK_NS = 'http://www.w3.org/1999/xlink'
_FRAGMENT = re.compile(r'#[A-Za-z_][A-Za-z0-9_.:-]*\Z')
_CSS_URL = re.compile(r'url\(\s*([\"\']?)(#[A-Za-z_][A-Za-z0-9_.:-]*)\1\s*\)', re.I)


def _read_file(value):
    path = validate_local_artifact(value)
    identity = file_identity(path.stat())
    if not 0 < identity['st_size'] <= INPUT_LIMIT:
        raise ValueError('Icon exceeds input limit')
    with open_registered_file(path, identity) as source:
        data = source.read(INPUT_LIMIT + 1)
        if (len(data) != identity['st_size'] or file_identity(os.fstat(source.fileno())) != identity
                or file_identity(validate_local_artifact(path).stat()) != identity):
            raise ValueError('Icon changed while reading')
    return data, path.suffix.lower()


def _data_image(value):
    match = re.fullmatch(r'data:image/([a-z.+-]+);base64,([A-Za-z0-9+/=]+)', value, re.I)
    if not match or match[1].lower() not in _MIMES or len(match[2]) > (INPUT_LIMIT + 2) // 3 * 4:
        raise ValueError('Unsupported icon data')
    data = base64.b64decode(match[2], validate=True)
    if not data or len(data) > INPUT_LIMIT:
        raise ValueError('Icon exceeds input limit')
    return data, _MIMES[match[1].lower()]


def _raster(data, expected=None):
    from PIL import Image, ImageOps
    if data.startswith(b'\0\0\1\0'):
        # Pillow ICO opens (and loads) its selected embedded bitmap immediately.
        # Validate every embedded size first instead of relying on the outer ICO
        # directory's one-byte width/height to bound that early allocation.
        count = int.from_bytes(data[4:6], 'little')
        if not 0 < count <= 256 or len(data) < 6 + count * 16:
            raise ValueError('Invalid ICO directory')
        for index in range(count):
            start = 6 + index * 16
            width, height = data[start] or 256, data[start + 1] or 256
            size, offset = struct.unpack_from('<II', data, start + 8)
            body = data[offset:offset + size]
            if offset < 6 + count * 16 or len(body) != size:
                raise ValueError('Invalid ICO image')
            if body.startswith(b'\x89PNG\r\n\x1a\n'):
                with Image.open(io.BytesIO(body), formats=['PNG']) as embedded:
                    actual = embedded.size
            elif len(body) >= 12 and int.from_bytes(body[:4], 'little') == 12:
                x, y = struct.unpack_from('<HH', body, 4)
                actual = (x, y // 2) if y % 2 == 0 else (0, 0)
            elif len(body) >= 40 and int.from_bytes(body[:4], 'little') in {40, 52, 56, 64, 108, 124}:
                x, y = struct.unpack_from('<ii', body, 4)
                actual = (x, y // 2) if y % 2 == 0 else (0, 0)
            else:
                raise ValueError('Invalid ICO bitmap')
            if actual != (width, height):
                raise ValueError('ICO dimensions disagree')
    with Image.open(io.BytesIO(data), formats=list(set(_MIMES.values()))) as source:
        if (expected is not None and source.format != expected or
                not 0 < source.width <= 8192 or not 0 < source.height <= 8192 or
                source.width * source.height > PIXEL_LIMIT):
            raise ValueError('Unsupported icon image')
        # A menu icon is static. Decode only the first frame, never play animation.
        source.seek(0)
        image = ImageOps.exif_transpose(source).convert('RGBA')
        image.thumbnail((32, 32), Image.Resampling.LANCZOS)
        canvas = Image.new('RGBA', (32, 32))
        canvas.paste(image, ((32 - image.width) // 2, (32 - image.height) // 2))
        return _png(canvas.tobytes())


def _css(value):
    # No CSS escape, import, or external URL can reach the native image resolver.
    # Internal paint/clip/filter references remain useful for ordinary SVG icons.
    if '\\' in value or '@' in value:
        raise ValueError('External SVG styling is unsupported')
    remaining = _CSS_URL.sub('', value)
    if re.search(r'url\s*\(', remaining, re.I):
        raise ValueError('External SVG resource is unsupported')


def _safe_svg(data):
    if len(data) > SVG_LIMIT:
        raise ValueError('SVG exceeds input limit')
    text = data.decode('utf-8-sig')
    if re.search(r'<!\s*(?:DOCTYPE|ENTITY)', text, re.I):
        raise ValueError('SVG declarations are unsupported')
    root = ET.fromstring(text)
    if root.tag != '{' + _SVG_NS + '}svg':
        raise ValueError('Invalid SVG root')
    nodes = list(root.iter())
    if len(nodes) > 4096:
        raise ValueError('SVG exceeds element limit')
    for node in nodes:
        if not isinstance(node.tag, str) or not node.tag.startswith('{' + _SVG_NS + '}'):
            raise ValueError('Unsupported SVG namespace')
        tag = node.tag.split('}', 1)[1]
        if tag in {'script', 'foreignObject', 'animate', 'animateMotion', 'animateTransform', 'set'}:
            raise ValueError('Active SVG content is unsupported')
        if tag == 'style':
            _css(''.join(node.itertext()))
        for key, value in list(node.attrib.items()):
            local = key.rsplit('}', 1)[-1]
            if local.lower().startswith('on') or key == '{http://www.w3.org/XML/1998/namespace}base':
                raise ValueError('Active SVG attribute is unsupported')
            if local == 'href':
                if key not in {'href', '{' + _XLINK_NS + '}href'}:
                    raise ValueError('Unsupported SVG reference')
                if _FRAGMENT.fullmatch(value):
                    continue
                if tag in {'image', 'feImage'} and value.lower().startswith('data:'):
                    raster, mime = _data_image(value)
                    png = _raster(raster, mime)
                    node.set(key, 'data:image/png;base64,' + base64.b64encode(png).decode('ascii'))
                    continue
                raise ValueError('External SVG reference is unsupported')
            _css(value)
    # Serialize the inert parsed tree: XML PIs/comments cannot reach resvg.
    return ET.tostring(root, encoding='unicode')


def _svg(data):
    text = _safe_svg(data)
    result = subprocess.run([sys.executable, '-I', '-B', str(Path(__file__).resolve()), '--svg-worker'],
        input=text.encode('utf-8'), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=SVG_TIMEOUT, check=True,
        creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if len(result.stdout) > 65536:
        raise ValueError('SVG output exceeds limit')
    return _raster(result.stdout, 'PNG')


def _file_url(value):
    url = urlsplit(value)
    if (url.scheme.lower() != 'file' or url.netloc.lower() not in {'', 'localhost'}
            or url.query or url.fragment or re.search(r'%(?![0-9a-fA-F]{2})', url.path)):
        raise ValueError('Invalid local icon URL')
    path = unquote(url.path, encoding='utf-8', errors='strict')
    if os.name == 'nt' and re.match(r'^/[A-Za-z]:/', path):
        path = path[1:]
    return path


def icon_for_target(target):
    """Return the image from an internal saved custom target, or its fallback signal."""
    if (not isinstance(target, dict) or not isinstance(target.get('id'), str) or
            not re.fullmatch(r'custom:[A-Za-z0-9][A-Za-z0-9._-]{0,63}', target['id'])):
        return None
    value = target.get('configuredIcon')
    if not isinstance(value, str) or not value or len(value) > (INPUT_LIMIT + 2) // 3 * 4 + 64:
        return None
    try:
        if value.lower().startswith('data:'):
            data, expected = _data_image(value)
            png = _raster(data, expected)
        else:
            resource = value[1:] if value.startswith('/') else value
            if resource.startswith('apps/'):
                name = resource[5:]
                if name not in _APPS:
                    return None
                if name == 'webstorm.svg':
                    name = 'webstorm.png'  # Same packaged SVG, previously verified exact rasterization.
                path = Path(__file__).resolve().parents[2] / 'static/images/open-targets' / name
            else:
                path = _file_url(value) if value.lower().startswith('file:') else value
            data, suffix = _read_file(path)
            png = _svg(data) if suffix == '.svg' else _raster(data)
        return 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')
    except Exception:
        # No details leak paths, decoder diagnostics, or saved configuration.
        return None


def _worker():
    """Private bounded renderer; no handler command or public path is accepted."""
    directory = Path(__file__).parent / 'vendor/custom-icons/resvg_py/0.5.0/windows-x64'
    manifest = json.loads((directory / 'integrity.json').read_text(encoding='utf-8'))
    if manifest.get('name') != 'resvg_py' or manifest.get('version') != '0.5.0':
        raise ValueError('Invalid SVG component')
    text = sys.stdin.buffer.read(SVG_LIMIT * 2 + 1)
    if len(text) > SVG_LIMIT * 2:
        raise ValueError('SVG exceeds worker limit')
    text = _safe_svg(text)
    with ExitStack() as files:
        for relative, record in manifest['files'].items():
            path = validate_local_artifact(directory / relative)
            if not path.is_relative_to(directory.resolve()):
                raise ValueError('Invalid SVG component path')
            source = files.enter_context(open_registered_file(path, file_identity(path.stat())))
            data = source.read()
            if len(data) != record['size'] or hashlib.sha256(data).hexdigest() != record['sha256']:
                raise ValueError('Invalid SVG component bytes')
        spec = importlib.util.spec_from_file_location('_890_custom_resvg', directory / 'resvg_py/__init__.py',
            submodule_search_locations=[str(directory / 'resvg_py')])
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        fonts = []
        if os.name == 'nt':
            import ctypes
            buffer = ctypes.create_unicode_buffer(32768)
            count = ctypes.windll.kernel32.GetWindowsDirectoryW(buffer, len(buffer))
            if not 0 < count < len(buffer):
                raise ValueError('Invalid system fonts directory')
            for name in ('segoeui.ttf', 'segoeuib.ttf', 'msyh.ttc'):
                try:
                    # Windows-serviced fonts legitimately have WinSxS hard links.
                    # Only these three OS paths get that exception; configured
                    # icon files still use the normal no-hardlink grant above.
                    path = Path(buffer.value) / 'Fonts' / name
                    for component in (*reversed(path.parents), path):
                        details = component.lstat()
                        if stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400:
                            raise ValueError('Linked system font path')
                    if not stat.S_ISREG(details.st_mode):
                        raise ValueError('Invalid system font')
                    source = files.enter_context(_windows_open(path.resolve()))
                    if file_identity(os.fstat(source.fileno())) != file_identity(details):
                        raise ValueError('System font changed')
                    fonts.append(str(path))
                except (OSError, ValueError):
                    pass
        png = module.svg_to_bytes(svg_string=text, width=32, height=32, skip_system_fonts=True,
            font_files=fonts, font_dirs=[], font_family='Segoe UI', sans_serif_family='Segoe UI',
            log_information=False)
        if len(png) > 65536:
            raise ValueError('SVG output exceeds limit')
        sys.stdout.buffer.write(png)


if __name__ == '__main__':
    if sys.argv[1:] != ['--svg-worker']:
        raise SystemExit(2)
    _worker()
