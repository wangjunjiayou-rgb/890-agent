"""Owner-only memory policy and the maintenance side of the native writer gate.

The two lock files are permanent. Native readers/writers hold the first byte of
writers.lock shared until all work and database handles have exited. A failed
exclusive acquisition never authorizes deletion or re-enables the old policy.
"""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile
import time

from .runtime_home import owned_runtime_home


class MemoryBusyError(RuntimeError):
    pass


def available(selected_release=None):
    from .configuration_memory_release import RELEASE as memory_release
    from .configuration_execution_release import RELEASE as execution_release
    return (isinstance(memory_release, dict) and memory_release == execution_release
            and (selected_release is None or memory_release == selected_release)
            and set(memory_release) == {'version', 'path', 'sha256', 'size'}
            and isinstance(memory_release.get('sha256'), str)
            and len(memory_release['sha256']) == 64
            and all(c in '0123456789abcdef' for c in memory_release['sha256'])
            and type(memory_release.get('size')) is int and memory_release['size'] > 0)


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def _digest(value):
    return hashlib.sha256(_json(value)).hexdigest()


def _regular(path):
    details = path.lstat()
    if (not stat.S_ISREG(details.st_mode) or details.st_nlink != 1
            or getattr(details, 'st_file_attributes', 0) & 0x400):
        raise ValueError('记忆文件身份无效。')
    return details.st_dev, details.st_ino


def _windows_snapshot_handle(path, access, sharing):
    import ctypes
    from ctypes import wintypes
    from .artifact_access import local_io_path

    create = ctypes.WinDLL('kernel32', use_last_error=True).CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    handle = create(str(local_io_path(Path(path))), access, sharing, None, 3, 0x00200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    return handle


def _open_policy_snapshot(path, flags):
    if os.name != 'nt':
        return os.open(path, flags | os.O_NOFOLLOW)
    import _winapi
    import msvcrt
    # Pin the opened file, permitting atomic replacement while this version is read.
    # OPEN_REPARSE_POINT keeps the final component from redirecting outside the pinned directory.
    handle = _windows_snapshot_handle(path, 0x80000000, 1 | 4)
    try:
        return msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        _winapi.CloseHandle(handle)
        raise


def _replace_snapshot(source, target):
    if os.name != 'nt':
        os.replace(source, target)
        return
    import _winapi
    import ctypes
    from ctypes import wintypes
    name = str(target).encode('utf-16-le')

    class RenameInfo(ctypes.Structure):
        _fields_ = [('flags', wintypes.DWORD), ('directory', wintypes.HANDLE),
                    ('length', wintypes.DWORD), ('name', wintypes.WCHAR * 1)]

    # The Win32 wrapper expects a terminated path in addition to FileNameLength.
    buffer = ctypes.create_string_buffer(RenameInfo.name.offset + len(name) + ctypes.sizeof(wintypes.WCHAR))
    info = RenameInfo.from_buffer(buffer)
    info.flags = 1 | 2  # FILE_RENAME_REPLACE_IF_EXISTS | FILE_RENAME_POSIX_SEMANTICS
    info.length = len(name)
    ctypes.memmove(ctypes.addressof(buffer) + RenameInfo.name.offset, name, len(name))
    rename = ctypes.WinDLL('kernel32', use_last_error=True).SetFileInformationByHandle
    rename.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    rename.restype = wintypes.BOOL
    handle = _windows_snapshot_handle(source, 0x10000, 7)
    try:
        # FileRenameInfoEx replaces the directory entry atomically even with live readers.
        if not rename(handle, 22, buffer, len(buffer)):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        _winapi.CloseHandle(handle)


@contextmanager
def _byte_lock(path, *, exclusive, deadline):
    """Same byte/range as codex-config workbench_memory, never an advisory JSON flag."""
    path = Path(path)
    with path.open('a+b') as stream:
        identity = _regular(path)
        details = os.fstat(stream.fileno())
        if identity != (details.st_dev, details.st_ino):
            raise ValueError('记忆锁文件在打开时发生变化。')
        acquired = False
        if os.name == 'nt':
            import ctypes
            from ctypes import wintypes
            import msvcrt

            class Overlapped(ctypes.Structure):
                _fields_ = [('Internal', ctypes.c_size_t), ('InternalHigh', ctypes.c_size_t),
                            ('Offset', wintypes.DWORD), ('OffsetHigh', wintypes.DWORD),
                            ('hEvent', wintypes.HANDLE)]

            kernel = ctypes.WinDLL('kernel32', use_last_error=True)
            kernel.LockFileEx.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                                         wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(Overlapped)]
            kernel.LockFileEx.restype = wintypes.BOOL
            kernel.UnlockFileEx.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                                           wintypes.DWORD, ctypes.POINTER(Overlapped)]
            kernel.UnlockFileEx.restype = wintypes.BOOL
            handle, overlap = msvcrt.get_osfhandle(stream.fileno()), Overlapped()

            def attempt():
                if kernel.LockFileEx(handle, 1 | (2 if exclusive else 0), 0, 1, 0, ctypes.byref(overlap)):
                    return True
                error = ctypes.get_last_error()
                if error != 33:  # ERROR_LOCK_VIOLATION, not an arbitrary I/O failure.
                    raise OSError(error, '无法取得记忆写入屏障。')
                return False

            def release():
                if not kernel.UnlockFileEx(handle, 0, 1, 0, ctypes.byref(overlap)):
                    raise OSError(ctypes.get_last_error(), '无法释放记忆写入屏障。')
        else:
            import fcntl

            def attempt():
                try:
                    fcntl.flock(stream.fileno(), (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
                    return True
                except BlockingIOError:
                    return False

            def release():
                fcntl.flock(stream.fileno(), fcntl.LOCK_UN)
        try:
            while not acquired:
                acquired = attempt()
                if not acquired:
                    if time.monotonic() >= deadline:
                        raise MemoryBusyError('记忆任务尚未退出，未清空记忆；记忆已暂时停用，请稍后重试。')
                    time.sleep(min(.05, max(0, deadline - time.monotonic())))
            if _regular(path) != identity:
                raise ValueError('记忆锁文件已改变。')
            yield
        finally:
            if acquired:
                release()


class OwnerMemory:
    # These are resource directories, never ordinary thread/history databases.
    CONTENTS = ('store', 'memories', 'memories_v2', 'memories_extensions')
    MODEL = 'gpt-6-luna'

    def __init__(self, state_dir):
        self.state_dir = Path(state_dir).absolute()
        if os.name == 'nt':
            from .artifact_access import expand_windows_short_path
            canonical = self.state_dir.resolve()
            if expand_windows_short_path(self.state_dir) != canonical:
                raise ValueError('记忆所属用户目录包含重定向。')
            self.state_dir = canonical
        self.base = owned_runtime_home(self.state_dir, '', '').parent
        self.root = self.base / 'owner-memory'
        self.owner = _digest(str(self.state_dir))

    @contextmanager
    def _directories(self):
        from .file_open_with import _directory_grant
        with ExitStack() as pins:
            for directory in (*reversed(self.root.parents), self.root):
                if not directory.exists():
                    directory.mkdir()
                pins.enter_context(_directory_grant(directory))
            yield

    def _read(self, name, default):
        path = self.root / name
        try:
            snapshot = open(path, 'rb', opener=_open_policy_snapshot)
        except FileNotFoundError:
            return default
        with snapshot:
            details = os.fstat(snapshot.fileno())
            if (not stat.S_ISREG(details.st_mode) or details.st_nlink > 1
                    or getattr(details, 'st_file_attributes', 0) & 0x400):
                raise ValueError('记忆文件身份无效。')
            raw = snapshot.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError('记忆配置过大。')
        return json.loads(raw)

    def _write(self, name, value):
        path = self.root / name
        if path.exists():
            _regular(path)
        descriptor, temporary = tempfile.mkstemp(prefix='.memory-', dir=self.root)
        try:
            with os.fdopen(descriptor, 'wb') as stream:
                stream.write(_json(value))
                stream.flush()
                os.fsync(stream.fileno())
            _replace_snapshot(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def _policy(self):
        policy = self._read('policy.json', dict(version=1, owner=self.owner, epoch=0,
            enabled=False, disable_on_external_context=True, revoked_sources=[]))
        if (not isinstance(policy, dict) or set(policy) != {'version', 'owner', 'epoch',
                'enabled', 'disable_on_external_context', 'revoked_sources'} or policy['version'] != 1
                or policy['owner'] != self.owner or type(policy['epoch']) is not int
                or not 0 <= policy['epoch'] < 2 ** 63 - 1
                or type(policy['enabled']) is not bool
                or type(policy['disable_on_external_context']) is not bool
                or not isinstance(policy['revoked_sources'], list)
                or any(not isinstance(name, str) or len(name) != 24
                    or any(c not in '0123456789abcdef' for c in name) for name in policy['revoked_sources'])
                or len(set(policy['revoked_sources'])) != len(policy['revoked_sources'])):
            raise ValueError('记忆策略不属于当前用户或已损坏。')
        return policy

    @staticmethod
    def _public(policy):
        return {key: policy[key] for key in ('enabled', 'disable_on_external_context')} | {
            'revision': _digest(policy)}

    def read(self):
        with self._directories():
            return self._public(self._policy())

    def change(self, *, enabled, disable_on_external_context, revision, reset=False, timeout=30):
        if type(enabled) is not bool or type(disable_on_external_context) is not bool or type(reset) is not bool:
            raise ValueError('记忆设置无效。')
        deadline = time.monotonic() + timeout
        with self._directories(), _byte_lock(self.root / 'control.lock', exclusive=True, deadline=deadline):
            before = self._policy()
            if revision != _digest(before):
                raise MemoryBusyError('记忆设置已改变，请刷新后重试。')
            stopped = dict(before, epoch=before['epoch'] + 1, enabled=False)
            # Durable before waiting: live read paths and writer watchers observe
            # the stop even if this maintenance call times out or the service exits.
            self._write('policy.json', stopped)
            with _byte_lock(self.root / 'writers.lock', exclusive=True, deadline=deadline):
                if reset:
                    self._clear()
                after = dict(stopped, enabled=enabled,
                    disable_on_external_context=disable_on_external_context)
                self._write('policy.json', after)
            return self._public(after)

    def _clear(self):
        targets = [self.root / name for name in self.CONTENTS]
        # Validate every descendant before removing any. Do not follow junctions
        # or symlinks, and do not touch policy, sources, locks, or native homes.
        for target in targets:
            if (target.parent != self.root or target.name not in self.CONTENTS
                    or not target.absolute().is_relative_to(self.root.absolute())):
                raise ValueError('记忆清空范围无效。')
            if target.exists() or target.is_symlink():
                pending = [target]
                while pending:
                    entry = pending.pop()
                    details = entry.lstat()
                    if (stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400
                            or not (stat.S_ISDIR(details.st_mode) or stat.S_ISREG(details.st_mode))
                            or stat.S_ISREG(details.st_mode) and details.st_nlink != 1):
                        raise ValueError('记忆目录包含链接或异常文件，未执行清空。')
                    if stat.S_ISDIR(details.st_mode):
                        pending.extend(entry.iterdir())
        for target in targets:
            if target.exists():
                if target.is_dir():
                    shutil.rmtree(target)
                else:
                    target.unlink()

    def register_home(self, conversation_id, configuration, home):
        expected = owned_runtime_home(self.state_dir, conversation_id, configuration)
        if Path(home) != expected or expected.parent != self.base:
            raise ValueError('记忆来源不属于当前用户的聊天。')
        from .file_open_with import _directory_grant
        deadline = time.monotonic() + 30
        with self._directories(), _directory_grant(expected) as identity, \
                _byte_lock(self.root / 'control.lock', exclusive=True, deadline=deadline):
            registry = self._read('sources.json', {'version': 1, 'owner': self.owner, 'sources': {}})
            if (set(registry) != {'version', 'owner', 'sources'} or registry['version'] != 1
                    or registry['owner'] != self.owner or not isinstance(registry['sources'], dict)):
                raise ValueError('记忆来源登记已损坏。')
            sources = dict(registry['sources'])
            for name, value in sources.items():
                if (len(name) != 24 or any(c not in '0123456789abcdef' for c in name)
                        or not isinstance(value, dict) or set(value) != {'identity', 'chat', 'configuration'}
                        or not isinstance(value['identity'], list) or len(value['identity']) != 2
                        or any(type(n) is not int or n < 0 for n in value['identity'])
                        or any(not isinstance(value[key], str) or len(value[key]) != 64
                            or any(c not in '0123456789abcdef' for c in value[key])
                            for key in ('chat', 'configuration'))):
                    raise ValueError('记忆来源登记已损坏。')
            policy = self._policy()
            if expected.name in policy['revoked_sources']:
                raise ValueError('此聊天的记忆来源已退役。')
            missing = []
            for name, value in sources.items():
                try:
                    actual = _directory_identity(self.base / name)
                except FileNotFoundError:
                    missing.append(name)
                    continue
                if list(actual) != value['identity']:
                    raise ValueError('记忆来源目录身份发生变化。')
            for name in missing:
                del sources[name]
            prior = sources.get(expected.name)
            entry = {'identity': list(identity), 'chat': _digest(conversation_id),
                     'configuration': _digest(configuration)}
            if prior is not None and prior != entry:
                raise ValueError('记忆来源目录身份发生变化。')
            if len(sources) >= 4096 and expected.name not in sources:
                raise ValueError('记忆来源数量已达到当前上限。')
            sources[expected.name] = entry
            if sources != registry['sources']:
                stopped = dict(policy, enabled=False, epoch=policy['epoch'] + 1,
                    revoked_sources=sorted(set(policy['revoked_sources']) | set(missing)))
                self._write('policy.json', stopped)
                # A previous snapshot cannot consolidate the newly expanded
                # owner dataset. Quiesce it before publishing the new registry.
                with _byte_lock(self.root / 'writers.lock', exclusive=True, deadline=deadline):
                    registry = dict(registry, sources=sources)
                    self._write('sources.json', registry)
                    policy = dict(stopped, enabled=policy['enabled'])
                    self._write('policy.json', policy)
            elif not (self.root / 'policy.json').exists():
                self._write('policy.json', policy)
            # Stable source snapshot is separately hash-bound into a private
            # launcher sidecar. No user TOML can substitute this list or root.
            return {'version': 1, 'owner': self.owner, 'root': str(self.root),
                    'root_identity': list(_directory_identity(self.root)),
                    'code_home': str(expected), 'sources': sources,
                    'sources_revision': _digest(registry),
                    'extract_model': self.MODEL, 'consolidation_model': self.MODEL}

def _directory_identity(path):
    from .file_open_with import _directory_identity as identity
    return identity(path)


@dataclass(frozen=True)
class MemoryLaunchGrant:
    resource: OwnerMemory
    conversation_id: str
    configuration: str
    reference: object
    candidate_sha256: str

    @contextmanager
    def launch_inputs(self, reference, candidate_sha256):
        from .artifact_access import file_identity, open_registered_file
        if (reference != self.reference or candidate_sha256 != self.candidate_sha256
                or len(candidate_sha256) != 64
                or any(c not in '0123456789abcdef' for c in candidate_sha256)):
            raise ValueError('记忆执行版本或聊天来源已改变。')
        descriptor = self.resource.register_home(self.conversation_id, self.configuration, reference.code_home)
        with self.resource._directories(), tempfile.TemporaryDirectory(prefix='grant-', dir=self.resource.root) as temporary:
            directory = Path(temporary)
            if not directory.absolute().is_relative_to(self.resource.root.absolute()):
                raise ValueError('记忆授权目录无效。')
            path = directory / 'memory.json'
            raw = _json(descriptor)
            path.write_bytes(raw)
            digest = hashlib.sha256(raw).hexdigest()
            with open_registered_file(path, file_identity(path.stat())):
                yield (['--workbench-memory-descriptor', str(path), '--workbench-memory-descriptor-sha256', digest],
                    {'version': 1, 'capabilityId': self.resource.owner, 'descriptorSha256': digest})
