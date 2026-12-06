"""Temporary client/page/view bindings over an already verified remote host."""
import hashlib
import json
import re
import threading
import uuid

from tools.local_agent.selected_folders import client_scope
from .remote_hosts import RemoteError
from .remote_markdown import ACTIONS


class CombinedCancel:
    def __init__(self, own, external):
        self.own, self.external = own, external

    def is_set(self):
        return self.own.is_set() or bool(self.external and self.external.is_set())


class RemoteFileViews:
    def __init__(self, hosts):
        self.hosts = hosts
        self.epoch = uuid.uuid4().hex
        self.lock = threading.RLock()
        self.records = {}
        self.slots = threading.BoundedSemaphore(4)
        self.closed = False

    def _get(self, owner, scope_id, client, epoch):
        if self.closed:
            raise RemoteError('closed')
        if epoch != self.epoch:
            raise RemoteError('scope_changed')
        try:
            normalized = client_scope(client)
        except ValueError:
            raise RemoteError('invalid_scope') from None
        record = self.records.get(scope_id)
        if not record or record['owner'] != owner or record['client'] != normalized:
            raise RemoteError('scope_not_found')
        self.hosts.snapshot(owner, record['host'])
        return record

    def fields(self, record):
        host=record['host']
        return dict(kind='remote-files',scope_id=record['scope_id'],scope_epoch=self.epoch,
                    host_id=host['host_id'],config_revision=host['config_revision'],connection_epoch=host['connection_epoch'])

    def create(self, owner, host, client, *, cancel=None):
        try:
            normalized=client_scope(client)
        except ValueError:
            raise RemoteError('invalid_scope') from None
        with self.lock:
            if self.closed:
                raise RemoteError('closed')
            if cancel and cancel.is_set():
                raise RemoteError('cancelled')
            snapshot=self.hosts.snapshot(owner,host)
            if sum(r['owner']==owner for r in self.records.values())>=64:
                raise RemoteError('scope_limit')
            record=dict(owner=owner,client=normalized,host=dict(host),scope_id=uuid.uuid4().hex,tokens=set(),requests={},history={},roots={},cursors={})
            self.records[record['scope_id']]=record
            roots=[]
            for root in snapshot['roots']:
                value=json.dumps(['890.remote-root.v1',owner,host['host_id'],host['connection_epoch'],root],sort_keys=True,separators=(',',':'))
                root_id=hashlib.sha256(value.encode()).hexdigest()
                roots.append(dict(root_id=root_id,path=root['path']))
                record['roots'][root_id]=dict(root,root_id=root_id)
            return {**self.fields(record),'home':snapshot['home'],'roots':roots}

    def discard_view(self, owner, client, result):
        with self.lock:
            record=self.records.get(result['scope_id'])
            if (record and record['owner']==owner and record['client']==client_scope(client)
                    and self.fields(record)=={k:result[k] for k in self.fields(record)}):
                self.revoke(owner,record['scope_id'],client,self.epoch)

    def discard_metadata(self, owner, client, result):
        item=result.get('item',{})
        token=item.get('file_token') or item.get('target',{}).get('file_token')
        if not token:
            return
        with self.lock:
            record=self.records.get(result['scope_id'])
            if record and record['owner']==owner and record['client']==client_scope(client):
                record['tokens'].discard(token)
                self.hosts.drop_token(owner,record['host'],token)

    def home(self, owner, scope_id, client, epoch):
        with self.lock:
            record=self._get(owner,scope_id,client,epoch)
            return {**self.fields(record),'home':self.hosts.snapshot(owner,record['host'])['home']}

    def _history(self, record, request_id):
        record['history'][request_id]=True
        if len(record['history'])>256:
            record['history'].pop(next(iter(record['history'])))

    def cancel(self, owner, scope_id, client, epoch, request_id):
        if not isinstance(request_id,str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',request_id):
            raise RemoteError('invalid_request')
        with self.lock:
            record=self._get(owner,scope_id,client,epoch)
            self._history(record,request_id)
            active=record['requests'].get(request_id)
            if active:
                active.set()
            return {**self.fields(record),'cancelled':True}

    def revoke(self, owner, scope_id, client, epoch):
        with self.lock:
            # Revocation must still work after a disconnected host invalidates
            # its epoch; check the view identity without consulting that host.
            record=self.records.get(scope_id)
            if epoch!=self.epoch or not record or record['owner']!=owner or record['client']!=client_scope(client):
                raise RemoteError('scope_not_found')
            self.records.pop(scope_id)
            for active in record['requests'].values():
                active.set()
            for token in record['tokens']:
                self.hosts.drop_token(owner,record['host'],token)
            return {'revoked':True}

    def operate(self, owner, scope_id, client, epoch, request_id, action, value, cancel=None):
        listing=action in {'tree','search'}
        markdown=action in ACTIONS
        if action not in {'metadata','read','tree','search'} | ACTIONS or not isinstance(request_id,str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',request_id):
            raise RemoteError('invalid_request')
        if not listing and not markdown and (not isinstance(value,str) or not value or len(value)>8192):
            raise RemoteError('invalid_request')
        if markdown:
            fields={'file_token'} | (set() if action=='markdown-read' else {'source_revision','reference'})
            if type(value) is not dict or set(value)!=fields or not isinstance(value['file_token'],str):
                raise RemoteError('invalid_request')
        with self.lock:
            record=self._get(owner,scope_id,client,epoch)
            if listing:
                roots,parameters=self._listing_parameters(record,action,value)
            if request_id in record['history'] or request_id in record['requests']:
                raise RemoteError('request_retired')
            if (action=='read' and value not in record['tokens']) or (markdown and value['file_token'] not in record['tokens']):
                raise RemoteError('file_token_invalid')
            if not self.slots.acquire(blocking=False):
                raise RemoteError('remote_busy')
            own=threading.Event()
            record['requests'][request_id]=own
        combined=CombinedCancel(own,cancel)
        result=None
        try:
            if combined.is_set():
                raise RemoteError('cancelled')
            if markdown:
                result=self.hosts.markdown(owner,record['host'],action,value,cancel=combined)
            elif listing:
                result=self.hosts.listing(owner,record['host'],action,roots,parameters,cancel=combined)
            else:
                method=self.hosts.metadata if action=='metadata' else self.hosts.read
                result=method(owner,record['host'],value,cancel=combined)
            with self.lock:
                current=self._get(owner,scope_id,client,epoch)
                if current is not record or combined.is_set():
                    raise RemoteError('cancelled')
                if action=='metadata' and result.get('file_token'):
                    record['tokens'].add(result['file_token'])
                if action=='markdown-link' and result.get('target',{}).get('file_token'):
                    record['tokens'].add(result['target']['file_token'])
                if listing:
                    if action=='tree':
                        result=dict(result,root_id=value['root_id'],next_cursor=None)
                        offset=result.pop('next_offset')
                        if offset is not None:
                            cursor=uuid.uuid4().hex
                            record['cursors'][cursor]=dict(root_id=value['root_id'],path=value['path'],snapshot=result['snapshot'],offset=offset)
                            if len(record['cursors'])>32:record['cursors'].pop(next(iter(record['cursors'])))
                            result['next_cursor']=cursor
                    return {**self.fields(record),'request_id':request_id,**result}
                item={k:v for k,v in result.items() if k not in {'host_id','config_revision','connection_epoch','status','home'}}
                return {**self.fields(record),'request_id':request_id,'item':item}
        except BaseException:
            token=(result.get('file_token') if action=='metadata' else result.get('target',{}).get('file_token') if action=='markdown-link' else None) if result else None
            if token:
                record['tokens'].discard(token)
                self.hosts.drop_token(owner,record['host'],token)
            raise
        finally:
            with self.lock:
                record['requests'].pop(request_id,None)
                self._history(record,request_id)
            self.slots.release()

    def _listing_parameters(self,record,action,value):
        expected={'root_id','path','cursor'} if action=='tree' else {'root_id','query'}
        if type(value) is not dict or set(value)!=expected:raise RemoteError('invalid_request')
        root_id=value['root_id']
        if root_id is not None and (not isinstance(root_id,str) or root_id not in record['roots']):raise RemoteError('root_not_found')
        if action=='search':
            query=value['query']
            if not isinstance(query,str) or not query.strip() or len(query)>256 or any(ord(c)<32 for c in query):raise RemoteError('invalid_query')
            return ([record['roots'][root_id]] if root_id else list(record['roots'].values())),{'query':query.strip()}
        if root_id is None:raise RemoteError('root_not_found')
        path=value['path']
        if not isinstance(path,str) or len(path)>4096 or path.startswith('/') or '\\' in path or '..' in path.split('/') or any(ord(c)<32 for c in path):raise RemoteError('invalid_path')
        cursor=value['cursor'];captured=None
        if cursor is not None:
            if not isinstance(cursor,str):raise RemoteError('invalid_cursor')
            captured=record['cursors'].get(cursor)
            if not captured or captured['root_id']!=root_id or captured['path']!=path:raise RemoteError('cursor_changed')
            captured={key:captured[key] for key in ('snapshot','offset')}
        return [record['roots'][root_id]],{'path':path,'cursor':captured}

    def close(self):
        language=getattr(self,'language',None)
        if language is not None:
            language.close()
        editor=getattr(self,'editor',None)
        if editor is not None:
            editor.close()
        with self.lock:
            self.closed=True
            for record in self.records.values():
                for active in record['requests'].values():
                    active.set()
            self.records.clear()
        self.hosts.close()
