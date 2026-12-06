"""Persistent owner records, lazily bound to independent live SSH instances."""
import os
from pathlib import Path
import threading
import uuid

from ..mcp_store import _plain_path
from .remote_hosts import RemoteError,RemoteHosts,address_text
from .remote_host_store import RemoteHostStore,identity_reference,validated,public_key
from .remote_host_probe import HostKeyProbes
from .wsl_host_discovery import WslDistributions


class RemoteHostRegistry:
    def __init__(self,state_directory,*,storage_root=None):
        self.state_directory=state_directory;self.storage_root=storage_root
        self.lock=threading.RLock();self.owners={};self.closed=False
        self.probes=HostKeyProbes()
        self.wsl=WslDistributions()

    def _state(self,owner):
        with self.lock:
            if self.closed:raise RemoteError('closed')
            state=self.owners.get(owner)
            if state is None:
                store=RemoteHostStore(self.state_directory,owner,storage_root=self.storage_root)
                store.read()
                state=(store,RemoteHosts(store.directory),threading.RLock())
                self.owners[owner]=state
            return state

    def _public(self,entry,runtime,observed=None):
        if entry.get('kind')=='wsl':
            try:reason=None if self._wsl_current(entry,runtime,observed) else 'wsl_registration_changed'
            except RemoteError as error:reason=error.code
            value={**{key:entry[key] for key in ('kind','host_id','config_revision','name','username','allowed_roots')},'distribution':entry['registration']['name'],
                   'status':'unavailable' if reason else 'disconnected','available':False,'reason':reason,'connection_epoch':None}
            if reason is None:
                with runtime.lock:
                    running=runtime.hosts.get(entry['host_id'])
                    if running and running['config_revision']==entry['config_revision']:
                        value.update(status=running['status'],connection_epoch=running['connection_epoch'],available=running['status']=='connected')
            return value
        value={key:entry[key] for key in ('host_id','config_revision','name','address','port','username','allowed_roots','fingerprint')}
        value.update(identity_label=Path(entry['identity_file']).name,status='disconnected',connection_epoch=None)
        with runtime.lock:
            running=runtime.hosts.get(entry['host_id'])
            if running and running['config_revision']==entry['config_revision']:
                value.update(status=running['status'],connection_epoch=running['connection_epoch'])
        return value

    def list(self,owner):
        store,runtime,lock=self._state(owner)
        with lock:
            revision,entries=store.read()
            observed=None
            if any(entry.get('kind')=='wsl' for entry in entries):
                try:observed=self.wsl.snapshot()
                except RemoteError as error:observed=error
            return dict(revision=revision,hosts=[self._public(e,runtime,observed) for e in entries])

    def _entry(self,entries,host_id,revision):
        entry=next((e for e in entries if e['host_id']==host_id),None)
        if not entry:raise RemoteError('host_not_found')
        if entry['config_revision']!=revision:raise RemoteError('configuration_changed')
        return entry

    def _wsl_current(self,entry,runtime,observed=None):
        failure=None
        try:
            if isinstance(observed,RemoteError):raise observed
            current=self.wsl.current(entry['registration'],observed)
        except RemoteError as error:current=False;failure=error
        if not current:
            with runtime.lock:running=runtime.hosts.get(entry['host_id'])
            if running:runtime.unregister(running['owner'],entry['host_id'],running['config_revision'])
        if failure:raise failure
        return current

    def discover_wsl(self,owner,*,cancel=None):
        self._state(owner)
        return self.wsl.discover(owner,cancel=cancel)

    def save_wsl(self,owner,value,host_id=None):
        fields={'revision','name','discovery_id','username','allowed_roots'}|({'config_revision'} if host_id else set())
        if type(value) is not dict or set(value)!=fields:raise RemoteError('invalid_request')
        store,runtime,lock=self._state(owner)
        with lock:
            revision,entries=store.read()
            if value['revision']!=revision:raise RemoteError('configuration_changed')
            previous=self._entry(entries,host_id,value['config_revision']) if host_id else None
            if previous and previous.get('kind')!='wsl':raise RemoteError('configuration_changed')
            registration=self.wsl.accept(owner,value['discovery_id'])
            if any(entry.get('kind')=='wsl' and entry['registration']['id']==registration['id'] and entry['host_id']!=host_id for entry in entries):raise RemoteError('host_already_registered')
            entry=dict(kind='wsl',host_id=host_id or uuid.uuid4().hex,config_revision=uuid.uuid4().hex,name=value['name'],username=value['username'],allowed_roots=value['allowed_roots'],registration=registration)
            validated([entry])
            if previous:
                with runtime.lock:running=runtime.hosts.get(host_id)
                if running:runtime.unregister(owner,host_id,running['config_revision'])
            if not self.wsl.current(registration):raise RemoteError('wsl_registration_changed')
            updated,_=store.edit(revision,lambda current:[row for row in current if row['host_id']!=entry['host_id']]+[entry])
            self.wsl.consume(owner,value['discovery_id'])
            return dict(revision=updated,host=self._public(entry,runtime))

    def save(self,owner,value,host_id=None):
        fields={'revision','name','address','port','username','identity_file','allowed_roots','challenge_id','accepted_fingerprint'}|({'config_revision'} if host_id else set())
        if type(value) is not dict or set(value)!=fields:raise RemoteError('invalid_request')
        store,runtime,lock=self._state(owner)
        with lock:
            revision,entries=store.read()
            if value['revision']!=revision:raise RemoteError('configuration_changed')
            previous=self._entry(entries,host_id,value['config_revision']) if host_id else None
            if previous and previous.get('kind')=='wsl':raise RemoteError('configuration_changed')
            address=address_text(value['address']);port=value['port']
            if type(port) is not int or not 1<=port<=65535:raise RemoteError('invalid_configuration')
            unchanged=previous and (address,port)==(previous['address'],previous['port'])
            challenge=value['challenge_id']
            if unchanged and challenge is None and value['accepted_fingerprint'] is None:
                known_key=previous['known_key']
            else:known_key=self.probes.accept(owner,challenge,address,port,value['accepted_fingerprint'])
            key,fingerprint=public_key(known_key)
            identity_file=value['identity_file'] if value['identity_file'] is not None else (previous or {}).get('identity_file')
            with identity_reference(identity_file) as (path,_):
                entry=dict(host_id=host_id or uuid.uuid4().hex,config_revision=uuid.uuid4().hex,
                           name=value['name'],address=address,port=port,username=value['username'],identity_file=str(path),
                           allowed_roots=value['allowed_roots'],known_key=key,fingerprint=fingerprint)
                validated([entry])
                if previous:
                    with runtime.lock:running=runtime.hosts.get(host_id)
                    if running:runtime.unregister(owner,host_id,running['config_revision'])
                def replace(current):
                    if previous:self._entry(current,host_id,previous['config_revision'])
                    return [e for e in current if e['host_id']!=entry['host_id']]+[entry]
                updated,records=store.edit(revision,replace)
            if challenge:self.probes.consume(owner,challenge)
            return dict(revision=updated,host=self._public(entry,runtime))

    def delete(self,owner,host_id,revision,config_revision):
        store,runtime,lock=self._state(owner)
        with lock:
            current,entries=store.read()
            if current!=revision:raise RemoteError('configuration_changed')
            self._entry(entries,host_id,config_revision)
            with runtime.lock:running=runtime.hosts.get(host_id)
            if running:runtime.unregister(owner,host_id,running['config_revision'])
            updated,_=store.edit(revision,lambda values:[e for e in values if e['host_id']!=host_id])
            return dict(deleted=True,revision=updated)

    def _ensure(self,owner,host_id,revision):
        store,runtime,lock=self._state(owner)
        with lock:
            _,entries=store.read();entry=self._entry(entries,host_id,revision)
            if entry.get('kind')=='wsl':
                if not self._wsl_current(entry,runtime):raise RemoteError('wsl_registration_changed')
                with runtime.lock:running=runtime.hosts.get(host_id)
                if running and running['config_revision']==revision:return runtime
                if running:runtime.unregister(owner,host_id,running['config_revision'])
                runtime.register_wsl(owner,registration=entry['registration'],username=entry['username'],roots=entry['allowed_roots'],descriptor={'host_id':host_id,'config_revision':revision})
                return runtime
            with runtime.lock:running=runtime.hosts.get(host_id)
            if running and running['config_revision']==revision:return runtime
            if running:runtime.unregister(owner,host_id,running['config_revision'])
            directory=_plain_path(store.directory/'known-hosts');directory.mkdir(exist_ok=True)
            pin=_plain_path(directory/(host_id+'-'+revision+'.txt'))
            host=entry['address'] if entry['port']==22 else '['+entry['address']+']:'+str(entry['port'])
            contents=(host+' '+entry['known_key']+'\n').encode('ascii')
            if pin.exists():
                if pin.read_bytes()!=contents:raise RemoteError('host_key_reference_changed')
            else:
                with pin.open('xb') as stream:stream.write(contents);stream.flush();os.fsync(stream.fileno())
            with identity_reference(entry['identity_file']) as (path,grant):
                runtime.register(owner,address=entry['address'],port=entry['port'],username=entry['username'],identity_file=path,
                                 known_hosts_file=pin,fingerprint=entry['fingerprint'],roots=entry['allowed_roots'],credential_root=grant,
                                 descriptor={'host_id':host_id,'config_revision':revision})
            return runtime

    def connect(self,owner,host_id,revision,*,cancel=None):
        runtime=self._ensure(owner,host_id,revision)
        result=runtime.connect(owner,host_id,revision,cancel=cancel)
        try:self._ensure(owner,host_id,revision)
        except BaseException:
            runtime.discard_connection(owner,result);raise
        return result

    def disconnect(self,owner,host_id,revision):
        return self._ensure(owner,host_id,revision).disconnect(owner,host_id,revision)

    def status(self,owner,host_id,revision):
        return self._ensure(owner,host_id,revision).status(owner,host_id,revision)

    def snapshot(self,owner,descriptor):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).snapshot(owner,descriptor)

    def metadata(self,owner,descriptor,path,*,cancel=None):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).metadata(owner,descriptor,path,cancel=cancel)

    def read(self,owner,descriptor,token,*,cancel=None):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).read(owner,descriptor,token,cancel=cancel)

    def editor(self,owner,descriptor,token,**options):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).editor(owner,descriptor,token,**options)

    def markdown(self,owner,descriptor,action,values,*,cancel=None):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).markdown(owner,descriptor,action,values,cancel=cancel)

    def listing(self,owner,descriptor,action,roots,values,*,cancel=None):
        return self._ensure(owner,descriptor['host_id'],descriptor['config_revision']).listing(owner,descriptor,action,roots,values,cancel=cancel)

    def drop_token(self,owner,descriptor,token):
        with self.lock:state=self.owners.get(owner)
        if state:state[1].drop_token(owner,descriptor,token)

    def discard_connection(self,owner,descriptor):
        with self.lock:state=self.owners.get(owner)
        if state:state[1].discard_connection(owner,descriptor)

    def close(self):
        editor=getattr(self,'_file_editor',None)
        if editor is not None:editor.close()
        with self.lock:self.closed=True;states=list(self.owners.values())
        failures=[]
        for function in [self.probes.close,self.wsl.close,*[state[1].close for state in states]]:
            try:function()
            except Exception as error:failures.append(error)
        if failures:raise RemoteError('local_exit_unconfirmed')
