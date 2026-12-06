"""Ephemeral, owner-scoped HTML resource sessions; no app/API proxy."""
from __future__ import annotations

import copy
import hashlib
import io
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import threading
import time
from urllib.parse import quote, unquote, urljoin, urlsplit

from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .workspace import ProjectWorkspace, WorkspaceConflict

ENABLED = True  # Active HTML policy and app boundary verified in the browser acceptance gate.
HOST_SUFFIX = '.890-preview.localhost'
LEASE_SECONDS = 300
RECEIPT_SECONDS = 900
RESOURCE_LIMIT = 50 * 1024 * 1024
GENERATION_LIMIT = 200 * 1024 * 1024
MIME = {'.html': 'text/html', '.htm': 'text/html', '.css': 'text/css',
        '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
        '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
        '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
        '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
        '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
        '.txt': 'text/plain', '.csv': 'text/csv', '.mp4': 'video/mp4', '.webm': 'video/webm',
        '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg'}


def _id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', value):
        raise ValueError('预览请求标识无效。')
    return value


def _can_open_external():
    return os.name == 'nt' and callable(getattr(os, 'startfile', None))


def _address_text(value):
    if not isinstance(value, str) or not value or len(value) > 16384 or re.search(r'[\x00-\x1f\x7f]', value):
        raise ValueError('请输入有效的本地 HTML 地址。')
    return value


def _url_parts(value):
    # urlsplit silently strips some controls; reject them before parsing. Paths
    # are decoded exactly once, whereas query/fragment retain valid escapes.
    _address_text(value)
    if re.search(r'%(?![0-9a-fA-F]{2})', value):
        raise ValueError('地址包含无效的百分号编码。')
    parsed = urlsplit(value)
    if parsed.username is not None or parsed.password is not None or '\\' in parsed.path:
        raise ValueError('地址格式无效。')
    if re.search(r'%(?:2f|5c)', parsed.path, re.I):
        raise ValueError('地址不能使用编码后的路径分隔符。')
    path = unquote(parsed.path, encoding='utf-8', errors='strict')
    if re.search(r'[\x00-\x1f\x7f]', path):
        raise ValueError('地址路径无效。')
    safe = "/?:@!$&'()*+,;=-._~%"
    suffix = ('?' + quote(parsed.query, safe=safe) if parsed.query else '')
    suffix += '#' + quote(parsed.fragment, safe=safe) if parsed.fragment else ''
    return parsed, path, suffix


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = False


class _SnapshotReader(io.BytesIO):
    def __init__(self, contents, original):
        super().__init__(contents)
        self.original = original

    def close(self):
        try:
            super().close()
        finally:
            self.original.close()


class _Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def log_message(self, *args):
        pass  # URLs contain temporary capabilities.

    def do_GET(self):
        self.server.previews.deliver(self, False)

    def do_HEAD(self):
        self.server.previews.deliver(self, True)

    def do_POST(self):
        self.send_error(405)

    do_PUT = do_POST
    do_DELETE = do_POST
    do_OPTIONS = do_POST


class HtmlPreviewSessions:
    def __init__(self, authorize, *, clock=time.monotonic, wall=time.time):
        self.authorize = authorize
        self.clock, self.wall = clock, wall
        self.lock = threading.RLock()
        self.sessions, self.requests, self.hosts = {}, {}, {}
        self.server = self.thread = self.sweeper = None
        self.closed = threading.Event()

    def _start(self):
        if self.closed.is_set():
            raise ValueError('HTML 预览服务正在关闭。')
        if self.server is not None:
            return
        server = _Server(('127.0.0.1', 0), _Handler)
        server.previews = self
        thread = None
        try:
            thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .1}, daemon=True, name='html-preview-resources')
            thread.start()
            self.server, self.thread = server, thread
            self.sweeper = threading.Thread(target=self._sweep, daemon=True, name='html-preview-expiry')
            self.sweeper.start()
        except BaseException:
            if thread is not None and thread.is_alive():
                server.shutdown()
                thread.join(2)
            server.server_close()
            self.server = self.thread = None
            raise

    def _sweep(self):
        while not self.closed.wait(1):
            with self.lock:
                self._expire()

    def _expire(self):
        now = self.clock()
        for session in self.sessions.values():
            for generation in session['generations'].values():
                if generation['state'] == 'open' and generation['deadline'] <= now:
                    self._revoke(generation, 'expired')
        for key, receipt in list(self.requests.items()):
            previous = self.sessions[receipt['id']]['generations'][receipt['generation']]
            if previous['state'] != 'open' and previous['ended'] + RECEIPT_SECONDS <= now:
                self.requests.pop(key)
        for identity, session in list(self.sessions.items()):
            if all(g['state'] != 'open' and g['ended'] + RECEIPT_SECONDS <= now for g in session['generations'].values()):
                for generation in session['generations'].values():
                    self.hosts.pop(generation['shell_host'], None)
                    self.hosts.pop(generation['document_host'], None)
                self.sessions.pop(identity)

    @staticmethod
    def _signature(value):
        return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def _prior(self, owner, request_id, signature):
        prior = self.requests.get((owner, request_id))
        if prior:
            if prior['signature'] != signature:
                raise WorkspaceConflict('预览请求标识已用于另一项操作。')
            session = self._session(owner, prior['id'])
            return self._public(session, session['generations'][prior['generation']])

    def _session(self, owner, identity):
        session = self.sessions.get(identity)
        if not session or session['owner'] != owner:
            raise KeyError(identity)
        return session

    def _generation(self, session, identity):
        _id(identity)
        generation = session['generations'].get(identity)
        if generation is None:
            raise KeyError(identity)
        return generation

    def _new_generation(self, session, request_id, resolved):
        self._start()
        identity = secrets.token_hex(24)
        shell = identity + '.shell' + HOST_SUFFIX
        document = identity + '.doc' + HOST_SUFFIX
        port = self.server.server_port
        generation = {'generation': identity, 'request_id': request_id, 'state': 'open',
            'deadline': self.clock() + LEASE_SECONDS, 'ended': None,
            'shell_host': shell, 'document_host': document,
            'origin': f'http://{shell}:{port}', 'document_origin': f'http://{document}:{port}',
            'resolved': resolved, 'resources': {}, 'bytes': 0, 'readers': set(), 'cancel': threading.Event(),
            'last_error': None, 'external_requests': {}, 'address_requests': {}, 'address_targets': {}}
        session['generations'][identity] = generation
        session['current'] = identity
        self.hosts[shell] = self.hosts[document] = (session['id'], identity)
        return generation

    def _public(self, session, generation):
        value = {'id': session['id'], 'generation': generation['generation'],
            'request_id': generation['request_id'], 'source': session['source'],
            'conversation_id': session['conversation_id'], 'entry_url': generation['origin'] + '/',
            'origin': generation['origin'], 'document_origin': generation['document_origin'],
            'document_url': generation['document_origin'] + '/' + quote(generation['resolved']['entry_relative'], safe='/'),
            'state': generation['state'], 'expires_at': int((self.wall() + max(0, generation['deadline'] - self.clock())) * 1000),
            'resource_scope': generation['resolved']['scope'], 'error': generation['last_error'],
            'capabilities': {'reload': True, 'history': False, 'inspect': False,
                'address_bar': session['current'] == generation['generation'] and generation['state'] == 'open',
                'external_open': _can_open_external() and session['current'] == generation['generation'] and generation['state'] == 'open'}}
        if 'render_links' in generation['resolved']:
            value['render_links'] = generation['resolved']['render_links']
        return copy.deepcopy(value)

    def create(self, owner, data, app_origin):
        if set(data) != {'request_id', 'conversation_id', 'source'}:
            raise ValueError('HTML 预览参数无效。')
        request_id = _id(data['request_id'])
        signature = self._signature({'create': data, 'app_origin': app_origin})
        with self.lock:
            self._expire()
            prior = self._prior(owner, request_id, signature)
            if prior:
                return prior
            live = [s for s in self.sessions.values() if s['generations'][s['current']]['state'] == 'open']
            if len(live) >= 12 or sum(s['owner'] == owner for s in live) >= 4 or len(self.requests) >= 512:
                raise ValueError('HTML 预览数量已达上限，请关闭不用的预览后重试。')
            resolved = self.authorize(owner, data['conversation_id'], data['source'])
            session = {'id': secrets.token_hex(24), 'owner': owner, 'source': copy.deepcopy(data['source']),
                'conversation_id': data['conversation_id'], 'app_origin': app_origin, 'generations': {}}
            generation = self._new_generation(session, request_id, resolved)
            self.sessions[session['id']] = session
            self.requests[(owner, request_id)] = {'signature': signature, 'id': session['id'],
                'generation': generation['generation'], 'expires': self.clock() + RECEIPT_SECONDS}
            return self._public(session, generation)

    def _validate(self, session, generation):
        try:
            current = self.authorize(session['owner'], session['conversation_id'], session['source'])
            if current != generation['resolved']:
                raise WorkspaceConflict('预览来源已变化，请刷新后重新打开。')
        except Exception:
            self._revoke(generation, 'failed')
            generation['last_error'] = '预览来源已变化或不再获准，请重新打开。'
            raise

    def read(self, owner, identity, generation_id):
        with self.lock:
            self._expire()
            session = self._session(owner, identity)
            generation = self._generation(session, generation_id)
            if generation['state'] == 'open':
                self._validate(session, generation)
                generation['deadline'] = self.clock() + LEASE_SECONDS
            return self._public(session, generation)

    def reload(self, owner, identity, data):
        if set(data) not in ({'expected_generation', 'request_id'}, {'expected_generation', 'request_id', 'render_id'}):
            raise ValueError('刷新预览参数无效。')
        request_id = _id(data['request_id'])
        _id(data['expected_generation'])
        signature = self._signature({'reload': identity, **data})
        with self.lock:
            self._expire()
            prior = self._prior(owner, request_id, signature)
            if prior:
                return prior
            session = self._session(owner, identity)
            old = self._generation(session, data['expected_generation'])
            if session['current'] != old['generation'] or old['state'] not in {'open', 'failed'}:
                raise WorkspaceConflict('预览代次已变化或已关闭，请重新打开。')
            if len(self.requests) >= 512 or len(session['generations']) >= 32:
                raise ValueError('预览刷新次数已达上限，请关闭后重新打开。')
            source = session['source']
            if 'render_id' in data:
                if source.get('kind') != 'direct-file':
                    raise ValueError('此预览不接受 HTML 准备标识。')
                source = {**source, 'render_id': _id(data['render_id'])}
            elif source.get('kind') == 'direct-file':
                raise ValueError('请重新准备 HTML 依赖资源后刷新。')
            resolved = self.authorize(owner, session['conversation_id'], source)
            # Project rebinding cannot be authorized merely by pressing reload.
            if resolved['binding'] != old['resolved']['binding']:
                self._revoke(old, 'failed')
                raise WorkspaceConflict('预览目录归属已变化，请重新打开。')
            generation = self._new_generation(session, request_id, resolved)
            session['source'] = source
            self._revoke(old, 'revoked')
            self.requests[(owner, request_id)] = {'signature': signature, 'id': identity,
                'generation': generation['generation'], 'expires': self.clock() + RECEIPT_SECONDS}
            return self._public(session, generation)

    def revoke(self, owner, identity, generation_id):
        with self.lock:
            session = self._session(owner, identity)
            generation = self._generation(session, generation_id)
            if generation['state'] == 'open':
                self._revoke(generation, 'revoked')
            return self._public(session, generation)

    @staticmethod
    def _address_path(generation, path, *, native=False):
        resolved = generation['resolved']
        root = Path(resolved['root']) if resolved['root'] else Path(resolved['entry']).parent
        if native:
            actual = Path(path)
            if not actual.is_absolute() or str(actual).startswith(('\\\\', '//')):
                raise ValueError('只支持已授权范围内的本机绝对路径。')
            try:
                relative = actual.relative_to(root).as_posix()
            except ValueError:
                raise ValueError('地址不在当前预览的授权目录内。') from None
        else:
            if not path.startswith('/') or path.startswith('//'):
                raise ValueError('预览地址路径无效。')
            relative = path[1:]
        # Do not resolve native paths before checking components: doing so
        # would erase evidence of a symlink/reparse point or traversal.
        validate_local_artifact(root / relative)
        actual = ProjectWorkspace.resolve(root, relative)
        if resolved['root'] is None and actual != Path(resolved['entry']):
            raise ValueError('此成果只允许打开已登记的原始文件。')
        if actual.suffix.lower() not in {'.html', '.htm'}:
            raise ValueError('地址栏只支持 HTML 文件。')
        return actual, actual.relative_to(root).as_posix()

    def resolve_address(self, owner, identity, data):
        if set(data) != {'generation', 'request_id', 'current_url', 'address'}:
            raise ValueError('地址解析参数无效。')
        generation_id, request_id = _id(data['generation']), _id(data['request_id'])
        current_url, address = _address_text(data['current_url']), _address_text(data['address'])
        signature = self._signature(data)
        with self.lock:
            self._expire()
            session = self._session(owner, identity)
            generation = self._generation(session, generation_id)
            if session['current'] != generation_id or generation['state'] != 'open' or self.closed.is_set():
                raise WorkspaceConflict('预览代次已变化或关闭，请重新打开。')
            prior = generation['address_requests'].get(request_id)
            if prior is not None and prior['signature'] != signature:
                raise WorkspaceConflict('地址请求标识已用于另一项地址。')
            if prior is None and len(generation['address_requests']) >= 256:
                raise ValueError('本代次地址请求已达上限，请关闭后重新打开预览。')
            self._validate(session, generation)
            current, current_path, _ = _url_parts(current_url)
            if current.scheme + '://' + current.netloc != generation['document_origin']:
                raise ValueError('当前页面不属于这个预览代次。')
            self._address_path(generation, current_path)
            # Windows filenames may contain literal # and %: detect absolute
            # filesystem syntax before applying URL parsing rules.
            if re.match(r'^[a-zA-Z]:[\\/]', address):
                actual, relative = self._address_path(generation, address, native=True)
                suffix = ''
            else:
                if address.startswith(('\\', '//')):
                    raise ValueError('不支持网络路径或协议相对地址。')
                parsed, path, suffix = _url_parts(address)
                if parsed.scheme == 'file':
                    if parsed.netloc not in {'', 'localhost'}:
                        raise ValueError('不支持网络文件地址。')
                    if os.name == 'nt' and re.match(r'^/[a-zA-Z]:/', path):
                        path = path[1:]
                    actual, relative = self._address_path(generation, path, native=True)
                else:
                    if parsed.scheme or parsed.netloc:
                        if parsed.scheme + '://' + parsed.netloc != generation['document_origin']:
                            raise ValueError('此地址栏不支持外部网页或其他预览。')
                    joined, path, suffix = _url_parts(urljoin(current_url, address))
                    if joined.scheme + '://' + joined.netloc != generation['document_origin']:
                        raise ValueError('地址不属于当前预览。')
                    actual, relative = self._address_path(generation, path)
            reader = None
            try:
                reader, _, _ = self._open(session, generation, '/' + quote(relative, safe='/'))
                self._validate(session, generation)
                fingerprint = copy.deepcopy(generation['resources'][relative])
                display_url = actual.as_uri() + suffix
                target = next((item for item in generation['address_targets'].values()
                    if item['display_url'] == display_url and item['fingerprint'] == fingerprint), None)
                if target is None:
                    if len(generation['address_targets']) >= 64:
                        raise ValueError('本代次地址目标已达上限，请关闭后重新打开预览。')
                    target = {'target_id': secrets.token_hex(24), 'relative': relative, 'path': str(actual),
                        'fingerprint': fingerprint, 'display_url': display_url,
                        'display_text': str(actual),
                        'navigation_url': generation['document_origin'] + '/' + quote(relative, safe='/') + suffix}
                    generation['address_targets'][target['target_id']] = target
                if prior is not None and prior['target_id'] != target['target_id']:
                    raise WorkspaceConflict('地址目标已变化，请刷新预览。')
                generation['address_requests'][request_id] = {'signature': signature, 'target_id': target['target_id']}
                return copy.deepcopy({'id': identity, 'generation': generation_id, 'request_id': request_id,
                    'source': session['source'], 'current_url': current_url,
                    **{key: target[key] for key in ('navigation_url', 'display_url', 'display_text', 'target_id')},
                    'expires_at': self._public(session, generation)['expires_at'],
                    'capabilities': {'navigate': True, 'external_open': _can_open_external()}})
            finally:
                if reader is not None:
                    reader.close()
                    generation['readers'].discard(reader)

    def open_external(self, owner, identity, data):
        if set(data) not in ({'generation', 'request_id'}, {'generation', 'request_id', 'target_id'}):
            raise ValueError('外部打开参数无效。')
        generation_id, request_id = _id(data['generation']), _id(data['request_id'])
        target_id = _id(data['target_id']) if 'target_id' in data else None
        with self.lock:
            self._expire()
            session = self._session(owner, identity)
            generation = self._generation(session, generation_id)
            prior = generation['external_requests'].get(request_id)
            if prior is not None:
                if prior.get('target_id') != target_id:
                    raise WorkspaceConflict('外部打开请求标识已用于另一个目标。')
                return copy.deepcopy(prior)
            if any(receipt['state'] == 'unknown' for receipt in generation['external_requests'].values()):
                raise WorkspaceConflict('本代次仍有结果不明的外部打开请求，请先检查外部应用，只能重试原请求标识。')
            if session['current'] != generation_id or generation['state'] != 'open' or self.closed.is_set():
                raise WorkspaceConflict('预览已变化或关闭，不能从旧代次打开文件。')
            if not _can_open_external():
                raise ValueError('当前系统不支持通过默认应用打开原始 HTML。')
            if len(generation['external_requests']) >= 64:
                raise ValueError('本次预览的外部打开请求已达上限，请关闭后重新打开。')
            target = generation['address_targets'].get(target_id) if target_id is not None else None
            if target_id is not None and target is None:
                raise WorkspaceConflict('地址目标不存在或已失效，请重新解析地址。')
            relative = target['relative'] if target is not None else generation['resolved']['entry_relative']
            dispatch_value = target['display_url'] if target is not None else generation['resolved']['entry']
            reader = None
            try:
                reader, _, _ = self._open(session, generation, '/' + quote(relative, safe='/'))
                if target is not None and generation['resources'][relative] != target['fingerprint']:
                    raise WorkspaceConflict('地址目标文件已改变，请重新打开预览。')
                self._validate(session, generation)
            except Exception:
                if reader is not None:
                    reader.close()
                    generation['readers'].discard(reader)
                if generation['state'] == 'open':
                    self._revoke(generation, 'failed')
                    generation['last_error'] = '原始 HTML 已变化或不再获准，请重新打开预览。'
                raise
            receipt = {'request_id': request_id, 'session_id': identity, 'generation': generation_id,
                'operation': 'open-external', 'state': 'unknown',
                'message': '无法确认系统是否已接受打开请求，请先检查外部应用；重试不会重复派发已记录的请求。'}
            if target is not None:
                receipt.update(target_id=target_id, display_url=target['display_url'])
            # Claim before OS dispatch. Even an interrupted call retains unknown;
            # a same-key retry only reads this receipt, never invokes the OS again.
            generation['external_requests'][request_id] = receipt
            # A slow association/DDE handler must not block every preview. This
            # call now owns its handle; revoke cannot release it mid-dispatch.
            generation['readers'].discard(reader)
        state, message = receipt['state'], receipt['message']
        try:
            # A resolved target uses a canonical local file URI to retain its
            # query/fragment. Legacy calls keep their native filename contract.
            # Neither branch passes a command line or a preview capability URL.
            os.startfile(dispatch_value, 'open')
            state, message = 'accepted', '系统已接受通过默认应用打开原始 HTML 的请求。'
        except OSError:
            state, message = 'failed', '系统未能接受打开请求，请检查 HTML 默认应用后重试。'
        except Exception:
            pass  # Unknown is intentional; no automatic second OS action.
        finally:
            reader.close()
            with self.lock:
                receipt.update(state=state, message=message)
        with self.lock:
            return copy.deepcopy(receipt)

    def _revoke(self, generation, state):
        generation['state'], generation['ended'] = state, self.clock()
        generation['deadline'] = min(generation['deadline'], self.clock())
        generation['cancel'].set()
        for reader in list(generation['readers']):
            reader.close()
        generation['readers'].clear()

    def close(self):
        with self.lock:
            self.closed.set()
            for session in self.sessions.values():
                for generation in session['generations'].values():
                    if generation['state'] == 'open':
                        self._revoke(generation, 'revoked')
            server, thread, sweeper = self.server, self.thread, self.sweeper
            self.server = self.thread = self.sweeper = None
        if server:
            server.shutdown()
            server.server_close()
        for worker in (thread, sweeper):
            if worker and worker is not threading.current_thread():
                worker.join(2)

    def _open(self, session, generation, request_path):
        self._validate(session, generation)
        parsed = urlsplit(request_path)
        if parsed.scheme or parsed.netloc or len(parsed.path) > 16384:
            raise ValueError('资源路径无效。')
        path = unquote(parsed.path, encoding='utf-8', errors='strict')
        if not path.startswith('/') or path.startswith('//') or '\\' in path or '\0' in path:
            raise ValueError('资源路径无效。')
        relative = path[1:]
        resolved = generation['resolved']
        if 'compiled_html' in resolved:
            if relative != resolved['entry_relative']:
                raise KeyError(relative)
            original = open_registered_file(Path(resolved['entry']), resolved['entry_identity'])
            try:
                self._validate(session, generation)
                from .html_link_bridge import render_document
                raw = render_document(resolved['compiled_html'],shell_origin=generation['origin'],
                    session_id=session['id'],generation=generation['generation'],hrefs=resolved['render_links']).encode('utf-8')
                reader = _SnapshotReader(raw, original)
                generation['resources'][relative] = {'identity': resolved['entry_identity'], 'sha256': resolved['entry_sha256']}
                generation['readers'].add(reader)
                return reader, len(raw), 'text/html; charset=utf-8'
            except BaseException:
                original.close()
                raise
        if resolved['root'] is None:
            if relative != resolved['entry_relative']:
                raise KeyError(relative)
            actual = Path(resolved['entry'])
        else:
            actual = ProjectWorkspace.resolve(Path(resolved['root']), relative)
        if actual.suffix.lower() not in MIME:
            raise ValueError('此资源类型不在预览范围内。')
        identity = file_identity(actual.stat())
        if identity['st_size'] > RESOURCE_LIMIT:
            raise ValueError('预览资源超过 50 MiB。')
        reader = open_registered_file(actual, identity)
        try:
            digest = hashlib.sha256()
            while chunk := reader.read(65536):
                if generation['cancel'].is_set():
                    raise ValueError('预览已关闭。')
                digest.update(chunk)
            fingerprint = {'identity': identity, 'sha256': digest.hexdigest()}
            if relative == resolved['entry_relative'] and fingerprint != {
                    'identity': resolved['entry_identity'], 'sha256': resolved['entry_sha256']}:
                raise WorkspaceConflict('HTML 入口已改变，请刷新预览。')
            # Recheck source authority after opening the actual handle, before
            # recording or returning any resource from a possibly rebound root.
            self._validate(session, generation)
            prior = generation['resources'].get(relative)
            if prior and prior != fingerprint:
                raise WorkspaceConflict('资源已改变，请刷新预览。')
            if not prior:
                if generation['bytes'] + identity['st_size'] > GENERATION_LIMIT or len(generation['resources']) >= 512:
                    raise ValueError('本次预览资源总量已达上限。')
                generation['resources'][relative] = fingerprint
                generation['bytes'] += identity['st_size']
            reader.seek(0)
            generation['readers'].add(reader)
            return reader, identity['st_size'], MIME[actual.suffix.lower()]
        except BaseException:
            reader.close()
            raise

    def _shell(self, session, generation):
        destination = generation['document_origin'] + '/' + quote(generation['resolved']['entry_relative'], safe='/')
        if 'compiled_html' in generation['resolved']:
            from .html_link_bridge import render_shell
            return render_shell(destination,app_origin=session['app_origin'],session_id=session['id'],
                generation=generation['generation'],hrefs=generation['resolved']['render_links']).encode('utf-8')
        # No app token or RPC channel is available in this shell or child.
        return ('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
                '<style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block}</style>'
                '<iframe title="HTML preview" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" src="'
                + destination + '"></iframe>').encode('utf-8')

    def deliver(self, handler, head):
        reader = generation = None
        started = entry_request = False
        try:
            handler.connection.settimeout(5)
            if handler.client_address[0] != '127.0.0.1':
                raise PermissionError()
            with self.lock:
                self._expire()
                host = handler.headers.get('Host', '')
                expected_port = ':' + str(self.server.server_port) if self.server else ''
                if not expected_port or not host.endswith(expected_port):
                    raise PermissionError()
                hostname = host[:-len(expected_port)]
                reference = self.hosts.get(hostname)
                if not reference:
                    raise PermissionError()
                session = self.sessions[reference[0]]
                generation = session['generations'][reference[1]]
                if generation['state'] != 'open':
                    raise KeyError(reference)
                origin = handler.headers.get('Origin')
                if origin and origin not in {generation['origin'], generation['document_origin'], session['app_origin']}:
                    raise PermissionError()
                if handler.headers.get('Range'):
                    handler.send_error(416)
                    return
                shell = hostname == generation['shell_host']
                if shell:
                    if handler.path != '/':
                        raise KeyError(handler.path)
                    self._validate(session, generation)
                    payload = self._shell(session, generation)
                    size, mime = len(payload), 'text/html; charset=utf-8'
                else:
                    entry_request = unquote(urlsplit(handler.path).path, encoding='utf-8', errors='strict') == '/' + generation['resolved']['entry_relative']
                    reader, size, mime = self._open(session, generation, handler.path)
                    payload = None
            if reader is not None and (head or size == 0):
                reader.close()
            handler.send_response(200)
            for key, value in {'Content-Type': mime, 'Content-Length': str(size), 'Cache-Control': 'no-store',
                    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
                    'Cross-Origin-Resource-Policy': 'same-origin', 'Origin-Agent-Cluster': '?1'}.items():
                handler.send_header(key, value)
            # This policy is enforced independently at the shell and document origins.
            if shell:
                policy = "default-src 'none'; style-src 'unsafe-inline'; frame-src " + generation['document_origin'] + "; base-uri 'none'; frame-ancestors " + session['app_origin']
                if 'compiled_html' in generation['resolved']:
                    policy += "; script-src 'unsafe-inline'"
            elif 'compiled_html' in generation['resolved']:
                policy = "default-src 'none'; script-src data: 'unsafe-inline'; style-src data: 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; connect-src 'none'; worker-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin; frame-ancestors " + generation['origin'] + ' ' + session['app_origin']
            else:
                policy = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'self'; sandbox allow-scripts allow-same-origin; frame-ancestors " + generation['origin'] + ' ' + session['app_origin']
            handler.send_header('Content-Security-Policy', policy)
            handler.end_headers()
            started = True
            if not head:
                if payload is not None:
                    handler.wfile.write(payload)
                else:
                    remaining = size
                    while remaining and not generation['cancel'].is_set():
                        chunk = reader.read(min(65536, remaining))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                        # Once the client sees the last byte, it can immediately edit the file.
                        if remaining == 0:
                            reader.close()
                        handler.wfile.write(chunk)
        except (BrokenPipeError, ConnectionError, TimeoutError):
            pass
        except Exception as error:
            code = 403 if isinstance(error, PermissionError) else 404 if isinstance(error, KeyError) else 409
            if not started:
                try:
                    handler.send_error(code, 'Preview resource unavailable')
                except OSError:
                    pass
            if generation is not None:
                with self.lock:
                    if entry_request and generation['state'] == 'open':
                        self._revoke(generation, 'failed')
                    generation['last_error'] = '资源无法读取、已改变或超出授权范围。'
        finally:
            if reader is not None:
                reader.close()
                with self.lock:
                    generation['readers'].discard(reader)
