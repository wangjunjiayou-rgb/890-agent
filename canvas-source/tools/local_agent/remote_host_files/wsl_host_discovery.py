"""Read-only WSL2 registration discovery; no distribution or shell is launched."""
import copy
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import uuid

from ..file_open_with import _directory_identity
from ..managed_worktree_fetch import _Lease, _resume, FetchExitUnknown
from ..transport import _WindowsJob
from .remote_hosts import RemoteError

LIMIT=65536


def distribution_name(value):
    return isinstance(value,str) and 1<=len(value)<=256 and value==value.strip() and not any(ord(c)<32 or c in '/\\' for c in value)


def system_distribution(name):
    return name.casefold() in {'docker-desktop','docker-desktop-data'}


def decode_output(raw):
    if not isinstance(raw,bytes) or len(raw)>LIMIT:raise RemoteError('wsl_discovery_unavailable')
    # UTF-16 line separators remain recognizable even when names are mostly CJK.
    utf16_lines=any(raw[index:index+2] in (b'\n\0',b'\r\0') for index in range(0,len(raw)-1,2))
    encoding='utf-16' if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else 'utf-16-le' if utf16_lines else 'utf-8-sig'
    try:text=raw.decode(encoding).replace('\r\n','\n').strip()
    except UnicodeError:raise RemoteError('wsl_discovery_unavailable') from None
    if any(ord(c)<32 and c not in '\n\t\r' for c in text):raise RemoteError('wsl_discovery_unavailable')
    return text


def parse_verbose(raw):
    rows=[];seen=set()
    for line in decode_output(raw).splitlines()[1:]:
        if not line.strip():continue
        default=line.lstrip().startswith('*')
        fields=re.split(r'\s{2,}|\t+',re.sub(r'^\s*\*?\s*','',line.rstrip()))
        if len(fields)!=3 or not distribution_name(fields[0]) or fields[2] not in {'1','2'} or fields[0].casefold() in seen:raise RemoteError('wsl_discovery_unavailable')
        seen.add(fields[0].casefold());rows.append(dict(name=fields[0],state=fields[1],version=int(fields[2]),default=default))
        if len(rows)>64:raise RemoteError('wsl_discovery_unavailable')
    return rows


def validated_registration(value):
    fields={'id','name','version','base_path','base_identity'}
    if type(value) is not dict or set(value)!=fields:raise RemoteError('invalid_configuration')
    if not isinstance(value['id'],str) or not re.fullmatch('[0-9a-f]{32}',value['id']):raise RemoteError('invalid_configuration')
    if not distribution_name(value['name']) or system_distribution(value['name']) or type(value['version']) is not int or value['version']!=2:raise RemoteError('invalid_configuration')
    path=value['base_path']
    if not isinstance(path,str) or len(path)>8192 or not re.match(r'^[A-Za-z]:[\\/]',path) or any(ord(c)<32 for c in path) or '..' in re.split(r'[\\/]',path):raise RemoteError('invalid_configuration')
    identity=value['base_identity']
    if type(identity) is not list or len(identity)!=2 or any(type(part) is not int or part<0 for part in identity) or not identity[1]:raise RemoteError('invalid_configuration')
    return value


def registry_snapshot(rows):
    import winreg
    eligible={row['name']:row for row in rows if row['version']==2 and not system_distribution(row['name'])}
    if not eligible:return []
    result=[];seen=set()
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,r'Software\Microsoft\Windows\CurrentVersion\Lxss') as root:
            for index in range(winreg.QueryInfoKey(root)[0]):
                key=winreg.EnumKey(root,index)
                with winreg.OpenKey(root,key) as entry:
                    name=winreg.QueryValueEx(entry,'DistributionName')[0]
                    if name not in eligible:continue
                    if name in seen:raise ValueError()
                    seen.add(name)
                    version=winreg.QueryValueEx(entry,'Version')[0]
                    registration_id=uuid.UUID(key).hex
                    if type(version) is not int or version!=2:raise ValueError()
                    path=winreg.QueryValueEx(entry,'BasePath')[0]
                    if not isinstance(path,str):raise ValueError()
                    if path.startswith('\\\\?\\') and re.match(r'^[A-Za-z]:\\',path[4:]):path=path[4:]
                    folder=Path(path)
                    identity=list(_directory_identity(folder))
                    registration=validated_registration(dict(id=registration_id,name=name,version=version,base_path=os.path.normcase(str(folder)),base_identity=identity))
                    result.append(dict(registration=registration,state=eligible[name]['state'],default=eligible[name]['default']))
        if seen!=set(eligible):raise ValueError()
        return result
    except (OSError,ValueError,TypeError,RemoteError):raise RemoteError('wsl_discovery_unavailable') from None


class WslDistributions:
    def __init__(self):
        self.lock=threading.RLock();self.changed=threading.Condition(self.lock)
        self.records={};self.active=set();self.retained=[];self.closed=False

    def _query(self,cancel=None):
        if os.name!='nt':raise RemoteError('wsl_unavailable')
        own=threading.Event();lease=_Lease();deadline=time.monotonic()+4
        with self.lock:
            if self.closed:raise RemoteError('closed')
            for held in self.retained[:]:
                try:held.close(deadline=min(deadline-1,time.monotonic()+.1))
                except (FetchExitUnknown,OSError,RuntimeError):continue
                self.retained.remove(held)
            if len(self.active)+len(self.retained)>=4:raise RemoteError('remote_busy')
            self.active.add(own)
        output=[bytearray(),bytearray()];overflow=threading.Event();readers=[]
        def drain(pipe,target):
            try:
                while True:
                    part=os.read(pipe.fileno(),4096)
                    if not part:return
                    if len(target)+len(part)>LIMIT:overflow.set();return
                    target.extend(part)
            except (OSError,ValueError):pass
        try:
            if own.is_set() or cancel and cancel.is_set():raise RemoteError('cancelled')
            executable=Path(os.environ['SYSTEMROOT'])/'System32/wsl.exe'
            env={key:value for key,value in os.environ.items() if key.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP','LOCALAPPDATA','USERPROFILE','PROGRAMDATA'}}
            lease.job=_WindowsJob()
            process=lease.process=subprocess.Popen([str(executable),'--list','--verbose'],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,shell=False,creationflags=subprocess.CREATE_NO_WINDOW|0x00000004)
            lease.job.assign(process.pid);_resume(process)
            for pipe,target in zip((process.stdout,process.stderr),output):
                reader=threading.Thread(target=drain,args=(pipe,target),daemon=True);reader.start();readers.append(reader)
            while process.poll() is None:
                if own.is_set() or cancel and cancel.is_set():raise RemoteError('cancelled')
                if overflow.is_set() or time.monotonic()>=deadline-1:raise RemoteError('wsl_discovery_unavailable')
                own.wait(.02)
            for reader in readers:reader.join(max(0,deadline-1-time.monotonic()))
            if own.is_set() or cancel and cancel.is_set():raise RemoteError('cancelled')
            if process.returncode or overflow.is_set() or any(reader.is_alive() for reader in readers):raise RemoteError('wsl_discovery_unavailable')
            return bytes(output[0])
        except (OSError,KeyError):raise RemoteError('wsl_unavailable') from None
        finally:
            try:lease.close(deadline=deadline)
            except (FetchExitUnknown,OSError,RuntimeError):
                with self.lock:self.retained.append(lease)
                raise RemoteError('local_exit_unconfirmed') from None
            finally:
                for reader in readers:reader.join(.1)
                with self.changed:self.active.discard(own);self.changed.notify_all()

    def snapshot(self,cancel=None):
        return registry_snapshot(parse_verbose(self._query(cancel)))

    def discover(self,owner,*,cancel=None):
        rows=self.snapshot(cancel)
        with self.lock:
            if self.closed:raise RemoteError('closed')
            if cancel and cancel.is_set():raise RemoteError('cancelled')
            now=time.monotonic();self.records={key:value for key,value in self.records.items() if value['expires']>now}
            # A new catalog retires this owner's previous unaccepted observations.
            remaining={key:value for key,value in self.records.items() if value['owner']!=owner}
            if len(rows)>64 or len(remaining)+len(rows)>256:raise RemoteError('remote_busy')
            self.records=remaining
            result=[]
            for row in rows:
                registration=validated_registration(row['registration']);token=uuid.uuid4().hex
                self.records[token]=dict(owner=owner,registration=copy.deepcopy(registration),expires=now+300)
                result.append(dict(discovery_id=token,name=registration['name'],version=2,state=row['state'],default=row['default']))
            return {'distributions':result}

    def current(self,registration,rows=None):
        if rows is None:rows=self.snapshot()
        with self.lock:
            if self.closed:raise RemoteError('closed')
        return any(row['registration']==registration for row in rows)

    def accept(self,owner,token):
        if not isinstance(token,str) or not re.fullmatch('[0-9a-f]{32}',token):raise RemoteError('wsl_discovery_required')
        with self.lock:
            value=self.records.get(token)
            if self.closed:raise RemoteError('closed')
            if not value or value['owner']!=owner or value['expires']<=time.monotonic():raise RemoteError('wsl_discovery_required')
            registration=copy.deepcopy(value['registration'])
        if not self.current(registration):raise RemoteError('wsl_registration_changed')
        with self.lock:
            if self.records.get(token) is not value or value['expires']<=time.monotonic():raise RemoteError('wsl_discovery_required')
        return registration

    def consume(self,owner,token):
        with self.lock:
            if self.records.get(token,{}).get('owner')==owner:self.records.pop(token,None)

    def close(self):
        deadline=time.monotonic()+5
        with self.changed:
            self.closed=True;self.records.clear()
            for cancel in self.active:cancel.set()
            while self.active:
                remaining=deadline-time.monotonic()
                if remaining<=0:raise RemoteError('local_exit_unconfirmed')
                self.changed.wait(remaining)
            leases,self.retained=self.retained,[]
        for lease in leases:
            try:lease.close(deadline=deadline)
            except (FetchExitUnknown,OSError,RuntimeError):self.retained.append(lease)
        if self.retained:raise RemoteError('local_exit_unconfirmed')
