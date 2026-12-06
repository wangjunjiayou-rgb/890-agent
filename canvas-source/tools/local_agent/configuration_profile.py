"""Server-owned profile selection and byte captures; no native/HTTP integration.

directory is an authorized owner root supplied by the host, never a client path.
Returned captures are internal: base/profile raw bytes must not be published.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import threading
import uuid

from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .custom_file_handlers import CONFIG_LIMIT
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


UNSET = object()
SELECTION_LIMIT = 4096
_NAME = re.compile(r'[A-Za-z0-9_-]+\Z')
_locks_guard = threading.Lock()
_locks = {}


class ProfileError(ValueError):
    """A fixed safe message; never includes captured configuration or OS errors."""


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _cancel(event):
    if event is not None and event.is_set():
        raise InterruptedError('配置档案读取已停止。')


def _directory(value):
    if not isinstance(value, (str, Path)):
        raise ProfileError('配置档案目录无效。')
    raw = str(value)
    path = Path(raw)
    if (not path.is_absolute() or raw.startswith(('\\', '//')) or '\0' in raw
            or len(raw) > 8192 or '..' in raw.replace('\\', '/').split('/')):
        raise ProfileError('配置档案必须使用明确的本机目录。')
    for part in path.parts[1:]:
        if ':' in part or part.endswith((' ', '.')) or PureWindowsPath(part).is_reserved():
            raise ProfileError('配置档案目录无效。')
    return path


def normalize_name(name):
    if name is None:
        return None
    # ProfileV2Name grammar plus Windows' regular-file component boundary.
    if (not isinstance(name, str) or not _NAME.fullmatch(name) or len(name) + len('.config.toml') > 255
            or PureWindowsPath(name + '.config.toml').is_reserved()):
        raise ProfileError('配置档案名称无效或无法创建为普通 Windows 文件。')
    # Native legacy-profile checks compare the logical name exactly. Windows
    # aliases filename case itself; that must not change ProfileV2Name metadata.
    return name


def _lock(directory):
    key = os.path.normcase(str(directory / 'desktop/active-profile.json'))
    with _locks_guard:
        return _locks.setdefault(key, threading.RLock())


def _directory_stamp(path):
    try:
        details = path.lstat()
    except FileNotFoundError:
        return None
    if (not stat.S_ISDIR(details.st_mode) or stat.S_ISLNK(details.st_mode)
            or getattr(details, 'st_file_attributes', 0) & 0x400):
        raise ProfileError('配置档案目录必须是实际本机目录。')
    return [details.st_dev, details.st_ino]


@contextmanager
def _scope(directory, cancel_event=None):
    """Pin existing ancestors; absence is recorded, not silently materialized."""
    desktop = directory / 'desktop'
    with ExitStack() as stack:
        chain = []
        for path in (*reversed(desktop.parents), desktop):
            _cancel(cancel_event)
            identity = _directory_stamp(path)
            if identity is not None and list(stack.enter_context(_directory_grant(path))) != identity:
                raise WorkspaceConflict('配置档案目录已改变，请重新读取。')
            chain.append([os.path.normcase(str(path)), identity])
        yield desktop, chain


def _file(path, stack, limit, cancel_event=None):
    _cancel(cancel_event)
    try:
        details = path.lstat()
    except FileNotFoundError:
        return {'path': str(path), 'exists': False, 'raw': None, 'identity': None, 'sha256': _sha(b'')}
    if (not stat.S_ISREG(details.st_mode) or details.st_nlink != 1 or stat.S_ISLNK(details.st_mode)
            or getattr(details, 'st_file_attributes', 0) & 0x400):
        raise ProfileError('配置档案来源必须是无链接的独立普通文件。')
    identity = file_identity(details)
    # Preserve logical profile case while pinning the actual Windows spelling.
    # This no-follow validation also rejects a replaced/link/hardlinked source.
    path = validate_local_artifact(path)
    stream = stack.enter_context(open_registered_file(path, identity))
    raw = stream.read(limit + 1)
    _cancel(cancel_event)
    if len(raw) > limit:
        raise ProfileError('配置档案文件超过大小限制。')
    try:
        raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        raise ProfileError('配置档案文件必须使用 UTF-8 编码。') from None
    return {'path': str(path), 'exists': True, 'raw': raw, 'identity': identity, 'sha256': _sha(raw)}


def _file_stamp(source):
    return {key: source[key] for key in ('path', 'exists', 'identity', 'sha256')}


def _exists(path):
    try:
        path.lstat()
        return True
    except FileNotFoundError:
        return False


def _pairs(values):
    result = {}
    for key, value in values:
        if key in result:
            raise ProfileError('配置档案选择记录格式无效。')
        result[key] = value
    return result


def _selection(desktop, chain, stack, cancel_event=None):
    source = _file(desktop / 'active-profile.json', stack, SELECTION_LIMIT, cancel_event)
    name = None
    if source['exists']:
        try:
            data = json.loads(source['raw'].decode('utf-8-sig'), object_pairs_hook=_pairs)
            if (type(data) is not dict or set(data) != {'version', 'name'}
                    or type(data['version']) is not int or data['version'] != 1):
                raise ProfileError('配置档案选择记录格式无效。')
            name = normalize_name(data['name'])
        except (ValueError, TypeError, KeyError, UnicodeError):
            raise ProfileError('配置档案选择记录格式无效。') from None
    revision = _sha(_json({'version': 1, 'directories': chain, 'source': _file_stamp(source)}))
    return dict(name=name, revision=revision, **_file_stamp(source))


def _capture(directory, pinned_name, cancel_event=None):
    with _scope(directory, cancel_event) as (desktop, chain), ExitStack() as files:
        pinned = pinned_name is not UNSET
        selection = None if pinned else _selection(desktop, chain, files, cancel_event)
        name = normalize_name(pinned_name) if pinned else selection['name']
        base = _file(desktop / 'config.toml', files, CONFIG_LIMIT, cancel_event)
        profile = _file(desktop / (name + '.config.toml'), files, CONFIG_LIMIT, cancel_event) if name else None
        # Recheck missing paths/owner directories too: new files cannot be hidden
        # behind a prior "absent" result. Existing Windows handles deny mutation.
        # The outer scope still holds each existing directory. Check the original
        # names, including missing components, without opening a second set of handles.
        for path, (_, identity) in zip((*reversed(desktop.parents), desktop), chain):
            _cancel(cancel_event)
            if _directory_stamp(path) != identity:
                raise WorkspaceConflict('配置档案目录已改变，请重新读取。')
        for source in (base, profile):
            if source is not None and not source['exists'] and _exists(Path(source['path'])):
                raise WorkspaceConflict('配置档案来源已改变，请重新读取。')
        if selection is not None and not selection['exists'] and _exists(Path(selection['path'])):
            raise WorkspaceConflict('配置档案选择已改变，请重新读取。')
        stamp = {'version': 1, 'directory': os.path.normcase(str(directory)), 'directories': chain,
                 'name': name, 'pinned': pinned, 'selection': selection,
                 'base': _file_stamp(base), 'profile': _file_stamp(profile) if profile else None}
        return {'version': 1, 'directory': str(directory), 'user_source_dir': str(desktop),
                'name': name, 'pinned': pinned, 'selection': selection, 'base': base, 'profile': profile,
                'directories': chain, 'revision': _sha(_json(stamp))}


def capture(directory, *, pinned_name=UNSET, cancel_event=None):
    """Read trusted original bytes. Explicit None pins the base-only selection."""
    try:
        directory = _directory(directory)
        with _lock(directory):
            return _capture(directory, pinned_name, cancel_event)
    except (ProfileError, WorkspaceConflict, InterruptedError):
        raise
    except (OSError, ValueError, TypeError):
        raise ProfileError('无法安全读取配置档案。') from None


def verify(directory, snapshot, *, cancel_event=None):
    """Revalidate this exact capture; never follow a new global profile for it."""
    try:
        directory = _directory(directory)
        if (type(snapshot) is not dict or snapshot.get('version') != 1
                or type(snapshot.get('pinned')) is not bool
                or snapshot.get('directory') != str(directory)):
            raise WorkspaceConflict('配置档案捕获身份无效。')
        current = capture(directory, pinned_name=snapshot['name'] if snapshot['pinned'] else UNSET,
                          cancel_event=cancel_event)
        if current != snapshot:
            raise WorkspaceConflict('配置档案来源或选择已改变，请重新读取。')
        return current
    except InterruptedError:
        raise
    except (ProfileError, OSError, ValueError, KeyError, TypeError):
        raise WorkspaceConflict('配置档案来源或选择已改变，请重新读取。') from None


def select(directory, name, expected_revision):
    """Host-only selector CAS. Never creates/rewrites base or profile files."""
    try:
        directory, name = _directory(directory), normalize_name(name)
        if not isinstance(expected_revision, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_revision):
            raise WorkspaceConflict('配置档案选择版本无效，请重新读取。')
        with _lock(directory), _scope(directory) as (desktop, chain):
            with ExitStack() as files:
                current = _selection(desktop, chain, files)
            if current['revision'] != expected_revision:
                raise WorkspaceConflict('配置档案选择已改变，请重新读取。')
            if current['name'] == name:
                return current
            with ExitStack() as created:
                # Existing ancestors remain pinned. Create only the previously
                # absent components, and reject an intervening external create.
                for raw, identity in chain:
                    path = Path(raw)
                    if identity is None:
                        path.mkdir()
                        created.enter_context(_directory_grant(path))
                with _scope(directory) as (_, write_chain):
                    temporary = desktop / ('active-profile.' + uuid.uuid4().hex + '.tmp')
                    try:
                        payload = _json({'version': 1, 'name': name}) + b'\n'
                        with temporary.open('xb') as stream:
                            stream.write(payload)
                            stream.flush()
                            os.fsync(stream.fileno())
                        with ExitStack() as files:
                            latest = _selection(desktop, write_chain, files)
                        # Directory creation was ours; compare the exact selector
                        # source rather than the pre-creation aggregate revision.
                        if any(latest[key] != current[key] for key in ('name', 'exists', 'path', 'identity', 'sha256')):
                            raise WorkspaceConflict('配置档案选择已改变，请重新读取。')
                        destination = desktop / 'active-profile.json'
                        if current['exists']:
                            os.replace(temporary, destination)
                        elif os.name == 'nt':
                            # Windows rename is no-clobber: do not overwrite a
                            # selector created after our last absence check.
                            os.rename(temporary, destination)
                        else:
                            os.link(temporary, destination)
                            temporary.unlink()
                    finally:
                        temporary.unlink(missing_ok=True)
                    with ExitStack() as files:
                        return _selection(desktop, write_chain, files)
    except (ProfileError, WorkspaceConflict):
        raise
    except FileExistsError:
        raise WorkspaceConflict('配置档案目录或选择已改变，请重新读取。') from None
    except (OSError, ValueError, TypeError):
        raise ProfileError('无法安全保存配置档案选择。') from None
