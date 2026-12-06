"""Private import-only capability; fixed snapshot and owner pins outlive its process."""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
from pathlib import Path
import re
import shutil
import threading
import uuid

from .configuration_bundle import BundleReference
from .file_open_with import _directory_grant
from .owner_capsule_recovery import CapsuleRecord
from .owner_process_lease import OwnerProcessLease
from .session_import_sources import SessionImportSources, _directories
from .skill_catalog_host import _json, _pin_file
from .skill_roots import SkillRoots
from .workspace import WorkspaceConflict

_TOKEN = object()
_OWNER = ('lease_id', 'operation_id', 'conversation_id', 'owner_instance_id')
_CONFIG = ('owner_scope', 'configuration_fingerprint', 'configuration_descriptor_sha256', 'accepted_cwd')
ALLOWED_RPC = frozenset(('initialize', 'configRequirements/read', 'externalAgentConfig/detect',
                       'externalAgentConfig/import', 'externalAgentConfig/import/readHistories'))


class SessionImportError(WorkspaceConflict):
    def __init__(self, *, cleanup_capsule=None):
        self.cleanup_capsule = cleanup_capsule
        super().__init__('会话导入的私有来源或进程归属尚未核实。')


class SessionImportCapsule:
    def __init__(self, token):
        if token is not _TOKEN:
            raise SessionImportError()
        self._pins, self._parents = ExitStack(), ExitStack()
        self._lock, self._closed = threading.Lock(), False
        self._directory = self._base = self._identity = self._descriptor = self._digest = None
        self._recovery = self._lease = self._source_store = self._owner = self._grant_id = None
        self._proof = None

    def validate_live(self):
        if self._closed or self._descriptor is None:
            raise SessionImportError()
        lease = self._lease._live()
        if (lease['kind'] != 'session_import' or lease['phase'] not in ('prepared', 'assigned')
                or lease.get('session_import_binding') != self._proof):
            raise SessionImportError()
        self._source_store.check_authorization(self._owner, self._grant_id)

    def launch_inputs(self, reference, candidate_sha256):
        self.validate_live()
        if (self._descriptor['configuration_descriptor_sha256'] != reference.descriptor_sha256
                or self._proof['configuration_fingerprint'] != reference.fingerprint
                or self._descriptor['candidate_sha256'] != candidate_sha256):
            raise SessionImportError()
        return (['--workbench-session-import-descriptor', str(self._directory / 'descriptor.json'),
                 '--workbench-session-import-descriptor-sha256', self._digest],
                dict(version=1, capabilityId=self._descriptor['capability_id'], descriptorSha256=self._digest))

    def close(self):
        with self._lock:
            if self._closed:
                return
            if self._lease is not None and self._lease._live()['phase'] in ('creating', 'assigned'):
                raise SessionImportError()
            self._pins.close()
            if self._directory is not None:
                info = self._directory.lstat()
                if (self._directory.parent != self._base or self._directory.resolve() != self._directory
                        or (info.st_dev, info.st_ino) != self._identity or self._directory.is_symlink()
                        or getattr(info, 'st_file_attributes', 0) & 0x400):
                    raise SessionImportError()
                shutil.rmtree(self._directory)
                self._directory = None
            if self._recovery is not None:
                self._recovery.closed(identity=self._identity)
            self._parents.close()
            self._closed = True


def prepare(service, owner, conversation_id, accepted_cwd, *, reference, candidate_sha256,
            source_store, grant_id, source_id, revision, owner_lease, generation, recovery_snapshot=None):
    capsule = SessionImportCapsule(_TOKEN)
    try:
        if (not isinstance(reference, BundleReference) or type(source_store) is not SessionImportSources
                or source_store.service is not service or type(owner_lease) is not OwnerProcessLease
                or type(generation) is not int or not 1 <= generation <= 2**53 - 1
                or not isinstance(candidate_sha256, str) or not re.fullmatch('[0-9a-f]{64}', candidate_sha256)):
            raise SessionImportError()
        owner_root, scope = SkillRoots(service)._owner(owner)
        lease = owner_lease._live()
        if (lease['kind'] != 'session_import' or lease['phase'] != 'prepared'
                or lease['conversation_id'] != conversation_id or owner_lease.store.directory != owner_root
                or lease.get('private_capsules') or Path(reference.code_home) !=
                    service.manager(owner)._runtime_home(conversation_id, 'captured:' + reference.fingerprint)):
            raise SessionImportError()
        capsule._lease, capsule._source_store = owner_lease, source_store
        capsule._owner, capsule._grant_id = owner, grant_id
        pinned = (source_store.pin_snapshot(owner, grant_id, source_id, revision) if recovery_snapshot is None else
                  source_store.pin_existing_snapshot(owner, grant_id, source_id, revision, recovery_snapshot))
        snapshot = capsule._pins.enter_context(pinned)
        home_chain = _directories(capsule._pins, Path(reference.code_home))
        cwd_chain = _directories(capsule._pins, Path(accepted_cwd))
        code_home = {'path': reference.code_home, 'identity': [int(value) for value in home_chain[-1][1]]}
        cwd = {'path': str(Path(accepted_cwd)), 'identity': [int(value) for value in cwd_chain[-1][1]]}
        exact = {key: snapshot[key] for key in ('path', 'sha256', 'size', 'identity')}
        proof = dict(version=1, contract='session_import_owner_v1', **{key: lease[key] for key in _OWNER},
                     owner_scope=scope, configuration_fingerprint=reference.fingerprint,
                     configuration_descriptor_sha256=reference.descriptor_sha256, accepted_cwd=cwd['path'],
                     generation=generation, source_id=source_id, source_revision=revision, grant_id=grant_id,
                     provider_id=snapshot['provider'], code_home=code_home, snapshot=exact,
                     snapshot_parent=snapshot['parent'])
        with owner_lease.store.transaction() as db:
            current = owner_lease.store.read(owner_lease.lease_id)
            if current != lease or current.get('session_import_binding', proof) != proof:
                raise SessionImportError()
            current['session_import_binding'] = proof
            current.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?', (_json(current).decode('utf-8'), owner_lease.lease_id))
        capsule._proof = deepcopy(proof)
        base = owner_root / 'session-import-capsules'
        _directories(capsule._parents, base, create=True)
        capsule._base = base
        directory = base / uuid.uuid4().hex
        capsule._recovery = CapsuleRecord(owner_lease, 'session_import', directory,
            reference=reference, owner_scope=scope, accepted_cwd=accepted_cwd, candidate_sha256=candidate_sha256)
        directory.mkdir()
        capsule._directory = directory
        info = directory.stat()
        capsule._identity = info.st_dev, info.st_ino
        capsule._pins.enter_context(_directory_grant(directory))
        capsule._recovery.created()
        descriptor = dict(schema_version=1, purpose='session_import', capability_id=uuid.uuid4().hex,
            owner_scope=scope, operation_id=lease['operation_id'], lease_id=lease['lease_id'],
            generation=generation, conversation_id=conversation_id, candidate_sha256=candidate_sha256,
            configuration_descriptor_sha256=reference.descriptor_sha256, code_home=code_home,
            accepted_cwd=cwd, provider_id=snapshot['provider'], source_id=source_id,
            snapshot_parent=snapshot['parent'], snapshot=exact)
        raw = _json(descriptor)
        _pin_file(capsule._pins, directory / 'descriptor.json', raw)
        capsule._descriptor, capsule._digest = descriptor, hashlib.sha256(raw).hexdigest()
        capsule._recovery.ready()
        capsule.validate_live()
        return capsule
    except BaseException:
        try:
            capsule.close()
        except Exception:
            raise SessionImportError(cleanup_capsule=capsule) from None
        raise


def validate_recovery(lease, proof):
    """Authorize cleanup of the exact transient descriptor, never the source snapshot."""
    fail = SessionImportError
    records = lease.get('private_capsules')
    if (lease['kind'] == 'session_import' and proof is None
            and lease.get('session_import_binding') is None and not records
            and lease['phase'] in ('closed', 'released')):
        return {}  # Exact dead host/Job was verified; admission never began.
    if (lease['kind'] != 'session_import' or not isinstance(proof, dict)
            or proof != lease.get('session_import_binding') or proof.get('version') != 1
            or proof.get('contract') != 'session_import_owner_v1'
            or any(proof.get(key) != lease[key] for key in _OWNER)
            or not isinstance(records, dict) or set(records) != {'session_import'}):
        raise fail()
    row = records['session_import']
    creation = row.get('creation', {})
    if (not re.fullmatch('session-import-capsules/[0-9a-f]{32}', row.get('path', ''))
            or row.get('phase') not in ('ready', 'deleting', 'closed')
            or creation.get('kind') != 'session_import' or creation.get('version') != 2
            or any(creation.get(key) != proof.get(key) for key in (*_OWNER, *_CONFIG))
            or not re.fullmatch('[0-9a-f]{64}', creation.get('candidate_sha256', ''))
            or not isinstance(row.get('identity'), list) or len(row['identity']) != 2):
        raise fail()
    if row['phase'] == 'closed' and row.get('closed_by_factory') is True:
        if row.get('closed_identity') != row['identity']:
            raise fail()
        return records
    entries = row.get('entries', {})
    descriptor = row.get('binding', {}).get('descriptor', {})
    if (set(entries) != {'.', 'descriptor.json'} or entries['.']['identity'] != row['identity']
            or descriptor.get('schema_version') != 1 or descriptor.get('purpose') != 'session_import'
            or descriptor.get('candidate_sha256') != creation['candidate_sha256']
            or descriptor.get('accepted_cwd', {}).get('path') != proof['accepted_cwd']
            or any(descriptor.get(key) != proof[key] for key in
                ('operation_id', 'lease_id', 'conversation_id', 'owner_scope', 'generation', 'source_id',
                 'configuration_descriptor_sha256', 'code_home', 'provider_id', 'snapshot', 'snapshot_parent'))
            or hashlib.sha256(_json(descriptor)).hexdigest() != entries['descriptor.json']['sha256']):
        raise fail()
    return records
