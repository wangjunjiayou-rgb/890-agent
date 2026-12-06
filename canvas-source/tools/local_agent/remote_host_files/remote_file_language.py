"""Language sessions bound to an existing authenticated remote file view."""
import asyncio
import json
import posixpath
import re
import threading
import time
import uuid

from ..transport import TransportError
from .remote_file_views import CombinedCancel
from .remote_hosts import RemoteError
from .remote_language_transport import RemoteLanguageTransport


class RemoteFileLanguage:
    def __init__(self, views, *, transport_factory=RemoteLanguageTransport):
        self.views, self.transport_factory = views, transport_factory
        self.lock = threading.RLock()
        self.entries, self.documents = {}, {}
        self.closed = False
        views.language = self

    def _view(self, owner, scope, client, epoch):
        with self.views.lock:
            if self.closed:
                raise RemoteError('closed')
            return self.views._get(owner, scope, client, epoch)

    def _entry(self, owner, scope, client, epoch):
        with self.lock:
            record = self._view(owner, scope, client, epoch)
            entry = self.entries.get(scope)
            if entry and entry['record'] is record and not entry['cancel'].is_set() and entry['rpc'].returncode is None:
                entry['rpc'].verify()
                return entry
            if entry:
                self._close_entry(entry)
            descriptor = record['host']
            hosts = self.views.hosts
            runtime = hosts._ensure(owner, descriptor['host_id'], descriptor['config_revision']) if hasattr(hosts, '_ensure') else hosts
            own = threading.Event()
            marker = 'language-' + uuid.uuid4().hex
            with self.views.lock:
                if self._view(owner, scope, client, epoch) is not record:
                    raise RemoteError('scope_changed')
                record['requests'][marker] = own
            rpc = None
            try:
                rpc = self.transport_factory(runtime, owner, descriptor, own)
                roots = [dict(value) for value in record['roots'].values()]
                ready = rpc.request('initialize', {'roots': roots, 'nonce': scope}, timeout=10, cancel=own)
                if not isinstance(ready, dict) or ready.get('protocol') != 1:
                    raise RemoteError('remote_protocol_invalid')
                if self._view(owner, scope, client, epoch) is not record or own.is_set():
                    raise RemoteError('cancelled')
                entry = dict(record=record, rpc=rpc, cancel=own, marker=marker, remote=ready)
                self.entries[scope] = entry
                return entry
            except BaseException:
                own.set()
                if rpc is not None:
                    rpc.close()
                with self.views.lock:
                    record['requests'].pop(marker, None)
                raise

    def _close_entry(self, entry):
        entry['cancel'].set()
        entry['rpc'].close()
        with self.views.lock:
            entry['record']['requests'].pop(entry['marker'], None)

    def _selection(self, owner, entry, values):
        if set(values) == {'target'}:
            token = values['target']
            if not isinstance(token, str) or not 32 <= len(token) <= 80:
                raise RemoteError('invalid_target')
            return {'target': token}
        if set(values) != {'file_token'} or not isinstance(values['file_token'], str):
            raise RemoteError('invalid_source')
        token = values['file_token']
        with self.views.lock:
            if token not in entry['record']['tokens']:
                raise RemoteError('file_token_invalid')
        rpc = entry['rpc']
        with rpc.runtime.lock:
            descriptor = rpc.descriptor
            record = rpc.runtime._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            value = record['tokens'].get(token)
            if value is None or value['epoch'] != descriptor['connection_epoch']:
                raise RemoteError('file_token_invalid')
            if 'language_root_id' in value:
                return {'exact_target':{'root_id':value['language_root_id'],'path':value['path'],'identity':list(value['identity']),
                                        'parent_root':value['language_roots'][0],'authorities':value['language_authorities']}}
            return {'path': value['path'], 'identity': list(value['identity'])}

    def _editor_target(self, owner, scope, client, epoch, entry, source, value, cancel):
        proof = self._call(owner, scope, client, epoch, entry, 'grant', {'source':source}, cancel)
        record, rpc = entry['record'], entry['rpc']
        root = record['roots'].get(proof.get('root_id'))
        def identity(item):return isinstance(item,list) and len(item)==2 and all(type(n) is int and n>=0 for n in item)
        authorities=proof.get('authorities');parent=proof.get('parent_root')
        if (root is None or not isinstance(proof.get('path'),str) or not proof['path'].startswith('/') or not identity(proof.get('identity'))
                or not isinstance(parent,dict) or parent.get('path')!=posixpath.dirname(proof['path']) or not identity(parent.get('identity'))
                or not isinstance(authorities,list) or not 1<=len(authorities)<=9
                or any(not isinstance(row,dict) or set(row)!={'path','identity'} or not isinstance(row['path'],str) or not row['path'].startswith('/') or not identity(row['identity']) for row in authorities)
                or {'path':root['path'],'identity':root['identity']} not in authorities):
            raise RemoteError('remote_protocol_invalid')
        token=uuid.uuid4().hex;result=None;delivered=False
        editor=getattr(self.views,'editor',None)
        if editor is None:raise RemoteError('editor_unavailable')
        try:
            with self.views.lock:
                if self._view(owner,scope,client,epoch) is not record or cancel.is_set():raise RemoteError('cancelled')
                with rpc.runtime.lock:
                    runtime_record=rpc.runtime._record(owner,rpc.descriptor['host_id'],rpc.descriptor['config_revision'],rpc.descriptor['connection_epoch'],True)
                    runtime_record['tokens'][token]={'path':proof['path'],'identity':proof['identity'],'epoch':rpc.descriptor['connection_epoch'],
                        'language_roots':[parent],'language_root_id':proof['root_id'],'language_authorities':authorities}
                record['tokens'].add(token)
            result=editor.read(owner,scope,client,epoch,'language-editor-'+uuid.uuid4().hex,token,cancel=cancel)['item']
            if self._view(owner,scope,client,epoch) is not record or cancel.is_set():raise RemoteError('cancelled')
            delivered=True
            return {**value,**result,'path':proof['path'],'root':root['path'],'root_id':proof['root_id'],'roots_revision':scope,
                    'readOnly':not result['editable'],'readOnlyReason':None if result['editable'] else 'permission'}
        finally:
            if not delivered:
                with self.views.lock:
                    record['tokens'].discard(token)
                    if result and result.get('editor_token'):editor.grants.pop(result['editor_token'],None)
                rpc.runtime.drop_token(owner,rpc.descriptor,token)

    def _call(self, owner, scope, client, epoch, entry, method, values, cancel=None):
        if self._view(owner, scope, client, epoch) is not entry['record']:
            raise RemoteError('scope_changed')
        try:
            result = entry['rpc'].request(method, values, cancel=CombinedCancel(entry['cancel'], cancel))
        except TransportError:
            raise RemoteError('cancelled' if cancel and cancel.is_set() or entry['cancel'].is_set() else 'remote_language_failed') from None
        if self._view(owner, scope, client, epoch) is not entry['record'] or cancel and cancel.is_set():
            if method == 'document' and isinstance(result, dict) and result.get('lease'):
                self._release_remote(entry, result['lease'])
            raise RemoteError('cancelled')
        if not isinstance(result, dict):
            raise RemoteError('remote_protocol_invalid')
        return result

    def operate(self, owner, scope, client, epoch, request_id, method, values, *, cancel=None):
        if method not in ('capabilities', 'hover', 'locations', 'read', 'document', 'document-update'):
            raise RemoteError('invalid_operation')
        if not isinstance(request_id, str) or re.fullmatch('[A-Za-z0-9_-]{16,100}', request_id) is None:
            raise RemoteError('invalid_request')
        selector = {key: values[key] for key in ('file_token', 'target') if key in values}
        extra = set() if method in ('capabilities', 'read') else {'contents'}
        if method in ('hover', 'locations'): extra.add('position')
        if method == 'locations': extra.add('kind')
        if method == 'document-update': extra.add('lease')
        if set(values) != set(selector) | extra or len(selector) != 1:
            raise RemoteError('invalid_request')
        with self.views.lock:
            record = self._view(owner, scope, client, epoch)
            if request_id in record['history'] or request_id in record['requests']:
                raise RemoteError('request_retired')
            owns_slot = method != 'read'
            if owns_slot and not self.views.slots.acquire(False):
                raise RemoteError('remote_busy')
            own = threading.Event()
            record['requests'][request_id] = own
        try:
            combined = CombinedCancel(own, cancel)
            if combined.is_set(): raise RemoteError('cancelled')
            entry = self._entry(owner, scope, client, epoch)
            source = self._selection(owner, entry, selector)
            if method == 'document-update':
                with self.lock:
                    document = self.documents.get(values['lease'])
                if not document or document['entry'] is not entry or document['selector'] != selector:
                    raise RemoteError('invalid_document')
            result = self._call(owner, scope, client, epoch, entry, method,
                                {'source': source, **{key: values[key] for key in extra}}, combined)
            if method == 'read':
                result = self._editor_target(owner,scope,client,epoch,entry,source,result,combined)
            if method == 'document' and result.get('lease'):
                with self.lock:
                    self.documents[result['lease']] = dict(entry=entry, selector=selector)
            return {**self.views.fields(record), 'request_id': request_id, 'item': result}
        finally:
            with self.views.lock:
                record['requests'].pop(request_id, None)
                self.views._history(record, request_id)
            if owns_slot:self.views.slots.release()

    def _release_remote(self, entry, lease):
        with self.lock:
            self.documents.pop(lease, None)
        if entry['cancel'].is_set() or entry['rpc'].returncode is not None:
            return
        try:
            entry['rpc'].request('document-close', {'lease': lease}, timeout=5)
        except (RemoteError, TransportError):
            # A worker that cannot release an editor cannot continue owning it.
            self._close_entry(entry)

    async def stream(self, prepared, disconnected=None):
        import anyio
        owner, scope, client, epoch, request_id, values = prepared
        cancelled = threading.Event()
        task = None
        result, entry = None, None
        def release_late(done):
            if done.cancelled() or done.exception() is not None: return
            item = done.result()['item']
            with self.lock: document = self.documents.get(item.get('lease'))
            if document:
                asyncio.get_running_loop().run_in_executor(None, self._release_remote, document['entry'], item['lease'])
        try:
            connection = await asyncio.to_thread(self._entry,owner,scope,client,epoch)
            selector = {key:values[key] for key in ('file_token','target') if key in values}
            source = self._selection(owner,connection,selector)
            description = await asyncio.to_thread(self._call,owner,scope,client,epoch,connection,'describe',{'source':source},cancelled)
            fields = {**self.views.fields(connection['record']),'request_id':request_id}
            def event(kind,item):return 'event: '+kind+'\ndata: '+json.dumps({**fields,'item':item})+'\n\n'
            task = asyncio.create_task(asyncio.to_thread(self.operate, owner, scope, client, epoch,
                                       request_id, 'document', values, cancel=cancelled))
            yield event('status',{**description,'lease':None,'status':{'state':'starting','progress':[],'issue':None}})
            result = await asyncio.shield(task)
            item = result['item']
            with self.lock: document = self.documents.get(item.get('lease'))
            entry = document['entry'] if document else None
            yield event('ready',item)
            if entry is None: return
            previous, heartbeat = item['status'], time.monotonic()
            while not cancelled.is_set():
                if disconnected and await disconnected(): return
                value = await asyncio.to_thread(self._call, owner, scope, client, epoch, entry,
                                               'document-status', {'lease': item['lease']}, cancelled)
                if value['status'] != previous:
                    previous = value['status']
                    yield event('status',value)
                elif time.monotonic() - heartbeat > 15:
                    yield ': keepalive\n\n'; heartbeat = time.monotonic()
                await asyncio.sleep(1)
        except asyncio.CancelledError:
            raise
        except Exception:
            with self.views.lock:record=self.views.records.get(scope)
            if record and record['owner']==owner:
                yield 'event: error\ndata: '+json.dumps({**self.views.fields(record),'request_id':request_id,
                    'item':{'message':'远程语言服务连接已中断；重新打开文件可重试。'}})+'\n\n'
        finally:
            cancelled.set()
            if entry is not None:
                with anyio.CancelScope(shield=True):
                    await asyncio.to_thread(self._release_remote, entry, result['item']['lease'])
            elif task is not None:
                task.add_done_callback(release_late)

    def close(self):
        with self.lock:
            self.closed = True
            entries = list(self.entries.values())
        failures = []
        for entry in entries:
            try: self._close_entry(entry)
            except Exception as error: failures.append(error)
        if failures: raise RemoteError('local_exit_unconfirmed')
        with self.lock:
            self.entries.clear(); self.documents.clear()
