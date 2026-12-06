"""Small local persistence and request accounting shared by workbench pages."""
import json
import asyncio
import contextvars
import functools
from contextlib import contextmanager
import os
import re
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path


_REQUEST_CONTEXT = contextvars.ContextVar("workbench_request", default=None)
_DRAFT_UNSET = object()


def request_cancellation_event():
    context = _REQUEST_CONTEXT.get()
    return context[2] if context else threading.Event()


@contextmanager
def generation_worker_context(cancel):
    context = _REQUEST_CONTEXT.get()
    reset = _REQUEST_CONTEXT.set((context[0], context[1], cancel)) if context else None
    try:
        yield
    finally:
        if reset is not None:
            _REQUEST_CONTEXT.reset(reset)


def mark_current_request_generation():
    """A combined upload/generation request becomes abortable after upload is saved."""
    context = _REQUEST_CONTEXT.get()
    if context:
        state, token, _ = context
        with state.lock:
            if token in state.requests:
                state.request_tasks[token] = asyncio.current_task()


def durable_media_write(function):
    """A cancelled coroutine cannot hide a still-writing worker thread."""
    @functools.wraps(function)
    def wrapped(*args, **kwargs):
        context = _REQUEST_CONTEXT.get()
        if not context:
            return function(*args, **kwargs)
        state, token, cancel = context
        writer = uuid.uuid4().hex
        with state.lock:
            if cancel.is_set():
                raise InterruptedError("已因软件升级停止生成，未开始写入新文件。")
            state.file_writers[writer] = {"id": writer, "type": "file-write", "label": "正在保存生成结果", "request_id": token}
        try:
            return function(*args, **kwargs)
        finally:
            with state.lock:
                state.file_writers.pop(writer, None)
    return wrapped


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        for attempt in range(6):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        temporary.unlink(missing_ok=True)


class JsonSummaryCache:
    """File signatures invalidate summaries after edits, including external edits."""
    def __init__(self, capacity=1024):
        self.capacity = capacity
        self.entries = OrderedDict()
        self.lock = threading.RLock()

    def read(self, path, summarize=lambda data: data):
        stat = os.stat(path)
        signature = (stat.st_mtime_ns, stat.st_size)
        key = os.path.abspath(path)
        with self.lock:
            cached = self.entries.get(key)
            if cached and cached[0] == signature:
                self.entries.move_to_end(key)
                return cached[1]
            with open(path, encoding="utf-8-sig") as stream:
                value = summarize(json.load(stream))
            self.entries[key] = (signature, value)
            self.entries.move_to_end(key)
            while len(self.entries) > self.capacity:
                self.entries.popitem(last=False)
            return value


class WorkspaceState:
    class Conflict(ValueError):
        def __init__(self, message, current):
            super().__init__(message)
            self.revision = current['revision']
            self.write_id = current['write_id']

    def __init__(self, directory):
        self.directory = Path(directory)
        self.lock = threading.RLock()
        self.clients = {}
        self.requests = {}
        self.request_tasks = {}
        self.request_flags = {}
        self.file_writers = {}

    @staticmethod
    def identifier(value):
        value = str(value or "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", value):
            raise ValueError("无效的工作区标识")
        return value

    def draft_path(self, client_id, page_id):
        return self.directory / self.identifier(client_id) / (self.identifier(page_id) + ".json")

    def save(self, client_id, page_id, value, *, expected_revision=_DRAFT_UNSET, write_id=_DRAFT_UNSET):
        conditional = expected_revision is not _DRAFT_UNSET or write_id is not _DRAFT_UNSET
        if conditional:
            if type(expected_revision) is not int or expected_revision < 0:
                raise ValueError('草稿写入缺少有效的预期版本')
            if not isinstance(write_id, str) or not re.fullmatch(
                    r'(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})', write_id):
                raise ValueError('草稿写入缺少有效的操作标识')
        # Compare serialized JSON types too: Python considers True == 1.
        exact = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(',', ':'))
        value = json.loads(exact)
        with self.lock:
            current = self.load(client_id, page_id)
            if conditional and current['write_id'] == write_id:
                previous = json.dumps(current['state'], ensure_ascii=False, sort_keys=True,
                                      allow_nan=False, separators=(',', ':'))
                if exact != previous:
                    raise self.Conflict('相同草稿操作标识对应不同内容，未覆盖当前草稿', current)
                return {'ok': True, **{key: current[key] for key in
                        ('saved_at', 'write_protocol', 'revision', 'write_id', 'guarded')}}
            if not conditional and current['guarded']:
                raise self.Conflict('此草稿已启用版本保护，请刷新后使用条件写入', current)
            if conditional and expected_revision != current['revision']:
                raise self.Conflict('草稿版本已变化，未覆盖当前草稿', current)
            payload = {'state': value, 'saved_at': time.time(), 'revision': current['revision'] + 1,
                       'write_id': write_id if conditional else None, 'guarded': conditional}
            encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode('utf-8')
            if len(encoded) > 12 * 1024 * 1024:
                raise ValueError("草稿内容过大，请先保存素材后再试")
            try:
                atomic_json(self.draft_path(client_id, page_id), payload)
            except ValueError as exc:
                # Once commit begins, never label an uncertain result as input
                # validation (HTTP 400); the client must retain its retry ID.
                raise RuntimeError('草稿写入结果尚未确认，请使用同一操作标识核对') from exc
            return {'ok': True, 'write_protocol': 1, **{key: payload[key] for key in
                    ('saved_at', 'revision', 'write_id', 'guarded')}}

    def load(self, client_id, page_id):
        path = self.draft_path(client_id, page_id)
        with self.lock:
            payload = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {'state': None}
            if not isinstance(payload, dict) or 'state' not in payload:
                raise ValueError('草稿记录损坏，未覆盖原文件')
            revision, guarded = payload.get('revision', 0), payload.get('guarded', False)
            identity = payload.get('write_id')
            if (type(revision) is not int or revision < 0 or type(guarded) is not bool
                    or (guarded and (revision == 0 or not isinstance(identity, str)
                                     or not re.fullmatch(r'(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})', identity)
                                     or not isinstance(payload.get('saved_at'), (int, float))))
                    or (not guarded and identity is not None)):
                raise ValueError('草稿版本记录损坏，未覆盖原文件')
            return {**payload, 'write_protocol': 1, 'revision': revision, 'write_id': identity, 'guarded': guarded}

    def heartbeat(self, client_id):
        client_id = self.identifier(client_id)
        with self.lock:
            self.clients[client_id] = time.monotonic()

    def sessions(self):
        now = time.monotonic()
        with self.lock:
            self.clients = {key: seen for key, seen in self.clients.items() if now - seen < 45}
            return list(self.clients)

    def begin_request(self, path, task=None):
        token = uuid.uuid4().hex
        with self.lock:
            self.requests[token] = {"id": token, "type": "request", "label": "正在完成操作", "path": path}
            self.request_flags[token] = threading.Event()
            if task:
                self.request_tasks[token] = task
        return token

    def end_request(self, token):
        with self.lock:
            self.requests.pop(token, None)
            self.request_tasks.pop(token, None)
            self.request_flags.pop(token, None)

    def interrupt_generation_requests(self):
        interrupted = []
        with self.lock:
            for token, task in list(self.request_tasks.items()):
                if task.done() or task is asyncio.current_task():
                    continue
                interrupted.append(dict(self.requests[token]))
                self.request_flags[token].set()
                task.cancel("workbench-update")
        return interrupted

    def busy_requests(self):
        with self.lock:
            return list(self.requests.values()) + list(self.file_writers.values())


class WorkbenchRequestMiddleware:
    """Account for the entire response, including streaming generation requests."""
    def __init__(self, app, state):
        self.app = app
        self.state = state

    async def __call__(self, scope, receive, send):
        path = scope.get("path", "")
        method = scope.get("method", "GET")
        gate = getattr(self.state, "admission", None)
        media_read = method == "GET" and path.startswith("/api/") and (
            path == "/api/download-output" or "/download/" in path or path.endswith(("/download", "/audio", "/cache", "/export"))
            or re.fullmatch(r"/api/(?:canvas-(?:image|video|comfy)-tasks|ai-singer(?:-b)?/tasks)/[^/]+", path)
            or re.fullmatch(r"/api/canvas-layer-tasks/(?:by-request/)?[^/]+", path))
        tracked = (scope["type"] == "http" and (method not in {"GET", "HEAD", "OPTIONS"} or media_read)
                   and (path.startswith("/api/") or path == "/generate")
                   and not path.startswith(("/api/update", "/api/workspace/drafts/"))
                   and path not in {"/api/workspace/clients", "/api/storage/migrate", "/api/storage/cancel"})
        # Migration's final active-request check uses this same lock. A request
        # admitted just before maintenance must be visible before that check.
        with self.state.lock:
            reason = gate(path, method) if scope["type"] == "http" and gate else ""
            generation = generation_request(path, method)
            token = self.state.begin_request(path, asyncio.current_task() if generation else None) if tracked and not reason else None
        if reason:
            body = json.dumps({"detail": reason}, ensure_ascii=False).encode("utf-8")
            await send({"type":"http.response.start", "status":409, "headers":[(b"content-type",b"application/json; charset=utf-8")]})
            await send({"type":"http.response.body", "body":body})
            return
        try:
            context_token = _REQUEST_CONTEXT.set((self.state, token, self.state.request_flags[token])) if token else None
            await self.app(scope, receive, send)
        finally:
            if context_token is not None:
                _REQUEST_CONTEXT.reset(context_token)
            if token:
                self.state.end_request(token)


def generation_request(path, method):
    """Only generation and its polling; never interrupt uploads or saved work."""
    if method == "GET":
        return bool(re.fullmatch(r"/api/(?:canvas-(?:image|video|comfy)-tasks|ai-singer(?:-b)?/tasks)/[^/]+", path)
                    or re.fullmatch(r"/api/canvas-layer-tasks/(?:by-request/)?[^/]+", path))
    if method != "POST":
        return False
    return path in {
        "/generate", "/api/generate", "/api/ms/generate", "/api/online-image", "/api/canvas-video",
        "/api/canvas-ocr", "/api/canvas-llm", "/api/chat", "/api/chat/agent", "/api/chat/stream",
        "/api/angle/generate", "/api/angle/poll_status", "/api/image-task-query", "/api/jimeng/query-media",
        "/api/runninghub/submit", "/api/runninghub/workflow-submit", "/api/local-assets/caption",
        "/api/local-assets/classify", "/api/asset-library/items/classify",
    } or path.startswith(("/api/image-tools/", "/api/smart-image-editor/")) or bool(
        re.fullmatch(r"/api/workflows/.+/run", path) or
        re.fullmatch(r"/api/ai-singer(?:-b)?/(?:lyrics|performances|tasks/[^/]+/retry|references/[^/]+/recognize-lyrics)", path))
