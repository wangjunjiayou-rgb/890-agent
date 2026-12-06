"""Explicit editor grants and bounded, non-replayed save outcomes for remote views."""
import copy
import hashlib
import json
import re
import threading
import time
import uuid

from tools.local_agent.selected_folders import client_scope
from .remote_file_views import CombinedCancel
from .remote_hosts import RemoteError
from .remote_edit import text_bytes

WRITE_LIMIT = 256
RETIRED_LIMIT = 64
RETIRED_SECONDS = 15 * 60


class RemoteFileEditor:
    def __init__(self, views):
        self.views = views
        self.hosts = views.hosts
        self.lock = views.lock
        self.changed = threading.Condition(self.lock)
        self.ledgers = {}
        self.grants = {}
        self.closed = False
        self.active = 0
        views.editor = self
        self.hosts._file_editor = self

    @staticmethod
    def request_id(value):
        if not isinstance(value,str) or re.fullmatch('[A-Za-z0-9_-]{16,100}',value) is None:
            raise RemoteError('invalid_request')

    def key(self,owner,scope,client,epoch):
        try:normalized=client_scope(client)
        except ValueError:raise RemoteError('invalid_scope') from None
        if not isinstance(scope,str) or not isinstance(epoch,str):raise RemoteError('invalid_scope')
        return owner,scope,epoch,normalized

    def prune(self):
        now=time.monotonic()
        for key,ledger in list(self.ledgers.items()):
            if key[1] not in self.views.records:
                ledger.setdefault('retired_at',now)
                if now-ledger['retired_at']>RETIRED_SECONDS and not any(r['result'] is None for r in ledger['writes'].values()):
                    self.ledgers.pop(key,None)
        retired=sorted(((l.get('retired_at'),k) for k,l in self.ledgers.items() if 'retired_at' in l and not any(r['result'] is None for r in l['writes'].values())),key=lambda row:row[0])
        for _,key in retired[:-RETIRED_LIMIT]:self.ledgers.pop(key,None)
        for token,grant in list(self.grants.items()):
            if grant['key'][1] not in self.views.records:self.grants.pop(token,None)

    def current(self,key,record):
        try:
            return self.views._get(key[0],key[1],dict(zip(('client_id','page_id','view_id'),key[3])),key[2]) is record
        except RemoteError:
            return False

    def present(self,key,ledger,row,*,outcome=False):
        item=copy.deepcopy(row['result']) if row['result'] is not None else dict(outcome='pending',applied=None,scope_current=False)
        valid=self.current(key,ledger['record'])
        if item.get('editor_token') and item['editor_token'] not in self.grants:
            valid=False
        item['scope_current']=bool(item.get('scope_current') and valid)
        if outcome or not item['scope_current']:
            item.pop('file_token',None);item.pop('editor_token',None)
        return {**ledger['fields'],'request_id':row['request_id'],'item':item}

    def read(self,owner,scope,client,epoch,request_id,file_token,*,cancel=None):
        self.request_id(request_id);key=self.key(owner,scope,client,epoch)
        with self.lock:
            self.prune()
            if self.closed:raise RemoteError('closed')
            record=self.views._get(owner,scope,client,epoch)
            if file_token not in record['tokens']:raise RemoteError('file_token_invalid')
            if request_id in record['history'] or request_id in record['requests']:raise RemoteError('request_retired')
            if not self.views.slots.acquire(False):raise RemoteError('remote_busy')
            own=threading.Event();record['requests'][request_id]=own;self.active+=1
        try:
            combined=CombinedCancel(own,cancel)
            if combined.is_set():raise RemoteError('cancelled')
            result=self.hosts.editor(owner,record['host'],file_token,cancel=combined)
            with self.lock:
                if not self.current(key,record) or combined.is_set():raise RemoteError('cancelled')
                if result['editable']:
                    if sum(g['key']==key for g in self.grants.values())>=256:raise RemoteError('editor_grant_limit')
                    token=uuid.uuid4().hex
                    self.grants[token]=dict(key=key,file_token=file_token,revision=result['revision'],encoding=result['encoding'])
                    result['editor_token']=token
                return {**self.views.fields(record),'request_id':request_id,'item':result}
        finally:
            with self.changed:
                record['requests'].pop(request_id,None);self.views._history(record,request_id);self.active-=1;self.changed.notify_all()
            self.views.slots.release()

    def save(self,owner,scope,client,epoch,request_id,editor_token,revision,content,*,cancel=None):
        self.request_id(request_id);key=self.key(owner,scope,client,epoch)
        if not isinstance(editor_token,str) or not isinstance(revision,str) or re.fullmatch('[0-9a-f]{64}',revision) is None:
            raise RemoteError('invalid_request')
        try:text_bytes(content)
        except ValueError as error:raise RemoteError(str(error)) from None
        digest=hashlib.sha256(json.dumps([editor_token,revision,content],ensure_ascii=False,separators=(',',':')).encode('utf-8')).hexdigest()
        with self.lock:
            self.prune()
            ledger=self.ledgers.get(key)
            if ledger and request_id in ledger['writes']:
                row=ledger['writes'][request_id]
                if row['digest']!=digest:raise RemoteError('request_changed')
                return self.present(key,ledger,row)
            if self.closed:raise RemoteError('closed')
            record=self.views._get(owner,scope,client,epoch)
            grant=self.grants.get(editor_token)
            if not grant or grant['key']!=key or grant['file_token'] not in record['tokens']:
                raise RemoteError('editor_token_invalid')
            if revision!=grant['revision']:raise RemoteError('invalid_revision')
            try:text_bytes(content,grant['encoding'])
            except ValueError as error:raise RemoteError(str(error)) from None
            if request_id in record['history'] or request_id in record['requests']:raise RemoteError('request_retired')
            if ledger is None:
                ledger=dict(record=record,fields=self.views.fields(record),writes={});self.ledgers[key]=ledger
            if len(ledger['writes'])>=WRITE_LIMIT:raise RemoteError('editor_receipt_limit')
            if not self.views.slots.acquire(False):raise RemoteError('remote_busy')
            own=threading.Event();record['requests'][request_id]=own;self.active+=1
            row=dict(request_id=request_id,digest=digest,result=None);ledger['writes'][request_id]=row
        result=None
        try:
            combined=CombinedCancel(own,cancel)
            if combined.is_set():raise RemoteError('cancelled')
            result=self.hosts.editor(owner,record['host'],grant['file_token'],content=content,revision=revision,encoding=grant['encoding'],cancel=combined)
            with self.lock:
                current=self.current(key,record) and not combined.is_set()
                result['scope_current']=current and result.get('scope_current',False)
                if result['applied'] is True:
                    self.grants.pop(editor_token,None);record['tokens'].discard(grant['file_token'])
                    next_file=result.get('file_token')
                    if next_file and result['scope_current']:
                        next_editor=uuid.uuid4().hex
                        self.grants[next_editor]=dict(key=key,file_token=next_file,revision=result['revision'],encoding=result['encoding'])
                        record['tokens'].add(next_file);result['editor_token']=next_editor
                    elif next_file:
                        self.hosts.drop_token(owner,record['host'],next_file);result.pop('file_token',None)
                elif result['applied'] is None:
                    self.grants.pop(editor_token,None)
                row['result']=copy.deepcopy(result)
                return self.present(key,ledger,row)
        except RemoteError as error:
            with self.lock:
                row['result']=copy.deepcopy(result) if result is not None else dict(outcome='not_applied',applied=False,scope_current=self.current(key,record),reason=error.code)
                if result is not None:row['result']['scope_current']=False
                return self.present(key,ledger,row)
        except BaseException:
            with self.lock:
                row['result']=copy.deepcopy(result) if result is not None else dict(outcome='unknown',applied=None,scope_current=False,reason='local_outcome_unavailable')
                row['result']['scope_current']=False
            raise
        finally:
            with self.changed:
                record['requests'].pop(request_id,None);self.views._history(record,request_id);self.active-=1;self.changed.notify_all()
            self.views.slots.release()

    def read_saved(self,owner,scope,client,epoch,request_id,saved_request_id,*,cancel=None):
        self.request_id(request_id);self.request_id(saved_request_id);key=self.key(owner,scope,client,epoch)
        with self.lock:
            self.prune();ledger=self.ledgers.get(key)
            row=ledger['writes'].get(saved_request_id) if ledger else None
            result=row.get('result') if row else None
            if (not result or result.get('outcome')!='saved' or result.get('applied') is not True
                    or not result.get('scope_current') or not self.current(key,ledger['record'])
                    or result.get('file_token') not in ledger['record']['tokens']):
                raise RemoteError('editor_saved_read_unavailable')
            token=result['file_token']
        # The existing read revalidates the exact token and current disk identity;
        # a receipt supplies no path or authority for an unknown/replaced inode.
        return self.read(owner,scope,client,epoch,request_id,token,cancel=cancel)

    def outcome(self,owner,scope,client,epoch,request_id):
        self.request_id(request_id);key=self.key(owner,scope,client,epoch)
        with self.lock:
            self.prune();ledger=self.ledgers.get(key)
            if not ledger or request_id not in ledger['writes']:
                raise RemoteError('editor_outcome_unavailable')
            return self.present(key,ledger,ledger['writes'][request_id],outcome=True)

    def close(self):
        deadline=time.monotonic()+10
        with self.changed:
            self.closed=True
            while self.active:
                remaining=deadline-time.monotonic()
                if remaining<=0:raise RemoteError('local_exit_unconfirmed')
                self.changed.wait(remaining)
            self.grants.clear()
