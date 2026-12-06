"""890-owned browser cleanup resources; no Codex transport or Hook parser.

This producer is private. Native bundled-source admission must independently
authorize a declaration before consuming a registration; a matching name in a
user MCP configuration is not such admission.
"""
from contextlib import contextmanager
from copy import deepcopy
import hashlib
import json
import math
from pathlib import Path
import threading
import time
from uuid import uuid4

from .mcp import McpError
from .browser_runtime import plain_path

_MANIFESTS = {
    'browser@openai-bundled': '455683c3f42051555d1a340840c1fe4cc2ee3a4a9240c6bb716bd77d59a6054c',
    'chrome@openai-bundled': 'c8524e4f00ad2b31315a621c638881f134fac1692ddc2a80cef3b0006febdc4e',
    'unified-computer-use@openai-bundled': '5b596b2dc323594c2fa67f17ec715c08e1e325422dcae1c7fc9797f7792e2bcd',
}
_EVENTS = frozenset(('Stop', 'Interrupt', 'SubagentStop'))
_SCHEMA = {'type': 'object', 'properties': {key: {'type': 'string', 'minLength': 1}
    for key in ('hook_event_name', 'session_id', 'turn_id')},
    'required': ['hook_event_name', 'session_id', 'turn_id'], 'additionalProperties': False}


class BrowserTurnRevoked(McpError):
    """A local pre-submission lease rejection, never a remote MCP response."""


def cleanup_remaining(deadline, maximum=None):
    remaining = deadline - time.monotonic()
    if not math.isfinite(remaining) or remaining <= 0:
        raise McpError('Builtin cleanup deadline expired')
    return remaining if maximum is None else min(maximum, remaining)


@contextmanager
def cleanup_lock(lock, deadline=None):
    """Only cleanup callers supply a deadline; ordinary acquisition is unchanged."""
    if deadline is None:
        with lock:
            yield
        return
    if not lock.acquire(timeout=cleanup_remaining(deadline)):
        raise McpError('Builtin cleanup deadline expired waiting for ownership')
    try:
        cleanup_remaining(deadline)
        yield
    finally:
        lock.release()


def manifest_inventory():
    """Exact shipped source bytes, independent of the machine's Codex install."""
    root = Path(__file__).parent / 'builtin_hooks'
    result = []
    for plugin_id, digest in _MANIFESTS.items():
        path = plain_path(root / plugin_id.split('@')[0] / 'plugin.json')
        raw = path.read_bytes()
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError('Bundled Hook source changed')
        result.append(dict(plugin_id=plugin_id, manifest_path=str(path.absolute()),
            content=raw.decode('utf8'), sha256=digest, bytes=len(raw)))
    return result


class _Cancellation:
    def __init__(self, lease, parent):
        self.lease, self.parent = lease, parent
        self.committed = False

    def before_submit(self):
        self.lease.before_submit()

    def commit(self, client, deadline, accept):
        lease = self.lease
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not lease._lock.acquire(timeout=remaining):
            raise BrowserTurnRevoked('Browser submission expired before ownership commit')
        try:
            session = lease._session
            remaining = deadline - time.monotonic()
            if session is None or remaining <= 0 or not session.lock.acquire(timeout=remaining):
                raise BrowserTurnRevoked('Browser submission expired waiting for its resource')
            try:
                if (time.monotonic() >= deadline or not lease.current_locked(session)
                        or lease.browser.closed or self.is_set() or self.committed
                        or client is not session.client or client is not lease._client):
                    raise BrowserTurnRevoked('Browser ownership was revoked before submission commit')
                accept()
                # Same lease and MCP submission mutex boundary as submitted=True.
                # Accepted for transport does not claim stdin was already written.
                self.committed = True
            finally:
                session.lock.release()
        finally:
            lease._lock.release()

    def initialize(self, client):
        if getattr(client, '_initialized', False):
            return
        self.before_submit()
        initialization = _Cancellation(self.lease, self.parent)
        # This admits only initialization, never a tools/call. Once accepted,
        # its original finite handshake exchanges may drain after cancellation.
        # The separate business token remains uncommitted and cannot submit.
        initialization.commit(client, time.monotonic() + client.timeout, lambda: None)
        client.connect(initialization)

    def is_set(self):
        if self.parent is not None and self.parent.is_set():
            # Revoke this turn permanently, even if the caller later clears its
            # event. A committed operation retains its original finite transport
            # deadline and serial slot; cancellation cannot kill its browser.
            self.lease.cancel.set()
        return self.lease.cancel.is_set() and not self.committed


class BrowserTurnLease:
    """An actual BrowserTool's native session/turn, never model-created data."""
    def __init__(self, browser, thread_id, turn_id, *, validate, native_token=None, cleanup_validate=None):
        from .browser import BrowserTool
        if (type(browser) is not BrowserTool or browser.closed or not callable(validate)
                or any(not isinstance(v, str) or not v or len(v) > 256 for v in (thread_id, turn_id))):
            raise ValueError('Invalid native browser turn')
        (cleanup_validate or validate)()
        self.browser, self.thread_id, self.turn_id = browser, thread_id, turn_id
        self.native_token = native_token
        self._validate, self._session, self._client = validate, None, None
        self._lock, self.cancel = threading.RLock(), threading.Event()
        self.closed, self.registration_id = False, uuid4().hex

    def check_owner(self):
        try:
            self._validate()
        except Exception:
            raise BrowserTurnRevoked('Native browser owner is no longer valid') from None
        with self._lock:
            if self.closed or self.browser.closed:
                raise BrowserTurnRevoked('Native browser turn is retired')

    def activate(self, session):
        self.check_owner()
        # Lock order is always lease -> session. UI takeover only detaches the
        # session pointer and never takes the lease mutex while holding session.
        with self._lock, session.lock:
            if (self.closed or session.service is not self.browser.service
                    or session.conversation_id != self.browser.task['conversation_id']
                    or session.status in ('user_control', 'interrupted', 'closed')
                    or self._session is not None and self._session is not session
                    or self._session is session and session._builtin_turn is not self
                    or session.operation_running and session._builtin_turn is not self):
                raise BrowserTurnRevoked('Browser resource is no longer owned by this turn')
            if session._builtin_turn is not self:
                session.targets = {}
            session._builtin_turn, self._session = self, session

    def cancellation(self, parent):
        return _Cancellation(self, parent)

    def before_submit(self):
        self.check_owner()
        with self._lock:
            session = self._session
            if session is None:
                raise BrowserTurnRevoked('Browser turn has no active resource')
            with session.lock:
                if not self.current_locked(session):
                    raise BrowserTurnRevoked('Browser control was revoked before submission')
                self._client = session.client

    def current_locked(self, session):
        """Caller holds session.lock; deliberately does not acquire lease.lock."""
        return (not self.closed and not self.cancel.is_set() and session._builtin_turn is self
            and session.conversation_id == self.browser.task['conversation_id']
            and session.status not in ('user_control', 'interrupted', 'closed'))

    def ready(self):
        self.check_owner()
        with self._lock:
            session = self._session
            if session is None:
                return False
            with session.lock:
                return (session._builtin_turn is self and session.client is self._client
                    and self._client is not None and bool(getattr(self._client, '_initialized', False))
                    and not getattr(self._client, '_closed', False)
                    and session.status not in ('user_control', 'interrupted', 'closed'))

    def retire(self, *, deadline=None):
        """Revoke control within the caller's budget, without closing transport."""
        def acquire(lock):
            if deadline is None:
                lock.acquire()
            else:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not lock.acquire(timeout=remaining):
                    raise McpError('Builtin cleanup deadline expired waiting for resource ownership')
        acquire(self._lock)
        try:
            if self.closed:
                return {'released': 0, 'reason': 'already_retired'}
            session = self._session
            if session is None:
                self.closed = True
                return {'released': 0, 'reason': 'unused'}
            acquire(session.lock)
            try:
                if deadline is not None and time.monotonic() >= deadline:
                    raise McpError('Builtin cleanup deadline expired before release')
                self.closed = True
                if (session._builtin_turn is not self
                        or session.conversation_id != self.browser.task['conversation_id']
                        or session.status in ('user_control', 'closed')):
                    return {'released': 0, 'reason': 'ownership_changed'}
                self.cancel.set()
                session._builtin_turn = None
                session.targets = {}
                # The lease/observations are in-memory turn authority. No
                # metadata change requires save here. Already admitted I/O may
                # finish; publication remains fenced by current_locked().
                return {'released': 1, 'reason': 'turn_ended'}
            finally:
                session.lock.release()
        finally:
            self._lock.release()


class BuiltinBrowserRegistration:
    """Private ready-only adapter over an actual 890 resource, not a stub peer.

    Native builtin admission and dispatch still need to be joined separately.
    It is deliberately absent from ToolBroker's public model tool catalog.
    """
    def __init__(self, lease, plugin_id, *, deadline=None, validate=None):
        if type(lease) is not BrowserTurnLease:
            raise ValueError('Builtin browser registration requires its real owner')
        sources = {row['plugin_id']: row for row in manifest_inventory()}
        if plugin_id not in sources:
            raise ValueError('No shipped builtin source for this registration')
        if deadline is None:
            lease.check_owner()
        else:
            cleanup_remaining(deadline)
            validate()
            cleanup_remaining(deadline)
        self.lease, self.source = lease, sources[plugin_id]
        self.server_id = 'cua_repl' if plugin_id == 'unified-computer-use@openai-bundled' else 'node_repl'
        self.surface = 'browser'  # No computer resource or remote environment is implied.

    def hook_configuration_identity(self):
        return hashlib.sha256(json.dumps([self.source['sha256'], self.source['plugin_id'],
            self.server_id, self.surface, self.lease.registration_id,
            self.lease.thread_id, self.lease.turn_id], separators=(',', ':')).encode()).hexdigest()

    def ready_tools(self, *, deadline=None, validate=None):
        if deadline is not None:
            cleanup_remaining(deadline)
        self._verify_source()
        lease = self.lease
        # Cleanup uses the current native request's lifecycle validator. Never
        # replace the ordinary validator used by activate/submit/publication.
        (lease._validate if deadline is None else validate)()
        with cleanup_lock(lease.browser._builtin_lock, deadline):
            if (lease.browser.closed or lease.browser._builtin_turns.get(
                    (lease.thread_id, lease.turn_id)) is not lease):
                raise McpError('Builtin browser turn is not registered to this owner')
        with cleanup_lock(lease._lock, deadline):
            session = lease._session
            if session is not None:
                with cleanup_lock(session.lock, deadline):
                    if (session.client is not lease._client or lease._client is None
                            or not getattr(lease._client, '_initialized', False)
                            or getattr(lease._client, '_closed', False)):
                        return []
        return [dict(name='turn_ended', description='Release this native turn\'s 890 browser control.',
            inputSchema=deepcopy(_SCHEMA), _meta={'ui': {'visibility': []}})]

    def _verify_source(self):
        path = plain_path(self.source['manifest_path'])
        if hashlib.sha256(path.read_bytes()).hexdigest() != self.source['sha256']:
            raise McpError('Registered builtin source changed')

    def call_tool_ready(self, name, arguments, *, metadata, timeout, cancel_event=None, before_submit=None, deadline=None, validate=None):
        if (name != 'turn_ended' or type(arguments) is not dict
                or set(arguments) != {'hook_event_name', 'session_id', 'turn_id'}
                or arguments['hook_event_name'] not in _EVENTS
                or arguments['session_id'] != self.lease.thread_id or arguments['turn_id'] != self.lease.turn_id
                or not isinstance(metadata, dict) or metadata.get('threadId') != self.lease.thread_id
                or type(timeout) not in (int, float) or not math.isfinite(timeout)
                or not 0 < timeout <= (3 if arguments['hook_event_name'] == 'Interrupt' else 600)
                or not callable(before_submit)):
            raise McpError('Builtin cleanup does not match the registered native turn')
        deadline = time.monotonic() + timeout if deadline is None else deadline
        if not self.ready_tools(deadline=deadline, validate=validate or self.lease._validate):
            raise McpError('Previously used builtin browser resource is no longer ready')
        before_submit()
        if cancel_event is not None and cancel_event.is_set() or time.monotonic() >= deadline:
            raise McpError('Builtin cleanup canceled or expired before release')
        # Local bundled dispatch does not have ExecutorScoped deduplication.
        # Multiple declarations may arrive; this resource lease only makes a
        # repeated local release harmless. It does not suppress native events.
        # The 600s bound above is for these three fixed manifests' default,
        # not a claim that native Local hooks have a general 600s maximum.
        result = self.lease.retire(deadline=deadline)
        return {'content': [{'type': 'text', 'text': json.dumps(result, separators=(',', ':'))}]}
