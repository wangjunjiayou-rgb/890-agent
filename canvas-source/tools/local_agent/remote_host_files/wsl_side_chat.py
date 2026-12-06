"""Retain a temporary side-chat writer inside the selected Linux parent's native scope."""
from copy import deepcopy
from threading import Event, RLock, Thread, current_thread
from uuid import uuid4

from .. import environment_assistant_projection as projection, mcp_elicitation
from ..ledger import LedgerConflictError
from ..side_conversation_requests import SideConversationRequests
from ..transport import TransportTimeoutError
from .wsl_chat_guest import WslGuestRuntime
from .wsl_side_terminal import SideTerminalInputs
from .wsl_chat_tasks import current_selector, registered_target, same_target


def source(service, owner, cid, requested=None):
    manager = service.manager(owner)
    with manager._lock, service.conversation_lock:
        parent = service.n['load_conversation'](owner, cid)
        tasks = manager.ledger.list_tasks(cid)
        task = next((r for r in reversed(tasks) if r.get('thread_id')
                     and (requested is None or r['id'] == requested)), None)
        if (not parent or parent.get('id') != cid or parent.get('archived') or parent.get('local_project')
                or not task or task.get('provider') != 'wsl' or task['conversation_id'] != cid
                or manager._closed or manager.ledger.get_history_operation(cid)):
            raise LedgerConflictError('当前聊天没有可用的 WSL 父线程。')
        manager._require_local_runtime(task['id'], allow_wsl=True)
        meta = manager.metadata(task['id'])
        manager._history_checkpoint(task, meta)
        bound = meta.get('wsl_target') or {}
        if (not same_target(parent.get('wsl_target'), bound) or task['workdir'] != bound.get('root')
                or meta.get('wsl_pending')):
            raise LedgerConflictError('WSL 父线程的工作目录或提交状态已变化。')
        return dict(conversation_id=cid, source_task_id=task['id'], source_thread_id=task['thread_id'],
                    binding=deepcopy(bound), model=task['model'], effort=meta.get('reasoning_effort'),
                    mode='plan' if task.get('mode') == 'plan' else 'default')


class WslSideExecution(SideConversationRequests):
    def __init__(self, service, *, owner, identity, source_scope, journal, row, instance, on_event, on_state):
        if (row['id'] != identity or row['instance'] != instance or row['retired']
                or row['data']['source_scope'] != source_scope or row['data']['owner']['phase'] != 'prepared'):
            raise LedgerConflictError('请查询原 WSL 侧聊。')
        self.service, self.user, self.source_scope = service, owner, source_scope
        self.identity, self.journal, self.row = identity, journal, row
        self.on_event, self.on_state = on_event, on_state
        self.lock, self.commands = RLock(), RLock()
        self.stop, self.cancel = Event(), Event()
        self.runtime = self.worker = None
        self.target = self
        self.terminal_inputs = SideTerminalInputs()

    def snapshot(self):
        with self.lock:
            data = self.row['data']
            return dict(**deepcopy(data['owner']), projection=deepcopy(data['projection']), message=data.get('message'))

    def update(self, **changes):
        with self.lock:
            self.row = self.journal.update(self.identity, self.row['revision'], {**self.row['data'], **changes})
        self.on_state(self.snapshot())

    def state(self, state, phase, **values):
        self.update(owner={**self.row['data']['owner'], **values, 'state':state, 'phase':phase})

    def validate(self):
        s = self.source_scope
        if source(self.service, self.user, s['conversation_id'], s['source_task_id']) != s:
            raise LedgerConflictError('WSL 父线程归属已经变化。')
        if self.runtime and not self.runtime.closed and self.runtime.transport:
            self.runtime.transport.verify()

    def prepare(self):
        with self.commands:
            self.validate()
            s = self.source_scope
            hosts, desc, bound = registered_target(self.service.wsl_hosts, self.user,
                current_selector(self.service, self.user, s['binding']))
            if bound != s['binding'] or self.stop.is_set():
                raise LedgerConflictError('WSL 主机身份已经变化。')
            self.runtime = WslGuestRuntime(hosts,self.user,desc,project_root=bound['root'],
                conversation_id=s['conversation_id'],model=s['model'],reasoning_effort=s['effort'])
            try:
                self.runtime.start()
                self.validate()
                self.state('starting','fork_submitted')
                child = self.runtime.open_temporary_side(s['source_thread_id'])
                self.validate()
                if self.stop.is_set():
                    raise LedgerConflictError('临时侧聊正在关闭。')
                self.state('ready','boundary_confirmed',child_id=child,source_thread_id=s['source_thread_id'])
                return self.snapshot()
            except Exception:
                self.runtime.close()
                self.state('unknown','opening_unconfirmed')
                raise

    def submit(self, text):
        with self.commands:
            self.validate()
            state = self.snapshot()
            if (self.stop.is_set() or state['state'] not in ('ready','completed','interrupted','failed')
                    or self.worker and self.worker.is_alive()):
                raise LedgerConflictError('原 WSL 侧聊回合尚未结束。')
            self.cancel.clear()
            self.state('starting','turn_submitted',turn_id=None)
            try:
                turn=self.runtime.start_turn(state['child_id'],text,mode=self.source_scope['mode'])['turn']['id']
            except Exception:
                self.state('unknown','turn_submitted')
                raise
            self.state('running','turn_running',turn_id=turn)
            receipt=self.snapshot()
            self.worker=Thread(target=self._poll,args=(state['child_id'],turn),daemon=True)
            self.worker.start()
            return receipt

    def _poll(self, child, turn):
        try:
            while not self.stop.is_set():
                try:event=self.runtime.next_event(timeout=.25)
                except TransportTimeoutError:continue
                p=event.get('params') or {}
                if p.get('threadId')!=child or (p.get('turnId') or (p.get('turn') or {}).get('id'))!=turn:
                    continue
                with self.commands:
                    if self.stop.is_set():return
                    if 'id' in event:
                        if event['method']==mcp_elicitation.METHOD:
                            payload=mcp_elicitation.project(p)
                            if payload['kind']==mcp_elicitation.TYPE:
                                value=deepcopy(self.row['data']['projection'])
                                value['requests'].append(dict(id=uuid4().hex,native_id=event['id'],kind=payload['kind'],version=1,
                                    payload=payload,turn_id=turn,status='pending',url_opened=False))
                                self.update(projection=value)
                                continue
                        self._request(self,self,event)
                        continue
                    value=projection.project(self.row['data']['projection'],event)
                    self.terminal_inputs.observe(value,event)
                    if value!=self.row['data']['projection']:
                        self.update(projection=value)
                    if event['method']!='item/commandExecution/terminalInteraction':
                        self.on_event(event)
                    if event['method']=='turn/completed':
                        status=p['turn']['status']
                        self.state(status if status in ('completed','interrupted','failed') else 'unknown','turn_terminal')
                        return
        except Exception:
            if not self.stop.is_set():self.state('unknown','turn_unconfirmed')

    def check_mcp(self, data, request):
        event=self.runtime.pending.get(request['native_id'])
        s=self.snapshot()
        if (type(data.get('version')) is not int or data['version']!=request['version'] or request['status']!='pending'
                or s['state']!='running' or self.cancel.is_set() or self.stop.is_set()
                or not event or event['params']['threadId']!=s['child_id'] or event['params']['turnId']!=s['turn_id']):
            raise LedgerConflictError('WSL 侧聊中的询问已结束。')

    def respond(self, data):
        with self.commands:
            self.validate()
            value=deepcopy(self.row['data']['projection'])
            request=next((q for q in value['requests'] if q['id']==data['response_id']),None)
            if not request or self.snapshot()['turn_id']!=request['turn_id']:
                raise LedgerConflictError('WSL 侧聊问题已结束。')
            if request['kind']==mcp_elicitation.TYPE:
                self.check_mcp(data,request)
                answer=mcp_elicitation.reply(request['payload'],data.get('answers'))
                if ('decision' in data or request['payload']['mode']=='url' and answer['action']=='accept' and not request['url_opened']):
                    raise ValueError('请按当前询问完成操作。')
            else:self._validate_answer(self,data)
            if request['kind']=='approval':
                self.runtime.answer_approval(request['native_id'],data['decision'])
            else:self.runtime.answer_question(request['native_id'],data['answers'])
            value['requests'].remove(request)
            self.update(projection=value)
            return self.snapshot()

    def cancel_prepare(self):
        self.stop.set()

    def cancel_turn(self):
        with self.commands:
            self.validate()
            s=self.snapshot()
            if s['state']=='running' and self.runtime.turn==s['turn_id']:
                self.cancel.set()
                self.runtime.interrupt(s['child_id'],s['turn_id'])

    def discard(self):
        self.stop.set()
        with self.commands:
            if self.runtime:
                self.runtime.close()
            self.terminal_inputs.items.clear()
        if self.worker and self.worker is not current_thread():
            self.worker.join(timeout=5)
            if self.worker.is_alive():raise RuntimeError('WSL 侧聊仍在结束。')
        retire(self.journal,self.journal.read(self.identity))


def retire(journal,row):
    if row['data'].get('purpose')!='wsl_side_chat':
        raise LedgerConflictError('此记录并非临时 WSL 侧聊。')
    if not row['retired']:
        data={**row['data'],'owner':{**row['data']['owner'],'state':'discarded','phase':'retired'}}
        journal.update(row['id'],row['revision'],data,retired=True)
