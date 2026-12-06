"""Exact LSP-result grants; ordinary project file routes keep their boundary."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import secrets
import stat
import sysconfig
import threading
import time

from .artifact_access import validate_local_artifact, file_identity, open_registered_file
from .workspace import WorkspaceConflict
from .text_editor_capacity import EDITOR_READ_LIMIT, loaded_state

SOURCE_EXTENSIONS = {'.py', '.pyi', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.java', '.kt', '.kts', '.rs', '.swift', '.h'}


class TargetWritePermissionError(PermissionError):
    """A known native write denial with a safe, specific user-facing reason."""


@contextmanager
def open_target(path, identity, writable=False):
    if not writable:
        with open_registered_file(path, identity) as stream:
            yield stream
        return
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        import msvcrt
        api = ctypes.WinDLL('kernel32', use_last_error=True)
        api.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        api.CreateFileW.restype = wintypes.HANDLE
        api.CloseHandle.argtypes = [wintypes.HANDLE]; api.CloseHandle.restype = wintypes.BOOL
        api.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
        api.GetFinalPathNameByHandleW.restype = wintypes.DWORD
        # Existing file only; no write/delete sharing; no final symlink following.
        handle = api.CreateFileW('\\\\?\\' + str(path), 0xC0000000, 1, None, 3, 0x00200000, None)
        if handle == ctypes.c_void_p(-1).value:
            code = ctypes.get_last_error()
            if code in (5, 32, 33):
                reason = ('当前外部文件没有可用的写入权限' if code == 5
                          else '当前外部文件被其他程序占用，暂时无法写入')
                raise TargetWritePermissionError(None, reason, None, code)
            raise ctypes.WinError(code)
        try:
            buffer = ctypes.create_unicode_buffer(32768)
            length = api.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
            final = buffer.value[4:] if buffer.value.startswith('\\\\?\\') else buffer.value
            if not 0 < length < len(buffer) or os.path.normcase(final) != os.path.normcase(str(path)):
                raise ValueError('定义目标路径已改变')
            fd = msvcrt.open_osfhandle(handle, os.O_RDWR | os.O_BINARY); handle = None
        finally:
            if handle is not None: api.CloseHandle(handle)
    else:
        fd = os.open(path, os.O_RDWR | getattr(os, 'O_NOFOLLOW', 0))
    with os.fdopen(fd, 'r+b') as stream:
        details = os.fstat(stream.fileno())
        if not stat.S_ISREG(details.st_mode) or details.st_nlink != 1 or file_identity(details) != identity:
            raise WorkspaceConflict('定义目标已改变，请重新跳转后编辑。')
        if file_identity(validate_local_artifact(path).stat()) != identity:
            raise WorkspaceConflict('定义目标路径已改变，请重新跳转。')
        yield stream


class LanguageTargets:
    HISTORY_LIMIT = 1024

    def __init__(self, workspace, runtimes, *, validator=validate_local_artifact, opener=open_target, clock=time.monotonic):
        self.workspace, self.runtimes, self.validator, self.opener, self.clock = workspace, runtimes, validator, opener, clock
        self.records, self.lock, self.library_roots = {}, threading.RLock(), {}
        self.result_sets, self.active_results, self.result_serial = {}, {}, 0
        self.target_leases = {}
        self.result_local = threading.local()

    def _prune(self):
        now = self.clock()
        self.records = {key: value for key, value in self.records.items() if key in self.target_leases or now - value['touched'] < 3600}
        self.result_sets = {session: (serial, tokens & self.records.keys()) for session, (serial, tokens) in self.result_sets.items()
                            if not session.closed}
        protected = set(self.target_leases).union(*(tokens for _, tokens in self.result_sets.values()), *self.active_results.values())
        history = sorted((value['touched'], token) for token, value in self.records.items() if token not in protected)
        for _, token in history[:max(0, len(history) - self.HISTORY_LIMIT)]:
            self.records.pop(token)

    @contextmanager
    def result_scope(self, session):
        # Retain the current result for each live provider, not an unbounded query history.
        # FileLanguage bounds live providers; ordinary inactive targets keep their LRU bound.
        with self.lock:
            self._prune()
            self.result_serial += 1
            serial, tokens = self.result_serial, set()
            self.active_results[serial] = tokens
        previous = getattr(self.result_local, 'tokens', None)
        self.result_local.tokens = tokens
        try:
            yield
            with self.lock:
                if not session.closed and serial > self.result_sets.get(session, (0,))[0]:
                    self.result_sets[session] = (serial, tokens)
        finally:
            self.result_local.tokens = previous
            with self.lock:
                self.active_results.pop(serial, None)
                self._prune()

    def _retain_result(self, token):
        tokens = getattr(self.result_local, 'tokens', None)
        if tokens is not None:
            tokens.add(token)
        else:
            self._prune()

    @contextmanager
    def retain_target(self, owner, project_id, token):
        # A live editor owns this lease; the caller must close it with the editor.
        # Do not retain the record lock or bypass normal read/write authorization.
        retained = False
        try:
            with self._bound(owner, project_id, token):
                self.target_leases[token] = self.target_leases.get(token, 0) + 1
                retained = True
            yield
        finally:
            if retained:
                with self.lock:
                    remaining = self.target_leases.get(token, 0) - 1
                    if remaining > 0:
                        self.target_leases[token] = remaining
                    else:
                        self.target_leases.pop(token, None)
                        if token in self.records:
                            self.records[token]['touched'] = self.clock()
                    self._prune()

    def authorize_libraries(self, owner, project_id, root, paths):
        # Called only after a trusted provider is successfully initialized.
        # No HTTP field, LSP server request or source file can supply these roots.
        info=root.stat();key=(owner,project_id,str(root),info.st_dev,info.st_ino)
        with self.lock:
            self.library_roots[key]=list(dict.fromkeys([*self.library_roots.get(key,[]),*(Path(path).resolve() for path in paths if Path(path).is_dir())]))

    def allowed_roots(self, owner, project_id, root=None):
        # Only already-authorized project roots and trusted runtime/library roots.
        # Project text and client JSON cannot supply an external read root.
        record = self.workspace.service.project_store(owner).get(project_id)
        values = [record['path'], *(record.get('workspace_roots') or [])]
        values += [sysconfig.get_path(name) for name in ('stdlib', 'purelib', 'platlib')]
        values.append(str(self.runtimes.root))
        root=self.workspace.root(owner,project_id) if root is None else root;info=root.stat()
        values += self.library_roots.get((owner,project_id,str(root),info.st_dev,info.st_ino),[])
        return [Path(value).resolve() for value in values if value and Path(value).is_dir()]

    def _snapshot(self, path, *, loading=True):
        path = self.validator(path); identity = file_identity(path.stat())
        if loading and identity['st_size'] > EDITOR_READ_LIMIT: raise ValueError('定义目标超过当前编辑器的 20 MiB 文本限制')
        with self.opener(path, identity) as stream:
            raw = stream.read(EDITOR_READ_LIMIT + 1 if loading else -1)
        if (loading and len(raw) > EDITOR_READ_LIMIT) or b'\0' in raw: raise ValueError('定义目标不是受支持的文本文件')
        encoding = 'utf-8-sig' if raw.startswith(b'\xef\xbb\xbf') else 'utf-8'
        try: content = raw.decode(encoding)
        except UnicodeError: raise ValueError('定义目标不是 UTF-8 文本文件') from None
        # Windows os.access alone does not check the file's ACL. A no-write open
        # under the same exact-file identity determines the current editability.
        try:
            with self.opener(path, identity, True): pass
            read_only = False
        except (OSError, ValueError):
            read_only = True
        return {'content': content, 'revision': hashlib.sha256(raw).hexdigest(), 'encoding': encoding, 'size': len(raw),
                'identity': identity, **(loaded_state(len(raw), permission_readonly=read_only) if loading else
                                        {'readOnly': read_only, 'readOnlyReason': 'permission' if read_only else None})}

    def offer(self, owner, project_id, root, session, path, region, position_check, contents=None, binding=None):
        if path.suffix.lower() not in SOURCE_EXTENSIONS or not any(path.is_relative_to(item) for item in self.allowed_roots(owner, project_id, root)):
            raise ValueError('此定义目标不在该项目已授权的工作区或语言库目录中')
        path = self.validator(path)
        snapshot = self._snapshot(path, loading=contents is None)
        text = snapshot['content'] if contents is None else contents
        start, end = position_check(text, region['start']), position_check(text, region['end'])
        if (start['line'], start['character']) > (end['line'], end['character']): raise ValueError('定义目标范围无效')
        with self.lock:
            now = self.clock()
            if getattr(self.result_local, 'tokens', None) is None:
                self._prune()
            identity = root.stat()
            root_id, file_id = (identity.st_dev, identity.st_ino), (snapshot['identity']['st_dev'], snapshot['identity']['st_ino'])
            scope = binding.fields({}) if binding is not None else {}
            existing = next((record for record in self.records.values() if (record['target'] in self.target_leases or now - record['touched'] < 3600) and record['owner'] == owner and record['project_id'] == project_id
                             and record.get('scope', {}) == scope and record['root'] == root and record['root_identity'] == root_id and record['absolute'] == path and record['file_id'] == file_id), None)
            if existing:
                existing['touched'], existing['session'] = now, session
                self._retain_result(existing['target'])
                return {'path': existing['path'], 'target': existing['target'], 'displayPath': str(path), 'range': {'start': start, 'end': end}}
            token = secrets.token_urlsafe(32)
            record = {'owner': owner, 'project_id': project_id, 'root': root, 'root_identity': (identity.st_dev, identity.st_ino),
                      'session': session, 'absolute': path, 'file_id': file_id, 'scope': scope,
                      'path': '.890-language-target/' + token + '/' + path.name, 'target': token, 'touched': now}
            self.records[token] = record
            self._retain_result(token)
        return {'path': record['path'], 'target': token, 'displayPath': str(path), 'range': {'start': start, 'end': end}}

    def _binding(self, owner, project_id, record, *, write=False):
        scope = record.get('scope', {})
        return self.workspace.file_binding(owner, project_id, str(record['root']), scope.get('root_id'), scope.get('roots_revision'), write=write)

    @contextmanager
    def _bound(self, owner, project_id, token, *, write=False):
        if not isinstance(token, str) or not 32 <= len(token) <= 80: raise ValueError('定义目标凭据无效')
        with self.lock:
            record = self.records.get(token)
            if (not record or record['owner'] != owner or record['project_id'] != project_id or
                    self.clock() - record['touched'] >= 3600 and token not in self.target_leases):
                raise ValueError('定义目标凭据已失效，请重新跳转。')
            with self._binding(owner, project_id, record, write=write) as binding:
                root = binding.root; info = root.stat()
                if root != record['root'] or (info.st_dev, info.st_ino) != record['root_identity']:
                    raise ValueError('项目根目录已改变，请重新跳转。')
                path = self.validator(record['absolute']); info = path.stat()
                if (info.st_dev, info.st_ino) != record['file_id'] or not any(path.is_relative_to(item) for item in self.allowed_roots(owner, project_id, root)):
                    raise ValueError('定义目标或目录授权已改变，请重新跳转。')
                record['touched'] = self.clock()
                yield record, binding

    def _resolve(self, owner, project_id, token):
        with self._bound(owner, project_id, token) as (record, _):
            return record

    def _public(self, record, snapshot):
        return {key: value for key, value in snapshot.items() if key != 'identity'} | {
            'path': record['path'], 'target': record['target'], 'displayPath': str(record['absolute']), 'name': record['absolute'].name, **record.get('scope', {})}

    def read(self, owner, project_id, token):
        with self._bound(owner, project_id, token) as (record, _):
            return self._public(record, self._snapshot(record['absolute']))

    @contextmanager
    def bound_document(self, owner, project_id, token, *, loading=True):
        with self.lock:
            record = self._resolve(owner, project_id, token)
        with self._binding(owner, project_id, record) as binding:
            with self.lock:
                record = self._resolve(owner, project_id, token)
                self._snapshot(record['absolute'], loading=loading)
            # Provider initialization may authorize libraries under this lock.
            # Retain the directory grant, not the target-record lock, across LSP.
            yield binding, record['absolute'], record['path']

    def document(self, owner, project_id, token):
        with self.bound_document(owner, project_id, token) as (binding, path, public_path):
            return binding.root, path, public_path

    def open_default(self, owner, project_id, token):
        from .file_open_with import available, dispatch
        with self._bound(owner, project_id, token, write=True) as (record, binding):
            if not available(): raise ValueError('此系统暂不支持默认应用打开。')
            path = record['absolute']; snapshot = self._snapshot(path)
            with self.opener(path, snapshot['identity']) as source:
                binding.verify()
                if file_identity(os.fstat(source.fileno())) != snapshot['identity']:
                    raise WorkspaceConflict('定义目标在打开前已改变，请重新跳转。')
                try:
                    dispatch({'id': 'systemDefault', 'command': 'system-default'}, path)
                except OSError:
                    raise ValueError('无法打开定义目标，请确认已安装该文件类型的默认应用。') from None
            return binding.write_result({'state': 'requested', 'path': record['path'], 'target': token, 'name': path.name})

    def save(self, owner, project_id, token, content, revision):
        if not isinstance(content, str) or not isinstance(revision, str): raise ValueError('保存请求无效')
        with self._bound(owner, project_id, token, write=True) as (record, binding):
            path = record['absolute']; before = self._snapshot(path, loading=False)
            if before['readOnly']: raise ValueError('此定义目标当前没有写入权限')
            if before['revision'] != revision: raise WorkspaceConflict('定义目标已在别处修改，请重新读取后合并。')
            raw = content.encode(before['encoding'])
            if '\0' in content: raise ValueError('仅支持不含空字符的 UTF-8 文本文件')
            with self.opener(path, before['identity'], True) as stream:
                original = stream.read()
                if hashlib.sha256(original).hexdigest() != revision: raise WorkspaceConflict('定义目标在保存前已改变。')
                binding.verify()
                try:
                    stream.seek(0); stream.write(raw); stream.truncate(); stream.flush(); os.fsync(stream.fileno())
                except BaseException:
                    # Retain the same exclusive handle while restoring a failed write.
                    stream.seek(0); stream.write(original); stream.truncate(); stream.flush(); os.fsync(stream.fileno())
                    raise
            snapshot = ({**before, 'content': content, 'revision': hashlib.sha256(raw).hexdigest(), 'size': len(raw)}
                        if binding.modern else self._snapshot(path, loading=False))
            return binding.write_result(self._public(record, snapshot))

    def close(self):
        with self.lock:
            self.records.clear(); self.library_roots.clear(); self.result_sets.clear(); self.active_results.clear(); self.target_leases.clear()
