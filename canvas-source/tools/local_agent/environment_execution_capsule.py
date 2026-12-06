"""Immutable private setup receipt sidecar, independent of skills discovery."""
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import shutil
import threading
import uuid

from .owner_capsule_recovery import CapsuleRecord

from .configuration_bundle import BundleReference
from .file_open_with import _directory_grant
from .managed_environment_consumer import admit
from .skill_catalog_host import _json, _pin_file
from .skill_roots import SkillRoots
from .workspace import WorkspaceConflict

_TOKEN = object()


class EnvironmentExecutionError(WorkspaceConflict):
    def __init__(self, *, cleanup_capsule=None):
        self.cleanup_capsule = cleanup_capsule
        super().__init__('初始化环境私有输入未完成验证。')


class EnvironmentExecutionCapsule:
    def __init__(self, token):
        if token is not _TOKEN:
            raise EnvironmentExecutionError()
        self._pins, self._parents = ExitStack(), ExitStack()
        self._lock, self._closed = threading.Lock(), False
        self._directory = self._base = self._identity = self._descriptor = self._digest = None
        self._recovery = None

    def launch_inputs(self, reference, candidate_sha256):
        if (self._closed or self._descriptor is None
                or self._descriptor['configuration_descriptor_sha256'] != reference.descriptor_sha256
                or self._descriptor['candidate_sha256'] != candidate_sha256):
            raise EnvironmentExecutionError()
        return (['--workbench-environment-descriptor', str(self._directory / 'descriptor.json'),
                 '--workbench-environment-descriptor-sha256', self._digest],
                dict(version=1, capabilityId=self._descriptor['capability_id'], descriptorSha256=self._digest))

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
                    raise EnvironmentExecutionError()
                shutil.rmtree(self._directory)
                self._directory = None
            if self._recovery is not None:
                self._recovery.closed(identity=self._identity)
            self._parents.close()
            self._closed = True


def prepare(service, owner, conversation_id, accepted_cwd, *, reference, candidate_sha256, owner_lease=None):
    capsule = EnvironmentExecutionCapsule(_TOKEN)
    try:
        if (not isinstance(reference, BundleReference) or not isinstance(candidate_sha256, str)
                or len(candidate_sha256) != 64 or any(c not in '0123456789abcdef' for c in candidate_sha256)):
            raise EnvironmentExecutionError()
        grant = capsule._pins.enter_context(admit(service, owner, conversation_id, accepted_cwd))
        if grant is None:
            capsule.close()
            return None
        grant.validate(service, owner, conversation_id, accepted_cwd)
        owner_root, scope = SkillRoots(service)._owner(owner)
        base = owner_root / 'environment-execution-capsules'
        for directory in (*reversed(base.parents), base):
            if not directory.exists():
                directory.mkdir()
            capsule._parents.enter_context(_directory_grant(directory))
        capsule._base = base
        directory = base / uuid.uuid4().hex
        if owner_lease is not None:
            capsule._recovery = CapsuleRecord(owner_lease, 'environment', directory,
                reference=reference, owner_scope=scope, accepted_cwd=accepted_cwd, candidate_sha256=candidate_sha256)
        directory.mkdir()
        capsule._directory = directory
        info = directory.stat()
        capsule._identity = info.st_dev, info.st_ino
        capsule._pins.enter_context(_directory_grant(directory))
        if capsule._recovery is not None:
            capsule._recovery.created()
        _pin_file(capsule._pins, directory / 'receipt.json', grant.raw)
        descriptor = dict(schema_version=1, purpose='worktree_environment', capability_id=uuid.uuid4().hex,
            owner_scope=scope, configuration_descriptor_sha256=reference.descriptor_sha256,
            candidate_sha256=candidate_sha256, accepted_cwd=str(Path(accepted_cwd)),
            receipt_sha256=hashlib.sha256(grant.raw).hexdigest(), current_root=grant.root,
            current_workspace=grant.workspace,
            restoration_tip_sha256=grant.restoration['sha256'] if grant.restoration else None)
        raw = _json(descriptor)
        _pin_file(capsule._pins, directory / 'descriptor.json', raw)
        capsule._descriptor, capsule._digest = descriptor, hashlib.sha256(raw).hexdigest()
        if capsule._recovery is not None:
            capsule._recovery.ready()
        return capsule
    except BaseException:
        try:
            capsule.close()
        except Exception:
            raise EnvironmentExecutionError(cleanup_capsule=capsule) from None
        raise
