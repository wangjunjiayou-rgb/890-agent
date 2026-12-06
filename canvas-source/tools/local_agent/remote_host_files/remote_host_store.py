"""Owner-local DPAPI host records. Private keys remain explicit file references."""
import base64
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import uuid

from ..mcp_store import McpStore,_dpapi,_plain_path
from ..file_open_with import _directory_identity
from ..artifact_access import file_identity,open_registered_file,workspace_root_grant
from .remote_hosts import RemoteError,address_text

MAGIC=b'890REMOTEHOST\x01'
LIMIT=128*1024


def public_key(value):
    try:
        parts=value.split()
        if len(parts)!=2 or parts[0]!='ssh-ed25519':raise ValueError()
        raw=base64.b64decode(parts[1],validate=True)
        if raw[:4]!=b'\0\0\0\x0b' or raw[4:15]!=b'ssh-ed25519' or raw[15:19]!=b'\0\0\0\x20' or len(raw)!=51:raise ValueError()
        return 'ssh-ed25519 '+base64.b64encode(raw).decode(), 'SHA256:'+base64.b64encode(hashlib.sha256(raw).digest()).decode().rstrip('=')
    except (ValueError,TypeError,AttributeError):raise RemoteError('invalid_host_key') from None


@contextmanager
def identity_reference(value):
    if not isinstance(value,str) or len(value)>8192 or '\0' in value:raise RemoteError('invalid_credential_reference')
    path=Path(value)
    if not path.is_absolute() or '..' in path.parts:raise RemoteError('invalid_credential_reference')
    try:
        # Reject network/reparse parents before resolving or reading the file.
        captured=_directory_identity(path.parent)
        with workspace_root_grant(path,{'path':str(path.parent),'identity':list(captured)}):
            info=path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_size>256*1024 or info.st_size<50:raise ValueError()
            with open_registered_file(path,file_identity(info)) as source:
                header=source.read(80).splitlines()[0]
                if header not in {b'-----BEGIN OPENSSH PRIVATE KEY-----',b'-----BEGIN RSA PRIVATE KEY-----',b'-----BEGIN EC PRIVATE KEY-----',b'-----BEGIN PRIVATE KEY-----',b'-----BEGIN ENCRYPTED PRIVATE KEY-----'}:raise ValueError()
                yield path,{'path':str(path.parent),'identity':list(captured)}
    except (OSError,ValueError,IndexError):raise RemoteError('invalid_credential_reference') from None


def validated(records,*,version=None):
    if type(records) is not list or len(records)>32:raise RemoteError('invalid_configuration')
    keys={'host_id','config_revision','name','address','port','username','identity_file','allowed_roots','known_key','fingerprint'}
    ids=set()
    for value in records:
        wsl=type(value) is dict and value.get('kind')=='wsl'
        expected={'kind','host_id','config_revision','name','username','allowed_roots','registration'} if wsl else keys
        if type(value) is not dict or set(value)!=expected or wsl and version==1:raise RemoteError('invalid_configuration')
        for field in ('host_id','config_revision'):
            if not isinstance(value[field],str) or not re.fullmatch('[0-9a-f]{32}',value[field]):raise RemoteError('invalid_configuration')
        if value['host_id'] in ids:raise RemoteError('invalid_configuration')
        ids.add(value['host_id'])
        if not isinstance(value['name'],str) or not 1<=len(value['name'])<=120 or any(ord(c)<32 for c in value['name']):raise RemoteError('invalid_configuration')
        if wsl:
            from .wsl_host_discovery import validated_registration
            validated_registration(value['registration'])
            if not isinstance(value['username'],str) or not re.fullmatch('[a-z_][a-z0-9_-]{0,31}',value['username']):raise RemoteError('invalid_configuration')
            roots=value['allowed_roots']
            if type(roots) is not list or not 1<=len(roots)<=8 or any(not isinstance(root,str) or not root or len(root)>4096 or not (root.startswith('/') or root=='~' or root.startswith('~/')) or root.startswith('//') or '\\' in root or '..' in root.split('/') or any(ord(c)<32 for c in root) for root in roots):raise RemoteError('invalid_configuration')
            continue
        if address_text(value['address'])!=value['address'] or type(value['port']) is not int or not 1<=value['port']<=65535:raise RemoteError('invalid_configuration')
        if not isinstance(value['username'],str) or not re.fullmatch('[a-z_][a-z0-9_-]{0,31}',value['username']):raise RemoteError('invalid_configuration')
        if not isinstance(value['identity_file'],str) or not Path(value['identity_file']).is_absolute() or len(value['identity_file'])>8192:raise RemoteError('invalid_configuration')
        roots=value['allowed_roots']
        if type(roots) is not list or not 1<=len(roots)<=8 or any(not isinstance(root,str) or not root or len(root)>4096 or not (root.startswith('/') or root=='~' or root.startswith('~/')) or root.startswith('//') or '\\' in root or '..' in root.split('/') or any(ord(c)<32 for c in root) for root in roots):raise RemoteError('invalid_configuration')
        key,fingerprint=public_key(value['known_key'])
        if key!=value['known_key'] or fingerprint!=value['fingerprint']:raise RemoteError('invalid_host_key')
    return records


class RemoteHostStore:
    def __init__(self,state_directory,owner,*,storage_root=None):
        if not isinstance(owner,str) or not re.fullmatch('[A-Za-z0-9_.-]{1,80}',owner) or owner in {'.','..'}:raise RemoteError('invalid_owner')
        state=_plain_path(Path(state_directory).absolute())
        scope=hashlib.sha256(os.path.normcase(str(state.resolve())).encode()).hexdigest()[:20]
        owner_hash=hashlib.sha256(owner.encode()).hexdigest()
        base=Path(storage_root) if storage_root is not None else Path(os.environ['LOCALAPPDATA'])/'890-workbench/local-agent/remote-hosts'
        self.directory=_plain_path(base.absolute()/scope/owner_hash)
        if self.directory.resolve().is_relative_to(state.resolve()):raise RemoteError('invalid_private_storage')
        self.path=self.directory/'hosts.dpapi'
        self.entropy=('890-remote-hosts-v1:'+scope+':'+owner_hash).encode()

    def _read(self):
        if not self.path.exists():return '0'*64,[]
        _plain_path(self.path)
        with self.path.open('rb') as stream:raw=stream.read(LIMIT+16385)
        if len(raw)>LIMIT+16384 or not raw.startswith(MAGIC):raise RemoteError('configuration_unavailable')
        data=_dpapi(raw[len(MAGIC):],self.entropy,decrypt=True)
        if len(data)>LIMIT:raise RemoteError('configuration_unavailable')
        value=json.loads(data)
        if type(value) is not dict or set(value)!={'version','hosts'} or type(value['version']) is not int or value['version'] not in {1,2}:raise RemoteError('configuration_unavailable')
        try:records=validated(value['hosts'],version=value['version'])
        except RemoteError:raise RemoteError('configuration_unavailable') from None
        return hashlib.sha256(raw).hexdigest(),records

    def read(self):
        try:
            with McpStore._locked(self):return self._read()
        except RemoteError:raise
        except Exception:raise RemoteError('configuration_unavailable') from None

    def edit(self,revision,transform):
        try:
            with McpStore._locked(self):
                current,previous=self._read()
                if revision!=current:raise RemoteError('configuration_changed')
                hosts=validated(transform(previous))
                data=json.dumps({'version':2 if any(value.get('kind')=='wsl' for value in hosts) else 1,'hosts':hosts},ensure_ascii=False).encode()
                if len(data)>LIMIT:raise RemoteError('invalid_configuration')
                encrypted=MAGIC+_dpapi(data,self.entropy)
                if _dpapi(encrypted[len(MAGIC):],self.entropy,decrypt=True)!=data:raise RemoteError('configuration_unavailable')
                temporary=self.path.with_name(uuid.uuid4().hex+'.tmp')
                try:
                    with temporary.open('xb') as stream:stream.write(encrypted);stream.flush();os.fsync(stream.fileno())
                    os.replace(temporary,self.path)
                finally:temporary.unlink(missing_ok=True)
                return hashlib.sha256(encrypted).hexdigest(),hosts
        except RemoteError:raise
        except Exception:raise RemoteError('configuration_unavailable') from None
