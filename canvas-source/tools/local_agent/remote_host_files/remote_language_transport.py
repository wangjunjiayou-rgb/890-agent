"""Persistent framed RPC over the same pinned, owner-bound SSH connection."""
from contextlib import ExitStack
import importlib
import io
import os
from pathlib import Path, PurePosixPath
import shlex
import threading
import time
import zipfile

from ..artifact_access import workspace_root_grant, open_registered_file
from ..file_language import LspTransport
from ..language_status import LanguageStatus
from ..transport import StdioJsonRpcTransport, TransportError
from .remote_hosts import RemoteError, file_stamp
from .remote_language_protocol import request


BUNDLE_MODULES=('file_language','language_runtime','language_provider_catalog','language_providers','language_swift',
                'language_targets','language_status','language_documents','workspace','artifact_access','text_editor_capacity','transport')
BOOTSTRAP='''import os,signal,sys,tempfile
signal.signal(signal.SIGALRM,lambda *_:os._exit(124));signal.alarm(15)
size=int(sys.stdin.buffer.readline(16))
if not 0<size<=1000000:raise ValueError('bundle_size')
data=sys.stdin.buffer.read(size)
if len(data)!=size:raise ValueError('bundle_truncated')
with tempfile.TemporaryFile() as bundle:
 bundle.write(data);bundle.flush()
 sys.path.insert(0,'/proc/self/fd/'+str(bundle.fileno()))
 from tools.local_agent.remote_host_files.remote_language_worker import main
 signal.alarm(0)
 main()
'''


def language_bundle():
    output=io.BytesIO()
    with zipfile.ZipFile(output,'w',compression=zipfile.ZIP_DEFLATED) as archive:
        for name in ('tools/__init__.py','tools/local_agent/__init__.py','tools/local_agent/remote_host_files/__init__.py'):
            archive.writestr(name,'')
        modules=['tools.local_agent.'+name for name in BUNDLE_MODULES]
        for name in modules:
            module=importlib.import_module(name)
            archive.writestr(name.replace('.','/')+'.py',Path(module.__file__).read_bytes())
        for name in ('remote_file_helper','remote_language_worker','remote_language_protocol','remote_edit'):
            # POSIX-only helper imports (pwd) must not execute on the Windows owner.
            source=Path(__file__).with_name(name+'.py')
            if not source.is_file():
                import tools.local_agent.remote_host_files as package
                source=next(Path(directory)/(name+'.py') for directory in package.__path__ if (Path(directory)/(name+'.py')).is_file())
            archive.writestr('tools/local_agent/remote_host_files/'+name+'.py',source.read_bytes())
    data=output.getvalue()
    if len(data)>1000000:raise RemoteError('remote_resource_changed')
    return str(len(data)).encode()+b'\n'+data


class RemoteLanguageTransport(LspTransport):
    def __init__(self,runtime,owner,descriptor,view_cancel):
        self.runtime,self.owner,self.descriptor=runtime,owner,dict(descriptor)
        self.own_cancel,self.view_cancel=threading.Event(),view_cancel
        self.pins=ExitStack();self.dispose_lock=threading.Lock();self.disposed=False
        self.root=PurePosixPath('/');self.initialization={};self._wait_for_quiescence=False
        self._status_condition=threading.Condition();self._server_status=None;self._status_closed=False
        self.status=LanguageStatus();self.watcher=None
        self.wsl=None;self.wsl_ready=threading.Event();self.wsl_values=[]
        with runtime.lock:
            record=runtime._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
            if record.get('kind')=='wsl' and len(record['active'])+sum(getattr(pins,'wsl',None) is not None and pins.wsl.record is record for _,pins in runtime.retained)>=4:raise RemoteError('remote_busy')
            record['active'].add(self.own_cancel)
            self.record=record
        try:
            if record.get('kind')=='wsl':
                from .wsl_launch import WslLaunch,WslPins,environment as wsl_environment
                self.wsl=WslLaunch(record,BOOTSTRAP,framed=True);self.pins=WslPins(self.wsl)
                argv=self.wsl.argv;environment=wsl_environment()
            else:
                if [file_stamp(record[key]) for key in ('identity','known_hosts')]!=record['stamps']:
                    raise RemoteError('credential_reference_changed')
                for index,key in enumerate(('identity','known_hosts')):
                    self.pins.enter_context(workspace_root_grant(record[key],record['credential_roots'][index]))
                    self.pins.enter_context(open_registered_file(record[key],record['stamps'][index]))
                remote='/usr/bin/python3 -I -u -c '+shlex.quote(BOOTSTRAP)
                argv=[str(Path(os.environ['SYSTEMROOT'])/'System32/OpenSSH/ssh.exe'),'-F','NUL','-T',
                      '-o','BatchMode=yes','-o','IdentitiesOnly=yes','-o','IdentityAgent=none',
                      '-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+str(record['known_hosts']),
                      '-o','GlobalKnownHostsFile=NUL','-o','UpdateHostKeys=no','-o','HostKeyAlgorithms=ssh-ed25519',
                      '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','ForwardAgent=no',
                      '-o','ClearAllForwardings=yes','-o','ControlMaster=no','-o','ControlPath=none',
                      '-o','ConnectTimeout=4','-o','ConnectionAttempts=1','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2',
                      '-i',str(record['identity']),'-p',str(record['port']),'-l',record['username'],record['address'],remote]
                environment={k:v for k,v in os.environ.items() if k.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP','PROGRAMDATA'}}
            StdioJsonRpcTransport.__init__(self,argv,env=environment,stderr_limit=0)
            if self.wsl is not None:
                self.wsl.started=True;deadline=time.monotonic()+10
                while not self.wsl_ready.wait(.02):
                    self.verify()
                    if self.returncode is not None or time.monotonic()>=deadline:raise RemoteError('wsl_handshake_invalid')
                if not self.wsl_values:raise RemoteError('wsl_handshake_invalid')
                ack=self.wsl.accept(self.wsl_values[0]);self.verify()
                self._outbound.put((ack+language_bundle(),None))
            else:self._outbound.put((language_bundle(),None))
            self.watcher=threading.Thread(target=self._guard,daemon=True,name='remote-language-owner')
            self.watcher.start()
        except BaseException:
            if hasattr(self,'_process'):
                if self.wsl is not None and self._process is not None:self.wsl.started=True
                self.close()
            else:
                self._release()
            raise

    def _server_request(self,message):
        if message.get('method')=='$/wslReady' and self.wsl is not None:
            if self.wsl_ready.is_set():raise TransportError('Duplicate WSL startup handshake')
            if set(message)=={'jsonrpc','method','params'} and message['jsonrpc']=='2.0':self.wsl_values.append(message['params'])
            self.wsl_ready.set();return
        return super()._server_request(message)

    def _release(self):
        self.pins.close()
        with self.runtime.changed:
            self.record['active'].discard(self.own_cancel)
            self.runtime.changed.notify_all()

    def verify(self):
        if self.own_cancel.is_set() or self.view_cancel.is_set():raise RemoteError('cancelled')
        if self.wsl is not None:self.wsl.verify()
        with self.runtime.lock:
            descriptor=self.descriptor
            if self.runtime._record(self.owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True) is not self.record:
                raise RemoteError('connection_changed')

    def request(self,method,params=None,*,timeout=330,cancel=None):
        self.verify()
        value=request(self,method,params,timeout,cancel)
        self.verify()
        return value

    def _guard(self):
        heartbeat=time.monotonic()
        while not self.own_cancel.wait(.2):
            try:
                self.verify()
                if self.returncode is not None:break
                if time.monotonic()-heartbeat>=10:
                    self.notify('heartbeat',{});heartbeat=time.monotonic()
            except (RemoteError,TransportError):break
        try:self.close()
        except (OSError,TransportError,RemoteError):pass  # Retain pins/active ownership for explicit close retry.

    def close(self,*,graceful=False):
        with self.dispose_lock:
            if self.disposed:return
            self.own_cancel.set()
            try:
                if self.wsl is not None and self.wsl.ready is None and self.wsl_values:
                    try:self.wsl.accept(self.wsl_values[0])  # Ownership only; closing never acknowledges startup.
                    except RemoteError:pass
                # EOF gives the remote owner a chance to close all provider groups.
                StdioJsonRpcTransport.close(self,graceful=True)
                self._release();self.disposed=True
            except BaseException:
                if self.wsl is not None:
                    with self.runtime.lock:self.runtime.retained_transports.add(self)
                raise
            if self.wsl is not None:
                with self.runtime.lock:self.runtime.retained_transports.discard(self)
