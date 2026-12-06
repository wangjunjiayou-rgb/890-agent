"""Private R16 capsule. Only the future root coordinator may issue its grant."""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import shutil
import threading
import uuid

from .configuration_bundle import BundleReference, _path
from .file_open_with import _directory_grant
from .skill_catalog_host import _json, _pin_file
from .skill_roots import SkillRoots
from .owner_capsule_recovery import CapsuleRecord

_TOKEN = object()
_SHA = re.compile(r'[0-9a-f]{64}')
_ID = re.compile(r'[0-9a-f]{32}')
CAPABILITIES = ('retain_after_parent_turn', 'durable_descendant_projection',
                'route_child_requests', 'reconcile_descendants',
                'expected_turn_cascade', 'reject_direct_v2_child_input')
_OWNER_FIELDS = {'schema_version', 'contract', 'state', 'owner_scope', 'conversation_id',
                 'owner_instance_id', 'generation', 'lease_id', 'configuration_fingerprint',
                 'configuration_descriptor_sha256', 'accepted_cwd', 'root_thread_id', 'capabilities'}


class CollaborationExecutionError(ValueError):
    def __init__(self, *, cleanup_capsule=None):
        self.cleanup_capsule = cleanup_capsule
        super().__init__('协作会话私有输入未完成验证。')


def _digest(value):
    return hashlib.sha256(value).hexdigest()


def _matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _key(value):
    return str(_path(value)).replace('\\', '/').translate(str.maketrans(
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'))


def validate_material(proof, snapshot, payloads, *, reference, owner_scope, accepted_cwd):
    """Validate captured bytes; this function itself grants no filesystem access."""
    if (not isinstance(reference, BundleReference) or type(proof) is not dict
            or set(proof) != _OWNER_FIELDS or proof['schema_version'] != 1
            or type(proof['schema_version']) is not int or proof['contract'] != 'root_owner_v1'
            or proof['state'] != 'ready' or proof['owner_scope'] != owner_scope
            or not _matches(_SHA, owner_scope)
            or any(not _matches(_ID, proof[key]) for key in
                   ('conversation_id', 'owner_instance_id', 'lease_id'))
            or type(proof['generation']) is not int or not 1 <= proof['generation'] <= 2**53 - 1
            or proof['configuration_fingerprint'] != reference.fingerprint
            or proof['configuration_descriptor_sha256'] != reference.descriptor_sha256
            or not _matches(_SHA, reference.fingerprint)
            or not _matches(_SHA, reference.descriptor_sha256)
            or _key(proof['accepted_cwd']) != _key(accepted_cwd)
            or proof['capabilities'] != list(CAPABILITIES)):
        raise CollaborationExecutionError()
    root = proof['root_thread_id']
    if root is not None:
        try:
            if not isinstance(root, str) or str(uuid.UUID(root)) != root:
                raise ValueError()
        except (ValueError, TypeError, AttributeError):
            raise CollaborationExecutionError() from None
    snapshot, payloads = validate_snapshot(snapshot, payloads)
    return deepcopy(proof), snapshot, payloads


def validate_snapshot(snapshot, payloads):
    """Validate read-only role bytes, without creating an execution grant."""
    if (type(snapshot) is not dict or set(snapshot) !=
            {'schema_version', 'model_catalog_sha256', 'role_files', 'role_directories', 'system_config'}
            or type(snapshot['schema_version']) is not int or snapshot['schema_version'] != 2
            or not _matches(_SHA, snapshot['model_catalog_sha256'])
            or type(snapshot['role_files']) is not list or len(snapshot['role_files']) > 256
            or type(snapshot['role_directories']) is not list or len(snapshot['role_directories']) > 256
            or type(payloads) is not dict):
        raise CollaborationExecutionError()
    files, used, total = {}, set(), 0
    system = snapshot['system_config']
    if (type(system) is not dict or set(system) != {'path', 'sha256', 'bytes'}
            or type(system['bytes']) is not int or not 0 <= system['bytes'] <= 1024 * 1024
            or type(system['path']) is not str
            or Path(system['path']).name != 'config.toml'):
        raise CollaborationExecutionError()
    _key(system['path'])
    if system['sha256'] is None:
        if system['bytes'] != 0:
            raise CollaborationExecutionError()
    else:
        raw = payloads.get(system['sha256']) if _matches(_SHA, system['sha256']) else None
        if type(raw) is not bytes or len(raw) != system['bytes'] or _digest(raw) != system['sha256']:
            raise CollaborationExecutionError()
        try:
            raw.decode('utf-8-sig')
        except UnicodeError:
            raise CollaborationExecutionError() from None
        used.add(system['sha256'])
        total += len(raw)
    for entry in snapshot['role_files']:
        if (type(entry) is not dict or set(entry) != {'path', 'sha256', 'bytes'}
                or not _matches(_SHA, entry['sha256'])
                or type(entry['bytes']) is not int or not 0 <= entry['bytes'] <= 256 * 1024):
            raise CollaborationExecutionError()
        key = _key(entry['path'])
        raw = payloads.get(entry['sha256'])
        if (key in files or type(raw) is not bytes or len(raw) != entry['bytes']
                or _digest(raw) != entry['sha256']):
            raise CollaborationExecutionError()
        try:
            raw.decode('utf-8')
        except UnicodeError:
            raise CollaborationExecutionError() from None
        files[key] = entry
        used.add(entry['sha256'])
        total += len(raw)
    if total > 8 * 1024 * 1024 or set(payloads) != used:
        raise CollaborationExecutionError()
    directories = set()
    for entry in snapshot['role_directories']:
        if type(entry) is not dict or set(entry) != {'path', 'files'} or type(entry['files']) is not list:
            raise CollaborationExecutionError()
        key = _key(entry['path'])
        keys = [_key(path) for path in entry['files']]
        if (key in directories or len(keys) > 256 or len(set(keys)) != len(keys)
                or entry['files'] != sorted(entry['files']) or any(path not in files or not path.startswith(key + '/')
                    or not path.endswith('.toml') for path in keys)):
            raise CollaborationExecutionError()
        directories.add(key)
    if _key(Path(system['path']).parent / 'agents') not in directories:
        raise CollaborationExecutionError()
    return deepcopy(snapshot), dict(payloads)


class CollaborationGrant:
    """Coordinator-held source/owner lease; never construct from an HTTP body."""
    def __init__(self, token, proof, snapshot, payloads, validate):
        if token is not _TOKEN or not callable(validate):
            raise CollaborationExecutionError()
        self._proof, self._snapshot = deepcopy(proof), deepcopy(snapshot)
        self._payloads, self._validate = dict(payloads), validate

    def material(self, **binding):
        # The coordinator checks its live ready generation, persisted graph,
        # source capture freshness and owned read grants on every factory entry.
        self._validate()
        return validate_material(self._proof, self._snapshot, self._payloads, **binding)


def _coordinator_grant(proof, snapshot, payloads, *, validate):
    """Trusted coordinator hook only; deliberately has no product call site yet."""
    return CollaborationGrant(_TOKEN, proof, snapshot, payloads, validate)


class CollaborationExecutionCapsule:
    def __init__(self, token):
        if token is not _TOKEN:
            raise CollaborationExecutionError()
        self._pins, self._parents, self._owner = ExitStack(), ExitStack(), ExitStack()
        self._directory = self._base = self._identity = self._descriptor = self._digest = self._ack = None
        self._recovery = None
        self._lock, self._closed = threading.Lock(), False

    def launch_inputs(self, reference, candidate_sha256):
        if (self._closed or self._descriptor is None
                or self._descriptor['configuration_descriptor_sha256'] != reference.descriptor_sha256
                or self._descriptor['candidate_sha256'] != candidate_sha256):
            raise CollaborationExecutionError()
        return (['--workbench-collaboration-descriptor', str(self._directory / 'descriptor.json'),
                 '--workbench-collaboration-descriptor-sha256', self._digest], dict(self._ack))

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._pins.close()
            if self._directory is not None:
                info = self._directory.lstat()
                if (self._directory.parent != self._base or self._directory.resolve() != self._directory
                        or (info.st_dev, info.st_ino) != self._identity or self._directory.is_symlink()
                        or getattr(info, 'st_file_attributes', 0) & 0x400):
                    raise CollaborationExecutionError()
                shutil.rmtree(self._directory)
                self._directory = None
            if self._recovery is not None:
                self._recovery.closed(identity=self._identity)
            self._parents.close()
            self._owner.close()  # Last: all native/resource ownership must already be settled.
            self._closed = True


def prepare(service, owner, *, reference, candidate_sha256, accepted_cwd, admit_owner,
            skills_descriptor_sha256=None, environment_descriptor_sha256=None, owner_lease=None):
    """Retain the actual coordinator/source grant; no source discovery or activation here."""
    capsule = CollaborationExecutionCapsule(_TOKEN)
    try:
        if (not _matches(_SHA, candidate_sha256) or not callable(admit_owner)
                or any(value is not None and not _matches(_SHA, value) for value in
                       (skills_descriptor_sha256, environment_descriptor_sha256))):
            raise CollaborationExecutionError()
        owner_root, owner_scope = SkillRoots(service)._owner(owner)
        grant = capsule._owner.enter_context(admit_owner())
        if type(grant) is not CollaborationGrant:
            raise CollaborationExecutionError()
        proof, snapshot, payloads = grant.material(reference=reference, owner_scope=owner_scope,
                                                  accepted_cwd=accepted_cwd)
        base = owner_root / 'collaboration-execution-capsules'
        for directory in (*reversed(base.parents), base):
            if not directory.exists():
                directory.mkdir()
            capsule._parents.enter_context(_directory_grant(directory))
        capsule._base = base
        directory = base / uuid.uuid4().hex
        if owner_lease is not None:
            capsule._recovery = CapsuleRecord(owner_lease, 'collaboration', directory,
                reference=reference, owner_scope=owner_scope, accepted_cwd=accepted_cwd, candidate_sha256=candidate_sha256)
        directory.mkdir()
        capsule._directory = directory
        info = directory.stat()
        capsule._identity = info.st_dev, info.st_ino
        capsule._pins.enter_context(_directory_grant(directory))
        if capsule._recovery is not None:
            capsule._recovery.created()
        (directory / 'payloads').mkdir()
        capsule._pins.enter_context(_directory_grant(directory / 'payloads'))
        owner_raw, snapshot_raw = _json(proof), _json(snapshot)
        _pin_file(capsule._pins, directory / 'owner.json', owner_raw)
        _pin_file(capsule._pins, directory / 'snapshot.json', snapshot_raw)
        for digest, raw in payloads.items():
            _pin_file(capsule._pins, directory / 'payloads' / digest, raw)
        descriptor = dict(schema_version=1, purpose='collaboration_execution', capability_id=uuid.uuid4().hex,
            owner_scope=owner_scope, configuration_descriptor_sha256=reference.descriptor_sha256,
            candidate_sha256=candidate_sha256, accepted_cwd=str(_path(accepted_cwd)),
            owner_sha256=_digest(owner_raw), snapshot_sha256=_digest(snapshot_raw),
            skills_descriptor_sha256=skills_descriptor_sha256,
            environment_descriptor_sha256=environment_descriptor_sha256)
        raw = _json(descriptor)
        _pin_file(capsule._pins, directory / 'descriptor.json', raw)
        capsule._descriptor, capsule._digest = descriptor, _digest(raw)
        capsule._ack = dict(version=1, capabilityId=descriptor['capability_id'],
            descriptorSha256=capsule._digest, ownerInstanceId=proof['owner_instance_id'],
            generation=proof['generation'], leaseId=proof['lease_id'], enabled=True)
        if capsule._recovery is not None:
            capsule._recovery.ready()
        return capsule
    except BaseException:
        try:
            capsule.close()
        except Exception:
            raise CollaborationExecutionError(cleanup_capsule=capsule) from None
        raise
