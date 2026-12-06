"""Run one durable selection through source admission, the native import and ordinary publication."""
from contextlib import ExitStack

from .configuration_launcher import LauncherError
from .cowork_project_routes import registered_destination
from .ledger import LedgerConflictError
from .session_import_context import open_history_reader, prepare_context
from .session_import_dispatch import read_completion, submit_if_ready
from .session_import_publication import _load, publish_chat
from .session_import_runtime import open_captured_import, recover_import_owner
from .transport import TransportClosedError, TransportTimeoutError


class ChatImportWorker:
    """Owned by the service until run exits and close succeeds, including on shutdown."""

    def __init__(self, service, owner, journal, source_store, stop, *, cowork_sources=None, cowork_snapshots=None):
        self.service, self.owner, self.journal = service, owner, journal
        self.sources, self.stop = source_store, stop
        self.cowork_sources, self.cowork_snapshots = cowork_sources, cowork_snapshots
        self.session = None
        self.lease = None

    def close(self):
        if self.session is not None:
            self.session.close()
            self.session = None
        if self.lease is not None:
            lease = self.lease
            phase = lease.store.read(lease.lease_id)['phase']
            if phase == 'prepared':
                lease.closed()
            if phase != 'released':
                self.service.manager(self.owner).finish_session_import(lease)
            self.lease = None

    def _open(self, fn, *args, **kwargs):
        try:
            self.session = fn(*args, **kwargs)
        except LauncherError as error:
            self.session = getattr(error, 'cleanup_session', None)
            raise
        return self.session

    def _destination_record(self, cid, project_id):
        manager = self.service.manager(self.owner)
        binding = manager.ledger.get_conversation_import(cid)
        if binding is not None:
            document = _load(self.service, self.owner, cid)
            if document is None or (document.get('local_project') or {}).get('id') != project_id:
                return None
            return binding['captured_configuration']
        return prepare_context(self.service, self.owner, cid, provider='promo890',
                               project_id=project_id, cancel_event=self.stop)

    def run(self, batch, op_id, *, prior_process_ended=False):
        op = self.journal.operation(op_id)
        scope = self.journal.batch_scope(op['request_id'])
        if any(batch.get(key) != value for key, value in scope.items()):
            raise LedgerConflictError('此导入不属于当前批次。')
        if self.session is not None or self.lease is not None:
            raise LedgerConflictError('上一个导入进程尚未清理。')
        state = op['state']
        if state not in ('ready','submitted','accepted','unknown','received','unpublished') or self.stop.is_set():
            return state
        if state == 'received' and not op['receipt']['successes']:
            return read_completion(self.journal, op_id, None)
        cowork = scope['provider']=='claude-cowork'
        if cowork:
            from .cowork_snapshots import CoworkSnapshots
            from .cowork_sources import CoworkSources
            if (type(self.cowork_snapshots) is not CoworkSnapshots or type(self.cowork_sources) is not CoworkSources
                    or self.cowork_snapshots.sources is not self.cowork_sources
                    or self.cowork_sources.service is not self.service
                    or self.cowork_sources.device_id != self.journal.device):
                raise LedgerConflictError('Cowork 导入来源与本机用户不符。')
        route = op.get('source_route')
        project_id = scope['project_id'] if route is None else route['project_id']
        with ExitStack() as pins:
            if route is not None and state == 'ready':
                try:
                    pins.enter_context(registered_destination(self.service.project_store(self.owner), route))
                except (OSError, ValueError, KeyError):
                    self.journal.finish(op_id, 'deferred', {'reason':'destination_changed'})
                    return 'deferred'
            record = (op['preparation']['record'] if op['preparation'] else
                      self._destination_record(op['cid'], project_id))
        if record is None:
            self.journal.finish(op_id,'deferred',{'reason':'destination_changed'})
            return 'deferred'
        if self.stop.is_set():
            return self.journal.operation(op_id)['state']
        if state not in ('received','unpublished'):
            reconcile_ended = prior_process_ended and state != 'ready'
            manager = self.service.manager(self.owner)
            self.lease = manager.reserve_session_import(op['cid'], op_id)
            try:
                generation = self.journal.next_generation(op_id)
                if cowork:
                    from .cowork_import_runtime import open_captured_import as open_cowork
                    if state=='ready':
                        self.cowork_snapshots.prepare(self.owner,op_id,scope['grant_id'],op['source_key'],op['revision'],cancel_event=self.stop)
                    session = self._open(open_cowork,self.service,self.owner,record,
                        snapshots=self.cowork_snapshots,operation_id=op_id,grant_id=scope['grant_id'],
                        owner_lease=self.lease,generation=generation,cancel_event=self.stop)
                else:
                    session = self._open(open_captured_import, self.service, self.owner, record,
                        source_store=self.sources, grant_id=scope['grant_id'], source_id=op['source_key'],
                        revision=op['revision'], owner_lease=self.lease, generation=generation, cancel_event=self.stop,
                        recover=state in ('submitted','accepted','unknown'))
                try:
                    state = submit_if_ready(self.journal, op_id, session, owner=self.owner, record=record)
                except TransportTimeoutError:
                    state = self.journal.operation(op_id)['state']
                    if state == 'ready':
                        raise
                while state in ('submitted','accepted','unknown') and not self.stop.is_set():
                    try:
                        state = read_completion(self.journal, op_id, session, prior_process_ended=reconcile_ended)
                    except TransportTimeoutError:
                        if session.returncode is not None:
                            break
                        self.stop.wait(.5)
                        continue
                    if state not in ('submitted','accepted') or session.returncode is not None:
                        break
                    self.stop.wait(.5)
            except TransportClosedError:
                state = self.journal.operation(op_id)['state']
                if state == 'ready':
                    raise
            finally:
                self.close()
            if state in ('submitted','accepted'):
                # Only after close confirmed process exit. A later run can read a completion committed during exit.
                self.journal.recover_receipt(op_id, [], submission_ended=True)
                return self.journal.operation(op_id)['state']
        if state in ('received','unpublished') and not self.stop.is_set():
            try:
                reader = self._open(open_history_reader, self.service, self.owner, record)
                options = dict(cowork_snapshots=self.cowork_snapshots) if cowork else {}
                return publish_chat(self.service,self.owner,self.journal,op_id,reader,**options)['state']
            finally:
                self.close()
        return state
