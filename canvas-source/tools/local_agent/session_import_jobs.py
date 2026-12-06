"""Owner-scoped durable import scheduling; uncertain submissions are reconciled only."""
import threading

from .configuration_launcher import LauncherError
from .manager import ManagerBusyError
from .session_import_runtime import recover_import_owner
from .session_import_worker import ChatImportWorker
from .workspace import WorkspaceConflict

_PENDING = frozenset(('ready', 'submitted', 'accepted', 'unknown', 'received', 'unpublished'))


class ChatImportJobs:
    """Close before the owner's manager/ledger; retain this object if close fails."""

    def __init__(self, service, owner, journal, source_store, *, cowork_sources=None, cowork_snapshots=None):
        if journal.ledger is not service.manager(owner).ledger:
            raise ValueError('聊天导入记录不属于当前用户。')
        self.service, self.owner, self.journal = service, owner, journal
        self.sources = source_store
        self.cowork_sources, self.cowork_snapshots = cowork_sources, cowork_snapshots
        self.stop = threading.Event()
        self._wake = threading.Event()
        self._lock = threading.Lock()
        self._thread = self._worker = None
        self._after_cleanup = None
        self._busy = set()
        self.errors = {}

    def start(self):
        with self._lock:
            if self.stop.is_set():
                raise ManagerBusyError('聊天导入服务正在关闭。')
            self._wake.set()  # Recover only this already-authorized owner's durable work.
            if self._thread is None:
                self._thread = threading.Thread(target=self._run, name='890-chat-import', daemon=True)
                self._thread.start()
        return self

    def wake(self):
        self.start()

    def _close_worker(self):
        if self._worker is not None:
            self._worker.close()
            self._worker = None

    def _settle_error(self, op_id, error):
        if error is None or self.stop.is_set():
            return
        self.errors[op_id] = error
        if isinstance(error, ManagerBusyError):
            self._busy.add(op_id)
            return
        op = self.journal.operation(op_id)
        if op['state'] == 'ready':
            reason = ('source_changed' if isinstance(error, LauncherError) and error.stage == 'session-import-source-changed'
                      else 'preparation_failed')
            self.journal.finish(op_id, 'failed', {'reason':reason, 'error_type':type(error).__name__})
        elif op['state'] in ('submitted', 'accepted'):
            # No receipt does not mean no commit. Only exact closed-owner proof permits "unknown".
            if recover_import_owner(self.service.manager(self.owner), op['cid'], op_id) is not None:
                self.journal.recover_receipt(op_id, [], submission_ended=True)
        elif op['state'] in ('received', 'unpublished') and op['receipt']['successes']:
            self.journal.hold_publication(op_id, 'publication_unavailable')

    def _drain(self, *, waiting_only=False):
        self._close_worker()  # A prior cleanup failure must resolve before another operation starts.
        if self._after_cleanup is not None:
            op_id, error = self._after_cleanup
            self._settle_error(op_id, error)
            self._after_cleanup = None
        manager = self.service.manager(self.owner)
        for batch in reversed(self.journal.history()):
            for selected in batch['operations']:
                if self.stop.is_set():
                    return
                op = self.journal.operation(selected['id'])
                if op['state'] not in _PENDING:
                    self._busy.discard(op['id'])
                    continue
                if waiting_only and op['id'] not in self._busy:
                    continue
                self._busy.discard(op['id'])
                try:
                    recovery = recover_import_owner(manager, op['cid'], op['id'])
                except (ManagerBusyError, WorkspaceConflict) as error:
                    self.errors[op['id']] = error
                    self._busy.add(op['id'])
                    continue  # No new process until the old owner/Job is provably gone.
                error = None
                try:
                    options = (dict(cowork_sources=self.cowork_sources, cowork_snapshots=self.cowork_snapshots)
                               if batch['provider']=='claude-cowork' else {})
                    self._worker = ChatImportWorker(self.service, self.owner, self.journal, self.sources, self.stop, **options)
                    self._worker.run(batch, op['id'], prior_process_ended=recovery is not None)
                    self.errors.pop(op['id'], None)
                except Exception as caught:
                    error = caught
                finally:
                    self._after_cleanup = (op['id'], error)
                    self._close_worker()  # Failure retains the exact worker and its process/input fences.
                self._settle_error(op['id'], error)
                self._after_cleanup = None

    def _run(self):
        while True:
            notified = self._wake.wait(1 if self._busy else None)
            self._wake.clear()
            if self.stop.is_set():
                return
            try:
                self._drain(waiting_only=not notified)
                self.errors.pop('scheduler', None)
            except Exception as error:
                self.errors['scheduler'] = error
            # Only busy work is rechecked. Unknown outcomes wait for an explicit wake/restart.

    def close(self, timeout=30):
        self.stop.set()
        self._wake.set()
        with self._lock:
            thread = self._thread
        if thread is not None:
            thread.join(timeout)
            if thread.is_alive():
                raise ManagerBusyError('聊天导入仍在结束，请保留进程与记录占用后重试关闭。')
        self._close_worker()
