"""JSONL app-server transport for a connected, owner-bound WSL registration."""
import json
import threading
import time

from ..transport import StdioJsonRpcTransport, TransportError
from .remote_hosts import RemoteError
from .wsl_launch import WslLaunch, environment


class WslChatTransport(StdioJsonRpcTransport):
    """The execution host supplies the trusted guest bootstrap, never the renderer."""

    def __init__(self, runtime, owner, descriptor, bootstrap):
        self.runtime = runtime
        self.owner = owner
        self.descriptor = dict(descriptor)
        self.cancelled = threading.Event()
        self.handshake = threading.Event()
        self.handshake_frame = None
        self.dispose_lock = threading.Lock()
        self.disposed = False
        self.launch = None
        with runtime.lock:
            self.record = self._current()
            if self.record.get('kind') != 'wsl':
                raise RemoteError('invalid_configuration')
            self.record['active'].add(self.cancelled)
        try:
            self.launch = WslLaunch(self.record, bootstrap)
            super().__init__(self.launch.argv, env=environment(), stderr_limit=0)
            self.launch.started = True
            deadline = time.monotonic() + 15
            while not self.handshake.wait(.05):
                self.verify()
                if self.returncode is not None or time.monotonic() >= deadline:
                    raise RemoteError('wsl_handshake_invalid')
            ack = self.launch.accept(self.handshake_frame)
            self.verify()
            self._outbound.put((ack, None))
            self.watcher = threading.Thread(target=self._watch_registration, daemon=True)
            self.watcher.start()
        except BaseException:
            self.close()
            raise

    def _current(self):
        d = self.descriptor
        return self.runtime._record(self.owner, d['host_id'], d['config_revision'], d['connection_epoch'], True)

    def _read_message(self):
        if not self.handshake.is_set():
            raw = self._process.stdout.readline(2049)
            if not raw or len(raw) > 2048:
                raise ValueError('wsl_handshake_invalid')
            frame = json.loads(raw)
            if not isinstance(frame, dict) or frame.pop('event', None) != 'wsl-ready':
                raise ValueError('wsl_handshake_invalid')
            self.handshake_frame = frame
            self.handshake.set()
        return super()._read_message()

    def verify(self):
        if self.cancelled.is_set():
            raise RemoteError('connection_changed')
        self.launch.verify()
        with self.runtime.lock:
            if self._current() is not self.record:
                raise RemoteError('connection_changed')

    def _watch_registration(self):
        while not self.cancelled.wait(.25):
            try:
                self.verify()
                if self.returncode is None:
                    continue
            except RemoteError:
                pass
            break
        try:
            self.close()
        except (OSError, TransportError, RemoteError):
            pass  # close() retained the transport for owner cleanup.

    def request(self, method, params=None, *, timeout=30, deadline=None):
        self.verify()
        result = super().request(method, params, timeout=timeout, deadline=deadline)
        self.verify()
        return result

    def notify(self, method, params=None):
        self.verify()
        super().notify(method, params)

    def respond(self, request_id, result=None, *, error=None, deadline=None):
        self.verify()
        super().respond(request_id, result, error=error, deadline=deadline)

    def close(self, *, graceful=False):
        with self.dispose_lock:
            if self.disposed:
                return
            self.cancelled.set()
            try:
                if self.launch is not None:
                    if getattr(self, '_process', None) is not None:
                        self.launch.started = True
                    if self.launch.ready is None and self.handshake_frame is not None:
                        self.launch.accept(self.handshake_frame)
                if hasattr(self, '_process'):
                    super().close(graceful=True)
                if self.launch is not None:
                    self.launch.close()
            except BaseException:
                with self.runtime.lock:
                    self.runtime.retained_transports.add(self)
                raise
            with self.runtime.changed:
                self.runtime.retained_transports.discard(self)
                self.record['active'].discard(self.cancelled)
                self.runtime.changed.notify_all()
            self.disposed = True
