"""Private environment-assistant capsule. No HTTP or product call site yet."""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import re
import shutil
import threading
import uuid

from .owner_capsule_recovery import CapsuleRecord

from .configuration_bundle import BundleReference, _path
from .file_open_with import _directory_grant
from .skill_catalog_host import _json, _pin_file
from .skill_roots import SkillRoots
from .side_conversation_policy import BOUNDARY, DEVELOPER_SUFFIX

_TOKEN = object()
_SHA = re.compile(r'[0-9a-f]{64}')
_ID = re.compile(r'[0-9a-f]{32}')
PURPOSE_CONTRACTS = {'environment_assistant': 'side_conversation_owner_v1',
                     'user_side_chat': 'user_side_chat_owner_v1',
                     'attached_side_create': 'attached_side_create_owner_v1',
                     'attached_side_resume': 'attached_side_resume_owner_v1'}
ATTACHED_CAPABILITIES = ('single_attached_child', 'persisted_reference_boundary',
                         'route_owned_child_requests', 'confirmed_detach_before_release')
CAPABILITIES = ('single_ephemeral_fork', 'reference_boundary_before_turn',
                'route_owned_child_requests', 'retain_between_child_turns',
                'confirmed_discard_before_release')
_FIELDS = {'schema_version', 'contract', 'state', 'owner_scope', 'conversation_id',
           'operation_id', 'owner_instance_id', 'generation', 'lease_id',
           'configuration_fingerprint', 'configuration_descriptor_sha256',
           'accepted_cwd', 'source_thread_id', 'capabilities'}


class SideConversationError(ValueError):
    def __init__(self, *, cleanup_capsule=None):
        self.cleanup_capsule = cleanup_capsule
        super().__init__('环境助手的私有会话尚未完成验证。')


def _digest(raw):
    return hashlib.sha256(raw).hexdigest()


def _match(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def _key(value):
    return str(_path(value)).replace('\\', '/').translate(str.maketrans(
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'))


def native_id(value):
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except (ValueError, TypeError, AttributeError):
        return False


def validate_proof(proof, *, reference, owner_scope, accepted_cwd, purpose='environment_assistant', retired_delete=False):
    attached = purpose in ('attached_side_create', 'attached_side_resume')
    fields = _FIELDS | {'attachment'} if purpose == 'attached_side_resume' else _FIELDS
    if (purpose not in PURPOSE_CONTRACTS or not isinstance(reference, BundleReference) or type(proof) is not dict
            or set(proof) != fields or type(proof['schema_version']) is not int
            or proof['schema_version'] != 1 or proof['contract'] != PURPOSE_CONTRACTS[purpose]
            or proof['state'] != 'ready' or proof['owner_scope'] != owner_scope
            or not _match(_SHA, owner_scope)
            or any(not _match(_ID, proof[k]) for k in ('operation_id', 'owner_instance_id', 'lease_id'))
            or type(proof['generation']) is not int or not 1 <= proof['generation'] <= 2**53 - 1
            or not isinstance(proof['conversation_id'], str) or not 1 <= len(proof['conversation_id']) <= 256
            or any(ord(c) < 32 or ord(c) == 127 for c in proof['conversation_id'])
            or proof['configuration_fingerprint'] != reference.fingerprint
            or proof['configuration_descriptor_sha256'] != reference.descriptor_sha256
            or not _match(_SHA, reference.fingerprint) or not _match(_SHA, reference.descriptor_sha256)
            or _key(proof['accepted_cwd']) != _key(accepted_cwd)
            or not native_id(proof['source_thread_id']) or proof['capabilities'] != list(ATTACHED_CAPABILITIES if attached else CAPABILITIES)):
        raise SideConversationError()
    if purpose == 'attached_side_resume':
        value = proof['attachment']
        if (type(value) is not dict or set(value) not in ({'child_id', 'rollout_path'}, {'child_id','rollout_path','delete_plan'})
                or not native_id(value['child_id']) or value['child_id'] == proof['source_thread_id']):
            raise SideConversationError()
        archived = _path(value['rollout_path']).parent == _path(reference.code_home) / 'archived_sessions'
        if 'delete_plan' in value:
            from .attached_side_delete import validate_plan
            validate_plan(reference,proof['source_thread_id'],value['child_id'],value['rollout_path'],value['delete_plan'])
        # Recovery verifies the exact stored proof and a dead process; its history may already be gone.
        if not (retired_delete and 'delete_plan' in value):
            checked_rollout(reference, value['child_id'], value['rollout_path'], archived=archived)
    return deepcopy(proof)


def checked_rollout(reference, child, value, *, archived=False):
    file = _path(value)
    root = _path(reference.code_home) / ('archived_sessions' if archived else 'sessions')
    if (not native_id(child) or not file.is_relative_to(root) or (archived and file.parent != root) or not file.is_file()
            or not file.name.startswith('rollout-') or not file.name.endswith('-' + child + '.jsonl')):
        raise SideConversationError()
    from .artifact_access import validate_local_artifact
    return validate_local_artifact(file)


class SideConversationGrant:
    def __init__(self, token, proof, validate):
        if token is not _TOKEN or not callable(validate):
            raise SideConversationError()
        self._proof, self._validate = deepcopy(proof), validate

    def material(self, **binding):
        self._validate()  # Live owner/router, current lease generation and actual workspace pins.
        return validate_proof(self._proof, **binding)


def _owner_grant(proof, *, validate):
    """Backend owner hook only. Public input cannot mint a lifetime lease."""
    return SideConversationGrant(_TOKEN, proof, validate)


class SideConversationCapsule:
    def __init__(self, token):
        if token is not _TOKEN:
            raise SideConversationError()
        self._pins, self._parents, self._owner = ExitStack(), ExitStack(), ExitStack()
        self._directory = self._base = self._identity = self._descriptor = self._digest = self._ack = None
        self._lock, self._closed = threading.Lock(), False
        self._recovery = None

    def launch_inputs(self, reference, candidate_sha256):
        if (self._closed or self._descriptor is None
                or self._descriptor['configuration_fingerprint'] != reference.fingerprint
                or self._descriptor['configuration_descriptor_sha256'] != reference.descriptor_sha256
                or self._descriptor['candidate_sha256'] != candidate_sha256):
            raise SideConversationError()
        return (['--workbench-side-conversation-descriptor', str(self._directory / 'descriptor.json'),
                 '--workbench-side-conversation-descriptor-sha256', self._digest], dict(self._ack))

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
                    raise SideConversationError()
                shutil.rmtree(self._directory)
                self._directory = None
            if self._recovery is not None:
                self._recovery.closed(identity=self._identity)
            self._parents.close()
            self._owner.close()
            self._closed = True


def prepare(service, owner, *, reference, candidate_sha256, accepted_cwd, admit_owner,
            skills_descriptor_sha256=None, environment_descriptor_sha256=None, owner_lease=None,
            purpose='environment_assistant'):
    capsule = SideConversationCapsule(_TOKEN)
    try:
        if (purpose not in PURPOSE_CONTRACTS or not _match(_SHA, candidate_sha256) or not callable(admit_owner)
                or any(value is not None and not _match(_SHA, value) for value in
                       (skills_descriptor_sha256, environment_descriptor_sha256))):
            raise SideConversationError()
        owner_root, scope = SkillRoots(service)._owner(owner)
        grant = capsule._owner.enter_context(admit_owner())
        if type(grant) is not SideConversationGrant:
            raise SideConversationError()
        proof = grant.material(reference=reference, owner_scope=scope, accepted_cwd=accepted_cwd, purpose=purpose)
        if owner_lease is not None and owner_lease.store.read(owner_lease.lease_id)['kind'] != purpose:
            raise SideConversationError()
        base = owner_root / 'side-conversation-capsules'
        for directory in (*reversed(base.parents), base):
            if not directory.exists():
                directory.mkdir()
            capsule._parents.enter_context(_directory_grant(directory))
        capsule._base = base
        directory = base / uuid.uuid4().hex
        if owner_lease is not None:
            capsule._recovery = CapsuleRecord(owner_lease, 'side', directory,
                reference=reference, owner_scope=scope, accepted_cwd=accepted_cwd, candidate_sha256=candidate_sha256)
        directory.mkdir()
        capsule._directory = directory
        info = directory.stat()
        capsule._identity = info.st_dev, info.st_ino
        capsule._pins.enter_context(_directory_grant(directory))
        if capsule._recovery is not None:
            capsule._recovery.created()
        owner_raw, boundary, suffix = _json(proof), BOUNDARY.encode('utf-8'), DEVELOPER_SUFFIX.encode('utf-8')
        for name, raw in [('owner.json', owner_raw), ('boundary.txt', boundary), ('developer-suffix.txt', suffix)]:
            _pin_file(capsule._pins, directory / name, raw)
        descriptor = dict(schema_version=1, purpose=purpose, capability_id=uuid.uuid4().hex,
            owner_scope=scope, configuration_fingerprint=reference.fingerprint,
            configuration_descriptor_sha256=reference.descriptor_sha256, candidate_sha256=candidate_sha256,
            accepted_cwd=str(_path(accepted_cwd)), owner_proof_sha256=_digest(owner_raw),
            boundary_sha256=_digest(boundary), developer_suffix_sha256=_digest(suffix),
            skills_descriptor_sha256=skills_descriptor_sha256,
            environment_descriptor_sha256=environment_descriptor_sha256)
        raw = _json(descriptor)
        _pin_file(capsule._pins, directory / 'descriptor.json', raw)
        capsule._descriptor, capsule._digest = descriptor, _digest(raw)
        capsule._ack = dict(version=1, capabilityId=descriptor['capability_id'],
            descriptorSha256=capsule._digest, ownerInstanceId=proof['owner_instance_id'],
            generation=proof['generation'], leaseId=proof['lease_id'], sourceThreadId=proof['source_thread_id'])
        if capsule._recovery is not None:
            capsule._recovery.ready()
        return capsule
    except BaseException:
        try:
            capsule.close()
        except Exception:
            raise SideConversationError(cleanup_capsule=capsule) from None
        raise
