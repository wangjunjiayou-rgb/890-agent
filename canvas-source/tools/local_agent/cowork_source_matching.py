"""Cowork space/manifest routing; a route is metadata, never a workspace grant."""
import ctypes
import ntpath
import os
from pathlib import Path
import posixpath
import re
import uuid

from .file_open_with import _directory_identity


def documents_directory():
    """Use the OS known folder, including redirection; ignore process environment."""
    if os.name != 'nt':
        raise ValueError('Cowork 本机目录检查当前仅支持 Windows。')
    from ctypes import wintypes
    class GUID(ctypes.Structure):
        _fields_ = [('a',wintypes.DWORD),('b',wintypes.WORD),('c',wintypes.WORD),('d',ctypes.c_ubyte*8)]
    folder = GUID.from_buffer_copy(uuid.UUID('fdd39ad0-238f-46af-adb4-6c85480369c7').bytes_le)
    shell, ole = ctypes.WinDLL('shell32',winmode=0x800), ctypes.WinDLL('ole32',winmode=0x800)
    shell.SHGetKnownFolderPath.argtypes = [ctypes.POINTER(GUID),wintypes.DWORD,wintypes.HANDLE,ctypes.POINTER(ctypes.c_void_p)]
    shell.SHGetKnownFolderPath.restype = ctypes.c_long
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    pointer = ctypes.c_void_p()
    try:
        # DONT_VERIFY obtains the redirected metadata without accessing its files.
        status = shell.SHGetKnownFolderPath(ctypes.byref(folder),0x4000,None,ctypes.byref(pointer))
        if status != 0 or not pointer.value:
            raise ValueError('无法确认本机文档目录，请重新检测 Cowork。')
        value = Path(ctypes.wstring_at(pointer))
        if not value.is_absolute():
            raise ValueError('本机文档目录无效。')
        return value
    finally:
        if pointer.value:ole.CoTaskMemFree(pointer)


def _windows(value):
    return bool(re.match(r'^[A-Za-z]:[\\/]|^(?:\\\\|//)',value))


def contained(value, root):
    """Original $p path-family and component boundary semantics, without IO."""
    if not isinstance(value,str) or not isinstance(root,str) or _windows(value) != _windows(root):
        return False
    module = ntpath if _windows(value) or os.name=='nt' else posixpath
    try:relative = module.relpath(module.abspath(value),module.abspath(root))
    except ValueError:return False
    return relative == '.' or not relative.startswith('..') and not module.isabs(relative)


def targets(spaces, roots, check):
    projects, projectless, unavailable = [], [], 0
    documents = None
    for space in spaces.values():
        check()
        folders = space.get('folders',space.get('userSelectedFolders',[]))
        folders = [value if isinstance(value,str) else value['path'] for value in folders]
        folders = [value for value in folders if value != '']
        if not folders:
            projectless.append(space['id'])
            continue
        if len(folders) != 1:
            unavailable += 1
            continue
        raw = folders[0]
        if documents is None:documents = documents_directory()
        if any(contained(raw,str(root)) for root in roots) or contained(raw,str(documents/'Claude'/'Artifacts')):
            unavailable += 1
            continue
        try:
            # Only a declared space root is checked, never manifest cwd/folders.
            # No contents are opened and no ProjectStore registration is made.
            _directory_identity(Path(raw))
        except (ValueError,OSError):
            unavailable += 1
            continue
        projects.append((space['id'],ntpath.normcase(ntpath.normpath(raw))))
    return projects, projectless, unavailable


def routes(item, session, targets, roots):
    projects, projectless, _ = targets
    selected = [value for value in item['folders'] if value != '']
    result = [('project',root) for space_id,root in projects
              if item['spaceId']==space_id or item['cwd'] is not None and contained(item['cwd'],root)
              or any(contained(value,root) for value in selected)]
    space = item['spaceId']
    if (space is not None and space not in projectless) or selected:
        return result
    cwd = item['cwd']
    allowed = cwd is None or cwd == ''
    if not allowed:
        normalized = posixpath.normpath(cwd)
        allowed = normalized == '/sessions' or normalized.startswith('/sessions/')
        allowed = allowed or any(contained(cwd,str(roots[root_id].joinpath(*storage.parts)))
                                 for root_id,storage,_ in item['locations'])
        module = ntpath if ntpath.isabs(cwd) else posixpath
        parts = module.normpath(cwd).split(module.sep)
        marker = next((index for index,part in enumerate(parts) if part.lower()=='local-agent-mode-sessions'),None)
        if marker is not None:
            allowed = allowed or any(part==session for part in parts[marker+1:])
    if allowed:result.append(('space',space))
    return result
