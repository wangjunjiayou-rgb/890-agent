"""Private per-attempt skills inputs; never change a retained configuration home."""
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path
import shutil
import threading
import uuid

from .owner_capsule_recovery import CapsuleRecord

from .artifact_access import file_identity, local_io_path, open_registered_file, validate_local_artifact
from .configuration_bundle import BundleReference
from .file_open_with import _directory_grant
from .skill_catalog_host import _capture_inputs, _fresh, _json, _pin_file, _sha
from .skill_roots import SkillRoots
from .skill_plugin_admission import receipt as plugin_receipt
from .system_skill_resources import PublishedResources


_ORIGIN = object()


class SkillsExecutionError(ValueError):
    def __init__(self, *, cleanup_capsule=None):
        self.cleanup_capsule = cleanup_capsule
        super().__init__('技能执行输入或所属任务身份不匹配。')


class SkillsExecutionCapsule:
    """Own exact input pins and the optional published-resource lifetime lease."""
    def __init__(self, origin):
        if origin is not _ORIGIN:
            raise SkillsExecutionError()
        self._origin = origin
        self._pins, self._parents = ExitStack(), ExitStack()
        self._directory = self._identity = self._base = None
        self._published = None
        self._closed = False
        self._lock = threading.Lock()
        self._descriptor = None
        self._recovery = None
        self._digest = None

    def launch_inputs(self, reference, candidate_sha256):
        if (self._origin is not _ORIGIN or self._closed or self._descriptor is None
                or self._descriptor['configuration_descriptor_sha256'] != reference.descriptor_sha256
                or self._descriptor['candidate_sha256'] != candidate_sha256):
            raise SkillsExecutionError()
        return (["--workbench-skills-descriptor", str(self._directory / 'descriptor.json'),
                 "--workbench-skills-descriptor-sha256", self._digest],
                dict(version=1, capabilityId=self._descriptor['capability_id'], descriptorSha256=self._digest))

    def close(self):
        with self._lock:
            if self._closed:
                return
            # Launcher calls this only after the native process has exited.
            self._pins.close()
            if self._directory is not None:
                info = self._directory.lstat()
                if (self._directory.parent != self._base or self._directory.resolve() != self._directory
                        or (info.st_dev, info.st_ino) != self._identity
                        or self._directory.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400):
                    raise SkillsExecutionError()
                shutil.rmtree(self._directory)
                self._directory = None
            if self._recovery is not None:
                self._recovery.closed(identity=self._identity)
            if self._published is not None:
                self._published.close()
                self._published = None
            self._parents.close()
            self._closed = True

    def __enter__(self):
        if self._closed:
            raise SkillsExecutionError()
        return self

    def __exit__(self, *_):
        self.close()


def _system_resources(capsule, owner_root, owner_scope, candidate_sha256, snapshot, published):
    roots = [root for root in snapshot['roots'] if root['category'] == 'system']
    if not roots:
        if published is not None:
            raise SkillsExecutionError()
        return None
    if len(roots) != 1 or type(published) is not PublishedResources:
        raise SkillsExecutionError()
    root = roots[0]
    receipt = published.receipt
    tree = receipt.get('tree_sha256')
    if (receipt.get('schema_version') != 1 or receipt.get('kind') != 'system_skill_resource_tree'
            or receipt.get('owner_scope') != owner_scope or receipt.get('candidate_sha256') != candidate_sha256
            or not isinstance(tree, str) or len(tree) != 64 or any(c not in '0123456789abcdef' for c in tree)
            or root['authority'] != dict(kind='embedded_system', id='candidate-system-skills', revision=candidate_sha256)
            or root['presence'] != 'present' or root['identity'] != dict(device='0', file_id='0')
            or root['logical_path'] != root['canonical_path']
            or any(node['root_id'] == root['id'] for node in snapshot['nodes'])):
        raise SkillsExecutionError()
    target = owner_root / 'system-skill-resources' / candidate_sha256 / tree
    if published.files_root != target / 'files':
        raise SkillsExecutionError()
    for path in (*reversed(published.files_root.parents), published.files_root):
        capsule._pins.enter_context(_directory_grant(path))
    path = validate_local_artifact(target / 'receipt.json')
    stream = capsule._pins.enter_context(open_registered_file(path, file_identity(local_io_path(path).stat())))
    raw = stream.read(4 * 1024 * 1024 + 1)
    if len(raw) > 4 * 1024 * 1024 or json.loads(raw) != receipt:
        raise SkillsExecutionError()
    root['logical_path'] = root['canonical_path'] = str(published.files_root)
    return dict(files_root=str(published.files_root), receipt_sha256=_sha(raw))


def _metadata_access(capture, snapshot, system):
    if 'metadata_access' in snapshot:
        raise SkillsExecutionError()
    ids = capture._execution_root_ids
    if ids is None:
        return  # Older captures keep strict unknown handling, without a deny policy.
    authority_ids = {root['id'] for root in snapshot['roots'] if root['id'].startswith('authority-')}
    if (type(ids) is not tuple or any(not isinstance(value, str) for value in ids)
            or len(set(ids)) != len(ids) or set(ids) != authority_ids):
        raise SkillsExecutionError()
    allowed = list(ids)
    if system is not None:
        allowed.extend(root['id'] for root in snapshot['roots'] if root['category'] == 'system')
    snapshot['metadata_access'] = dict(policy='deny_outside_grants', root_ids=allowed)


def prepare(service, owner, capture, *, reference, candidate_sha256, accepted_cwd, published=None, owner_lease=None,
            startup_budget=None):
    """Take ownership of published's lease; caller retains this capsule until exit.

    All arguments originate in trusted backend admission. No HTTP fields, current
    UI project or arbitrary candidate path are accepted by this module.
    """
    if published is not None and type(published) is not PublishedResources:
        raise SkillsExecutionError()
    capsule = SkillsExecutionCapsule(_ORIGIN)
    capsule._published = published
    try:
        if not isinstance(reference, BundleReference):
            raise SkillsExecutionError()
        owner_root, owner_scope = SkillRoots(service)._owner(owner)
        snapshot, _limits, payloads = _capture_inputs(service, owner, capture, candidate_sha256)
        cwd = Path(accepted_cwd)
        if (not cwd.is_absolute() or snapshot['scope']['cwds'] != [str(cwd)]
                or len(snapshot['contexts']) != 1 or snapshot['contexts'][0]['cwd'] != str(cwd)
                or snapshot['scope']['owner_scope'] != owner_scope):
            raise SkillsExecutionError()
        _fresh(capture)
        system = _system_resources(capsule, owner_root, owner_scope, candidate_sha256, snapshot, published)
        _metadata_access(capture, snapshot, system)
        plugins = plugin_receipt(capture, snapshot, owner=owner, owner_scope=owner_scope,
            candidate_sha256=candidate_sha256, configuration_descriptor_sha256=reference.descriptor_sha256)
        snapshot.pop('inventory_revision')
        snapshot['inventory_revision'] = _sha(_json(snapshot))
        raw_snapshot = _json(snapshot)
        base = owner_root / 'skill-execution-capsules'
        for directory in (*reversed(base.parents), base):
            try:
                directory.lstat()
            except FileNotFoundError:
                directory.mkdir()
            capsule._parents.enter_context(_directory_grant(directory))
        capsule._base = base
        directory = base / uuid.uuid4().hex
        if owner_lease is not None:
            capsule._recovery = CapsuleRecord(owner_lease, 'skills', directory,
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
        _pin_file(capsule._pins, directory / 'snapshot.json', raw_snapshot, startup_budget=startup_budget)
        for digest, raw in payloads.items():
            _pin_file(capsule._pins, directory / 'payloads' / digest, raw, startup_budget=startup_budget)
        descriptor = dict(schema_version=1, purpose='skills_execution', capability_id=uuid.uuid4().hex,
            owner_scope=owner_scope, configuration_descriptor_sha256=reference.descriptor_sha256,
            candidate_sha256=candidate_sha256, accepted_cwd=str(cwd),
            snapshot_path=str(directory / 'snapshot.json'), snapshot_sha256=_sha(raw_snapshot), system_resources=system)
        if plugins is not None:
            _pin_file(capsule._pins, directory / 'plugins.json', plugins, startup_budget=startup_budget)
            descriptor['plugin_admission'] = dict(receipt_sha256=_sha(plugins))
        raw = _json(descriptor)
        _pin_file(capsule._pins, directory / 'descriptor.json', raw, startup_budget=startup_budget)
        _fresh(capture)
        if SkillRoots(service)._owner(owner) != (owner_root, owner_scope):
            raise SkillsExecutionError()
        capsule._descriptor, capsule._digest = descriptor, hashlib.sha256(raw).hexdigest()
        if capsule._recovery is not None:
            capsule._recovery.ready()
        return capsule
    except BaseException:
        try:
            capsule.close()
        except Exception:
            raise SkillsExecutionError(cleanup_capsule=capsule) from None
        raise
