"""QA-only owner-bound SSH host and exact read prototype. No local path fallback."""
import base64
from contextlib import ExitStack
import hashlib
import ipaddress
import io
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import threading
import time
import uuid
import zipfile

from tools.local_agent.managed_worktree_fetch import _Lease, _resume, FetchExitUnknown
from tools.local_agent.transport import _WindowsJob
from tools.local_agent.artifact_access import file_identity, open_registered_file, workspace_root_grant
from .remote_protocol import decode, ProtocolInvalid
from .remote_markdown import ACTIONS, output_limit, resolve_reference

HELPER_SOURCE = Path(__file__).with_name('remote_file_helper.py').read_text(encoding='utf-8')
BOOTSTRAP = """# <890-remote-file-helper>
import os,signal,sys,tempfile
signal.signal(signal.SIGALRM,lambda *_:os._exit(124));signal.setitimer(signal.ITIMER_REAL,5)
size=int(sys.stdin.buffer.readline(16))
if not 0<size<=300000:raise ValueError('bundle_size')
data=sys.stdin.buffer.read(size)
if len(data)!=size:raise ValueError('bundle_truncated')
with tempfile.TemporaryFile() as bundle:
 bundle.write(data);bundle.flush()
 sys.path.insert(0,'/proc/self/fd/'+str(bundle.fileno()))
 import remote_file_helper
 remote_file_helper.main()
"""


def bundle_request(request):
    root=Path(__file__).parent
    manifest=json.loads((root/'remote_resources.json').read_text(encoding='utf-8'))
    raw=(root/'remote_resources.zip').read_bytes()
    if len(raw)!=manifest['size'] or hashlib.sha256(raw).hexdigest()!=manifest['sha256']:
        raise RemoteError('remote_resource_changed')
    stream=io.BytesIO(raw)
    with zipfile.ZipFile(stream,'a',compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('remote_file_helper.py',HELPER_SOURCE)
        archive.writestr('remote_markdown.py',(root/'remote_markdown.py').read_bytes())
        archive.writestr('remote_edit.py',(root/'remote_edit.py').read_bytes())
    data=stream.getvalue()
    if len(data)>300000:raise RemoteError('remote_resource_changed')
    return str(len(data)).encode()+b'\n'+data+request


class RemoteError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def file_stamp(path):
    return file_identity(path.stat())


def address_text(value):
    if not isinstance(value,str) or not value or len(value)>253 or value!=value.strip():raise RemoteError('invalid_configuration')
    try:return str(ipaddress.ip_address(value))
    except ValueError:
        try:ascii_name=value.encode('idna').decode('ascii').lower()
        except UnicodeError:raise RemoteError('invalid_configuration') from None
        if not all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?',part) for part in ascii_name.split('.')):raise RemoteError('invalid_configuration')
        return ascii_name


class RemoteHosts:
    def __init__(self, private_root):
        self.private_root = Path(private_root).resolve(strict=True)
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.closed = False
        root_stat = self.private_root.stat()
        self.private_identity = {'path': str(self.private_root), 'identity': [root_stat.st_dev, root_stat.st_ino]}
        self.hosts = {}
        self.retained = []
        self.retained_transports = set()
        self.telemetry = []

    def register(self, owner, *, address, port, username, identity_file, known_hosts_file, fingerprint, roots, credential_root=None, descriptor=None):
        """Trusted server configuration only. Not an HTTP/browser registration API."""
        if not isinstance(owner, str) or not owner or not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', username):
            raise RemoteError('invalid_configuration')
        address=address_text(address)
        if type(port) is not int or not 1 <= port <= 65535:
            raise RemoteError('invalid_configuration')
        paths = [Path(v).absolute() for v in (identity_file, known_hosts_file)]
        credential_roots=[credential_root or self.private_identity,self.private_identity]
        if any(not p.is_relative_to(Path(credential_roots[i]['path'])) or not p.is_file() for i,p in enumerate(paths)):
            raise RemoteError('invalid_credential_reference')
        if not isinstance(roots, list) or not 1 <= len(roots) <= 8 or any(not isinstance(r, str) or not (r.startswith('/') or r=='~' or r.startswith('~/')) or '\\' in r or '..' in r.split('/') for r in roots):
            raise RemoteError('invalid_roots')
        if descriptor is not None and (type(descriptor) is not dict or set(descriptor)!={'host_id','config_revision'} or any(not isinstance(v,str) or not re.fullmatch('[0-9a-f]{32}',v) for v in descriptor.values())):raise RemoteError('invalid_configuration')
        with ExitStack() as pins:
            streams, stamps = [], []
            for index,path in enumerate(paths):
                pins.enter_context(workspace_root_grant(path, credential_roots[index]))
                stream = pins.enter_context(open_registered_file(path, file_stamp(path)))
                streams.append(stream)
                stamps.append(file_identity(os.fstat(stream.fileno())))
            contents = streams[1].read(8193)
            if len(contents) > 8192:
                raise RemoteError('invalid_host_key')
            lines = contents.decode('ascii').strip().splitlines()
            expected_name = address if port == 22 else f'[{address}]:{port}'
            if len(lines) != 1:
                raise RemoteError('invalid_host_key')
            pieces = lines[0].split()
            if len(pieces) < 3 or pieces[:2] != [expected_name, 'ssh-ed25519']:
                raise RemoteError('invalid_host_key')
            actual = 'SHA256:' + base64.b64encode(hashlib.sha256(base64.b64decode(pieces[2], validate=True)).digest()).decode().rstrip('=')
            if actual != fingerprint:
                raise RemoteError('invalid_host_key')
            record = dict(owner=owner, host_id=descriptor['host_id'] if descriptor else uuid.uuid4().hex, config_revision=descriptor['config_revision'] if descriptor else uuid.uuid4().hex,
                          address=address, port=port, username=username, identity=paths[0], known_hosts=paths[1],
                          stamps=stamps, credential_roots=credential_roots, fingerprint=fingerprint, allowed_roots=list(roots),
                          status='disconnected', connection_epoch=None, attempt=None, roots=None, home=None, active=set(), tokens={})
            with self.lock:
                if self.closed:
                    raise RemoteError('closed')
                if record['host_id'] in self.hosts:raise RemoteError('configuration_changed')
                self.hosts[record['host_id']] = record
                return self._public(record)

    def register_wsl(self,owner,*,registration,username,roots,descriptor):
        from .wsl_host_discovery import validated_registration
        if not isinstance(owner,str) or not owner or not isinstance(username,str) or not re.fullmatch('[a-z_][a-z0-9_-]{0,31}',username):raise RemoteError('invalid_configuration')
        if type(descriptor) is not dict or set(descriptor)!={'host_id','config_revision'} or any(not isinstance(v,str) or not re.fullmatch('[0-9a-f]{32}',v) for v in descriptor.values()):raise RemoteError('invalid_configuration')
        if not isinstance(roots,list) or not 1<=len(roots)<=8 or any(not isinstance(r,str) or not (r.startswith('/') or r=='~' or r.startswith('~/')) or '\\' in r or '..' in r.split('/') for r in roots):raise RemoteError('invalid_roots')
        registration=validated_registration(registration)
        from .wsl_launch import registration_current
        if not registration_current(registration):raise RemoteError('wsl_registration_changed')
        record=dict(kind='wsl',owner=owner,**descriptor,registration=dict(registration,base_identity=list(registration['base_identity'])),
                    username=username,allowed_roots=list(roots),uid=None,guest_identity=None,
                    status='disconnected',connection_epoch=None,attempt=None,roots=None,home=None,active=set(),tokens={})
        with self.lock:
            if self.closed:raise RemoteError('closed')
            if record['host_id'] in self.hosts:raise RemoteError('configuration_changed')
            self.hosts[record['host_id']]=record
            return self._public(record)

    @staticmethod
    def _public(record):
        return {key: record[key] for key in ('host_id', 'config_revision', 'connection_epoch', 'status', 'home')}

    def _record(self, owner, host_id, revision, epoch=None, connected=False):
        if self.closed:
            raise RemoteError('closed')
        record = self.hosts.get(host_id)
        if not record or record['owner'] != owner:
            raise RemoteError('host_not_found')
        if revision != record['config_revision']:
            raise RemoteError('configuration_changed')
        if connected and (not epoch or epoch != record['connection_epoch'] or record['status'] != 'connected'):
            raise RemoteError('connection_changed')
        return record

    def status(self, owner, host_id, revision):
        with self.lock:
            return self._public(self._record(owner, host_id, revision))

    def snapshot(self, owner, descriptor):
        with self.lock:
            record = self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            return {**self._public(record), 'roots': [{'path': r['path'], 'identity': list(r['identity'])} for r in record['roots']]}

    def drop_token(self, owner, descriptor, token):
        with self.lock:
            record = self.hosts.get(descriptor['host_id'])
            if record and record['owner'] == owner and record['config_revision'] == descriptor['config_revision'] and record['connection_epoch'] == descriptor['connection_epoch']:
                record['tokens'].pop(token, None)

    def connect(self, owner, host_id, revision, *, cancel=None):
        with self.lock:
            record = self._record(owner, host_id, revision)
            if record['active'] or record['status'] == 'connecting':
                raise RemoteError('connection_busy')
            attempt = uuid.uuid4().hex
            record.update(connection_epoch=None, status='connecting', tokens={}, attempt=attempt)
            if record.get('kind')=='wsl':record.update(uid=None,guest_identity=None)
        try:
            result = self._run(record, {'action': 'home', 'roots': record['allowed_roots']}, cancel, revision=revision, attempt=attempt)
            with self.lock:
                if cancel and cancel.is_set():
                    raise RemoteError('cancelled')
                if self._record(owner, host_id, revision) is not record or record['status'] != 'connecting' or record['attempt'] != attempt:
                    raise RemoteError('connection_changed')
                record.update(connection_epoch=uuid.uuid4().hex, status='connected', roots=result['roots'], home=result['home'], attempt=None)
                if record.get('kind')=='wsl':record.update(uid=result['uid'],guest_identity=result['_wsl_identity'])
                return self._public(record)
        except BaseException:
            with self.lock:
                if self.hosts.get(host_id) is record and record['attempt'] == attempt:
                    record.update(connection_epoch=None, status='disconnected', attempt=None)
            raise

    def disconnect(self, owner, host_id, revision):
        with self.lock:
            record = self._record(owner, host_id, revision)
            for active in record['active']:
                active.set()
            record.update(connection_epoch=None, status='disconnected', tokens={}, attempt=None)

    def unregister(self,owner,host_id,revision):
        deadline=time.monotonic()+3
        with self.changed:
            record=self._record(owner,host_id,revision)
            self.disconnect(owner,host_id,revision)
            while record['active']:
                remaining=deadline-time.monotonic()
                if remaining<=0:raise RemoteError('local_exit_unconfirmed')
                self.changed.wait(remaining)
            if any(getattr(pins,'wsl',None) is not None and pins.wsl.record is record for _,pins in self.retained):raise RemoteError('wsl_exit_unconfirmed')
            self.hosts.pop(host_id,None)

    def discard_connection(self, owner, descriptor):
        with self.lock:
            record=self.hosts.get(descriptor['host_id'])
            if (record and record['owner']==owner and record['config_revision']==descriptor['config_revision']
                    and record['connection_epoch']==descriptor['connection_epoch']):
                self.disconnect(owner,descriptor['host_id'],descriptor['config_revision'])

    def rotate_revision(self, owner, host_id, revision):
        # Represents a trusted server configuration replacement; cannot be used
        # by callers to supply shell arguments or private credential contents.
        with self.lock:
            record = self._record(owner, host_id, revision)
            self.disconnect(owner, host_id, revision)
            record['config_revision'] = uuid.uuid4().hex
            return self._public(record)

    def metadata(self, owner, descriptor, path, *, cancel=None):
        with self.lock:
            record = self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            request = {'action': 'metadata', 'roots': record['roots'], 'path': path}
        result = self._run(record, request, cancel, revision=descriptor['config_revision'], epoch=descriptor['connection_epoch'])
        with self.lock:
            self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            token = None
            if result.get('kind') == 'file':
                token = uuid.uuid4().hex
                record['tokens'][token] = {'path': result['path'], 'identity': result['identity'], 'epoch': descriptor['connection_epoch']}
                if len(record['tokens']) > 256:
                    record['tokens'].pop(next(iter(record['tokens'])))
            return {**result, **self._public(record), 'file_token': token}

    def read(self, owner, descriptor, token, *, cancel=None):
        with self.lock:
            record = self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            entry = record['tokens'].get(token)
            if not entry or entry['epoch'] != descriptor['connection_epoch']:
                raise RemoteError('file_token_invalid')
            request = {'action': 'read', 'roots': record['roots'], 'path': entry['path'], 'identity': entry['identity']}
        result = self._run(record, request, cancel, revision=descriptor['config_revision'], epoch=descriptor['connection_epoch'])
        with self.lock:
            self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            return {**result, **self._public(record), 'file_token': token}

    def markdown(self, owner, descriptor, action, values, *, cancel=None):
        fields={'file_token'} | (set() if action=='markdown-read' else {'source_revision','reference'})
        if action not in ACTIONS or type(values) is not dict or set(values)!=fields:
            raise RemoteError('invalid_request')
        token=values['file_token']
        if not isinstance(token,str):raise RemoteError('invalid_request')
        with self.lock:
            record=self._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
            entry=record['tokens'].get(token)
            if not entry or entry['epoch']!=descriptor['connection_epoch']:raise RemoteError('file_token_invalid')
            request=dict(action=action,roots=record['roots'],path=entry['path'],identity=entry['identity'])
            if action!='markdown-read':
                if not isinstance(values['source_revision'],str) or not re.fullmatch('[a-f0-9]{64}',values['source_revision']):raise RemoteError('invalid_request')
                try:resolve_reference(entry['path'],values['reference'],record['home'],image=action=='markdown-image')
                except (ValueError,TypeError):raise RemoteError('invalid_reference') from None
                request.update(source_revision=values['source_revision'],reference=values['reference'])
        result=self._run(record,request,cancel,revision=descriptor['config_revision'],epoch=descriptor['connection_epoch'])
        if action=='markdown-image':
            from tools.local_agent.markdown_images import image_mime
            try:mime=image_mime(base64.b64decode(result['data'],validate=True))
            except ValueError:raise RemoteError('unsupported_file') from None
            result=dict(reference=result['reference'],source_revision=result['source_revision'],mime_type=mime,
                        size=result['target']['size'],contents_base64=result['data'])
        with self.lock:
            self._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
            if cancel and cancel.is_set():raise RemoteError('cancelled')
            if action=='markdown-link' and result['target']['kind']=='file':
                linked=uuid.uuid4().hex;target=dict(result['target'])
                record['tokens'][linked]=dict(path=target['path'],identity=target['identity'],epoch=descriptor['connection_epoch'])
                if len(record['tokens'])>256:record['tokens'].pop(next(iter(record['tokens'])))
                result=dict(result,target=dict(target,file_token=linked))
            if action=='markdown-read':result=dict(result,file_token=token)
            return {**result,**self._public(record)}

    def editor(self, owner, descriptor, token, *, content=None, revision=None, encoding=None, cancel=None):
        from .remote_edit import text_bytes, decode_text
        saving = content is not None
        with self.lock:
            record = self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            entry = record['tokens'].get(token)
            if not entry or entry['epoch'] != descriptor['connection_epoch']:
                raise RemoteError('file_token_invalid')
            request = dict(action='editor-save' if saving else 'editor-read', roots=entry.get('language_roots',record['roots']), path=entry['path'], identity=entry['identity'])
            if 'language_authorities' in entry:
                request['language_authorities']=entry['language_authorities']
            if saving:
                if not isinstance(revision,str) or re.fullmatch('[0-9a-f]{64}',revision) is None:
                    raise RemoteError('invalid_revision')
                try:text_bytes(content,encoding)
                except ValueError as error:raise RemoteError(str(error)) from None
                request.update(content=content,revision=revision,encoding=encoding)
        result = self._run(record, request, cancel, revision=descriptor['config_revision'], epoch=descriptor['connection_epoch'])
        with self.lock:
            current = True
            try:self._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
            except RemoteError:current = False
            if not saving:
                if not current or cancel and cancel.is_set():raise RemoteError('cancelled')
                raw = base64.b64decode(result.pop('data'),validate=True)
                return dict(result,content=decode_text(raw)[0],file_token=token)
            result['scope_current'] = current and result.get('scope_current',False) and not bool(cancel and cancel.is_set())
            if result['applied'] is True:
                for key,value in list(record['tokens'].items()):
                    if value['path']==entry['path'] and value['identity']==entry['identity']:
                        record['tokens'].pop(key,None)
                if result['scope_current']:
                    next_token=uuid.uuid4().hex
                    record['tokens'][next_token]=dict(path=entry['path'],identity=result['identity'],epoch=descriptor['connection_epoch'],
                                                    **{key:entry[key] for key in ('language_roots','language_root_id','language_authorities') if key in entry})
                    result['file_token']=next_token
            return result

    def listing(self, owner, descriptor, action, roots, values, *, cancel=None):
        if action not in {'tree','search'}:raise RemoteError('invalid_request')
        with self.lock:
            record=self._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
            if not roots or any({'path':r['path'],'identity':r['identity']} not in record['roots'] for r in roots):
                raise RemoteError('outside_roots')
            request=dict(action=action,roots=roots,**values)
        result=self._run(record,request,cancel,revision=descriptor['config_revision'],epoch=descriptor['connection_epoch'])
        with self.lock:
            self._record(owner,descriptor['host_id'],descriptor['config_revision'],descriptor['connection_epoch'],True)
            return result

    def _run(self, record, payload, cancel=None, *, revision, epoch=None, attempt=None):
        nonce = uuid.uuid4().hex
        payload = dict(payload, nonce=nonce)
        request = (json.dumps(payload, ensure_ascii=False)+'\n').encode('utf-8')
        from .remote_edit import REQUEST_LIMIT, OUTPUT_LIMIT
        saving = payload['action'] == 'editor-save'
        submitted = False
        write_result = None
        if len(request) > (REQUEST_LIMIT if saving else 20000):
            raise RemoteError('request_too_large')
        if saving:
            request = b'890-editor-save\n' + request
        own_cancel = threading.Event()
        with self.lock:
            self._record(record['owner'], record['host_id'], revision, epoch, attempt is None)
            if attempt is not None and (record['attempt'] != attempt or record['status'] != 'connecting'):
                raise RemoteError('connection_changed')
            if record.get('kind')=='wsl' and len(record['active'])+sum(getattr(pins,'wsl',None) is not None and pins.wsl.record is record for _,pins in self.retained)>=4:raise RemoteError('remote_busy')
            record['active'].add(own_cancel)
            captured_home = record['home']
        deadline = time.monotonic() + 10
        lease = _Lease()
        credential_pins = ExitStack()
        wsl = None
        handshake = threading.Event();handshake_values=[];handshake_bytes=bytearray()
        pins_retained = False
        overflow = threading.Event()
        stdout, stderr = bytearray(), bytearray()
        readers = []
        captured_epoch = record['connection_epoch']
        event = dict(host_id=record['host_id'], nonce=nonce, local_pid=None, remote_pid=None, remote_start_time=None, local_exit_confirmed=False)
        self.telemetry.append(event)

        def drain(pipe, output, maximum, ready=False):
            try:
                while True:
                    block = os.read(pipe.fileno(), 4096)
                    if not block:
                        return
                    if ready and wsl is not None and not handshake.is_set():
                        handshake_bytes.extend(block)
                        if len(handshake_bytes)>8192:overflow.set();handshake.set();return
                        if b'\n' not in handshake_bytes:continue
                        line,block=bytes(handshake_bytes).split(b'\n',1)
                        try:
                            first=json.loads(line)
                            if first.pop('event',None)=='wsl-ready':handshake_values.append(first)
                        except (ValueError,TypeError,AttributeError):pass
                        handshake.set()
                    if len(output)+len(block) > maximum:
                        overflow.set()
                        return
                    output.extend(block)
                    if ready and event['remote_pid'] is None and b'\n' in output:
                        try:
                            first = json.loads(bytes(output).split(b'\n', 1)[0])
                            if first.get('event') == 'ready' and first.get('nonce') == nonce and type(first.get('pid')) is int:
                                event['remote_pid'] = first['pid']
                                event['remote_start_time'] = first.get('start_time')
                        except (ValueError, TypeError):
                            pass
            except (OSError, ValueError):
                return

        try:
            if own_cancel.is_set() or (cancel and cancel.is_set()):
                raise RemoteError('cancelled')
            wire=bundle_request(request)
            if record.get('kind')=='wsl':
                from .wsl_launch import WslLaunch,WslPins,environment
                wsl=WslLaunch(record,BOOTSTRAP);credential_pins=WslPins(wsl)
                argv=wsl.argv;env=environment()
            else:
                if [file_stamp(record[key]) for key in ('identity', 'known_hosts')] != record['stamps']:
                    raise RemoteError('credential_reference_changed')
                for index, key in enumerate(('identity', 'known_hosts')):
                    credential_pins.enter_context(workspace_root_grant(record[key], record['credential_roots'][index]))
                    credential_pins.enter_context(open_registered_file(record[key], record['stamps'][index]))
                remote = '/usr/bin/python3 -I -u -c ' + shlex.quote(BOOTSTRAP)
                executable = str(Path(os.environ['SYSTEMROOT'])/'System32/OpenSSH/ssh.exe')
                argv = [executable, '-F', 'NUL', '-T', '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
                        '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile='+str(record['known_hosts']),
                        '-o', 'GlobalKnownHostsFile=NUL', '-o', 'UpdateHostKeys=no', '-o', 'HostKeyAlgorithms=ssh-ed25519',
                        '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'ForwardAgent=no',
                        '-o', 'ClearAllForwardings=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
                        '-o', 'ConnectTimeout=4', '-o', 'ConnectionAttempts=1', '-i', str(record['identity']),
                        '-p', str(record['port']), '-l', record['username'], record['address'], remote]
                # Windows OpenSSH exits 255 before logging if PROGRAMDATA is absent.
                # -F NUL still disables all user/system ssh_config consumption.
                env = {k: v for k,v in os.environ.items() if k.upper() in {'SYSTEMROOT','WINDIR','TEMP','TMP','PROGRAMDATA'}}
            lease.job = _WindowsJob()
            process = lease.process = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=env, shell=False, creationflags=subprocess.CREATE_NO_WINDOW | 0x00000004)
            event['local_pid'] = process.pid
            if wsl is not None:wsl.started=True
            lease.job.assign(process.pid)
            if own_cancel.is_set() or (cancel and cancel.is_set()):
                raise RemoteError('cancelled')
            _resume(process)
            for pipe, buffer, limit, ready in ((process.stdout, stdout, OUTPUT_LIMIT if payload['action']=='editor-read' else output_limit(payload['action']), True), (process.stderr, stderr, 8192, False)):
                thread = threading.Thread(target=drain, args=(pipe,buffer,limit,ready), daemon=True)
                thread.start(); readers.append(thread)
            if wsl is not None:
                while not handshake.wait(.02):
                    if own_cancel.is_set() or cancel and cancel.is_set():raise RemoteError('cancelled')
                    if process.poll() is not None or time.monotonic()>=deadline-2:raise RemoteError('wsl_handshake_invalid')
                if not handshake_values:raise RemoteError('wsl_handshake_invalid')
                wire=wsl.accept(handshake_values[0])+wire
                event['guest_supervisor']=dict(wsl.ready)
                with self.lock:
                    if self._record(record['owner'],record['host_id'],revision,epoch,attempt is None) is not record:raise RemoteError('connection_changed')
                    if attempt is not None and record['attempt']!=attempt:raise RemoteError('connection_changed')
                if own_cancel.is_set() or cancel and cancel.is_set():raise RemoteError('cancelled')
            def write_input():
                try:process.stdin.write(wire)
                except (OSError,ValueError):pass
                finally:
                    try:process.stdin.close()
                    except (OSError,ValueError):pass
                    process.stdin=None
            writer=threading.Thread(target=write_input,daemon=True)
            submitted = saving
            writer.start();readers.append(writer)
            while process.poll() is None:
                if not submitted and (own_cancel.is_set() or (cancel and cancel.is_set())):
                    raise RemoteError('cancelled')
                if overflow.is_set():
                    raise RemoteError('remote_output_limit')
                if time.monotonic() >= deadline - 1:
                    raise RemoteError('remote_timeout')
                own_cancel.wait(.02)
            for reader in readers:
                reader.join(max(0, deadline-1-time.monotonic()))
            if not submitted and (own_cancel.is_set() or (cancel and cancel.is_set())):
                raise RemoteError('cancelled')
            if overflow.is_set() or any(r.is_alive() for r in readers):
                raise RemoteError('remote_output_limit')
            if process.returncode:
                raw = bytes(stderr)
                code = 'host_key_mismatch' if b'HOST IDENTIFICATION HAS CHANGED' in raw or b'Host key verification failed' in raw else 'remote_connection_failed'
                raise RemoteError(code)
            try:
                value = decode(payload, bytes(stdout), captured_home)
            except ProtocolInvalid:
                raise RemoteError('remote_protocol_invalid')
            if wsl is not None:
                wsl.verify()
                if payload['action']=='home' and 'result' in value:
                    if value['result']['uid']!=wsl.ready['uid']:raise RemoteError('wsl_user_changed')
                    value['result']['_wsl_identity']=[wsl.ready['boot_id'],wsl.ready['root']]
            if saving:
                if 'error' in value:
                    write_result = dict(outcome='conflict' if value['error']=='revision_conflict' else 'not_applied', applied=False, scope_current=True, reason=value['error'])
                else:
                    write_result = value['result']
                return write_result
            if 'error' in value:
                raise RemoteError(value['error'])
            return value['result']
        except RemoteError as error:
            if error.code in {'remote_connection_failed', 'host_key_mismatch', 'remote_timeout', 'remote_protocol_invalid', 'remote_output_limit', 'wsl_registration_changed', 'wsl_user_changed', 'wsl_guest_changed', 'wsl_handshake_invalid'}:
                with self.lock:
                    if record['connection_epoch'] == captured_epoch:
                        record.update(connection_epoch=None, status='disconnected', tokens={}, home=None, roots=None)
            if submitted:
                write_result = dict(outcome='unknown',applied=None,scope_current=False,reason=error.code)
                return write_result
            raise
        except (OSError, ValueError, KeyError):
            with self.lock:
                if record['connection_epoch'] == captured_epoch:
                    record.update(connection_epoch=None, status='disconnected', tokens={}, home=None, roots=None)
            if submitted:
                write_result = dict(outcome='unknown',applied=None,scope_current=False,reason='remote_protocol_failed')
                return write_result
            raise RemoteError('remote_protocol_failed') from None
        finally:
            if wsl is not None and wsl.ready is None and handshake_values:
                try:wsl.accept(handshake_values[0])  # Capture ownership only; never send a late ACK.
                except RemoteError:pass
            try:
                if lease.job is not None:
                    lease.job.close(deadline=deadline)
                    lease.job = None
                for reader in readers:
                    reader.join(max(0, deadline-time.monotonic()))
                lease.close(deadline=deadline)
                event['local_exit_confirmed'] = True
            except (FetchExitUnknown, OSError, RuntimeError):
                with self.lock:
                    self.retained.append((lease, credential_pins))
                    pins_retained = True
                if write_result is not None:
                    write_result.update(scope_current=False,cleanup='unconfirmed')
                elif submitted:
                    return dict(outcome='unknown',applied=None,scope_current=False,reason='local_exit_unconfirmed',cleanup='unconfirmed')
                else:
                    raise RemoteError('local_exit_unconfirmed') from None
            finally:
                try:
                    if not pins_retained:
                        try:
                            credential_pins.close()
                            if wsl is not None:event['guest_exit_confirmed']=wsl.exited
                        except Exception:
                            if wsl is not None:
                                with self.lock:self.retained.append((lease,credential_pins))
                            if write_result is None:raise
                            write_result.update(scope_current=False,cleanup='unconfirmed')
                finally:
                    with self.lock:
                        record['active'].discard(own_cancel)
                        self.changed.notify_all()

    def close(self):
        editor=getattr(self,'_file_editor',None)
        if editor is not None:editor.close()
        with self.lock:retained_transports=list(self.retained_transports)
        for transport in retained_transports:
            try:transport.close()
            except (RemoteError,OSError,RuntimeError):pass
        deadline = time.monotonic()+3
        with self.changed:
            self.closed = True
            for record in self.hosts.values():
                for active in record['active']:
                    active.set()
                record.update(connection_epoch=None, status='disconnected', tokens={}, attempt=None)
            while any(record['active'] for record in self.hosts.values()):
                remaining=deadline-time.monotonic()
                if remaining <= 0:
                    raise RemoteError('local_exit_unconfirmed')
                self.changed.wait(remaining)
            leases, self.retained = self.retained, []
        for lease, pins in leases:
            try:
                lease.close(deadline=time.monotonic()+2)
                pins.close()
            except (FetchExitUnknown,RemoteError):
                with self.lock:
                    self.retained.append((lease, pins))
        if self.retained:
            raise RemoteError('local_exit_unconfirmed')
