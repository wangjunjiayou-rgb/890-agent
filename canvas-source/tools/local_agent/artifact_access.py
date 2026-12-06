"""Exact local-file grants, independently checked again before delivery."""
from __future__ import annotations

import os
import hashlib
import platform
import re
import uuid
from contextlib import ExitStack, contextmanager
from pathlib import Path, PureWindowsPath
import stat


def file_identity(details):
    return {key: getattr(details, key) for key in ("st_dev", "st_ino", "st_size", "st_mtime_ns")}


def expand_windows_short_path(path):
    """Expand an existing DOS short name without resolving a link or junction."""
    path = Path(path)
    if os.name != 'nt' or '~' not in str(path) or not path.is_absolute() or path.drive.startswith('\\'):
        return path
    import ctypes
    from ctypes import wintypes
    expand = ctypes.windll.kernel32.GetLongPathNameW
    expand.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD]
    expand.restype = wintypes.DWORD
    prefix = '\\\\?\\'
    expanded = ctypes.create_unicode_buffer(32768)
    for ancestor in (path, *path.parents):
        size = expand(prefix + str(ancestor), expanded, len(expanded))
        if 0 < size < len(expanded):
            return Path(expanded.value.removeprefix(prefix)) / path.relative_to(ancestor)
    return path


def windows_short_path_matches(path, final):
    return os.name == 'nt' and '~' in str(path) and expand_windows_short_path(path) == Path(final)


def local_io_path(path, *, recursive=False):
    """Use extended-length syntax for I/O on an already validated local drive path."""
    if os.name == 'nt' and path.is_absolute() and re.fullmatch('[A-Za-z]:', path.drive):
        raw = str(path)
        # CreateDirectoryW has a 248 UTF-16 unit legacy limit without this prefix.
        if recursive or len(raw.encode('utf-16-le')) >= 2 * 248:
            return Path('\\\\?\\' + raw)
    return path


def workspace_root_for(path, roots):
    """Select only a root captured by this task, without consulting live projects."""
    for record in roots:
        if (not isinstance(record, dict) or set(record) != {'path', 'identity'}
                or not isinstance(record['path'], str) or not Path(record['path']).is_absolute()
                or not isinstance(record['identity'], list) or len(record['identity']) != 2
                or any(type(value) is not int for value in record['identity'])):
            raise ValueError('任务工作目录授权记录无效')
        if (Path(path).is_relative_to(Path(record['path']))
                or expand_windows_short_path(path).is_relative_to(expand_windows_short_path(record['path']))):
            return {'path': record['path'], 'identity': list(record['identity'])}
    return None


@contextmanager
def workspace_root_grant(path, record):
    """Keep the captured root and its ancestors in place until the file is opened."""
    # Local import avoids file_open_with's existing artifact-access dependency.
    from .file_open_with import _directory_grant
    if workspace_root_for(path, [record]) != record:
        raise ValueError('成果不在本回合已授权的工作目录内')
    root = Path(record['path'])
    with ExitStack() as pins:
        for directory in (*reversed(root.parents), root):
            identity = pins.enter_context(_directory_grant(directory))
        if list(identity) != record['identity']:
            raise ValueError('任务工作目录已改变，请重新确认目录后交付')
        yield


def artifact_content_key(record):
    """A recorded checksum, never a guess from a name, path or file size."""
    size = record.get("size")
    managed = record.get("managed") or {}
    checksums = [record.get("sha256"), managed.get("sha256") if isinstance(managed, dict) else None]
    checksums = [value.lower() for value in checksums
                 if isinstance(value, str) and re.fullmatch(r"[0-9a-fA-F]{64}", value)]
    if type(size) is not int or size < 0 or not checksums or len(set(checksums)) != 1:
        return None
    return size, checksums[0]


def unique_delivery_artifacts(artifacts, calls, history):
    """Collapse proven identical copies in one task's display, preserving its ledger.

    Only our image/registration tools compute trusted content hashes. Prefer an
    explicitly registered delivery path, then the most recent artifact event.
    """
    trusted = {}
    for call in calls:
        result = call.get("result") or {}
        if (call.get("name") not in {"890_generate_image", "890_apimart", "890_register_artifact"}
                or call.get("status") != "completed" or not isinstance(result, dict)
                or result.get("success") is not True):
            continue
        for record in result.get("artifacts", []):
            if not isinstance(record, dict):
                continue
            content = artifact_content_key(record)
            if content is not None:
                trusted[(record.get("id"), record.get("path"), content)] = call["name"]
    order = {(record.get("id"), record.get("path")): index for index, record in enumerate(history)}
    deliveries = {artifact_content_key(record) for record in artifacts
                  if trusted.get((record.get("id"), record.get("path"), artifact_content_key(record))) == "890_register_artifact"}
    generated = {}
    for record in artifacts:
        content = artifact_content_key(record)
        if trusted.get((record.get("id"), record.get("path"), content)) in {"890_generate_image", "890_apimart"}:
            generated.setdefault(content, set()).add(record.get("id"))
    # A checksum alone cannot assign copies to distinct image jobs returning the
    # same bytes. Preserve the whole ambiguous group instead of dropping a job.
    deliveries.difference_update(content for content, identities in generated.items() if len(identities) > 1)
    selected, positions = [], {}
    for record in artifacts:
        content = artifact_content_key(record)
        tool = trusted.get((record.get("id"), record.get("path"), content))
        # Separate requested image jobs are not duplicate registrations, even if
        # their provider happened to return identical bytes.
        if tool is None or content not in deliveries:
            selected.append(record)
            continue
        priority = (tool == "890_register_artifact", order.get((record.get("id"), record.get("path")), -1))
        previous = positions.get(content)
        if previous is None:
            positions[content] = (len(selected), priority)
            selected.append(record)
        elif priority > previous[1]:
            selected[previous[0]] = record
            positions[content] = (previous[0], priority)
    return selected


def validate_local_artifact(value):
    if not isinstance(value, (str, Path)):
        raise ValueError("成果必须是本机文件的绝对路径")
    raw = str(value)
    if not raw or len(raw) > 8192 or "\0" in raw or raw.startswith(("\\", "//")):
        raise ValueError("不支持网络、设备或无效的成果路径")
    path = Path(raw)
    if not path.is_absolute() or ".." in raw.replace("\\", "/").split("/"):
        raise ValueError("成果必须是本机文件的绝对路径")
    if os.name != "nt" and PureWindowsPath(raw).drive:
        raise ValueError("成果路径不属于本机")
    for part in path.parts[1:]:
        if ":" in part or part.endswith((" ", ".")) or PureWindowsPath(part).is_reserved():
            raise ValueError("成果文件名无效")
    if os.name == "nt":
        import ctypes
        drive_type = ctypes.windll.kernel32.GetDriveTypeW
        drive_type.argtypes = [ctypes.c_wchar_p]
        drive_type.restype = ctypes.c_uint
        if drive_type(path.anchor) == 4:  # A mapped network drive is still remote.
            raise ValueError("不能登记网络驱动器上的成果")
    for component in (*reversed(path.parents), path):
        details = local_io_path(component).lstat()
        if stat.S_ISLNK(details.st_mode) or getattr(details, "st_file_attributes", 0) & 0x400:
            raise ValueError("不能通过链接或重解析点交付外部文件")
    if not stat.S_ISREG(details.st_mode) or details.st_nlink != 1:
        raise ValueError("外部成果必须是没有硬链接的普通文件")
    canonical = local_io_path(path).resolve(strict=True)
    return Path(str(canonical).removeprefix('\\\\?\\')) if os.name == 'nt' else canonical


def _windows_open(path):
    """Deny write/delete sharing, then verify the path of the opened handle."""
    import ctypes
    from ctypes import wintypes
    import msvcrt

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                  ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    kernel.CreateFileW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    kernel.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    kernel.GetFinalPathNameByHandleW.restype = wintypes.DWORD
    # OPEN_REPARSE_POINT prevents following a newly substituted final-component link.
    handle = kernel.CreateFileW("\\\\?\\" + str(path), 0x80000000, 1, None, 3, 0x00200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise OSError(ctypes.get_last_error(), "无法锁定读取成果文件")
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        length = kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
        if not 0 < length < len(buffer):
            raise ValueError("无法核对成果文件的真实路径")
        final = buffer.value
        if final.startswith("\\\\?\\"):
            final = final[4:]
        if os.path.normcase(final) != os.path.normcase(str(path)):
            raise ValueError("成果文件的真实路径已改变，请重新登记")
        descriptor = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
        handle = None  # The descriptor now owns the Windows handle.
        try:
            return os.fdopen(descriptor, "rb")
        except BaseException:
            os.close(descriptor)
            raise
    finally:
        if handle is not None:
            kernel.CloseHandle(handle)


def open_registered_file(path, identity, workspace_root=None):
    """Return an already-open file, never a path that will be opened later."""
    if workspace_root is not None:
        with workspace_root_grant(path, workspace_root):
            return open_registered_file(path, identity)
    checked = validate_local_artifact(path)
    if str(checked) != str(path) and not windows_short_path_matches(path, checked):
        raise ValueError("成果路径已改变，请重新登记")
    if os.name == "nt":
        source = _windows_open(checked)
    else:
        descriptor = os.open(checked, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        source = os.fdopen(descriptor, "rb")
    try:
        details = os.fstat(source.fileno())
        if (not stat.S_ISREG(details.st_mode) or details.st_nlink != 1
                or file_identity(details) != identity
                or file_identity(local_io_path(validate_local_artifact(path)).stat()) != identity):
            raise ValueError("成果文件已改变，请重新登记后下载")
        return source
    except BaseException:
        source.close()
        raise


class ManagedArtifacts:
    """Private, task-scoped copies; paths in records never choose the storage root."""
    def __init__(self, root):
        self.root = Path(root)

    def _path(self, task_id, artifact_id, name):
        if any(not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value)
               for value in (task_id, artifact_id)):
            raise ValueError("成果标识无效")
        if not name or Path(name).name != name or "/" in name or "\\" in name:
            raise ValueError("成果文件名无效")
        return self.root / task_id / artifact_id / name

    def register(self, task_id, source):
        source = validate_local_artifact(source)
        identity = file_identity(source.stat())
        artifact_id = uuid.uuid4().hex
        destination = self._path(task_id, artifact_id, source.name)
        # Do not follow any pre-existing directory link, including user-data root.
        for part in reversed(destination.parent.parents):
            if part.exists() and (part.is_symlink() or getattr(part.lstat(), "st_file_attributes", 0) & 0x400):
                raise ValueError("受管成果目录不能使用链接")
        destination.parent.mkdir(parents=True, exist_ok=False)
        checksum = hashlib.sha256()
        try:
            with open_registered_file(source, identity) as src, destination.open("xb") as dst:
                while chunk := src.read(1024 * 1024):
                    checksum.update(chunk)
                    dst.write(chunk)
                dst.flush()
                os.fsync(dst.fileno())
        except BaseException:
            destination.unlink(missing_ok=True)
            raise
        return {"id": artifact_id, "name": source.name, "filename": source.name,
                "path": str(source), "size": identity["st_size"], "origin_device": platform.node(),
                "managed": {"version": 1, "name": source.name, "sha256": checksum.hexdigest()}}

    def resolve(self, task_id, record):
        metadata = record.get("managed") or {}
        if metadata.get("version") != 1 or not re.fullmatch(r"[0-9a-f]{64}", str(metadata.get("sha256", ""))):
            raise ValueError("受管成果记录无效")
        path = validate_local_artifact(self._path(task_id, record["id"], metadata.get("name")))
        identity = file_identity(path.stat())
        with open_registered_file(path, identity) as source:
            checksum = hashlib.sha256()
            while chunk := source.read(1024 * 1024):
                checksum.update(chunk)
        if checksum.hexdigest() != metadata["sha256"] or identity["st_size"] != record.get("size"):
            raise ValueError("成果副本校验未通过，请从原电脑重新导出")
        return path, {"identity": identity}
