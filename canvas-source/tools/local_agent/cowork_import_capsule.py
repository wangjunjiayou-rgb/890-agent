"""Cowork bundle adapter for the existing import capsule and owner-process lifecycle."""
from contextlib import contextmanager
from copy import deepcopy
import hashlib
from pathlib import Path
import re
import uuid

from .configuration_bundle import BundleReference
from .cowork_snapshots import CoworkSnapshots
from .file_open_with import _directory_grant
from .owner_capsule_recovery import CapsuleRecord
from .owner_process_lease import OwnerProcessLease
from .session_import_capsule import SessionImportCapsule, SessionImportError, _TOKEN, _OWNER
from .session_import_sources import _directories
from .skill_catalog_host import _json, _pin_file
from .skill_roots import SkillRoots


class _Authorization:
    def __init__(self, snapshots, operation_id):
        self.snapshots, self.operation_id = snapshots, operation_id

    def check_authorization(self, owner, grant_id):
        with self.snapshots.sources._database(owner) as (_, db, held, _):
            self.snapshots.sources._grant(db, grant_id, held)


@contextmanager
def _pin_for_process(snapshots, owner, operation_id, grant_id, cancel_event):
    pinned = snapshots.pin_existing(owner, operation_id, grant_id, cancel_event=cancel_event)
    exact = pinned.__enter__()
    try:
        yield exact
    finally:
        # Admission and every RPC validate authorization. Revocation/cancellation after the
        # process exits must still release handles and permit exact transient cleanup.
        try:
            pinned.__exit__(None, None, None)
        except (PermissionError, InterruptedError):
            pass


def prepare(service, owner, conversation_id, accepted_cwd, *, reference, candidate_sha256,
            snapshots, operation_id, grant_id, owner_lease, generation, cancel_event=None):
    capsule = SessionImportCapsule(_TOKEN)
    try:
        if (not isinstance(reference, BundleReference) or type(snapshots) is not CoworkSnapshots
                or snapshots.sources.service is not service or type(owner_lease) is not OwnerProcessLease
                or type(generation) is not int or not 1 <= generation <= 2**53 - 1
                or not isinstance(candidate_sha256, str) or not re.fullmatch('[0-9a-f]{64}', candidate_sha256)):
            raise SessionImportError()
        owner_root, scope = SkillRoots(service)._owner(owner)
        lease = owner_lease._live()
        if (lease['kind'] != 'session_import' or lease['phase'] != 'prepared'
                or lease['operation_id'] != operation_id or lease['conversation_id'] != conversation_id
                or owner_lease.store.directory != owner_root or lease.get('private_capsules')
                or Path(reference.code_home) != service.manager(owner)._runtime_home(
                    conversation_id, 'captured:' + reference.fingerprint)):
            raise SessionImportError()
        capsule._lease = owner_lease
        capsule._source_store = _Authorization(snapshots, operation_id)
        capsule._owner, capsule._grant_id = owner, grant_id
        exact = capsule._pins.enter_context(_pin_for_process(
            snapshots, owner, operation_id, grant_id, cancel_event))
        home_chain = _directories(capsule._pins, Path(reference.code_home))
        cwd_chain = _directories(capsule._pins, Path(accepted_cwd))
        code_home = dict(path=reference.code_home, identity=[int(value) for value in home_chain[-1][1]])
        cwd = dict(path=str(Path(accepted_cwd)), identity=[int(value) for value in cwd_chain[-1][1]])
        sealed = exact['proof']
        parent = dict(path=exact['root'], identity=[int(value) for value in sealed['root_identity']])
        entries = [{**deepcopy(item), 'path':str(Path(exact['root']) / item['path'])}
                   for item in sealed['files']]
        snapshot = next(item for item in entries if item['path'] == exact['input_path'])
        bundle_files = [item for item in entries if item is not snapshot]
        proof = dict(version=1, contract='session_import_owner_v1', **{key:lease[key] for key in _OWNER},
            owner_scope=scope, configuration_fingerprint=reference.fingerprint,
            configuration_descriptor_sha256=reference.descriptor_sha256, accepted_cwd=cwd['path'],
            generation=generation, source_id=sealed['source_id'], source_revision=sealed['revision'],
            grant_id=grant_id, provider_id='claude-cowork', code_home=code_home,
            snapshot=snapshot, snapshot_parent=parent, bundle_files=bundle_files,
            snapshot_device=sealed['device'])
        with owner_lease.store.transaction() as db:
            current = owner_lease.store.read(owner_lease.lease_id)
            if current != lease or current.get('session_import_binding', proof) != proof:
                raise SessionImportError()
            current['session_import_binding'] = proof
            current.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?', (_json(current).decode(), owner_lease.lease_id))
        capsule._proof = deepcopy(proof)
        capsule._base = owner_root / 'session-import-capsules'
        _directories(capsule._parents, capsule._base, create=True)
        directory = capsule._base / uuid.uuid4().hex
        capsule._recovery = CapsuleRecord(owner_lease, 'session_import', directory,
            reference=reference, owner_scope=scope, accepted_cwd=accepted_cwd, candidate_sha256=candidate_sha256)
        directory.mkdir()
        capsule._directory = directory
        info = directory.stat()
        capsule._identity = info.st_dev, info.st_ino
        capsule._pins.enter_context(_directory_grant(directory))
        capsule._recovery.created()
        descriptor = dict(schema_version=1, purpose='session_import', capability_id=uuid.uuid4().hex,
            owner_scope=scope, operation_id=operation_id, lease_id=lease['lease_id'],
            generation=generation, conversation_id=conversation_id, candidate_sha256=candidate_sha256,
            configuration_descriptor_sha256=reference.descriptor_sha256, code_home=code_home,
            accepted_cwd=cwd, provider_id='claude-cowork', source_id=sealed['source_id'],
            snapshot_parent=parent, snapshot=snapshot, bundle_files=bundle_files)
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
