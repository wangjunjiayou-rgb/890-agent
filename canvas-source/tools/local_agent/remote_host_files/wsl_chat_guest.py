"""Chat with one selected non-root WSL account, project and workbench conversation."""
import base64
import hashlib
import json
from pathlib import Path
import re
import threading
import time

from .remote_hosts import HELPER_SOURCE, RemoteError
from ..model_proxy import APIMART_HOSTS
from ..runtime import CHAT_MENU_MODELS, RETIRED_CHAT_MODELS
from .. import mcp_elicitation
from .wsl_chat_transport import WslChatTransport
from . import wsl_reasoning


MODELS = tuple(CHAT_MENU_MODELS)
COMPATIBLE_MODELS = MODELS + RETIRED_CHAT_MODELS
RELEASE='6d2911aaab8962938a3c0bfce8942c24543b6097a7ad927e39e61b8a293489aa'
COMPANION='67b86142bac5cead11b8420cf32d3a2bf88c8868d71733f351ed7c5d95a953e0'
WORKER=Path(__file__).with_name('wsl_chat_worker.py').read_text(encoding='utf8')


def _digest(parts):
    return hashlib.sha256(json.dumps(parts,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def _describe(hosts,owner,descriptor,root):
    if not isinstance(descriptor,dict) or set(descriptor)!={'host_id','config_revision','connection_epoch'}:
        raise RemoteError('invalid_configuration')
    with hosts.lock:
        record=hosts._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
        if record.get('kind')!='wsl' or not record.get('uid'):
            raise RemoteError('wsl_chat_user_unavailable')
        grant=next((r for r in record['roots'] if r['path']==root),None)
        if grant is None:
            raise RemoteError('outside_roots')
        authority=[owner,record['host_id'],record['config_revision'],record['registration'],record['username'],record['uid']]
        return dict(root=dict(path=root,identity=list(grant['identity'])),binary_sha256=RELEASE,companion_sha256=COMPANION,
            provider_file='provider-'+_digest(authority)+'.json',models=COMPATIBLE_MODELS,apimart_hosts=tuple(sorted(APIMART_HOSTS))),authority


def _bootstrap(settings):
    return 'exec('+repr(HELPER_SOURCE)+',shared:={"__name__":"shared"})\n'+WORKER+'\nmain('+repr(settings)+',shared)'


def _guest_status(transport):
    result = transport.request('workbench/guestStatus', {}, timeout=12)
    models = result['models']
    if (not isinstance(models, list) or not models or any(model not in COMPATIBLE_MODELS for model in models)
            or not re.fullmatch('[0-9a-f]{64}', result.get('provider_identity', ''))):
        raise RemoteError('wsl_chat_guest_unavailable')
    return result


def probe(hosts,owner,descriptor,*,project_root):
    settings, authority = _describe(hosts, owner, descriptor, project_root)
    config = dict(settings, action='catalog', scope_prefix=['model-list', authority, settings['root']])
    reasoning = {}
    try:
        transport = WslChatTransport(hosts, owner, descriptor, _bootstrap(config))
        try:
            result = _guest_status(transport)
            if result.get('apimart_pricing') is True or result.get('reasoning_efforts'):
                try:
                    _initialize(transport)
                    reasoning = wsl_reasoning.catalog(transport, result)
                except (KeyError, ValueError, RuntimeError, OSError):
                    pass
        finally:
            transport.close()
    except RemoteError:
        raise
    except (KeyError, OSError, RuntimeError, ValueError):
        result = None
    return dict(available=result is not None,reason=None if result else 'wsl_chat_guest_unavailable',
        models=result['models'] if result else [],apimart_pricing=bool(result and result.get('apimart_pricing') is True),
        reasoning_models=reasoning,
        approval_policy='on-request',sandbox_mode='read-only',
        provider_path='~/.890-wsl-chat/'+settings['provider_file'],runtime_path='~/.890-wsl-chat/codex-app-server')


def _initialize(transport):
    result=transport.request('initialize',dict(clientInfo={'name':'890-workbench','version':'1'},
        capabilities={'experimentalApi':True}),timeout=20)
    transport.notify('initialized')
    return result


class WslGuestRuntime:
    def __init__(self,hosts,owner,descriptor,*,project_root,conversation_id,model,reasoning_effort=None):
        settings,authority=_describe(hosts,owner,descriptor,project_root)
        if (not isinstance(conversation_id,str) or not re.fullmatch('[0-9a-f]{32}',conversation_id)
                or model not in COMPATIBLE_MODELS or reasoning_effort not in (None,'low','medium','high','xhigh','max')):
            raise RemoteError('invalid_configuration')
        self.hosts,self.owner,self.descriptor=hosts,owner,dict(descriptor)
        self.settings=dict(settings,action='run',model=model)
        self.scope_authority=[authority,settings['root'],conversation_id]
        self.project_root,self.model,self.effort=project_root,model,reasoning_effort
        self.transport=self.thread=self.turn=None
        self.observing_queue=False
        self.pending={}
        self.seen_elicitations=set()
        self.closed=False
        self.opening=False
        self.lock=threading.RLock()

    def start(self):
        with self.lock:
            if self.closed or self.transport is not None:
                raise RemoteError('wsl_chat_runtime_state')
            config = dict(self.settings, action='start', scope_prefix=[self.scope_authority])
            transport = WslChatTransport(self.hosts, self.owner, self.descriptor, _bootstrap(config))
            self.transport = transport
            try:
                provider = _guest_status(transport)
                if self.model not in provider['models']:
                    raise RemoteError('wsl_chat_guest_unavailable')
                identity = provider['provider_identity']
                self.scope_settings = dict(self.settings, scope=_digest([self.scope_authority, identity]),
                                           provider_identity=identity)
                result=_initialize(transport)
                if self.effort is not None and self.effort not in wsl_reasoning.catalog(transport,provider).get(self.model,{}).get('options',[]):
                    raise RemoteError('wsl_chat_reasoning_unavailable')
                return result
            except BaseException:
                self.close()
                raise

    def prepare_attachments(self,attachments):
        """Retain selected files in this Linux conversation, before a turn is submitted."""
        with self.lock:
            if self.closed or self.transport is None or self.opening:
                raise RemoteError('wsl_chat_runtime_state')
            transfer=WslChatTransport(self.hosts,self.owner,self.descriptor,
                                      _bootstrap(dict(self.scope_settings,action='attachments')))
            try:
                items = []
                for ref,digest,content in attachments:
                    desc=dict(name=ref['name'],sha256=digest,size=len(content))
                    result=transfer.request('attachment/open',desc)
                    if not result['ready']:
                        for i in range(0,len(content),256*1024):
                            chunk=base64.b64encode(content[i:i+256*1024]).decode('ascii')
                            transfer.request('attachment/append',{'part':chunk})
                        result=transfer.request('attachment/finish',{})
                    path=result['path']
                    if not result['ready'] or not path.endswith('/'+digest+'/'+ref['name']):
                        raise RemoteError('wsl_chat_attachment_changed')
                    items.append(dict(type='text',text='Attached file: '+json.dumps(path,ensure_ascii=False)))
                    if ref['kind']=='image' and ref['mime'] in {'image/png','image/jpeg','image/gif','image/webp'}:
                        items.append(dict(type='image',url='data:'+ref['mime']+';base64,'+base64.b64encode(content).decode('ascii')))
                        if ref.get('appshot'):
                            from ..appshot_attachment import user_text
                            items.append(dict(type='text',text=user_text(ref)))
                return items
            finally:
                transfer.close()

    def read_thread(self,thread_id,*,include_turns=True):
        """Inspect persisted guest history without acquiring its writer or starting queued work."""
        with self.lock:
            if (self.closed or self.transport is None or self.opening or self.thread is not None
                    or type(include_turns) is not bool or not isinstance(thread_id,str) or not re.fullmatch('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',thread_id)):
                raise RemoteError('wsl_chat_thread_mismatch')
            result=self.transport.request('thread/read',{'threadId':thread_id,'includeTurns':include_turns},timeout=30)
            thread=result.get('thread') or {}
            if (thread.get('id')!=thread_id or thread.get('cwd')!=self.project_root
                    or thread.get('modelProvider')!='workbench_guest' or not isinstance(thread.get('turns'),list)):
                raise RemoteError('wsl_chat_thread_mismatch')
            return result

    def _open(self,identity=None):
        with self.lock:
            if self.closed or self.transport is None or self.thread is not None or self.opening:
                raise RemoteError('wsl_chat_runtime_state')
            params=dict(cwd=self.project_root,model=self.model,modelProvider='workbench_guest',approvalPolicy='on-request',
                permissions='workbench-root',runtimeWorkspaceRoots=[self.project_root],approvalsReviewer='user')
            params['config']={'features.default_mode_request_user_input':True}
            if identity is not None:
                if not isinstance(identity,str) or not re.fullmatch('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',identity):
                    raise RemoteError('wsl_chat_thread_mismatch')
                params['threadId']=identity
            mode='thread/start' if identity is None else 'thread/resume'
            self.opening=True
            result=self.transport.request(mode,params,timeout=30)
            thread=result.get('thread',{})
            if (not isinstance(thread.get('id'),str) or identity is not None and thread['id']!=identity
                    or result.get('cwd')!=self.project_root or thread.get('cwd')!=self.project_root
                    or result.get('modelProvider')!='workbench_guest' or result.get('model')!=self.model
                    or result.get('approvalPolicy')!='on-request' or (result.get('sandbox') or {}).get('type')!='readOnly'
                    or (result.get('activePermissionProfile') or {}).get('id')!='workbench-root'
                    or result.get('runtimeWorkspaceRoots')!=[self.project_root]):
                raise RemoteError('wsl_chat_thread_mismatch')
            self.thread=thread['id']
            self.opening=False
            return result

    def open_temporary_side(self, parent):
        from ..side_conversation_policy import BOUNDARY
        with self.lock:
            self.read_thread(parent,include_turns=False)
            self.opening=True
            result=self.transport.request('thread/fork',dict(threadId=parent,cwd=self.project_root,model=self.model,
                modelProvider='workbench_guest',approvalPolicy='on-request',approvalsReviewer='user',permissions='workbench-root',
                runtimeWorkspaceRoots=[self.project_root],threadSource='user',ephemeral=True,excludeTurns=True,
                config={'features.default_mode_request_user_input':True}),timeout=30)
            thread=result.get('thread') or {}
            child=thread.get('id')
            if (not isinstance(child,str) or not re.fullmatch('[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',child)
                    or child==parent or thread.get('forkedFromId')!=parent or thread.get('parentThreadId') is not None
                    or thread.get('threadSource')!='user' or thread.get('ephemeral') is not True or thread.get('path') is not None
                    or thread.get('cwd')!=self.project_root or result.get('cwd')!=self.project_root
                    or result.get('modelProvider')!='workbench_guest' or result.get('model')!=self.model
                    or result.get('approvalPolicy')!='on-request' or (result.get('sandbox') or {}).get('type')!='readOnly'
                    or (result.get('activePermissionProfile') or {}).get('id')!='workbench-root'
                    or result.get('runtimeWorkspaceRoots')!=[self.project_root]):
                raise RemoteError('wsl_chat_thread_mismatch')
            checked=self.transport.request('thread/read',dict(threadId=child,includeTurns=False),timeout=20).get('thread') or {}
            if (checked.get('id')!=child or checked.get('ephemeral') is not True or checked.get('path') is not None
                    or checked.get('cwd')!=self.project_root or checked.get('modelProvider')!='workbench_guest'):
                raise RemoteError('wsl_chat_thread_mismatch')
            response=self.transport.request('thread/inject_items',dict(threadId=child,
                items=[dict(type='message',role='user',content=[dict(type='input_text',text=BOUNDARY)])]),timeout=20)
            if response!={}:raise RemoteError('wsl_chat_thread_mismatch')
            self.thread=child
            self.opening=False
            return child

    def start_thread(self):
        return self._open()

    def resume_thread(self,thread_id):
        return self._open(thread_id)

    def resume_queue(self,thread_id):
        """Let the guest dispatch its own persisted submissions and route their requests."""
        with self.lock:
            self.observing_queue=True
            return self.resume_thread(thread_id)

    def start_turn(self,thread_id,text,*,attachments=(),mode='default'):
        with self.lock:
            if self.closed or self.thread is None or self.thread!=thread_id or self.turn is not None or not isinstance(text,str) or not text.strip():
                raise RemoteError('wsl_chat_runtime_state')
            if mode not in ('plan','default'):
                raise RemoteError('wsl_chat_runtime_state')
            params={'threadId':thread_id,'input':[{'type':'text','text':text},*attachments],
                    'collaborationMode':{'mode':mode,'settings':{'model':self.model,'reasoning_effort':self.effort,'developer_instructions':None}}}
            if self.effort is not None:
                params['effort']=self.effort
            self.turn=False  # An unknown acknowledgement may not submit the same turn again.
            result=self.transport.request('turn/start',params)
            self.turn=result['turn']['id']
            return result

    def steer_turn(self,thread_id,turn_id,items,*,client_user_message_id=None):
        with self.lock:
            if self.closed or not self.turn or (thread_id,turn_id)!=(self.thread,self.turn):
                raise RemoteError('wsl_chat_runtime_state')
            params=dict(threadId=thread_id,expectedTurnId=turn_id,input=items)
            if client_user_message_id is not None:
                params['clientUserMessageId']=client_user_message_id
            result=self.transport.request('turn/steer',params,timeout=20)
            if result.get('turnId')!=turn_id:
                raise RemoteError('wsl_chat_runtime_state')
            return result

    def next_event(self,timeout=None):
        stop=None if timeout is None else time.monotonic()+timeout
        while True:
            event=self.transport.next_event(timeout=timeout if stop is None else max(0,stop-time.monotonic()))
            method=event.get('method')
            p=event.get('params') or {}
            identity=event.get('id')
            with self.lock:
                if self.closed:
                    raise RemoteError('connection_changed')
                self.transport.verify()
                if method=='thread/started' and (p.get('thread') or {}).get('id')==self.thread:
                    return event
                if p.get('threadId')==self.thread and self.thread is not None:
                    if identity is None:
                        if method=='turn/started' and self.observing_queue:
                            turn_id=(p.get('turn') or {}).get('id')
                            if not isinstance(turn_id,str) or not turn_id or self.turn not in (None,turn_id):
                                raise RemoteError('wsl_chat_runtime_state')
                            self.turn=turn_id
                        if method=='serverRequest/resolved':
                            self.pending.pop(p.get('requestId'),None)
                        if method=='turn/completed' and (p.get('turn') or {}).get('id')==self.turn:
                            self.turn=None
                            self.pending.clear()
                            self.seen_elicitations.clear()
                        return event
                    if method==mcp_elicitation.METHOD and type(identity) in (int,str) and self.turn and p.get('turnId')==self.turn:
                        if identity in self.seen_elicitations or identity in self.pending:
                            continue
                        try:
                            mcp_elicitation.project(p)
                        except (ValueError, TypeError, RecursionError):
                            self.transport.respond(identity,error={'code':-32602,'message':'Unsupported elicitation'})
                            continue
                        self.seen_elicitations.add(identity)
                        self.pending[identity]=event
                        return event
                    if (method in ('item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval','item/tool/requestUserInput')
                            and self.turn and p.get('turnId')==self.turn):
                        self.pending[identity]=event
                        return event
                if identity is not None:
                    self.transport.respond(identity,error={'code':-32601,'message':'Unsupported request'})

    def answer_question(self,request_id,answers,*,auto_resolve=False):
        with self.lock:
            event=self.pending.get(request_id)
            if (self.closed or not self.turn or not event or event['method'] not in ('item/tool/requestUserInput',mcp_elicitation.METHOD)
                    or event['params'].get('turnId')!=self.turn or event['params'].get('threadId')!=self.thread):
                raise RemoteError('wsl_chat_question_changed')
            if event['method']==mcp_elicitation.METHOD:
                payload=mcp_elicitation.project(event['params'])
                if payload['kind']!=mcp_elicitation.TYPE:
                    raise RemoteError('wsl_chat_question_changed')
                response=mcp_elicitation.reply(payload,answers,auto_resolve=auto_resolve)
                self.transport.respond(request_id,response)
                self.pending.pop(request_id)
                return
            expected={question['id'] for question in event['params']['questions']}
            if type(auto_resolve) is not bool or not isinstance(answers,dict) or (auto_resolve and answers):
                raise ValueError('问题与当前 WSL 回合不匹配。')
            if not auto_resolve and (set(answers)!=expected or any(not isinstance(values,list) or not values or
                    any(not isinstance(text,str) or not text.strip() for text in values) for values in answers.values())):
                raise ValueError('问题与当前 WSL 回合不匹配。')
            self.transport.respond(request_id,{'answers':{key:{'answers':values} for key,values in answers.items()}})
            self.pending.pop(request_id,None)

    def answer_approval(self,request_id,decision):
        with self.lock:
            event=self.pending.get(request_id)
            if not event or event['method']=='item/tool/requestUserInput' or self.closed or not self.turn or event['params'].get('turnId')!=self.turn or decision not in ('accept','decline'):
                raise RemoteError('wsl_chat_approval_changed')
            result={'decision':decision}
            if event['method']==mcp_elicitation.METHOD:
                if (event['params'].get('threadId')!=self.thread or
                        mcp_elicitation.project(event['params'])['kind']!=mcp_elicitation.APPROVAL):
                    raise RemoteError('wsl_chat_approval_changed')
                result={'action':decision,'content':None,'_meta':None}
            if event['method']=='item/permissions/requestApproval':
                if decision=='accept':
                    raise RemoteError('wsl_chat_permission_scope')
                result=dict(permissions={},scope='turn')
            self.pending.pop(request_id)
            self.transport.respond(request_id,result)

    def reject_request(self,request_id):
        return self.answer_approval(request_id,'decline')

    def interrupt(self,thread_id,turn_id):
        with self.lock:
            if self.closed or not self.turn or (thread_id,turn_id)!=(self.thread,self.turn):
                raise RemoteError('wsl_chat_runtime_state')
            return self.transport.request('turn/interrupt',dict(threadId=thread_id,turnId=turn_id))

    def close(self):
        with self.lock:
            self.closed=True
            self.pending.clear()
            if self.transport:
                self.transport.close()
