"""Host-only Cowork sidecar using normal captured authority and import process ownership."""
from functools import partial
from pathlib import Path

from . import configuration_execution as execution
from .configuration_launcher import LauncherError, _SessionImportFactory, open_session
from .cowork_import_capsule import prepare
from .session_import_runtime import _reserved_session
from .transport import StdioJsonRpcTransport
from .workspace import WorkspaceConflict

METHODS = frozenset(('externalAgentConfig/detect', 'externalAgentConfig/import',
                     'externalAgentConfig/import/readHistories'))


def available(root):
    from .cowork_import_release import available as release_available
    return release_available(root)


class CoworkImportSession:
    def __init__(self, session):
        self._inner = session

    @property
    def admitted_source(self):
        return self._inner.admitted_source

    @property
    def initialize_result(self):
        return self._inner.initialize_result

    @property
    def pid(self):
        return self._inner.pid

    @property
    def returncode(self):
        return self._inner.returncode

    def request(self, method, params=None, *, timeout=30):
        if method not in METHODS:
            raise LauncherError('cowork-import-method')
        return self._inner.request(method, params, timeout=timeout)

    def next_event(self, timeout=None):
        return self._inner.next_event(timeout)

    def close(self):
        self._inner.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def open_captured_import(service, owner, record, *, snapshots, operation_id, grant_id,
                         owner_lease, generation, cancel_event=None):
    record = execution.validate_record(record)
    context = record['source_context']
    if context['owner'] != owner:
        raise WorkspaceConflict('Cowork 导入目标不属于当前用户。')
    cid = context['conversation_id']
    host = service.configuration_execution_host(owner)
    if Path(record['reference']['code_home']) != host._home(cid, record['reference']['fingerprint']):
        raise WorkspaceConflict('Cowork 导入目标不属于当前聊天的原生目录。')
    session = _reserved_session(service, owner, cid, owner_lease)
    session._preflight_cleanup = lambda: host.close_record_preflights(record)

    def factory(captured, release):
        return prepare(service, owner, cid, record['runtime_base'], reference=captured,
            candidate_sha256=release['sha256'], snapshots=snapshots, operation_id=operation_id,
            grant_id=grant_id, owner_lease=owner_lease, generation=generation, cancel_event=cancel_event)

    try:
        authority = host.history_authority(record, cancel_event=cancel_event)
        if session._manager._closed:
            raise LauncherError('cancelled')
        session._session = open_session(service.root, Path(authority.reference.code_home).parent,
            authority.reference, cwd=Path(record['runtime_base']), env=authority.env,
            requirements_snapshot=authority.requirements_snapshot, admit_capsule=authority.admit_capsule,
            deadline=authority.deadline, cancel_event=cancel_event, compatible_successor=True,
            transport_factory=partial(StdioJsonRpcTransport, owner_lease=owner_lease),
            session_import_factory=_SessionImportFactory(factory, provider='claude-cowork'))
        return CoworkImportSession(session)
    except BaseException as error:
        retained = getattr(error, 'cleanup_session', None)
        if retained is not None:
            session._session = retained
            raise LauncherError('cleanup', cleanup_session=CoworkImportSession(session)) from None
        session.close()
        raise
