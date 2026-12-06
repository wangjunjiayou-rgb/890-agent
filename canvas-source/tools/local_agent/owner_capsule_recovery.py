"""Exact owner-private capsules; no discovery, shared-cache sweep or task replay."""
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from .file_open_with import _directory_grant
from .git_revert_files import _open, delete_handle, delete_open_file
from .workspace import WorkspaceConflict
from .side_conversation_policy import USER_SIDE_PURPOSES

_BASES = {'skills': 'skill-execution-capsules', 'environment': 'environment-execution-capsules',
          'side': 'side-conversation-capsules', 'collaboration': 'collaboration-execution-capsules',
          'session_import': 'session-import-capsules'}
_OWNER = ('lease_id', 'operation_id', 'conversation_id', 'owner_instance_id')
_CONFIG = ('owner_scope', 'configuration_fingerprint', 'configuration_descriptor_sha256', 'accepted_cwd')


def _absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return True
    return False  # Includes dangling links/junctions, unlike Path.exists().


def _fail():
    raise WorkspaceConflict('原助手私有资源归属或清理进度尚未核实，继续保留占用。')


def _details(path):
    value = path.lstat()
    if (stat.S_ISLNK(value.st_mode) or getattr(value, 'st_file_attributes', 0) & 0x400
            or not (stat.S_ISREG(value.st_mode) or stat.S_ISDIR(value.st_mode))
            or stat.S_ISREG(value.st_mode) and value.st_nlink != 1):
        _fail()
    return value


def _identity(details):
    return [details.st_dev, details.st_ino]


def _save(store, lease_id, kind, before, after):
    with store.transaction() as db:
        lease = store.read(lease_id)
        resources = lease.setdefault('private_capsules', {})
        allowed = ({'session_import'} if lease['kind'] == 'session_import'
                   else {'skills', 'environment', 'collaboration'} if lease['kind'] == 'parent_session'
                   else {'skills', 'environment', 'side'} if lease['kind'] in USER_SIDE_PURPOSES | {'environment_assistant'} else set())
        if kind not in allowed or resources.get(kind) != before:
            _fail()
        resources[kind] = deepcopy(after)
        lease.pop('phase')
        db.execute('UPDATE leases SET data=? WHERE id=?',
            (json.dumps(lease, sort_keys=True, separators=(',', ':')), lease_id))


def bind_parent(lease, *, reference, owner_scope, accepted_cwd, collaboration):
    """Persist source ownership before any final parent factory creates files."""
    from .configuration_bundle import BundleReference
    from .owner_process_lease import OwnerProcessLease
    if (type(lease) is not OwnerProcessLease or not isinstance(reference, BundleReference)
            or type(collaboration) is not bool):
        _fail()
    value = lease._live()
    if (value['kind'] != 'parent_session' or value['phase'] != 'prepared'
            or any(not isinstance(v, str) or not re.fullmatch('[0-9a-f]{64}', v)
                   for v in (owner_scope, reference.fingerprint, reference.descriptor_sha256))
            or not Path(accepted_cwd).is_absolute() or value.get('private_capsules')):
        _fail()
    binding = dict(version=1, **{key: value[key] for key in _OWNER}, owner_scope=owner_scope,
        configuration_fingerprint=reference.fingerprint, configuration_descriptor_sha256=reference.descriptor_sha256,
        accepted_cwd=str(Path(accepted_cwd)), collaboration=collaboration)
    with lease.store.transaction() as db:
        current = lease.store.read(lease.lease_id)
        if current != value or current.get('parent_capsule_binding', binding) != binding:
            _fail()
        current['parent_capsule_binding'] = binding
        current.pop('phase')
        db.execute('UPDATE leases SET data=? WHERE id=?',
            (json.dumps(current, sort_keys=True, separators=(',', ':')), lease.lease_id))
    return deepcopy(binding)


class CapsuleRecord:
    """Constructed only by the trusted capsule factories before mkdir."""
    def __init__(self, lease, kind, path, *, reference, owner_scope, accepted_cwd, candidate_sha256):
        from .configuration_bundle import BundleReference
        from .owner_process_lease import OwnerProcessLease
        if type(lease) is not OwnerProcessLease or not isinstance(reference, BundleReference):
            _fail()
        value = lease._live()
        path = Path(path)
        allowed = ({'session_import'} if value['kind'] == 'session_import'
                   else {'skills', 'environment', 'collaboration'} if value['kind'] == 'parent_session'
                   else {'skills', 'environment', 'side'} if value['kind'] in USER_SIDE_PURPOSES | {'environment_assistant'} else set())
        if (kind not in allowed
                or value['phase'] != 'prepared' or path.parent != lease.store.directory / _BASES[kind]
                or not re.fullmatch('[0-9a-f]{32}', path.name)
                or any(not isinstance(v, str) or not re.fullmatch('[0-9a-f]{64}', v)
                       for v in (owner_scope, reference.fingerprint, reference.descriptor_sha256, candidate_sha256))
                or not Path(accepted_cwd).is_absolute()):
            _fail()
        self.lease, self.kind, self.path = lease, kind, path
        creation = dict(version=2, kind=kind, **{key: value[key] for key in _OWNER}, owner_scope=owner_scope,
            configuration_fingerprint=reference.fingerprint, configuration_descriptor_sha256=reference.descriptor_sha256,
            accepted_cwd=str(Path(accepted_cwd)), candidate_sha256=candidate_sha256)
        if value['kind'] == 'parent_session':
            binding = value.get('parent_capsule_binding')
            if (not isinstance(binding, dict) or binding.get('version') != 1
                    or type(binding.get('collaboration')) is not bool
                    or kind == 'collaboration' and not binding['collaboration']
                    or any(binding.get(key) != creation[key] for key in (*_OWNER, *_CONFIG))):
                _fail()
        self.value = dict(path=_BASES[kind] + '/' + path.name, phase='creating', identity=None, creation=creation)
        _save(lease.store, lease.lease_id, kind, None, self.value)

    def _set(self, value):
        self.lease._live()
        _save(self.lease.store, self.lease.lease_id, self.kind, self.value, value)
        self.value = value

    def created(self):
        if self.value['phase'] != 'creating':
            _fail()
        self._set({**self.value, 'phase': 'writing', 'identity': _identity(_details(self.path))})

    def ready(self):
        if self.value['phase'] != 'writing' or _identity(_details(self.path)) != self.value['identity']:
            _fail()
        entries = {}
        for path in [self.path, *self.path.rglob('*')]:
            details = _details(path)
            key = path.relative_to(self.path).as_posix()
            directory = stat.S_ISDIR(details.st_mode)
            entries[key] = dict(identity=_identity(details), directory=directory)
            if not directory:
                entries[key].update(bytes=details.st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
        if len(entries) > 10000 or 'descriptor.json' not in entries:
            _fail()
        binding = dict(descriptor=json.loads((self.path / 'descriptor.json').read_bytes()))
        if self.kind in ('side', 'collaboration'):
            binding['proof'] = json.loads((self.path / 'owner.json').read_bytes())
        if self.kind == 'environment':
            binding['receipt'] = json.loads((self.path / 'receipt.json').read_bytes())
        self._set({**self.value, 'phase': 'ready', 'entries': entries, 'binding': binding,
                   'deleted': [], 'pending': None})

    def closed(self, *, identity):
        if (self.value['phase'] not in ('writing', 'ready', 'closed')
                or identity is None or self.value['identity'] != list(identity) or not _absent(self.path)):
            _fail()
        self._set({**self.value, 'phase': 'closed', 'closed_by_factory': True, 'closed_identity': list(identity)})


def _validate(lease, proof):
    if lease['kind'] == 'session_import':
        from .session_import_capsule import validate_recovery
        return validate_recovery(lease, proof)
    from .side_conversation_capsule import PURPOSE_CONTRACTS
    records = lease.get('private_capsules')
    parent = lease['kind'] == 'parent_session'
    allowed = {'skills', 'environment', 'collaboration'} if parent else {'skills', 'environment', 'side'}
    if (lease['kind'] not in USER_SIDE_PURPOSES | {'parent_session', 'environment_assistant'}
            or not parent and proof.get('contract') != PURPOSE_CONTRACTS.get(lease['kind'])
            or parent and (proof != lease.get('parent_capsule_binding') or proof.get('version') != 1
                           or type(proof.get('collaboration')) is not bool)
            or type(records) is not dict or not records or not set(records) <= allowed
            or any(row.get('phase') not in ('ready', 'deleting', 'closed') for row in records.values())
            or any(lease[k] != proof[k] for k in _OWNER)):
        _fail()  # Legacy or interrupted construction is unknown, never inferred from a glob.
    for kind, row in records.items():
        creation = row.get('creation')
        if (not re.fullmatch(re.escape(_BASES[kind]) + '/[0-9a-f]{32}', row.get('path', ''))
                or type(creation) is not dict or creation.get('version') != 2 or creation.get('kind') != kind
                or any(creation.get(key) != proof[key] for key in (*_OWNER, *_CONFIG))
                or not re.fullmatch('[0-9a-f]{64}', creation.get('candidate_sha256', ''))
                or type(row.get('identity')) is not list or len(row['identity']) != 2):
            _fail()
        if row['phase'] == 'closed' and row.get('closed_by_factory') is True:
            if row.get('closed_identity') != row['identity']:
                _fail()
        elif not isinstance(row.get('entries'), dict):
            _fail()
        if 'entries' not in row:
            continue  # A verified tombstone cannot authorize any filesystem deletion.
        if '.' not in row['entries'] or row['identity'] != row['entries']['.']['identity']:
            _fail()
        for name in row['entries']:
            if name != '.' and (not name or '\\' in name or any(p in ('', '.', '..') for p in name.split('/'))
                                or ':' in name or Path(name).is_absolute()):
                _fail()
        descriptor = row['binding']['descriptor']
        if (descriptor.get('schema_version') != 1 or descriptor.get('owner_scope') != proof['owner_scope']
                or descriptor.get('configuration_descriptor_sha256') != proof['configuration_descriptor_sha256']
                or descriptor.get('accepted_cwd') != proof['accepted_cwd']
                or descriptor.get('candidate_sha256') != creation['candidate_sha256']):
            _fail()
    if len({row['creation']['candidate_sha256'] for row in records.values()}) != 1:
        _fail()
    if all(row['phase'] == 'closed' for row in records.values()):
        return records  # Nonempty exact creation records; never acquire deletion authority here.
    if parent:
        if ('skills' not in records or any('entries' not in row for row in records.values())
                or ('collaboration' in records) != proof['collaboration']
                or records['skills']['binding']['descriptor'].get('purpose') != 'skills_execution'):
            _fail()
        collaboration = records.get('collaboration')
        if collaboration is not None:
            descriptor = collaboration['binding']['descriptor']
            owner = collaboration['binding'].get('proof', {})
            environment = records.get('environment')
            if (descriptor.get('purpose') != 'collaboration_execution'
                    or descriptor.get('owner_sha256') != collaboration['entries']['owner.json']['sha256']
                    or descriptor.get('snapshot_sha256') != collaboration['entries']['snapshot.json']['sha256']
                    or descriptor.get('skills_descriptor_sha256') != records['skills']['entries']['descriptor.json']['sha256']
                    or descriptor.get('environment_descriptor_sha256') !=
                       (environment['entries']['descriptor.json']['sha256'] if environment else None)
                    or owner.get('contract') != 'root_owner_v1' or owner.get('state') != 'ready'
                    or any(owner.get(key) != proof[key] for key in (*_CONFIG, 'lease_id', 'conversation_id', 'owner_instance_id'))):
                _fail()
        environment = records.get('environment')
        if environment is not None:
            _validate_environment(environment, proof)
        return records
    if not {'side', 'skills'} <= set(records) or any('entries' not in row for row in records.values()):
        _fail()  # Missing/incomplete launch-stage evidence is not inferred.
    side, skills = records['side'], records['skills']
    descriptor = side['binding']['descriptor']
    if (side['binding'].get('proof') != proof or descriptor.get('purpose') != lease['kind']
            or descriptor.get('configuration_fingerprint') != proof['configuration_fingerprint']
            or descriptor.get('owner_proof_sha256') != side['entries']['owner.json']['sha256']
            or descriptor.get('skills_descriptor_sha256') != skills['entries']['descriptor.json']['sha256']
            or descriptor.get('candidate_sha256') != skills['binding']['descriptor'].get('candidate_sha256')
            or skills['binding']['descriptor'].get('purpose') != 'skills_execution'
            or 'environment_descriptor_sha256' not in descriptor):
        _fail()
    environment = records.get('environment')
    if descriptor['environment_descriptor_sha256'] is None:
        if environment is not None:
            _fail()
    else:
        if environment is None or descriptor['environment_descriptor_sha256'] != environment['entries']['descriptor.json']['sha256']:
            _fail()
        _validate_environment(environment, proof)
    return records


def _validate_environment(environment, proof):
    env = environment['binding']['descriptor']
    receipt = environment['binding']['receipt']
    if (env.get('purpose') != 'worktree_environment'
            or env.get('receipt_sha256') != environment['entries']['receipt.json']['sha256']
            or receipt.get('schema_version') != 1 or receipt.get('kind') != 'managed_setup_environment'
            or receipt.get('owner_scope') != proof['owner_scope'] or receipt.get('status') != 'succeeded'
            or receipt.get('exit_code') != 0):
        _fail()


def _close_directory(api, handle):
    if not api.CloseHandle(handle):
        raise OSError('Private capsule directory handle did not close')


def _remove(store, lease_id, kind, record):
    root = store.directory / record['path']
    entries, deleted = record['entries'], set(record['deleted'])
    if not deleted <= set(entries) or record['pending'] is not None and record['pending'] not in entries:
        _fail()
    with ExitStack() as pins:
        # Ancestors only: the capsule directory itself gets one DELETE-capable handle.
        for ancestor in (*reversed(root.parent.parents), root.parent):
            pins.enter_context(_directory_grant(ancestor))
        present, handles, closers = {}, {}, {}
        for name, expected in sorted(entries.items(), key=lambda item: (item[0] != '.', item[0].count('/'), item[0])):
            path = root if name == '.' else root / name
            try:
                details = _details(path)
            except FileNotFoundError:
                if name not in deleted and name != record['pending']:
                    _fail()
                continue
            if name in deleted or _identity(details) != expected['identity']:
                _fail()
            if expected['directory']:
                if not stat.S_ISDIR(details.st_mode):
                    _fail()
                api, handle = _open(path, directory=True, directory_delete=True)
                close = ExitStack()
                close.callback(_close_directory, api, handle)
                pins.callback(close.close)
                handles[name], closers[name] = handle, close
                if _identity(_details(path)) != expected['identity']:
                    _fail()
            else:
                stream = pins.enter_context(_open(path))
                if (_identity(os.fstat(stream.fileno())) != expected['identity']
                        or os.fstat(stream.fileno()).st_size != expected['bytes']
                        or hashlib.sha256(stream.read()).hexdigest() != expected['sha256']):
                    _fail()
                handles[name] = stream
            present[name] = path
        actual = {'.', *(p.relative_to(root).as_posix() for p in root.rglob('*'))} if root.exists() else set()
        if actual != set(present):
            _fail()  # Never remove unexpected contents.
        for name in sorted(entries, key=lambda name: (entries[name]['directory'], -name.count('/'), name == '.', name)):
            if name in deleted:
                continue
            before = record
            record = {**record, 'phase': 'deleting', 'pending': name}
            _save(store, lease_id, kind, before, record)
            if name in present:
                if entries[name]['directory']:
                    delete_handle(handles[name])
                    closers[name].close()
                else:
                    delete_open_file(handles[name])
            deleted.add(name)
            before = record
            record = {**record, 'deleted': sorted(deleted), 'pending': None}
            _save(store, lease_id, kind, before, record)
        if not _absent(root):
            _fail()
        _save(store, lease_id, kind, record, {**record, 'phase': 'closed'})


def recover(store, lease_id, proof):
    lease = store.read(lease_id)
    records = _validate(lease, proof)
    if lease['phase'] == 'released':
        if any(row['phase'] != 'closed' for row in records.values()):
            _fail()
        return  # Same-ID post-release receipt; no new filesystem authority.
    if lease['phase'] != 'closed':
        _fail()  # verify_recovery already proved exact host/Job death before this call.
    for kind in ('skills', 'environment', 'side', 'collaboration', 'session_import'):
        if kind not in records:
            continue
        row = store.read(lease_id)['private_capsules'][kind]
        if row['phase'] != 'closed':
            _remove(store, lease_id, kind, row)
        elif not _absent(store.directory / row['path']):
            _fail()  # An already-removed path cannot authorize deleting its replacement.
