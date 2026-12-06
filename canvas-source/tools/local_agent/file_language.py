"""Project-scoped file language features using real, owned stdio LSP sessions."""
from __future__ import annotations

import atexit
from contextlib import contextmanager
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import threading
import time
from urllib.parse import urlsplit
from urllib.request import url2pathname

from .language_runtime import LanguageRuntimes
from .language_targets import LanguageTargets
from .language_status import LanguageStatus
from .language_documents import LanguageDocuments
from .language_providers import ProviderLaunch, provider, clean_environment, probe
from .language_swift import prepare_swift_workspace, swift_server, swift_sources
from .transport import StdioJsonRpcTransport, TransportError, TransportClosedError, TransportTimeoutError, RpcError, _Pending
from .text_editor_capacity import EDITOR_READ_LIMIT


LANGUAGES = {'.py': 'python', '.pyi': 'python', '.js': 'javascript', '.mjs': 'javascript',
             '.cjs': 'javascript', '.jsx': 'javascriptreact', '.ts': 'typescript', '.tsx': 'typescriptreact',
             '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.rs': 'rust', '.swift': 'swift'}
METHODS = {'definition': 'textDocument/definition', 'typeDefinition': 'textDocument/typeDefinition',
           'implementation': 'textDocument/implementation', 'references': 'textDocument/references'}
STALE_REQUEST_METHODS = ('textDocument/definition', 'textDocument/hover', 'textDocument/implementation',
                         'textDocument/references', 'textDocument/typeDefinition')
PROVIDERS = {'definition': 'definitionProvider', 'typeDefinition': 'typeDefinitionProvider',
             'implementation': 'implementationProvider', 'references': 'referencesProvider'}


def frame(message):
    data = json.dumps({'jsonrpc': '2.0', **message}, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return f'Content-Length: {len(data)}\r\n\r\n'.encode('ascii') + data


def read_frame(stream):
    length, used = None, 0
    while True:
        line = stream.readline(8193)
        if not line:
            if used:
                raise ValueError('truncated LSP header')
            return None
        used += len(line)
        if used > 8192:
            raise ValueError('oversized LSP header')
        if line == b'\r\n':
            break
        key, separator, value = line.partition(b':')
        if not separator:
            raise ValueError('invalid LSP header')
        if key.lower() == b'content-length':
            if length is not None:
                raise ValueError('duplicate LSP length')
            length = int(value.strip())
    if length is None or length <= 0:
        raise ValueError('invalid LSP length')
    data = bytearray()
    while len(data) < length:
        block = stream.read(length - len(data))
        if not block:
            raise ValueError('truncated LSP body')
        data.extend(block)
    result = json.loads(data)
    if not isinstance(result, dict) or result.get('jsonrpc') != '2.0':
        raise ValueError('invalid LSP message')
    return result


class LspTransport(StdioJsonRpcTransport):
    """LSP framing and cancellation; retain existing process-tree ownership/cleanup."""
    def __init__(self, command, *, root, initialization, options=None):
        self.root = root
        self.initialization = options.configuration if options and options.configuration else initialization
        self._wait_for_quiescence = bool(options and options.wait_for_quiescence)
        self._status_condition = threading.Condition()
        self._server_status = None
        self._status_closed = False
        self.status = LanguageStatus()
        environment = clean_environment(options.environment if options else None)
        super().__init__(command, cwd=str(options.cwd or root) if options else str(root), env=environment, stderr_limit=0)

    def _write(self, message, pending_id=None):
        data = frame(message)
        with self._lock:
            if self._terminal is not None:
                raise self._terminal
            self._outbound.put((data, pending_id))

    def request(self, method, params=None, *, timeout=30.0):
        deadline = time.monotonic() + timeout
        if timeout <= 0:
            raise TransportTimeoutError('语言服务请求已超时')
        waiter = _Pending()
        with self._lock:
            if self._terminal is not None:
                raise self._terminal
            request_id = self._next_id
            self._next_id += 1
            self._pending[request_id] = waiter
        try:
            self._write({'id': request_id, 'method': method, 'params': params}, pending_id=request_id)
        except Exception:
            with self._lock:
                self._pending.pop(request_id, None)
            raise
        if not waiter.ready.wait(max(0, deadline - time.monotonic())):
            with self._lock:
                expired = not waiter.ready.is_set()
                if expired:
                    self._pending.pop(request_id, None)
            if expired:
                try:
                    self.notify('$/cancelRequest', {'id': request_id})
                except TransportError:
                    pass  # A closed server cannot receive cancellation; preserve the timeout.
                raise TransportTimeoutError('语言服务请求已超时')
        if waiter.error is not None:
            raise waiter.error
        return waiter.result

    def _server_request(self, message):
        if 'id' not in message:
            status = message.get('params')
            self.status.notification(message.get('method'), status)
            if (self._wait_for_quiescence and message.get('method') == 'experimental/serverStatus'
                    and isinstance(status, dict) and type(status.get('quiescent')) is bool
                    and status.get('health') in ('ok', 'warning', 'error')):
                with self._status_condition:
                    self._server_status = dict(status)
                    self._status_condition.notify_all()
            return
        method, params = message['method'], message.get('params') or {}
        if method == 'workspace/configuration':
            result = [self.initialization.get(item.get('section'), {}) for item in params.get('items', [])]
        elif method == 'workspace/workspaceFolders':
            result = [{'uri': self.root.as_uri(), 'name': self.root.name}]
        elif method == 'workspace/applyEdit':
            result = {'applied': False, 'failureReason': 'Language navigation cannot modify workspace files'}
        elif method in ('client/registerCapability', 'client/unregisterCapability', 'window/workDoneProgress/create'):
            if method == 'window/workDoneProgress/create':
                self.status.create_progress(params.get('token'))
            result = None
        else:
            self.respond(message['id'], error={'code': -32601, 'message': 'Unsupported client method'})
            return
        self.respond(message['id'], result)

    def wait_quiescent(self, deadline):
        with self._status_condition:
            while True:
                if self._status_closed:
                    raise TransportClosedError('语言服务在准备完成前已关闭')
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TransportTimeoutError('语言服务仍在准备代码索引，请稍后重试')
                if self._server_status and self._server_status['quiescent']:
                    return remaining
                self._status_condition.wait(remaining)

    def _finish(self, error):
        super()._finish(error)
        with self._status_condition:
            self._status_closed = True
            self._status_condition.notify_all()

    def shutdown(self):
        deadline = time.monotonic() + 1
        try:
            self.request('shutdown', timeout=1)
            self.notify('exit', {})
            self._process.wait(timeout=max(0, deadline - time.monotonic()))
        except (OSError, subprocess.TimeoutExpired, TransportError):
            pass
        finally:
            self.close()

    def _read_stdout(self):
        failure = TransportClosedError('语言服务输出流已关闭')
        try:
            while True:
                message = read_frame(self._process.stdout)
                if message is None:
                    break
                if isinstance(message.get('method'), str):
                    self._server_request(message)
                    continue
                if 'id' not in message or not ('result' in message or isinstance(message.get('error'), dict)):
                    raise ValueError('invalid LSP response')
                with self._lock:
                    waiter = self._pending.pop(message['id'], None)
                    if waiter is None:
                        continue
                    if 'error' in message:
                        waiter.error = RpcError(message['error'].get('code'), '语言服务请求未完成')
                    else:
                        waiter.result = message['result']
                    waiter.ready.set()
        except (OSError, ValueError, TypeError, UnicodeError):
            failure = TransportError('语言服务返回了无效的 LSP 消息')
        finally:
            self._finish(failure)
            self._terminate_tree()


def trusted_command(name, root):
    found = shutil.which(name)
    if not found:
        return None
    path = Path(found).resolve()
    if not path.is_absolute() or path.is_relative_to(root) or 'node_modules' in path.parts or not path.is_file():
        return None
    return path


class LanguageSession:
    def __init__(self, command, root, initialization, *, transport_factory=LspTransport, options=None):
        self.root = root
        self.options = options
        self.lock = threading.Lock()
        self.documents = {}
        self.retained = 0
        self.active = False
        self.idle_lock = threading.Lock()
        self.closed = False
        self.timer = None
        self.last_used = time.monotonic()
        server_root = options.workspace or root if options else root
        self.rpc = transport_factory(command, root=server_root, initialization=initialization, **({'options': options} if options else {}))
        self.status = getattr(self.rpc, 'status', LanguageStatus())
        self.status.changed = self._idle
        try:
            result = self.rpc.request('initialize', {
                'processId': None, 'clientInfo': {'name': '890 Agent'}, 'rootUri': server_root.as_uri(),
                'workspaceFolders': [{'uri': server_root.as_uri(), 'name': server_root.name}],
                'initializationOptions': initialization,
                'capabilities': {'general': {'positionEncodings': ['utf-16'],
                    'staleRequestSupport': {'cancel': True, 'retryOnContentModified': list(STALE_REQUEST_METHODS)}},
                    **({'experimental': {'serverStatusNotification': True}} if options and options.wait_for_quiescence else {}),
                    'workspace': {'configuration': True, 'workspaceFolders': True, 'applyEdit': False},
                    'window': {'workDoneProgress': True},
                    'textDocument': {'definition': {'linkSupport': True}, 'typeDefinition': {'linkSupport': True},
                                     'implementation': {'linkSupport': True}, 'references': {},
                                     'hover': {'contentFormat': ['markdown', 'plaintext']}}}}, timeout=30)
            if not isinstance(result, dict) or not isinstance(result.get('capabilities'), dict):
                raise ValueError('语言服务没有返回有效能力')
            capabilities = result['capabilities']
            if capabilities.get('positionEncoding', 'utf-16') != 'utf-16':
                raise ValueError('语言服务未协商 UTF-16 坐标')
            self.kinds = [kind for kind, capability in PROVIDERS.items()
                          if capabilities.get(capability) is True or isinstance(capabilities.get(capability), dict)]
            self.hover_supported = capabilities.get('hoverProvider') is True or isinstance(capabilities.get('hoverProvider'), dict)
            self.rpc.notify('initialized', {})
            if options and options.configuration: self.rpc.notify('workspace/didChangeConfiguration', {'settings': options.configuration})
            self.status.ready(result.get('serverInfo'))
            self._idle()
        except Exception:
            expired = options and options.managed_kotlin and self._kotlin_expired()
            self.close()
            if expired: raise ExpiredLanguageRuntime('Kotlin 语言服务版本已到期') from None
            raise

    def _kotlin_expired(self):
        if getattr(self.rpc, 'returncode', None) == 7:
            return True
        state = getattr(self.options, 'state_directory', None)
        if state is None:
            return False
        try:
            with (Path(state.name) / 'system' / 'log' / 'intellij-server.log').open('rb') as log:
                log.seek(0, os.SEEK_END)
                log.seek(max(0, log.tell() - 4096))
                return b'The EAP build has expired, exiting' in log.read()
        except OSError:
            return False

    def locations(self, path, language, contents, position, kind):
        return self._document_request(path, language, contents, position, METHODS[kind],
                                      **({'context': {'includeDeclaration': False}} if kind == 'references' else {}))

    def hover(self, path, language, contents, position):
        return self._document_request(path, language, contents, position, 'textDocument/hover')

    def _document_request(self, path, language, contents, position, method, **extra):
        with self.lock:
            if self.closed:
                raise TransportClosedError('语言服务会话已关闭')
            self.last_used = time.monotonic()
            self.active = True
            self.status.request_active(True)
            try:
                uri = self._sync_document(path, language, contents)
                return self._request(method, {'textDocument': {'uri': uri}, 'position': position, **extra})
            except (ValueError, TransportError) as error:
                self.status.failed(error)
                raise
            finally:
                self.active = False
                self.status.request_active(False)

    def _sync_document(self, path, language, contents):
        uri = path.as_uri()
        for old, document in list(self.documents.items()):
            if old != uri and not document['editors']:
                self.documents.pop(old)
                self.rpc.notify('textDocument/didClose', {'textDocument': {'uri': old}})
        document = self.documents.get(uri)
        if document is None:
            self.documents[uri] = {'contents': contents, 'version': 1, 'editors': set()}
            self.rpc.notify('textDocument/didOpen', {'textDocument': {'uri': uri, 'languageId': language, 'version': 1, 'text': contents}})
        elif document['contents'] != contents:
            document['contents'], document['version'] = contents, document['version'] + 1
            self.rpc.notify('textDocument/didChange', {'textDocument': {'uri': uri, 'version': document['version']}, 'contentChanges': [{'text': contents}]})
        self._idle()
        return uri

    def retain_document(self, path, language, contents):
        with self.lock:
            if self.closed:
                raise TransportClosedError('语言服务会话已关闭')
            uri = self._sync_document(path, language, contents)
            editor = object()
            self.documents[uri]['editors'].add(editor)
            self.retained += 1
            self._idle()
        return uri, editor

    def update_document(self, lease, path, language, contents):
        with self.lock:
            uri, editor = lease
            if self.closed or editor not in self.documents.get(uri, {}).get('editors', ()):
                return
            self._sync_document(path, language, contents)

    def release_document(self, lease):
        with self.lock:
            uri, editor = lease
            document = self.documents.get(uri)
            if self.closed or not document or editor not in document['editors']:
                return
            document['editors'].remove(editor)
            self.retained -= 1
            if not document['editors']:
                self.documents.pop(uri)
                self.rpc.notify('textDocument/didClose', {'textDocument': {'uri': uri}})
            self._idle()

    def _request(self, method, params):
        for attempt in range(2):
            deadline = time.monotonic() + 30
            if self.options and self.options.wait_for_quiescence:
                self.rpc.wait_quiescent(deadline)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TransportTimeoutError('语言服务请求已超时')
            try:
                return self.rpc.request(method, params, timeout=remaining)
            except RpcError as error:
                if attempt or error.code != -32801 or method not in STALE_REQUEST_METHODS:
                    raise

    def _idle(self):
        with self.idle_lock:
            self.last_used = time.monotonic()
            if self.timer:
                self.timer.cancel()
                self.timer = None
            if self.closed or self.retained or self.active or self.status.snapshot()['state'] == 'busy':
                return
            timer = threading.Timer(120, lambda: self._expire(timer))
            self.timer = timer
            timer.daemon = True
            timer.start()

    def _expire(self, timer):
        with self.lock:
            with self.idle_lock:
                if self.timer is not timer or self.closed or self.retained or self.active or self.status.snapshot()['state'] == 'busy':
                    return
            self.close(graceful=True)

    def close(self, *, graceful=False):
        if self.closed:
            return
        self.closed = True
        if self.timer:
            self.timer.cancel()
        self.status.closed('idle-timeout' if graceful else None)
        if graceful:
            self.rpc.shutdown()
        else:
            self.rpc.close()
        state = getattr(self.options, 'state_directory', None)
        if state is not None:
            state.cleanup()


def position_in_text(contents, position, *, lines=None):
    if not isinstance(position, dict) or set(position) != {'line', 'character'}:
        raise ValueError('符号位置无效')
    line, character = position['line'], position['character']
    if type(line) is not int or type(character) is not int or line < 0 or character < 0:
        raise ValueError('符号位置无效')
    if lines is None:
        lines = contents.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    if line >= len(lines) or character > len(lines[line].encode('utf-16-le')) // 2:
        raise ValueError('符号位置超出当前文件')
    # A UTF-16 offset may not split a surrogate pair.
    try:
        lines[line].encode('utf-16-le')[:character * 2].decode('utf-16-le')
    except UnicodeError:
        raise ValueError('符号位置位于不完整字符中') from None
    return {'line': line, 'character': character}


class ExpiredLanguageRuntime(ValueError):
    pass


def hover_value(response, contents, position):
    """Normalize LSP MarkedString/MarkupContent like the native hover manager."""
    if response is None:
        return None
    if not isinstance(response, dict):
        raise ValueError('语言服务返回的悬浮信息无效')

    def fenced(text):
        text = text.strip()
        matches = list(re.finditer(r'```[^\n]*\n([\s\S]*?)\n```', text))
        current = matches[0] if matches else None
        for match in matches[1:]:
            if text[current.end():match.start()].strip():
                break
            current = match
        if current is None:
            return text, None
        documentation = re.sub(r'^---(?:\r?\n|$)', '', text[current.end():].strip()).strip()
        return current.group(1).strip(), documentation or None

    value = response.get('contents')
    if isinstance(value, list):
        pieces = []
        for item in value:
            if isinstance(item, str):
                pieces.append(item)
            elif isinstance(item, dict) and isinstance(item.get('language'), str) and isinstance(item.get('value'), str):
                pieces.append('```' + item['language'] + '\n' + item['value'] + '\n```')
            else:
                raise ValueError('语言服务返回的悬浮内容无效')
        joined = '\n\n'.join(pieces)
        signature, documentation = fenced(joined) if '```' in joined else (pieces[0] if pieces else '', '\n\n'.join(pieces[1:]) or None)
    elif isinstance(value, str):
        signature, documentation = fenced(value) if value.lstrip().startswith('```') else (value, None)
    elif isinstance(value, dict) and isinstance(value.get('value'), str):
        signature, documentation = fenced(value['value']) if value.get('kind') in ('markdown', 'plaintext') else (value['value'], None)
    else:
        raise ValueError('语言服务返回的悬浮内容无效')
    region = response.get('range')
    if region is None:
        region = {'start': position, 'end': position}
    start = position_in_text(contents, region['start'])
    end = position_in_text(contents, region['end'])
    if (end['line'], end['character']) < (start['line'], start['character']):
        raise ValueError('语言服务返回的悬浮范围无效')
    return {'signature': signature, 'documentation': documentation, 'range': {'start': start, 'end': end}}


class FileLanguage:
    hover_shapes = ({'path', 'contents', 'position'}, {'target', 'contents', 'position'})
    hover_scope_fields = {'expected_root', 'root_id', 'expected_roots_revision'}

    def __init__(self, workspace, *, runtimes=None, session_factory=LanguageSession):
        self.workspace = workspace
        self.runtimes = runtimes or LanguageRuntimes()
        self.targets = LanguageTargets(workspace, self.runtimes)
        self.session_factory = session_factory
        self.lock = threading.RLock()
        self.sessions = {}
        self.closed = False
        self.documents = LanguageDocuments(self)
        atexit.register(self.close)

    def _provider(self, root, language):
        if language == 'python':
            try:
                directory = self.runtimes.get_root('python')
            except (OSError, ValueError):
                directory = None
            executable = directory / ('ty.exe' if os.name == 'nt' else 'ty') if directory else trusted_command('ty', root)
            if executable and (directory is not None or not executable.resolve().is_relative_to(root)) and executable.suffix.lower() not in ('.cmd', '.bat'):
                return [str(executable), 'server'], {'untrustedWorkspace': True}
        elif language in LANGUAGES.values():
            return provider(language, root, self.runtimes, trusted_command, product_root=getattr(self.workspace.service, 'root', None))
        return None

    @contextmanager
    def _file(self, owner, project_id, relative, target=None, expected_root=None, root_id=None, expected_roots_revision=None, *, loading=True):
        if target is not None:
            if any(value is not None for value in (expected_root, root_id, expected_roots_revision)):
                raise ValueError('定义目标使用原始授权，不能另选目录。')
            with self.targets.bound_document(owner, project_id, target, loading=loading) as (binding, path, public_path):
                yield binding, path, LANGUAGES.get(path.suffix.lower()), public_path
            return
        with self.workspace.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            path = self.workspace.resolve(binding.root, relative)
            self.workspace._read(path, binding.root, limit=EDITOR_READ_LIMIT if loading else None)  # Same text/size/link boundary as the editor.
            yield binding, path, LANGUAGES.get(path.suffix.lower()), path.relative_to(binding.root).as_posix()

    def _scope_revision(self, binding):
        return binding.scope.revision if binding is not None and binding.modern else None

    def _session(self, owner, project_id, root, language, path=None, binding=None):
        if language is None:
            return None
        family = 'typescript' if language in ('javascript','javascriptreact','typescript','typescriptreact') else language
        scope_revision = self._scope_revision(binding)
        key = (owner, project_id, str(root), family, scope_revision)
        sources = swift_sources(root, path) if os.name == 'nt' and language == 'swift' and path else ()
        with self.lock:
            if self.closed:
                return None
            now = time.monotonic()
            for old, session in list(self.sessions.items()):
                ended = getattr(getattr(session, 'rpc', None), 'returncode', None)
                if getattr(getattr(session, 'options', None), 'managed_kotlin', False) and ended == 7: self.runtimes.mark_expired('kotlin')
                module_changed = old == key and language == 'swift' and getattr(getattr(session, 'options', None), 'swift_sources', ()) != sources
                idle = (now - session.last_used > 120 and not getattr(session, 'retained', 0) and not getattr(session, 'active', False)
                        and (not getattr(session, 'status', None) or session.status.snapshot()['state'] != 'busy'))
                if module_changed or session.closed or ended is not None or idle or old[:2] == key[:2] and (old[4] != key[4] or scope_revision is None and old[2] != key[2]):
                    self.sessions.pop(old).close()
            if key in self.sessions:
                self.sessions[key].last_used = now
                return self.sessions[key]
            try:
                provider = self._provider(root, language)
                if not provider:
                    return None
                if isinstance(provider, ProviderLaunch):
                    if sources:
                        prepare_swift_workspace(provider, root, sources, probe)
                    session = self.session_factory(provider.command, root, provider.initialization, options=provider)
                    self.targets.authorize_libraries(owner, project_id, root, provider.libraries)
                else: session = self.session_factory(provider[0], root, provider[1])
                self.sessions[key] = session
                return session
            except (OSError, ValueError, TransportError) as error:
                if isinstance(error, ExpiredLanguageRuntime): self.runtimes.mark_expired('kotlin')
                return None

    def capabilities(self, owner, project_id, relative, target=None, expected_root=None, root_id=None, expected_roots_revision=None):
        with self._file(owner, project_id, relative, target, expected_root, root_id, expected_roots_revision) as (binding, path, language, public_path):
            root = binding.root
            session = self._session(owner, project_id, root, language, path, binding)
            failure = None
            if session is not None:
                try:
                    self.documents.restore(session)
                except (ValueError, TransportError) as error:
                    with self.lock:
                        for key, current in list(self.sessions.items()):
                            if current is session:
                                self.sessions.pop(key).close()
                    session = None
                    failure = 'timeout' if isinstance(error, TransportTimeoutError) else 'error'
            reason = ''
            if not session:
                if language == 'kotlin' and 'kotlin' in self.runtimes.expired:
                    reason = 'Kotlin 语言服务版本已到期，请更新工作台的语言服务。'
                elif language == 'swift' and os.name == 'nt' and not swift_server(root, trusted_command):
                    reason = '未找到 SourceKit-LSP。安装 Swift 官方 Windows 工具链后可使用代码导航，当前文件可继续编辑。'
                else:
                    reason = '当前语言服务暂不可用；文件编辑仍可继续。'
            return binding.fields({'available': session is not None, 'path': public_path, 'languageId': language,
                    'locationKinds': session.kinds if session else [], 'hover': bool(session and getattr(session, 'hover_supported', False)),
                    'status': failure or ('success' if session else 'unsupported' if language is None else 'unavailable'), 'reason': reason})

    def hover(self, owner, project_id, data):
        if not isinstance(data, dict) or set(data) - self.hover_scope_fields not in self.hover_shapes:
            raise ValueError('语言悬浮请求参数无效')
        contents = data['contents']
        if not isinstance(contents, str) or '\0' in contents:
            raise ValueError('当前文件内容无效')
        contents.encode('utf-8')
        position = position_in_text(contents, data['position'])
        with self._file(owner, project_id, data.get('path'), data.get('target'), data.get('expected_root'), data.get('root_id'), data.get('expected_roots_revision'), loading=False) as (binding, path, language, public_path):
            session = self._session(owner, project_id, binding.root, language, path, binding)
            if session is None or not getattr(session, 'hover_supported', False):
                return binding.fields({'available': False, 'path': public_path, 'status': 'unavailable' if language and session is None else 'unsupported', 'hover': None})
            try:
                self.documents.restore(session)
                response = session.hover(path, language, contents, position)
                value = hover_value(response, contents, position)
            except (ValueError, KeyError, TypeError, TransportError) as error:
                if getattr(getattr(session, 'options', None), 'managed_kotlin', False) and getattr(session.rpc, 'returncode', None) == 7:
                    self.runtimes.mark_expired('kotlin')
                with self.lock:
                    for key, current in list(self.sessions.items()):
                        if current is session:
                            self.sessions.pop(key).close()
                return binding.fields({'available': False, 'path': public_path, 'status': 'timeout' if isinstance(error, TransportTimeoutError) else 'error', 'hover': None})
            return binding.fields({'available': True, 'path': public_path, 'status': 'success', 'hover': value})

    def locations(self, owner, project_id, data):
        if not isinstance(data, dict) or set(data) - {'expected_root', 'root_id', 'expected_roots_revision'} not in ({'path', 'contents', 'position', 'kind'}, {'target', 'contents', 'position', 'kind'}) or not isinstance(data['kind'], str) or data['kind'] not in METHODS:
            raise ValueError('语言导航请求参数无效')
        contents = data['contents']
        if not isinstance(contents, str) or '\0' in contents:
            raise ValueError('当前文件内容无效或过大')
        contents.encode('utf-8')
        position = position_in_text(contents, data['position'])
        with self._file(owner, project_id, data.get('path'), data.get('target'), data.get('expected_root'), data.get('root_id'), data.get('expected_roots_revision'), loading=False) as (binding, path, language, public_path):
            root = binding.root
            session = self._session(owner, project_id, root, language, path, binding)
            if session is None or data['kind'] not in session.kinds:
                return binding.fields({'available': False, 'locations': [], 'reason': '当前语言服务不支持此导航。'})
            try:
                self.documents.restore(session)
                result = session.locations(path, language, contents, position, data['kind'])
            except (ValueError, TransportError):
                if getattr(getattr(session, 'options', None), 'managed_kotlin', False) and getattr(session.rpc, 'returncode', None) == 7: self.runtimes.mark_expired('kotlin')
                with self.lock:
                    for key, current in list(self.sessions.items()):
                        if current is session:
                            self.sessions.pop(key).close()
                return binding.fields({'available': False, 'locations': [], 'reason': '语言服务请求未完成，请稍后重试。'})
            with self.targets.result_scope(session):
                locations = []
                # Reuse consecutive references without retaining every target file.
                document_uri, document_cache = None, None
                for item in result if isinstance(result, list) else [result] if isinstance(result, dict) else []:
                    if not isinstance(item, dict):
                        continue
                    uri, region = item.get('targetUri', item.get('uri')), item.get('targetSelectionRange', item.get('range'))
                    try:
                        document = document_cache if uri == document_uri else None
                        if document is None:
                            parsed = urlsplit(uri)
                            if parsed.scheme != 'file' or parsed.netloc or parsed.query or parsed.fragment:
                                continue
                            uri_path = parsed.path
                            if os.name == 'nt' and len(uri_path) >= 6 and uri_path[0] == '/' and uri_path[1] in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ' and uri_path[2:6].lower() == '%3a/':
                                uri_path = uri_path[:2] + ':' + uri_path[5:]
                            target = Path(url2pathname(uri_path)).resolve()
                            document = {}
                            if not target.is_relative_to(root):
                                def check(text, point):
                                    if 'lines' not in document:
                                        document['lines'] = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
                                    return position_in_text(text, point, lines=document['lines'])
                                template = self.targets.offer(owner, project_id, root, session, target, region, check, contents if target == path else None, binding=binding)
                            else:
                                relative = target.relative_to(root).as_posix()
                                resolved = self.workspace.resolve(root, relative)
                                text = contents if resolved == path else self.workspace._read(resolved, root, limit=EDITOR_READ_LIMIT)['content']
                                document['lines'] = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
                                template = {'path': relative}
                            document['template'] = {key: value for key, value in template.items() if key != 'range'}
                            document_uri, document_cache = uri, document
                        start = position_in_text('', region['start'], lines=document['lines'])
                        end = position_in_text('', region['end'], lines=document['lines'])
                        if (end['line'], end['character']) < (start['line'], start['character']):
                            continue
                        record = {**document['template'], 'range': {'start': start, 'end': end}}
                        locations.append(binding.fields(record))
                    except (OSError, ValueError, KeyError, TypeError, AttributeError):
                        continue  # Invalid, inaccessible or not-authorized targets never gain a grant.
                return binding.fields({'available': True, 'locations': locations})

    def close(self):
        atexit.unregister(self.close)
        self.documents.stop()
        with self.lock:
            self.closed = True
            sessions, self.sessions = list(self.sessions.values()), {}
        for session in sessions:
            session.close()
        self.documents.close()
        self.targets.close()
