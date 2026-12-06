"""Windows handles for confirmed Revert writes; no path-based overwrite fallback."""
from contextlib import contextmanager, ExitStack
import os
import stat

from .workspace import WorkspaceConflict


def _open(path, *, directory=False, create=False, directory_delete=False):
    if directory_delete and (not directory or create):
        raise ValueError('Directory deletion requires an existing directory')
    if os.name != 'nt':
        raise ValueError('当前还原写入需要 Windows 文件占用保护，请使用本地 Git 工具。')
    import ctypes
    from ctypes import wintypes
    import msvcrt
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                                  wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    kernel.GetFinalPathNameByHandleW.restype = wintypes.DWORD
    handle = kernel.CreateFileW('\\\\?\\' + str(path), (0x10000 if directory_delete else 0) if directory else 0xC0010000,
        3 if directory else 1, None, 1 if create else 3, 0x00200000 | (0x02000000 if directory else 0), None)
    if handle == ctypes.c_void_p(-1).value:
        raise WorkspaceConflict('文件正在被占用或已改变，未覆盖外部编辑；请刷新后重试。')
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        size = kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
        final = buffer.value.removeprefix('\\\\?\\')
        details = path.lstat()
        if (not 0 < size < len(buffer) or os.path.normcase(final) != os.path.normcase(str(path))
                or stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400
                or not directory and (not stat.S_ISREG(details.st_mode) or details.st_nlink != 1)):
            raise WorkspaceConflict('文件路径或链接身份改变，未执行还原。')
        if directory:
            result = kernel, handle
            handle = None
            return result
        fd = msvcrt.open_osfhandle(handle, os.O_RDWR | os.O_BINARY)
        handle = None
        try:
            return os.fdopen(fd, 'r+b')
        except BaseException:
            os.close(fd)
            raise
    finally:
        if handle is not None:
            kernel.CloseHandle(handle)


@contextmanager
def directory_guard(root, paths):
    """Hold existing ancestors against rename; new parents are locked as created."""
    with ExitStack() as stack:
        held = set()
        def ensure(path, create=False):
            relative = path.parent.relative_to(root)
            for count in range(len(relative.parts) + 1):
                directory = root.joinpath(*relative.parts[:count])
                if directory in held:
                    continue
                if not directory.exists():
                    if not create:
                        break
                    directory.mkdir()
                kernel, handle = _open(directory, directory=True)
                stack.callback(kernel.CloseHandle, handle)
                held.add(directory)
        for path in paths:
            ensure(path)
        yield ensure


def delete_handle(handle):
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.SetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetFileInformationByHandle.restype = wintypes.BOOL
    flag = wintypes.BOOL(True)
    if not kernel.SetFileInformationByHandle(handle, 4, ctypes.byref(flag), ctypes.sizeof(flag)):
        raise OSError(ctypes.get_last_error(), '无法删除已锁定的还原目标')


def delete_open_file(stream):
    import msvcrt
    delete_handle(msvcrt.get_osfhandle(stream.fileno()))
    stream.close()


def write_open_file(stream, data):
    stream.seek(0)
    stream.write(data)
    stream.truncate()
    stream.flush()
    os.fsync(stream.fileno())
