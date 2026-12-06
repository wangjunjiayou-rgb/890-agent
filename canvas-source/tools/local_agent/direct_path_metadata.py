"""Exact local metadata only: no directory enumeration, contents, shell or environment expansion."""
from contextlib import contextmanager
import ctypes
import json
import ntpath
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import sys

JS_SPACE = '\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'


def parse_input(value, home):
    if not isinstance(value, str) or len(value) > 8192:
        raise ValueError('文件路径输入无效。')
    query = value.strip(JS_SPACE)
    if not query or any(ord(char) < 32 or ord(char) == 127 for char in query):
        raise ValueError('文件路径输入无效。')
    if query == '~' or query.startswith('~/'):
        raw = str(home) if query == '~' else ntpath.join(str(home), query[2:])
    else:
        raw = query
    if raw.startswith(('\\\\', '//')):
        raise ValueError('当前精确路径候选尚不支持网络或设备路径。')
    if raw.startswith('/'):
        raise ValueError('此 POSIX 路径不属于当前 Windows 主机。')
    if not re.match(r'^[A-Za-z]:[\\/]', raw):
        return None
    normalized = ntpath.normpath(raw)
    path = PureWindowsPath(normalized)
    for part in path.parts[1:]:
        if (any(char in part for char in ':*?"<>|') or part.endswith((' ', '.')) or
                PureWindowsPath(part).is_reserved() or part.lower() == '.git'):
            raise ValueError('不支持此文件路径。')
    return query, normalized


def identity(details):
    return {key: getattr(details, key) for key in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns')}


@contextmanager
def metadata_handle(path):
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                  ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    handle = kernel.CreateFileW('\\\\?\\' + str(path), 0x80, 3, None, 3, 0x02200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        size = kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
        if not 0 < size < len(buffer):
            raise OSError('无法核对真实文件路径。')
        final = buffer.value.removeprefix('\\\\?\\')
        yield Path(final)
    finally:
        kernel.CloseHandle(handle)


def inspect_path(raw, policy):
    parsed = parse_input(raw, '')
    if parsed is None or os.name != 'nt':
        raise ValueError('需要当前 Windows 主机的完整本地路径。')
    path = Path(parsed[1])
    drive_type = ctypes.windll.kernel32.GetDriveTypeW
    drive_type.argtypes = [ctypes.c_wchar_p]
    drive_type.restype = ctypes.c_uint
    if drive_type(path.anchor) != 3:
        raise ValueError('当前精确路径候选仅支持本机固定磁盘。')
    for part in (*reversed(path.parents), path):
        details = part.lstat()
        if stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400:
            raise ValueError('不能通过链接或重解析点访问文件。')
    kind = 'directory' if stat.S_ISDIR(details.st_mode) else 'file' if stat.S_ISREG(details.st_mode) else None
    if kind is None or kind == 'file' and details.st_nlink != 1:
        raise ValueError('仅支持普通文件或目录，文件不能有硬链接。')
    with metadata_handle(path) as canonical:
        # No READ_DATA access was requested. The live handle prevents replacing the target.
        current = canonical.lstat()
        if identity(current) != identity(details):
            raise ValueError('文件在查询期间发生变化。')
        for part in (*reversed(canonical.parents), canonical):
            item = part.lstat()
            if stat.S_ISLNK(item.st_mode) or getattr(item, 'st_file_attributes', 0) & 0x400:
                raise ValueError('文件路径包含链接或重解析点。')
        state = Path(policy['state'])
        programs = [Path(item) for item in policy['programs']]
        if (canonical == state or canonical.is_relative_to(state) or
                kind == 'directory' and state.is_relative_to(canonical) or
                any(canonical == item or canonical.is_relative_to(item) for item in programs)):
            raise ValueError('不能访问程序或私密配置目录。')
        parent = canonical.parent.stat()
        return {'absolute_path': str(canonical), 'kind': kind, 'label': canonical.name or str(canonical),
                'identity': identity(current), 'parent_identity': [parent.st_dev, parent.st_ino]}


def main():
    request = json.loads(sys.argv[1])
    try:
        value = {'item': inspect_path(request['path'], request['policy'])}
    except (FileNotFoundError, NotADirectoryError):
        value = {'item': None}
    except PermissionError:
        value = {'error': 'denied', 'message': '没有权限读取此路径的元数据。'}
    except ValueError as error:
        value = {'error': 'unsupported', 'message': str(error)}
    except OSError:
        value = {'error': 'unavailable', 'message': '文件元数据暂时无法读取，请重试。'}
    print(json.dumps(value, ensure_ascii=True))


if __name__ == '__main__':
    main()
