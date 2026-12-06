"""Separate host-only import factory; the ordinary model Runtime never calls it."""
from copy import deepcopy
from functools import partial
from pathlib import Path
import re
import threading

from .configuration_launcher import LauncherError, _SessionImportFactory, open_session
from .owner_process_lease import OwnerProcessLease, store
from .session_import_capsule import prepare
from .transport import StdioJsonRpcTransport
from .workspace import WorkspaceConflict


def recover_import_owner(manager, conversation_id, operation_id):
    """Recover one dead import owner, without inferring whether import committed.

    A retained admission requires native-history reconciliation by the caller.
    This only removes its exact transient inputs and releases the process fence.
    """
    if any(not isinstance(value, str) or not re.fullmatch('[0-9a-f]{32}', value)
           for value in (conversation_id, operation_id)):
        raise WorkspaceConflict('会话导入恢复身份无效。')
    with manager._lock:
        current = manager._owner_executions.get(conversation_id)
        if current is not None and current != operation_id:
            raise WorkspaceConflict('聊天已有另一项执行，未释放它的占用。')
        owner_store = store(manager.state_dir)
        with owner_store.lock:
            rows = owner_store.db.execute("""SELECT id FROM leases
                WHERE cid=? AND operation=? AND json_extract(data, '$.kind')='session_import'
                ORDER BY (phase != 'released') DESC, rowid DESC""",
                (conversation_id, operation_id)).fetchall()
            if not rows:
                if current == operation_id:
                    raise WorkspaceConflict('导入恢复占用缺少可核实的进程租约。')
                return None
            value = owner_store.read(rows[0]['id'])
            proof = value.get('session_import_binding')
            resources = value.get('private_capsules', {})
            if proof is None and (resources or value['phase'] not in ('prepared', 'closed', 'released')):
                raise WorkspaceConflict('导入进程缺少可核实的准入记录，继续保留占用。')
            admission = 'not_started' if proof is None else 'may_have_imported'
            recovered = owner_store.release_recovered(value['lease_id'],
                conversation_id=conversation_id, operation_id=operation_id,
                owner_instance_id=value['owner_instance_id'], proof=proof)
        manager.release_recovered_owner(conversation_id, operation_id, value['lease_id'])
        return dict(lease_id=value['lease_id'], admission=admission, phase=recovered['phase'])


class ImportSession:
    def __init__(self, manager, lease):
        self._manager, self._lease, self._session = manager, lease, None
        self._lock, self._closed = threading.RLock(), False
        self._preflight_cleanup = None
        self._history_only = False

    @property
    def initialize_result(self):
        return self._session.initialize_result if self._session is not None else None

    @property
    def pid(self):
        return self._session.pid if self._session is not None else None

    @property
    def returncode(self):
        return self._session.returncode if self._session is not None else 0

    @property
    def admitted_source(self):
        """A detached receipt of the exact snapshot acknowledged by this process."""
        with self._lock:
            if self._closed or self._session is None:
                raise LauncherError('session-import-closed')
            capsule = self._session._session_import
            if capsule is None or capsule._descriptor is None:
                raise LauncherError('session-import')
            initialized = self._session.initialize_result or {}
            expected = dict(version=1, capabilityId=capsule._descriptor['capability_id'],
                            descriptorSha256=capsule._digest)
            if initialized.get('workbenchSessionImport') != expected:
                raise LauncherError('session-import')
            capsule.validate_live()
            proof = capsule._proof
            return deepcopy(dict(provider=proof['provider_id'], grant_id=proof['grant_id'],
                source_id=proof['source_id'], revision=proof['source_revision'],
                **proof['snapshot'], parent=proof['snapshot_parent'], generation=proof['generation']))

    def request(self, method, params=None, *, timeout=30):
        with self._lock:
            if self._closed or self._session is None:
                raise LauncherError('session-import-closed')
            if self._history_only and method != 'externalAgentConfig/import/readHistories':
                raise LauncherError('session-import')
            session = self._session
        return session.request(method, params, timeout=timeout)

    def next_event(self, timeout=None):
        if self._closed or self._session is None:
            raise LauncherError('session-import-closed')
        return self._session.next_event(timeout)

    def close(self):
        with self._lock:
            if self._closed:
                return
            try:
                if self._session is not None:
                    self._session.close()  # Includes confirmed process exit and capsule cleanup.
                if self._preflight_cleanup is not None:
                    self._preflight_cleanup()
                if self._lease.store.read(self._lease.lease_id)['phase'] == 'prepared':
                    self._lease.closed()  # No process was created on this failed-start path.
                self._manager.finish_session_import(self._lease)
            except Exception:
                raise LauncherError('cleanup', cleanup_session=self) from None
            self._closed = True

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def _reserved_session(service, owner, conversation_id, owner_lease):
    manager = service.manager(owner)
    if type(owner_lease) is not OwnerProcessLease or owner_lease.store.directory != manager.state_dir:
        raise LauncherError('session-import-owner')
    value = owner_lease._live()
    if (manager._closed or value['kind'] != 'session_import' or value['phase'] != 'prepared'
            or value['conversation_id'] != conversation_id
            or manager._owner_executions.get(conversation_id) != value['operation_id']
            or conversation_id not in manager._session_imports):
        raise LauncherError('session-import-owner')
    return ImportSession(manager, owner_lease)


def open_import_session(service, owner, conversation_id, reference, *, cwd, env, requirements_snapshot,
                        admit_capsule, deadline, source_store, grant_id, source_id, revision,
                        owner_lease, generation, cancel_event=None):
    """Consume the manager's reserved owner; retain a cleanup handle on uncertainty.

    Caller first records its operation/target and reserves with
    manager.reserve_session_import(). Once this function accepts the exact owner,
    it owns releasing that fence. Failed pre-validation leaves the caller's owner
    untouched; failed process/input cleanup returns cleanup_session for retry.
    """
    session = _reserved_session(service, owner, conversation_id, owner_lease)
    return _launch_import(session, service, owner, conversation_id, reference, cwd=cwd, env=env,
        requirements_snapshot=requirements_snapshot, admit_capsule=admit_capsule, deadline=deadline,
        source_store=source_store, grant_id=grant_id, source_id=source_id, revision=revision,
        generation=generation, cancel_event=cancel_event)


def _launch_import(session, service, owner, conversation_id, reference, *, cwd, env, requirements_snapshot,
                   admit_capsule, deadline, source_store, grant_id, source_id, revision, generation, cancel_event,
                   recovery_snapshot=None):
    owner_lease = session._lease
    session._history_only = recovery_snapshot is not None

    def factory(captured, release):
        return prepare(service, owner, conversation_id, cwd, reference=captured,
                       candidate_sha256=release['sha256'], source_store=source_store,
                       grant_id=grant_id, source_id=source_id, revision=revision,
                       owner_lease=owner_lease, generation=generation, recovery_snapshot=recovery_snapshot)

    try:
        if session._manager._closed:
            raise LauncherError('cancelled')
        session._session = open_session(service.root, Path(reference.code_home).parent, reference, cwd=cwd,
            env=env, requirements_snapshot=requirements_snapshot, admit_capsule=admit_capsule,
            deadline=deadline, cancel_event=cancel_event, compatible_successor=True,
            transport_factory=partial(StdioJsonRpcTransport, owner_lease=owner_lease),
            session_import_factory=_SessionImportFactory(factory))
        return session
    except BaseException as error:
        retained = getattr(error, 'cleanup_session', None)
        if retained is not None:
            session._session = retained
            raise LauncherError('cleanup', cleanup_session=session) from None
        session.close()
        raise


def _recovery_snapshot(service, owner, record, source_store, grant_id, source_id, revision, owner_lease):
    """Use only the same durable operation and a previously released native admission."""
    from .session_import_journal import SessionImportJournal, _path_key
    from .skill_roots import SkillRoots
    manager = service.manager(owner)
    live = owner_lease._live()
    journal = SessionImportJournal(manager.ledger, source_store.device_id)
    op = journal.operation(live['operation_id'])
    scope = journal.batch_scope(op['request_id'])
    if (op['state'] not in ('submitted','accepted','unknown') or op['cid'] != live['conversation_id']
            or op['preparation'] is None or op['preparation']['record'] != record
            or op['source_key'] != source_id or op['revision'] != revision or scope['grant_id'] != grant_id):
        raise WorkspaceConflict('待恢复回执不属于原导入操作。')
    with owner_lease.store.lock:
        rows = owner_lease.store.db.execute("SELECT id FROM leases WHERE cid=? AND operation=? AND phase='released' "
            "AND json_extract(data, '$.kind')='session_import' "
            "AND json_extract(data, '$.session_import_binding') IS NOT NULL ORDER BY rowid DESC",
            (op['cid'],op['id'])).fetchall()
        if not rows:
            raise WorkspaceConflict('原导入进程尚未确认结束，未读取回执。')
        prior = owner_lease.store.read(rows[0]['id'])
        proof = prior['session_import_binding']
        if (any(proof.get(key) != prior[key] for key in ('lease_id','operation_id','conversation_id','owner_instance_id'))
                or proof['owner_scope'] != SkillRoots(service)._owner(owner)[1]
                or proof['configuration_fingerprint'] != record['reference']['fingerprint']
                or proof['configuration_descriptor_sha256'] != record['reference']['descriptor_sha256']
                or proof['code_home']['path'] != record['reference']['code_home']
                or proof['accepted_cwd'] != record['runtime_base']
                or proof['provider_id'] != scope['provider'] or proof['grant_id'] != grant_id
                or proof['source_id'] != source_id or proof['source_revision'] != revision
                or proof['snapshot']['sha256'] != op['preparation']['source_sha256']
                or _path_key(proof['snapshot']['path']) != op['preparation']['source_path']):
            raise WorkspaceConflict('原导入快照与已提交操作的证据不符。')
        return deepcopy(proof)


def open_captured_import(service, owner, record, *, source_store, grant_id, source_id, revision,
                         owner_lease, generation, cancel_event=None, recover=False):
    """Admit an existing normal destination record without caller-supplied paths/env."""
    from . import configuration_execution as execution
    from .workspace import WorkspaceConflict
    record = execution.validate_record(record)
    if record['source_context']['owner'] != owner:
        raise WorkspaceConflict('导入目标配置不属于当前用户。')
    cid = record['source_context']['conversation_id']
    host = service.configuration_execution_host(owner)
    if Path(record['reference']['code_home']) != host._home(cid, record['reference']['fingerprint']):
        raise WorkspaceConflict('导入目标配置不属于当前聊天的原生目录。')
    session = _reserved_session(service, owner, cid, owner_lease)
    session._preflight_cleanup = lambda: host.close_record_preflights(record)
    try:
        recovery = (_recovery_snapshot(service, owner, record, source_store, grant_id, source_id, revision, owner_lease)
                    if recover else None)
        authority = host.history_authority(record, cancel_event=cancel_event)
    except BaseException:
        session.close()
        raise
    return _launch_import(session, service, owner, cid, authority.reference,
        cwd=Path(record['runtime_base']), env=authority.env, requirements_snapshot=authority.requirements_snapshot,
        admit_capsule=authority.admit_capsule, deadline=authority.deadline, source_store=source_store,
        grant_id=grant_id, source_id=source_id, revision=revision,
        generation=generation, cancel_event=cancel_event, recovery_snapshot=recovery)
