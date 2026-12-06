"""Trusted, private compiled-resource export. No catalog or execution admission."""
from contextlib import ExitStack
from dataclasses import dataclass, field
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import threading
import time
import uuid

from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .configuration_execution_release import RELEASE as SKILLS_EXECUTION_RELEASE
from .configuration_launcher import _executable
from .file_open_with import _directory_grant
from .native_startup_clock import StartupBudget, expiry, local_preparation
from .skill_roots import SkillRoots
from .transport import StdioJsonRpcTransport, TransportStartError


# Only reviewed backend metadata may register a candidate. Never a request field.
RELEASE = SKILLS_EXECUTION_RELEASE
MAX_RESULT_BYTES = 4 * 1024 * 1024
MAX_FILES = 1024
MAX_BYTES = 2 * 1024 * 1024
_HASH = re.compile(r'[0-9a-f]{64}\Z')
_ORIGIN = object()


class SystemResourceHostError(RuntimeError):
    def __init__(self, stage, *, cleanup_session=None):
        self.stage = stage
        self.cleanup_session = cleanup_session  # Private close-retry handle; never serialize.
        super().__init__('系统技能资源导出未完成：' + stage)


class SystemResourceTransport(StdioJsonRpcTransport):
    # Bounds the original JSONL response, including its envelope and newline.
    _MAX_MESSAGE_BYTES = MAX_RESULT_BYTES


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _hash(value):
    return isinstance(value, str) and _HASH.fullmatch(value) is not None


def identity():
    return _identity(RELEASE)


def _identity(release):
    if (type(release) is not dict or set(release) != {'version', 'path', 'sha256', 'size'}
            or not isinstance(release['version'], str) or not release['version']
            or not isinstance(release['path'], str) or not release['path']
            or not _hash(release['sha256']) or type(release['size']) is not int or release['size'] <= 0):
        raise SystemResourceHostError('unavailable')
    return {'version': release['version'], 'sha256': release['sha256']}


@dataclass(frozen=True, init=False)
class NativeSystemSkillExport:
    result_bytes: bytes
    owner_scope: str
    candidate_sha256: str
    capability_id: str
    _origin: object = field(repr=False, compare=False)

    def __init__(self, origin, result_bytes, descriptor):
        if origin is not _ORIGIN:
            raise SystemResourceHostError('provenance')
        for name, value in dict(result_bytes=result_bytes, owner_scope=descriptor['owner_scope'],
                candidate_sha256=descriptor['candidate_sha256'], capability_id=descriptor['capability_id'], _origin=origin).items():
            object.__setattr__(self, name, value)


def verified_payload(value, service, owner):
    """Internal publisher glue. Origin proof does not replace byte/tree validation."""
    if (type(value) is not NativeSystemSkillExport or value._origin is not _ORIGIN
            or value.owner_scope != SkillRoots(service)._owner(owner)[1]):
        raise SystemResourceHostError('provenance')
    return json.loads(value.result_bytes), dict(expected_owner_scope=value.owner_scope,
        expected_candidate_sha256=value.candidate_sha256, expected_capability_id=value.capability_id)


def _check(deadline, cancel):
    if cancel.is_set():
        raise SystemResourceHostError('cancelled')
    if time.monotonic() >= expiry(deadline):
        raise SystemResourceHostError('timeout')


def _result(value, descriptor):
    fields = {'schema_version', 'resource_kind', 'capability_id', 'owner_scope', 'candidate_sha256',
              'tree_sha256', 'file_count', 'total_bytes', 'files'}
    if (type(value) is not dict or set(value) != fields or type(value['schema_version']) is not int
            or value['schema_version'] != 1 or value['resource_kind'] != 'embedded_system'
            or any(value[key] != descriptor[key] for key in ('capability_id', 'owner_scope', 'candidate_sha256'))
            or not _hash(value['tree_sha256']) or type(value['file_count']) is not int
            or not 0 <= value['file_count'] <= MAX_FILES or type(value['total_bytes']) is not int
            or not 0 <= value['total_bytes'] <= MAX_BYTES or type(value['files']) is not list
            or len(value['files']) != value['file_count']):
        raise SystemResourceHostError('result')
    total = 0
    for row in value['files']:
        if (type(row) is not dict or set(row) != {'path', 'size', 'sha256', 'bytes_base64'}
                or not isinstance(row['path'], str) or not row['path'] or not _hash(row['sha256'])
                or type(row['size']) is not int or not 0 <= row['size'] <= MAX_BYTES
                or not isinstance(row['bytes_base64'], str)):
            raise SystemResourceHostError('result')
        total += row['size']
    raw = _json(value)
    if total != value['total_bytes'] or len(raw) > MAX_RESULT_BYTES:
        raise SystemResourceHostError('result')
    return raw  # Publisher must still decode and verify every path/byte/hash/tree.


class _Call:
    def __init__(self):
        self.pins, self.parents = ExitStack(), ExitStack()
        self.transport = None
        self.capsule = None
        self.capsule_identity = None
        self.closed = self.process_closed = False
        self.lock = threading.Lock()

    def close(self):
        with self.lock:
            if self.closed:
                return
            if self.transport is not None and not self.process_closed:
                self.transport.close()  # Includes the entire owned Windows job.
                if self.transport.returncode is None:
                    raise SystemResourceHostError('cleanup', cleanup_session=self)
                self.process_closed = True
            self.pins.close()  # Process is stopped; child pins would prevent deletion.
            if self.capsule is not None:
                info = self.capsule.lstat()
                if ((info.st_dev, info.st_ino) != self.capsule_identity or self.capsule.is_symlink()
                        or getattr(info, 'st_file_attributes', 0) & 0x400):
                    raise SystemResourceHostError('cleanup', cleanup_session=self)
                shutil.rmtree(self.capsule)  # Still-owned UUID only; parent remains pinned.
                self.capsule = None
            self.parents.close()
            self.closed = True


def _capsule(call, owner_root, owner_scope, candidate_sha256):
    base = owner_root / 'system-resource-capsules'
    for path in (*reversed(base.parents), base):
        try:
            path.lstat()
        except FileNotFoundError:
            path.mkdir()  # Do not adopt an intervening creation.
        call.parents.enter_context(_directory_grant(path))
    home = base / uuid.uuid4().hex
    home.mkdir()
    call.capsule = home
    info = home.stat()
    call.capsule_identity = info.st_dev, info.st_ino
    call.pins.enter_context(_directory_grant(home))
    for name in ('home', 'appdata', 'localappdata', 'temp'):
        path = home / name
        path.mkdir()
        call.pins.enter_context(_directory_grant(path))
    descriptor = dict(schema_version=1, mode='system_skill_resources_v1', purpose='system_skill_resources',
        capability_id=uuid.uuid4().hex, owner_scope=owner_scope, candidate_sha256=candidate_sha256)
    raw = _json(descriptor)
    path = home / 'descriptor.json'
    with path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    path = validate_local_artifact(path)
    stream = call.pins.enter_context(open_registered_file(path, file_identity(path.stat())))
    if stream.read() != raw:
        raise SystemResourceHostError('capsule')
    return descriptor, _sha(raw)


def _environment(home):
    # No inherited provider credentials/proxies/config/PATH. This is not a firewall;
    # the separately admitted native mode is restricted to compiled-resource reads.
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ}
    env.update(HOME=str(home / 'home'), USERPROFILE=str(home / 'home'), CODEX_HOME=str(home / 'home'),
        APPDATA=str(home / 'appdata'), LOCALAPPDATA=str(home / 'localappdata'),
        TEMP=str(home / 'temp'), TMP=str(home / 'temp'))
    return env


class SystemSkillResourceHost:
    def __init__(self, service, *, transport_factory=SystemResourceTransport):
        self.service, self.transport_factory = service, transport_factory
        self._lock = threading.Lock()
        self._pending = None

    @staticmethod
    def identity():
        return identity()

    def available(self):
        try:
            identity()
            return os.name == 'nt' and validate_local_artifact(Path(self.service.root) / RELEASE['path']).stat().st_size == RELEASE['size']
        except (SystemResourceHostError, OSError, ValueError):
            return False

    def close(self):
        with self._lock:
            if self._pending is not None:
                try:
                    self._pending.close()
                except Exception:
                    raise SystemResourceHostError('cleanup', cleanup_session=self._pending) from None
                self._pending = None

    def export(self, owner, *, deadline=None, cancel_event=None, side_conversation=False, collaboration=False, attached_side=False):
        if attached_side and (side_conversation or collaboration):
            raise SystemResourceHostError('request')
        if not self._lock.acquire(blocking=False):
            raise SystemResourceHostError('busy')
        call, watcher = None, None
        finished = threading.Event()
        try:
            if self._pending is not None:
                raise SystemResourceHostError('cleanup', cleanup_session=self._pending)
            from . import owner_execution_release
            if attached_side:
                from .attached_side_release import RELEASE as selected
            elif collaboration:
                from .collaboration_release import for_identity
                from . import configuration_launcher
                selected = for_identity(configuration_launcher.identity('scalar_catalog_v5', compatible_successor=True))
            else:
                selected = owner_execution_release.RELEASE if side_conversation else RELEASE
            _identity(selected)
            release = dict(selected)
            if deadline is None or isinstance(deadline, StartupBudget):
                deadline = StartupBudget(30, parent=deadline)
            elif type(deadline) not in (int, float) or not math.isfinite(deadline):
                raise SystemResourceHostError('request')
            else:
                deadline = min(deadline, time.monotonic() + 30)
            cancel = cancel_event if cancel_event is not None else threading.Event()
            _check(deadline, cancel)
            owner_root, owner_scope = SkillRoots(self.service)._owner(owner)
            call = _Call()
            self._pending = call
            executable = call.pins.enter_context(_executable(self.service.root, deadline, cancel, release))
            descriptor, digest = _capsule(call, owner_root, owner_scope, release['sha256'])
            _check(deadline, cancel)
            try:
                with local_preparation(deadline):
                    call.transport = self.transport_factory([str(executable), '--workbench-descriptor', str(call.capsule / 'descriptor.json'),
                        '--descriptor-sha256', digest], cwd=str(call.capsule), env=_environment(call.capsule), stderr_limit=0)
            except TransportStartError as error:
                call.transport = error.cleanup_transport
                raise SystemResourceHostError('startup') from None
            def watch():
                while not finished.wait(.025):
                    if cancel.is_set() or time.monotonic() >= expiry(deadline):
                        try:
                            call.close()
                        except Exception:
                            pass
                        return
            watcher = threading.Thread(target=watch, name='system-resource-deadline', daemon=True)
            watcher.start()
            _check(deadline, cancel)
            ack = call.transport.request('initialize', {'clientInfo': {'name': '890_system_skill_resources', 'version': '1'},
                'capabilities': {'experimentalApi': True}}, timeout=max(.001, expiry(deadline) - time.monotonic()))
            proof = dict(userAgent='890-native-system-skill-resources-v1', capabilities={'systemSkillResources': True},
                systemSkillResources=dict(version=1, capabilityId=descriptor['capability_id'],
                    ownerScope=owner_scope, candidateSha256=release['sha256']))
            if _json(ack) != _json(proof):
                raise SystemResourceHostError('identity')
            _check(deadline, cancel)
            call.transport.notify('initialized', {})
            value = call.transport.request('skills/systemResources', {}, timeout=max(.001, expiry(deadline) - time.monotonic()))
            _check(deadline, cancel)
            raw = _result(value, descriptor)
            finished.set()
            call.close()
            self._pending = None
            if SkillRoots(self.service)._owner(owner) != (owner_root, owner_scope):
                raise SystemResourceHostError('owner')
            _check(deadline, cancel)
            return NativeSystemSkillExport(_ORIGIN, raw, descriptor)
        except SystemResourceHostError:
            raise
        except Exception:
            raise SystemResourceHostError('read') from None
        finally:
            finished.set()
            try:
                if watcher is not None:
                    watcher.join(timeout=1)
                if call is not None:
                    try:
                        call.close()
                    except Exception:
                        raise SystemResourceHostError('cleanup', cleanup_session=call) from None
                    self._pending = None
            finally:
                self._lock.release()
