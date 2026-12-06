"""Optional Windows resource icons for already detected, fixed Open In targets.

This module accepts internal discovery records, not client paths. It reads icon
resources without loading executable code or starting the application. Failure
always leaves the caller's packaged fallback and opening behavior intact.
"""
from __future__ import annotations

from collections import OrderedDict
import base64
import os
import struct
import threading
import zlib

from .artifact_access import file_identity, open_registered_file, validate_local_artifact


TARGET_IDS = frozenset(('vscode', 'vscodeInsiders', 'visualStudio', 'cursor', 'sublimeText',
    'zed', 'antigravity', 'githubDesktop', 'systemDefault', 'fileManager', 'terminal',
    'gitBash', 'cmder', 'wsl', 'androidStudio', 'intellij', 'rider', 'pycharm', 'webstorm', 'phpstorm'))
PNG_LIMIT = 65536
ICON_SIZE = 32
_CACHE_LIMIT = 64
_cache = OrderedDict()
_lock = threading.Lock()


def _png(rgba, width=ICON_SIZE, height=ICON_SIZE):
    if not 1 <= width <= 256 or not 1 <= height <= 256 or len(rgba) != width * height * 4:
        raise ValueError('Invalid icon dimensions')
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    rows = b''.join(b'\0' + rgba[i:i + width * 4] for i in range(0, len(rgba), width * 4))
    result = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
              + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))
    if len(result) > PNG_LIMIT:
        raise ValueError('Icon exceeds encoded limit')
    return result


def _transparent_rgba(black, white):
    """Recover straight RGBA from the same icon composited onto two opaque DIBs."""
    if len(black) != ICON_SIZE * ICON_SIZE * 4 or len(white) != len(black):
        raise ValueError('Incomplete icon bitmap')
    result = bytearray(len(black))
    for offset in range(0, len(black), 4):
        alpha = 255 - max(max(0, white[offset + channel] - black[offset + channel]) for channel in range(3))
        result[offset:offset + 4] = bytes([min(255, round(black[offset + channel] * 255 / alpha))
                                         if alpha else 0 for channel in (2, 1, 0)] + [alpha])
    return bytes(result)


def _extract_png(path):
    import ctypes
    from ctypes import wintypes

    shell = ctypes.WinDLL('shell32', use_last_error=True, winmode=0x800)
    user = ctypes.WinDLL('user32', use_last_error=True, winmode=0x800)
    gdi = ctypes.WinDLL('gdi32', use_last_error=True, winmode=0x800)
    shell.ExtractIconExW.argtypes = [wintypes.LPCWSTR, ctypes.c_int, ctypes.POINTER(wintypes.HICON),
                                   ctypes.POINTER(wintypes.HICON), wintypes.UINT]
    shell.ExtractIconExW.restype = wintypes.UINT
    user.DestroyIcon.argtypes = [wintypes.HICON]
    user.DestroyIcon.restype = wintypes.BOOL
    user.DrawIconEx.argtypes = [wintypes.HDC, ctypes.c_int, ctypes.c_int, wintypes.HICON,
                               ctypes.c_int, ctypes.c_int, wintypes.UINT, wintypes.HBRUSH, wintypes.UINT]
    user.DrawIconEx.restype = wintypes.BOOL
    gdi.CreateCompatibleDC.argtypes = [wintypes.HDC]
    gdi.CreateCompatibleDC.restype = wintypes.HDC
    gdi.DeleteDC.argtypes = [wintypes.HDC]
    gdi.DeleteDC.restype = wintypes.BOOL
    gdi.SelectObject.argtypes = [wintypes.HDC, wintypes.HANDLE]
    gdi.SelectObject.restype = wintypes.HANDLE
    gdi.DeleteObject.argtypes = [wintypes.HANDLE]
    gdi.DeleteObject.restype = wintypes.BOOL
    gdi.GdiFlush.argtypes = []
    gdi.GdiFlush.restype = wintypes.BOOL

    class Header(ctypes.Structure):
        _fields_ = [('size', wintypes.DWORD), ('width', wintypes.LONG), ('height', wintypes.LONG),
                    ('planes', wintypes.WORD), ('bits', wintypes.WORD), ('compression', wintypes.DWORD),
                    ('image_size', wintypes.DWORD), ('xppm', wintypes.LONG), ('yppm', wintypes.LONG),
                    ('colors', wintypes.DWORD), ('important', wintypes.DWORD)]
    gdi.CreateDIBSection.argtypes = [wintypes.HDC, ctypes.POINTER(Header), wintypes.UINT,
                                   ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD]
    gdi.CreateDIBSection.restype = wintypes.HBITMAP

    def draw(icon, background):
        dc = gdi.CreateCompatibleDC(None)
        if not dc:
            raise OSError('Cannot allocate icon drawing context')
        bitmap, previous = None, None
        try:
            header = Header(ctypes.sizeof(Header), ICON_SIZE, -ICON_SIZE, 1, 32, 0, 0, 0, 0, 0, 0)
            bits = ctypes.c_void_p()
            bitmap = gdi.CreateDIBSection(dc, ctypes.byref(header), 0, ctypes.byref(bits), None, 0)
            if not bitmap or not bits.value:
                raise OSError('Cannot allocate icon bitmap')
            previous = gdi.SelectObject(dc, bitmap)
            if not previous or previous == ctypes.c_void_p(-1).value:
                previous = None
                raise OSError('Cannot select icon bitmap')
            ctypes.memmove(bits, bytes([background, background, background, 255]) * ICON_SIZE * ICON_SIZE,
                           ICON_SIZE * ICON_SIZE * 4)
            if not user.DrawIconEx(dc, 0, 0, icon, ICON_SIZE, ICON_SIZE, 0, None, 3):
                raise OSError('Cannot draw icon resource')
            gdi.GdiFlush()
            return ctypes.string_at(bits, ICON_SIZE * ICON_SIZE * 4)
        finally:
            if previous:
                gdi.SelectObject(dc, previous)
            if bitmap:
                gdi.DeleteObject(bitmap)
            gdi.DeleteDC(dc)

    icon = wintypes.HICON()
    try:
        count = shell.ExtractIconExW(str(path), 0, ctypes.byref(icon), None, 1)
        if count in (0, 0xffffffff) or not icon:
            return None
        return _png(_transparent_rgba(draw(icon, 0), draw(icon, 255)))
    finally:
        if icon:
            user.DestroyIcon(icon)


def icon_for_target(target):
    """Return optional bounded PNG data for a trusted detection record; never raise."""
    if os.name != 'nt' or not isinstance(target, dict) or target.get('id') not in TARGET_IDS:
        return None
    command = target.get('command')
    if not isinstance(command, str):
        return None
    try:
        path = validate_local_artifact(command)
        identity = file_identity(path.stat())
        key = (target['id'], os.path.normcase(str(path)), tuple(identity.values()))
        # Serial resource work matches the installed worker's icon semaphore and
        # bounds native GDI allocations, including concurrent discovery requests.
        with _lock:
            if key in _cache:
                _cache.move_to_end(key)
                return _cache[key]
            with open_registered_file(path, identity):
                data = _extract_png(path)
                if not data or len(data) > PNG_LIMIT or file_identity(validate_local_artifact(path).stat()) != identity:
                    return None
            result = 'data:image/png;base64,' + base64.b64encode(data).decode('ascii')
            _cache[key] = result
            while len(_cache) > _CACHE_LIMIT:
                _cache.popitem(last=False)
            return result
    except (OSError, ValueError, TypeError, AttributeError, OverflowError):
        return None
