"""Reconnectable manual WSL shell sessions scoped to a saved chat and host epoch."""
import re
import threading
import time
import uuid

from .conversation_terminals import ConversationTerminalsUnavailable
from .ledger import LedgerConflictError
from .remote_host_files import wsl_terminal_process
from .remote_host_files.remote_hosts import RemoteError
from .remote_host_files.wsl_chat_guest import _digest
from .remote_host_files.wsl_chat_tasks import current_selector, registered_target, same_target
from .sidebar_actions import _locked
from .transport import TransportError, TransportTimeoutError


class WslConversationTerminals:
    def __init__(self, service, transcript):
        self.service, self.transcript = service, transcript
        self.registry_id = uuid.uuid4().hex
        self.lock = threading.RLock()
        self.closed = False
        self.sessions = {}
        self.operations = {}
        self.generations = {}

    def scope(self, owner, cid):
        if not isinstance(cid, str) or not re.fullmatch('[0-9a-f]{32}', cid):
            raise ValueError('WSL 终端需要已保存的聊天。')
        with _locked(self.service, owner) as manager:
            chat = self.service.n['load_conversation'](owner, cid)
            if chat.get('id') != cid:
                raise KeyError(cid)
            saved = chat.get('wsl_target')
            if (not isinstance(saved,dict) or chat.get('local_project') or chat.get('archived')
                    or manager and (manager._closed or cid in manager._history_operations or manager.ledger.get_history_operation(cid))):
                raise LedgerConflictError('当前聊天无法打开 WSL 终端。')
            try:
                selector = current_selector(self.service, owner, saved)
                hosts, descriptor, binding = registered_target(self.service.wsl_hosts, owner, selector)
            except (KeyError, ValueError, RemoteError):
                raise LedgerConflictError('WSL 连接已变化，请重新连接所选主机。') from None
            if not same_target(saved,binding):
                raise LedgerConflictError('WSL 目录身份已变化。')
            with self.lock:
                self._expire_records(owner,cid)
                generation = self.generations.get((owner,cid))
            revision = _digest([self.registry_id, generation, owner, cid, descriptor, binding])
            return {**selector, 'conversation_id':cid, 'scope_revision':revision}, (hosts,owner,descriptor,selector['root'])

    def list(self, owner, cid):
        scope,args = self.scope(owner,cid)
        status = wsl_terminal_process.probe(*args)
        if self.scope(owner,cid)[0] != scope:
            raise LedgerConflictError('WSL 连接已变化，请重新读取终端。')
        with self.lock:
            if self.closed:
                raise ConversationTerminalsUnavailable('WSL 终端服务已关闭。')
            sessions = [self.transcript._public(item) for item in self.sessions.values()
                        if status['available'] and item['owner'] == owner and item['scope'] == scope
                        and item['process'] is not None and item['activation_state'] != 'failed']
        return {**status, 'registry_id':self.registry_id, 'scope':scope, 'sessions':sessions}

    def start(self, owner, cid, data):
        op = data['operation_id']
        if not isinstance(op,str) or not re.fullmatch('[0-9a-f]{32}',op):
            raise ValueError('终端启动标识无效。')
        cols,rows = self.transcript.dimensions(data['cols'],data['rows'])
        scope,args = self.scope(owner,cid)
        if scope['scope_revision']!=data['expected_scope']:
            raise LedgerConflictError('WSL 连接已变化，请重新读取终端。')
        key = (owner,cid,op)
        with self.lock:
            if self.closed:
                raise ConversationTerminalsUnavailable('WSL 终端服务已关闭。')
            if key in self.operations:
                prior = self.sessions.get(self.operations[key])
                if (not prior or prior['scope']!=scope or prior['initial_size']!=(cols,rows)
                        or prior['activation_state'] in ('failed','opening')):
                    raise LedgerConflictError('请查看原终端的状态。')
                return self.transcript._public(prior)
            if sum(i['owner']==owner and i['activation_state'] in ('opening','running') for i in self.sessions.values())>=12:
                raise LedgerConflictError('请先关闭一个已打开的 WSL 终端。')
            item = self.transcript._new_item(owner,scope['host_id'],scope['root'],cols,rows,'wsl')
            item.update(scope=scope, conversation_id=cid, registry_id=self.registry_id, title='WSL',
                        initial_size=(cols, rows), process=None, activation_state='opening',
                        opened=threading.Event())
            self.sessions[item['id']] = item
            self.operations[key] = item['id']
        process = None
        try:
            process = wsl_terminal_process.WslTerminalProcess(*args,cols,rows)
            current,_ = self.scope(owner,cid)
            with self.lock:
                if self.closed or current!=scope or item['activation_state']!='opening':
                    raise LedgerConflictError('WSL 终端的所属聊天已变化。')
                item.update(process=process,running=True,activation_state='running')
                threading.Thread(target=self._read, args=(item,), daemon=True, name='wsl-terminal-output').start()
                return self.transcript._public(item)
        except BaseException as error:
            with self.lock:
                item.update(running=False,activation_state='failed',reason='WSL 终端未能启动。')
                # The guest reports these two statuses before sending process/spawn.
                # Keep the operation receipt for every ambiguous transport failure.
                if (process is None and isinstance(error, RemoteError)
                        and error.code in ('terminal_permission_required', 'terminal_runtime_unavailable')):
                    self.operations.pop(key)
                    self.sessions.pop(item['id'])
            if process:
                process.close()
            raise
        finally:
            item['opened'].set()

    def _expire_records(self, owner, cid):
        # Rotate this chat's revision when all its receipts expire. A delayed
        # start carrying the old revision cannot launch a second process.
        cutoff = time.monotonic()-self.transcript.IDLE_SECONDS
        receipts = [key for key in self.operations if key[:2]==(owner,cid)]
        if not receipts:
            return
        for key in receipts:
            sid = self.operations[key]
            item = self.sessions.get(sid)
            if (item and item['last_seen']<cutoff
                    and item['activation_state'] not in ('running','opening')):
                self.sessions.pop(sid)
        if all(self.operations[key] not in self.sessions for key in receipts):
            self.generations[(owner,cid)] = uuid.uuid4().hex
            for key in receipts:
                self.operations.pop(key)

    def _read(self, item):
        process=item['process']
        check_at=time.monotonic()+2
        try:
            while item['running']:
                if time.monotonic()>=check_at:
                    if time.monotonic()-item['last_seen']>self.transcript.IDLE_SECONDS:
                        item['reason']='终端因长时间未连接而关闭。'
                        break
                    if self.scope(item['owner'],item['conversation_id'])[0]!=item['scope']:
                        break
                    check_at=time.monotonic()+2
                try:
                    text,exit_code=process.read(.5)
                except TransportTimeoutError:
                    continue
                if text:
                    self.transcript._append(item,text)
                if exit_code is not None:
                    item['exit_code']=exit_code
                    break
        except (OSError, KeyError, RuntimeError, ValueError):
            if item['running']:
                item['reason'] = 'WSL 连接已结束。'
        finally:
            with item['lock']:
                if item['running']:
                    item.update(running=False, activation_state='exited')
            try:
                process.close()
            except (OSError, RemoteError, TransportError):
                # WslChatTransport retains an unconfirmed exit for owner cleanup.
                with item['lock']:
                    item['reason'] = 'WSL 终端正在确认关闭。'

    def _get(self, owner, cid, sid, scope):
        with self.lock:
            item=self.sessions.get(sid)
            if self.closed or not item or item['owner']!=owner or item['conversation_id']!=cid or item['scope']!=scope:
                raise KeyError(sid)
            item['last_seen']=time.monotonic()
            return item

    def read(self,owner,cid,sid,after):
        if type(after) is not int or after<0:raise ValueError('无效的终端输出序号。')
        item=self._get(owner,cid,sid,self.scope(owner,cid)[0])
        return self.transcript._read_page(item,after)

    def change(self,owner,cid,sid,action,data=None):
        with _locked(self.service,owner):
            item=self._get(owner,cid,sid,self.scope(owner,cid)[0])
            with item['lock']:
                if action=='stop':
                    item.update(running=False,activation_state='closed')
                    if item['process']:item['process'].close()
                elif not item['running']:
                    raise LedgerConflictError('WSL 终端已结束。')
                elif action=='input':
                    value=data['data']
                    if not isinstance(value,str) or not value or len(value)>16384 or '\0' in value:
                        raise ValueError('终端输入无效。')
                    item['process'].write(value)
                    return {'ok':True}
                elif action=='resize':
                    cols,rows=self.transcript.dimensions(data['cols'],data['rows'])
                    item['process'].resize(cols,rows)
                    item.update(cols=cols,rows=rows)
                return self.transcript._public(item)

    def close(self):
        with self.lock:
            self.closed=True
            items=list(self.sessions.values())
        for item in items:
            if not item['opened'].wait(60):
                raise ConversationTerminalsUnavailable('WSL 终端仍在确认启动状态，请重试关闭。')
            with item['lock']:
                item.update(running=False,activation_state='closed')
                if item['process']:
                    item['process'].close()
