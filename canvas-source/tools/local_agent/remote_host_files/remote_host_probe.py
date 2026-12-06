"""Observe an untrusted public host key. Only a later explicit save trusts it."""
import os
from pathlib import Path
import re
import subprocess
import threading
import tempfile
import time
import uuid

from ..managed_worktree_fetch import _Lease,_resume,FetchExitUnknown
from ..transport import _WindowsJob
from .remote_hosts import RemoteError,address_text
from .remote_host_store import public_key


class HostKeyProbes:
    def __init__(self):
        self.lock=threading.RLock();self.changed=threading.Condition(self.lock)
        self.records={};self.retained=[];self.closed=False;self.active=0

    def _key(self,owner,request_id):
        if not isinstance(request_id,str) or not re.fullmatch('[A-Za-z0-9_-]{16,100}',request_id):raise RemoteError('invalid_request')
        return owner,request_id

    def probe(self,owner,address,port,request_id,*,cancel=None):
        address=address_text(address)
        if type(port) is not int or not 1<=port<=65535:raise RemoteError('invalid_configuration')
        key=self._key(owner,request_id)
        with self.lock:
            if self.closed:raise RemoteError('closed')
            self.records={k:v for k,v in self.records.items() if v['active'] or v['expires']>time.monotonic()}
            if key in self.records:raise RemoteError('request_retired')
            if self.active>=4 or sum(k[0]==owner for k in self.records)>=32:raise RemoteError('remote_busy')
            entry=dict(cancel=threading.Event(),active=True,expires=time.monotonic()+300,address=address,port=port,challenge_id=uuid.uuid4().hex)
            self.records[key]=entry;self.active+=1
        deadline=time.monotonic()+8;lease=_Lease();cache=tempfile.TemporaryDirectory(prefix='890-host-key-observation-')
        try:
            if entry['cancel'].is_set() or (cancel and cancel.is_set()):raise RemoteError('cancelled')
            executable=Path(os.environ['SYSTEMROOT'])/'System32/OpenSSH/ssh.exe'
            known=Path(cache.name)/'untrusted'
            env={k:v for k,v in os.environ.items() if k.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP','PROGRAMDATA'}}
            lease.job=_WindowsJob()
            # Windows 9.5 keyscan cannot negotiate some supported KEX methods.
            # This isolated cache observes a public key, never grants trust to a
            # registered connection. No credential, agent or command is offered.
            argv=[str(executable),'-F','NUL','-T','-N','-o','BatchMode=yes',
                  '-o','StrictHostKeyChecking=accept-new','-o','UserKnownHostsFile='+str(known),
                  '-o','GlobalKnownHostsFile=NUL','-o','HashKnownHosts=no','-o','UpdateHostKeys=no',
                  '-o','HostKeyAlgorithms=ssh-ed25519','-o','IdentityAgent=none','-o','IdentityFile=none',
                  '-o','IdentitiesOnly=yes','-o','PubkeyAuthentication=no','-o','PasswordAuthentication=no',
                  '-o','KbdInteractiveAuthentication=no','-o','HostbasedAuthentication=no',
                  '-o','GSSAPIAuthentication=no','-o','PreferredAuthentications=none',
                  '-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-o','ControlMaster=no',
                  '-o','ControlPath=none','-o','ConnectTimeout=4','-o','ConnectionAttempts=1',
                  '-o','LogLevel=ERROR','-p',str(port),'-l','890-host-key-probe',address]
            process=lease.process=subprocess.Popen(argv,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,shell=False,creationflags=subprocess.CREATE_NO_WINDOW|0x00000004)
            lease.job.assign(process.pid)
            if entry['cancel'].is_set() or (cancel and cancel.is_set()):raise RemoteError('cancelled')
            _resume(process)
            while True:
                if entry['cancel'].is_set() or (cancel and cancel.is_set()):raise RemoteError('cancelled')
                if time.monotonic()>=deadline-1:raise RemoteError('remote_timeout')
                if known.exists() and known.stat().st_size:break
                if process.poll() is not None:break
                entry['cancel'].wait(.02)
            if not known.exists():raise RemoteError('host_key_unavailable')
            with known.open('rb') as source:stdout=source.read(8193)
            if len(stdout)>8192:raise RemoteError('host_key_unavailable')
            keys=set()
            for line in stdout.decode('ascii').splitlines():
                parts=line.split()
                if len(parts)==3:keys.add(public_key(' '.join(parts[1:]))[0])
            if len(keys)!=1:raise RemoteError('host_key_ambiguous')
            key_text,fingerprint=public_key(keys.pop())
            with self.lock:
                if self.closed or entry['cancel'].is_set() or (cancel and cancel.is_set()):raise RemoteError('cancelled')
                entry.update(known_key=key_text,fingerprint=fingerprint)
                return dict(challenge_id=entry['challenge_id'],address=address,port=port,fingerprint=fingerprint,algorithm='ssh-ed25519',expires_at=int((time.time()+300)*1000))
        except (OSError,UnicodeError):raise RemoteError('host_key_unavailable') from None
        finally:
            try:lease.close(deadline=deadline)
            except FetchExitUnknown:
                with self.lock:self.retained.append(lease)
                raise RemoteError('local_exit_unconfirmed') from None
            finally:
                try:cache.cleanup()
                finally:
                    with self.changed:entry['active']=False;self.active-=1;self.changed.notify_all()

    def accept(self,owner,challenge_id,address,port,fingerprint):
        if not isinstance(challenge_id,str) or not re.fullmatch('[0-9a-f]{32}',challenge_id):raise RemoteError('host_key_confirmation_required')
        with self.lock:
            matches=[v for k,v in self.records.items() if k[0]==owner and v['challenge_id']==challenge_id]
            if len(matches)!=1:raise RemoteError('host_key_confirmation_required')
            value=matches[0]
            if value['active'] or value['expires']<=time.monotonic() or value['cancel'].is_set() or value.get('fingerprint')!=fingerprint or value['address']!=address or value['port']!=port:raise RemoteError('host_key_confirmation_required')
            return value['known_key']

    def consume(self,owner,challenge_id):
        with self.lock:
            for key,value in list(self.records.items()):
                if key[0]==owner and value['challenge_id']==challenge_id:self.records.pop(key)

    def cancel(self,owner,request_id):
        key=self._key(owner,request_id)
        with self.lock:
            value=self.records.get(key)
            if value:value['cancel'].set()
            else:
                if sum(k[0]==owner for k in self.records)>=32:raise RemoteError('remote_busy')
                event=threading.Event();event.set()
                self.records[key]=dict(cancel=event,active=False,expires=time.monotonic()+300,challenge_id=None)
            return {'cancelled':True}

    def close(self):
        deadline=time.monotonic()+3
        with self.changed:
            self.closed=True
            for value in self.records.values():value['cancel'].set()
            while self.active:
                remaining=deadline-time.monotonic()
                if remaining<=0:raise RemoteError('local_exit_unconfirmed')
                self.changed.wait(remaining)
            retained,self.retained=self.retained,[]
        for lease in retained:
            try:lease.close(deadline=deadline)
            except FetchExitUnknown:self.retained.append(lease)
        if self.retained:raise RemoteError('local_exit_unconfirmed')
