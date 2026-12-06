"""Service-owned checks of previously authorized import sources, without browser timers."""
import threading
import uuid

from .ledger import LedgerConflictError
from .manager import ManagerBusyError
from .session_import_preview import SessionImportPreview
from .session_import_settings import cowork_available
from .session_import_sync import SessionImportSync
from .workspace import WorkspaceConflict


class ImportSyncRunner:
    def __init__(self, controller, *, clock_ms=None, wait=None):
        self.controller=controller
        self.service,self.owner=controller.service,controller.owner
        self.state=SessionImportSync(self.service,self.owner,controller.journal,clock_ms=clock_ms)
        self.stop=threading.Event();self._wake=threading.Event()
        self._lock=threading.Lock();self._thread=None
        self._lease=None;self._outcome=None;self.error=None
        self.source_errors={}
        self._wait=wait or self._wake.wait
        self.preview=SessionImportPreview(self.service,self.owner,controller.journal,controller.store,self.stop)
        identity=self.service.n.get('CHAT_IDENTITY')
        self._normal_owner=self.owner==getattr(identity,'owner',None)

    def owner_current(self):
        return not self._normal_owner or self.owner==getattr(self.service.n.get('CHAT_IDENTITY'),'owner',None)

    def available(self):
        return bool(self._thread and self._thread.is_alive() and not self.stop.is_set() and self.owner_current())

    def start(self):
        with self._lock:
            if self.stop.is_set():raise ManagerBusyError('导入同步正在结束。')
            self._wake.set()
            if self._thread is None:
                self._thread=threading.Thread(target=self._run,name='890-import-sync',daemon=True)
                self._thread.start()
        return self

    def wake(self):self._wake.set()

    def retire(self):
        self.stop.set();self._wake.set()

    def _busy(self):
        return self.controller._lock.locked() or self.service.manager(self.owner).is_busy()

    def _destination(self,project_id):
        project=self.service._project_for_start(self.service.project_store(self.owner),{},project_id)
        cwd=self.service._conversation_workdir({},project)
        return self.service._summary_context(project,cwd)

    def _continue(self):
        if self.stop.is_set() or not self.owner_current():return False
        state=self.state.read()
        return state['enabled'] and state['revision']==self._lease['revision']

    def _cleanup(self):
        self.preview.close()
        if self._lease is not None:
            self.state.finish(self._lease,self._outcome or 'failed')
            self._lease=self._outcome=None

    def tick(self):
        """Only this runner thread calls tick; its lease persists until cleanup succeeds."""
        self._cleanup()
        if self.stop.is_set() or not self.owner_current():return
        self._lease=self.state.claim_due(busy=self._busy())
        if self._lease is None:return
        self._outcome='unchanged'
        self.source_errors={}
        try:
            for source in self._lease['sources']:
                if not self._continue():self._outcome='disabled';break
                if self._busy():self._outcome='busy';break
                provider,project,grant=(source[key] for key in ('provider','project_id','grant_id'))
                try:
                    before=self._destination(project)
                    if provider=='claude-cowork':
                        if not cowork_available(self.service):raise WorkspaceConflict('Cowork 导入引擎当前不可用。')
                        store=self.controller.cowork_sources
                        offered=store.discover(self.owner,grant,cancel_event=self.stop)
                        selections=[{key:item[key] for key in ('source_id','revision')} for item in offered['items']]
                        routes,_=self.controller.cowork_routes(grant,selections)
                        if project is not None or not self.controller.journal.source_routes_accepted(grant):
                            routes={key:route for key,route in routes.items() if route['project_id']==project}
                        offered['items']=[item for item in selections if item['source_id'] in routes]
                    else:
                        store=self.controller.store
                        authority=store.check_authorization(self.owner,grant)
                        if authority['provider']!=provider:raise WorkspaceConflict('原导入来源已改变。')
                        found=store.discover_recent(self.owner,grant,self.controller.journal)
                        offered=self.preview.preview(provider,grant,found['items'],project)
                    if self._destination(project)!=before:raise WorkspaceConflict('同步检查期间目的项目已改变。')
                    store.check_authorization(self.owner,grant)
                except (OSError,ValueError,KeyError) as error:
                    # A revoked/missing source is independent of later sources.
                    # Failed helper cleanup remains a global fence, never a skip.
                    if self.preview._process is not None or self.preview._retained:raise
                    self.source_errors[(provider,project)]=error
                    continue
                self.preview.close()
                if not self._continue():self._outcome='disabled';break
                if self._busy():self._outcome='busy';break
                items=[{key:item[key] for key in ('source_id','revision')} for item in offered['items']]
                if not items:continue
                rid=uuid.uuid4().hex
                options={'routes':routes} if provider=='claude-cowork' else {}
                self.state.admit_chat_batch(self._lease,rid,provider,grant,items,project,**options)
                self._outcome='synced'
                self.controller.jobs.wake()
                # Existing jobs own accepted work. Disabling future sync never
                # cancels these jobs; a service stop leaves them to normal recovery.
                while not self.stop.is_set():
                    if not self.controller.journal.batch_running(rid):break
                    self.stop.wait(.2)
            if self.source_errors and self._outcome not in ('busy','disabled'):self._outcome='failed'
        except (LedgerConflictError,ManagerBusyError):
            self._outcome='busy'
            raise
        except Exception:
            self._outcome='failed'
            raise
        finally:
            self._cleanup()

    def _run(self):
        delay=0
        while not self.stop.is_set():
            self._wait(delay);self._wake.clear()
            if self.stop.is_set():break
            if not self.owner_current():
                self.stop.set();break
            try:
                self.tick();self.error=None
            except Exception as error:
                self.error=error
            if self._lease is not None:
                delay=60  # Retained cleanup fence, not a second discovery.
            else:
                try:
                    state=self.state.read()
                    due=state['next_sync_at_ms']
                    delay=(max(.01,(due-self.state.clock())/1000) if due is not None else None)
                    if state['phase']!='idle':delay=60  # Another exact host owns the due lease.
                except Exception as error:
                    self.error=error;delay=60
        try:self._cleanup()
        except Exception as error:self.error=error

    def close(self,timeout=30):
        self.retire()
        # Close the owned read-only helper to interrupt a pending preview RPC.
        # Retained inputs/lease are released only by successful cleanup.
        self.preview.close()
        with self._lock:thread=self._thread
        if thread is not None:
            thread.join(timeout)
            if thread.is_alive():raise ManagerBusyError('导入同步仍在结束，请重试关闭。')
        self._cleanup()
