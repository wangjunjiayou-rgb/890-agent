"""Fixed WSL launch and guest process ownership; no shell or UNC transport."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import uuid

from ..artifact_access import workspace_root_grant
from ..managed_worktree_fetch import _Lease, _resume, FetchExitUnknown
from ..transport import _WindowsJob
from .wsl_host_discovery import registry_snapshot, validated_registration


# The supervisor becomes subreaper before creating the worker. Provider process
# groups are still closed by LanguageWorker; orphaned children are additionally
# reaped here before the supervisor can report a successful exit.
SUPERVISOR = r'''
import ctypes,json,os,pwd,signal,sys,time
def identity(pid):
 return open('/proc/'+str(pid)+'/stat').read().rsplit(')',1)[1].split()[19]
def signal_child(pid,signum):
 path='/proc/'+str(pid)+'/stat'
 before=open(path).read().rsplit(')',1)[1].split()
 if int(before[1])!=os.getpid():return
 handle=os.pidfd_open(pid)
 try:
  after=open(path).read().rsplit(')',1)[1].split()
  if int(after[1])==os.getpid() and after[19]==before[19]:signal.pidfd_send_signal(handle,signum)
 finally:os.close(handle)
signal.signal(signal.SIGALRM,lambda *_:os._exit(124));signal.alarm(12)
uid=os.getuid()
if pwd.getpwuid(uid).pw_name!=config['username'] or (config['uid'] is not None and uid!=config['uid']):raise ValueError('wsl_user_changed')
if ctypes.CDLL(None,use_errno=True).prctl(36,1,0,0,0)!=0:raise RuntimeError('subreaper_unavailable')
boot=open('/proc/sys/kernel/random/boot_id').read().strip()
root=os.stat('/')
ready=dict(nonce=config['nonce'],uid=uid,username=config['username'],pid=os.getpid(),start_time=identity(os.getpid()),boot_id=boot,root=[root.st_dev,root.st_ino])
if config['framed']:
 data=json.dumps(dict(jsonrpc='2.0',method='$/wslReady',params=ready)).encode()
 sys.stdout.buffer.write(('Content-Length: '+str(len(data))+'\r\n\r\n').encode()+data)
else:sys.stdout.buffer.write(json.dumps(dict(event='wsl-ready',**ready)).encode()+b'\n')
sys.stdout.buffer.flush()
if sys.stdin.buffer.readline(80)!=('890-wsl-ack '+config['nonce']+'\n').encode():raise ValueError('wsl_ack_invalid')
signal.alarm(0)
child=os.fork()
if child==0:
 signal.signal(signal.SIGTERM,signal.SIG_DFL)
 exec(compile(worker,'<890-wsl-worker>','exec'),{'__name__':'__main__'})
 os._exit(0)
for fd in (0,1,2):os.close(fd)
stopping=[None]
def stop(*_):
 if stopping[0] is None:stopping[0]=time.monotonic()
for sig in (signal.SIGTERM,signal.SIGHUP,signal.SIGINT):signal.signal(sig,stop)
result=0
while True:
 try:
  pid,status=os.waitpid(-1,os.WNOHANG)
 except ChildProcessError:break
 if pid:
  if pid==child:
   result=os.waitstatus_to_exitcode(status)
   stop()
  continue
 if stopping[0] is not None:
  children=open('/proc/self/task/'+str(os.getpid())+'/children').read().split()
  for value in children:
   try:
    signal_child(int(value),signal.SIGKILL if time.monotonic()-stopping[0]>3 else signal.SIGTERM)
   except (ProcessLookupError,FileNotFoundError):pass
 time.sleep(.02)
os._exit(result if 0<=result<=255 else 1)
'''


CHECK_EXIT = r'''
import json,os,pwd,signal,sys,time
signal.signal(signal.SIGALRM,lambda *_:os._exit(124));signal.alarm(4)
expected=json.loads(sys.stdin.buffer.readline(2048))
if os.getuid()!=expected['uid'] or pwd.getpwuid(os.getuid()).pw_name!=expected['username']:raise ValueError('user_changed')
if open('/proc/sys/kernel/random/boot_id').read().strip()!=expected['boot_id']:
 print('{"exited":true}');raise SystemExit
pid=expected['pid']
def current():
 try:
  path='/proc/'+str(pid)
  values=open(path+'/stat').read().rsplit(')',1)[1].split()
  return os.stat(path).st_uid==expected['uid'] and values[19]==expected['start_time']
 except FileNotFoundError:return False
if current():
 handle=os.pidfd_open(pid)
 try:
  if current():signal.pidfd_send_signal(handle,signal.SIGTERM)
  end=time.monotonic()+3.5
  while current() and time.monotonic()<end:time.sleep(.02)
 finally:os.close(handle)
print(json.dumps(dict(exited=not current())))
'''


def registration_current(registration):
    """Registry and pinned local directory only; never start a distro to poll."""
    rows=registry_snapshot([{'name':registration['name'],'version':2,'state':'Unknown','default':False}])
    return len(rows)==1 and rows[0]['registration']==registration


def environment():
    return {k:v for k,v in os.environ.items() if k.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP','PROGRAMDATA','LOCALAPPDATA','USERPROFILE'}}


def command(registration,username,script):
    return [str(Path(os.environ['SYSTEMROOT'])/'System32/wsl.exe'),'--distribution',registration['name'],
            '--user',username,'--cd','/','--exec','/usr/bin/python3','-I','-u','-c',script]


class WslLaunch:
    def __init__(self,record,bootstrap,*,framed=False):
        from .remote_hosts import RemoteError
        self.record=record;self.registration=validated_registration(record['registration'])
        self.nonce=uuid.uuid4().hex;self.ready=None;self.exited=False;self.started=False
        self.pins=ExitStack();self.check_leases=[]
        self.verify()
        base=self.registration['base_path']
        self.pins.enter_context(workspace_root_grant(Path(base),{'path':base,'identity':self.registration['base_identity']}))
        config=dict(username=record['username'],uid=record.get('uid'),nonce=self.nonce,framed=framed)
        self.argv=command(self.registration,record['username'],'config='+repr(config)+'\nworker='+repr(bootstrap)+'\n'+SUPERVISOR)
        if not re.fullmatch('[a-z_][a-z0-9_-]{0,31}',record['username']):
            self.pins.close();raise RemoteError('invalid_configuration')

    def verify(self):
        from .remote_hosts import RemoteError
        if not registration_current(self.registration):raise RemoteError('wsl_registration_changed')

    def accept(self,value):
        from .remote_hosts import RemoteError
        fields={'nonce','uid','username','pid','start_time','boot_id','root'}
        if (type(value) is not dict or set(value)!=fields or value['nonce']!=self.nonce
                or value['username']!=self.record['username'] or type(value['uid']) is not int or not 0<=value['uid']<2**32
                or type(value['pid']) is not int or not 1<value['pid']<2**31
                or not isinstance(value['start_time'],str) or not re.fullmatch('[0-9]{1,24}',value['start_time'])
                or not isinstance(value['boot_id'],str) or not re.fullmatch('[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}',value['boot_id'])
                or type(value['root']) is not list or len(value['root'])!=2 or any(type(v) is not int or v<0 for v in value['root'])):
            raise RemoteError('wsl_handshake_invalid')
        self.ready=dict(value)
        self.verify()
        if self.record.get('uid') is not None and value['uid']!=self.record['uid']:raise RemoteError('wsl_user_changed')
        if self.record.get('guest_identity') is not None and [value['boot_id'],value['root']]!=self.record['guest_identity']:
            raise RemoteError('wsl_guest_changed')
        return ('890-wsl-ack '+self.nonce+'\n').encode()

    def close(self):
        from .remote_hosts import RemoteError
        if self.exited:return
        if self.started and self.ready is None:raise RemoteError('wsl_exit_unconfirmed')
        if self.ready is not None:
            self.verify()
            for lease in list(self.check_leases):
                try:lease.close(deadline=time.monotonic()+1)
                except (FetchExitUnknown,RuntimeError,OSError):raise RemoteError('wsl_exit_unconfirmed') from None
                self.check_leases.remove(lease)
            lease=_Lease();end=time.monotonic()+5;output=bytearray();overflow=threading.Event();threads=[]
            try:
                lease.job=_WindowsJob()
                process=lease.process=subprocess.Popen(command(self.registration,self.record['username'],CHECK_EXIT),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                    shell=False,env=environment(),creationflags=subprocess.CREATE_NO_WINDOW|0x00000004)
                lease.job.assign(process.pid);_resume(process)
                def reader():
                    while True:
                        block=os.read(process.stdout.fileno(),1024)
                        if not block:return
                        if len(output)+len(block)>8192:overflow.set();return
                        output.extend(block)
                thread=threading.Thread(target=reader,daemon=True);thread.start();threads.append(thread)
                errors=bytearray()
                def stderr_reader():
                    while True:
                        part=os.read(process.stderr.fileno(),1024)
                        if not part:return
                        if len(errors)+len(part)>8192:overflow.set();return
                        errors.extend(part)
                error_thread=threading.Thread(target=stderr_reader,daemon=True);error_thread.start();threads.append(error_thread)
                process.stdin.write(json.dumps(self.ready).encode()+b'\n');process.stdin.close();process.stdin=None
                process.wait(timeout=max(0,end-time.monotonic()))
                for thread in threads:thread.join(max(0,end-time.monotonic()))
                self.verify()
                if process.returncode or overflow.is_set() or any(thread.is_alive() for thread in threads) or json.loads(output)!=dict(exited=True):raise RemoteError('wsl_exit_unconfirmed')
            except (OSError,ValueError,subprocess.TimeoutExpired):raise RemoteError('wsl_exit_unconfirmed') from None
            finally:
                try:lease.close(deadline=end)
                except (FetchExitUnknown,RuntimeError,OSError):
                    self.check_leases.append(lease)
                    raise RemoteError('wsl_exit_unconfirmed') from None
        self.pins.close();self.exited=True


class WslPins(ExitStack):
    """Do not release the distro directory grant on an unconfirmed guest exit."""
    def __init__(self,launch):
        super().__init__();self.wsl=launch

    def close(self):
        self.wsl.close()
        super().close()
