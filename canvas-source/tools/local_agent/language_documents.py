"""Editor document leases owned by authenticated event-stream lifetimes."""
import asyncio
from contextlib import contextmanager
import json
import secrets
import threading
import time

from .transport import TransportError


PROVIDER_IDS = {'python': 'ty', 'javascript': 'typescript-language-server', 'javascriptreact': 'typescript-language-server',
                'typescript': 'typescript-language-server', 'typescriptreact': 'typescript-language-server',
                'java': 'kotlin-lsp', 'kotlin': 'kotlin-lsp', 'rust': 'rust-analyzer', 'swift': 'sourcekit-lsp'}


class LanguageDocuments:
    def __init__(self, language):
        self.language = language
        self.lock = threading.RLock()
        self.records, self.openings = {}, set()
        self.closed = False

    def _payload(self, data, update=False):
        extra = {'lease'} if update else set()
        shapes = [shape - {'position'} | extra for shape in self.language.hover_shapes]
        if not isinstance(data, dict) or set(data) - self.language.hover_scope_fields not in shapes:
            raise ValueError('语言文档参数无效')
        contents = data['contents']
        if not isinstance(contents, str) or '\0' in contents:
            raise ValueError('语言文档内容无效')
        contents.encode('utf-8')
        return {key: value for key, value in data.items() if key not in ('contents', 'lease')}

    @contextmanager
    def _file(self, owner, source, selection):
        with self.language._file(owner, source, selection.get('path'), selection.get('target'), selection.get('expected_root'),
                                 selection.get('root_id'), selection.get('expected_roots_revision'), loading=False) as value:
            yield value

    def prepare(self, owner, source, data):
        selection = self._payload(data)
        with self._file(owner, source, selection) as (binding, _path, language, public_path):
            return {'owner': owner, 'source': source, 'selection': selection, 'contents': data['contents'],
                    'language': language, 'public': binding.fields({'path': public_path})}

    def _attach(self, record, session):
        if record['session'] is session and not session.closed:
            session.update_document(record['document'], record['path'], record['language'], record['contents'])
            return
        document = session.retain_document(record['path'], record['language'], record['contents'])
        old, old_document = record['session'], record['document']
        record['session'], record['document'] = session, document
        if old is not None:
            old.release_document(old_document)

    def _open(self, prepared, cancelled):
        owner, source, selection = prepared['owner'], prepared['source'], prepared['selection']
        record = {**prepared, 'lease': secrets.token_urlsafe(24), 'lock': threading.RLock(), 'session': None, 'document': None, 'target_lease': None, 'released': False}
        try:
            if 'target' in selection:
                retention = self.language.targets.retain_target(owner, source, selection['target'])
                retention.__enter__()
                record['target_lease'] = retention
            with self._file(owner, source, selection) as (binding, path, language, public_path):
                info = path.stat()
                record.update(binding=binding, path=path, language=language, identity=(info.st_dev, info.st_ino),
                              public=binding.fields({'path': public_path}))
                session = None if cancelled.is_set() or self.closed else self.language._session(owner, source, binding.root, language, path, binding)
                if session is not None and not cancelled.is_set():
                    self._attach(record, session)
                    with self.language.lock:
                        record['session_key'] = next(key for key, value in self.language.sessions.items() if value is session)
            with self.lock:
                if self.closed or cancelled.is_set():
                    self.release(record)
                else:
                    self.records[record['lease']] = record
            return record
        except BaseException:
            self.release(record)
            raise

    def _validate(self, record):
        if record['released'] or self.closed:
            raise ValueError('语言文档已关闭')
        record['binding'].verify()
        if 'target' in record['selection']:
            self.language.targets._resolve(record['owner'], record['source'], record['selection']['target'])
        elif 'path' in record['selection']:
            if self.language.workspace.resolve(record['binding'].root, record['selection']['path']) != record['path']:
                raise ValueError('语言文档路径已改变')
        info = record['path'].stat()
        if (info.st_dev, info.st_ino) != record['identity']:
            raise ValueError('语言文档身份已改变')

    def snapshot(self, record):
        self._validate(record)
        with self.language.lock:
            replacement = self.language.sessions.get(record.get('session_key'))
        if replacement is not None and not replacement.closed and replacement is not record['session']:
            with record['lock']:
                self._validate(record)
                self._attach(record, replacement)
        session = record['session']
        if session is None:
            return {'state': 'unavailable', 'providerId': PROVIDER_IDS.get(record['language']), 'serverInfo': None,
                    'progress': [], 'issue': None, 'reason': 'unsupported-language' if record['language'] is None else 'server-unavailable'}
        if not session.closed and session.rpc.returncode is not None:
            session.status.failed('语言服务进程已停止')
        return {'providerId': PROVIDER_IDS.get(record['language']), **session.status.snapshot()}

    def restore(self, session):
        # Callers are public queries, outside manager and individual record locks.
        # Restore every retained buffer before the replacement can answer a query
        # about another file; a later status poll is too late for that first reply.
        with self.language.lock:
            key = next((key for key, value in self.language.sessions.items() if value is session), None)
        if key is None:
            return
        with self.lock:
            records = [record for record in self.records.values() if record.get('session_key') == key]
        for record in records:
            with record['lock']:
                if record['released'] or record['session'] is session:
                    continue
                try:
                    self._validate(record)
                except (OSError, ValueError):
                    self.release(record)
                    continue
                with self.language.lock:
                    if self.closed or self.language.sessions.get(key) is not session:
                        return
                self._attach(record, session)

    def update(self, owner, source, data):
        selection = self._payload(data, update=True)
        token = data['lease']
        if not isinstance(token, str):
            raise ValueError('语言文档凭据无效')
        with self.lock:
            record = self.records.get(token)
        if not record or record['owner'] != owner or record['source'] != source or record['selection'] != selection:
            raise ValueError('语言文档凭据无效')
        with record['lock']:
            self._validate(record)
            with self._file(owner, source, selection) as (binding, path, language, _):
                session = self.language._session(owner, source, binding.root, language, path, binding)
                record['contents'] = data['contents']
                if session is not None:
                    self._attach(record, session)
                    with self.language.lock:
                        record['session_key'] = next(key for key, value in self.language.sessions.items() if value is session)
            return {**record['public'], 'lease': token, 'status': self.snapshot(record)}

    def release(self, record):
        with self.lock:
            self.records.pop(record['lease'], None)
        with record['lock']:
            if record['released']:
                return
            record['released'] = True
            try:
                if record['session'] is not None:
                    record['session'].release_document(record['document'])
            except TransportError:
                pass
            finally:
                if record['target_lease'] is not None:
                    record['target_lease'].__exit__(None, None, None)
                    record['target_lease'] = None

    async def stream(self, prepared, disconnected=None):
        import anyio
        cancelled = threading.Event()
        with self.lock:
            if self.closed:
                return
            self.openings.add(cancelled)
        opening = asyncio.create_task(asyncio.to_thread(self._open, prepared, cancelled))
        record = None
        def finished(task):
            if not task.cancelled() and task.exception() is None:
                asyncio.get_running_loop().run_in_executor(None, self.release, task.result())
        try:
            yield 'event: status\ndata: ' + json.dumps({**prepared['public'], 'lease': None, 'status': {
                'state': 'starting' if prepared['language'] else 'unavailable', 'providerId': PROVIDER_IDS.get(prepared['language']),
                'serverInfo': None, 'progress': [], 'issue': None, 'reason': None if prepared['language'] else 'unsupported-language'}}) + '\n\n'
            record = await asyncio.shield(opening)
            if cancelled.is_set() or disconnected and await disconnected():
                return
            status = await asyncio.to_thread(self.snapshot, record)
            yield 'event: ready\ndata: ' + json.dumps({**record['public'], 'lease': record['lease'] if record['session'] else None, 'status': status}) + '\n\n'
            if record['session'] is None:
                return
            previous, heartbeat = status, time.monotonic()
            while not cancelled.is_set() and not self.closed:
                if disconnected and await disconnected():
                    return
                status = await asyncio.to_thread(self.snapshot, record)
                if status != previous:
                    yield 'event: status\ndata: ' + json.dumps({**record['public'], 'lease': record['lease'], 'status': status}) + '\n\n'
                    previous = status
                elif time.monotonic() - heartbeat >= 15:
                    yield ': keepalive\n\n'
                    heartbeat = time.monotonic()
                await asyncio.sleep(1)
        except asyncio.CancelledError:
            raise
        except Exception:
            yield 'event: error\ndata: {"message":"语言文档连接已中断；重新打开文件可重试。"}\n\n'
        finally:
            cancelled.set()
            with self.lock:
                self.openings.discard(cancelled)
            if record is not None:
                with anyio.CancelScope(shield=True):
                    await asyncio.to_thread(self.release, record)
            else:
                opening.add_done_callback(finished)

    def stop(self):
        with self.lock:
            self.closed = True
            for flag in self.openings:
                flag.set()

    def close(self):
        self.stop()
        with self.lock:
            records = list(self.records.values())
        for record in records:
            self.release(record)


def event_response(documents, prepared, request):
    import anyio
    from fastapi.responses import StreamingResponse
    class DocumentResponse(StreamingResponse):
        async def __call__(self, scope, receive, send):
            try:
                await super().__call__(scope, receive, send)
            finally:
                # A disconnect during send leaves the generator suspended at yield.
                with anyio.CancelScope(shield=True):
                    await self.body_iterator.aclose()
    return DocumentResponse(documents.stream(prepared, request.is_disconnected), media_type='text/event-stream',
                             headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})


async def event_operation(documents, request, run, function, *args):
    # Existing route executors return JSONResponse. Keep private preparation
    # objects inside this request while preserving their exception conversion.
    prepared = []
    def prepare():
        prepared.append(function(*args))
        return {}
    result = await run(prepare)
    return event_response(documents, prepared[0], request) if prepared else result
