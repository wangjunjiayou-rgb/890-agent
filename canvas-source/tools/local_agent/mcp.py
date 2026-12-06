"""Owned MCP clients for configured servers, with no automatic side-effect retry.

Configuration comes only from the trusted 890 backend, never from model arguments.
Stdio servers execute with the user's OS permissions; this module is not a sandbox.
HTTP disconnect/cancellation cannot prove a remote operation was undone.
"""
from __future__ import annotations

import ipaddress
import base64
import json
import hashlib
import math
import os
from pathlib import Path
import queue
import re
import threading
import time
from typing import Any, Mapping
from urllib.parse import parse_qsl, urlsplit

import httpx

from .transport import StdioJsonRpcTransport, TransportStartError


PROTOCOL_VERSION = "2025-06-18"
SUPPORTED_VERSIONS = frozenset({"2025-03-26", "2025-06-18", "2025-11-25"})
MAX_TOOLS = 64
MAX_SCHEMA_BYTES = 16384
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_APP_HTML_BYTES = 20_000_000
# JSON can encode every one-byte character as six ASCII bytes (\u00XX).
MAX_APP_WIRE_BYTES = MAX_APP_HTML_BYTES * 6 + 65536
MAX_ARGUMENT_BYTES = 65536
_BASE_ENV = frozenset({"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC", "PATHEXT"})


class McpError(RuntimeError):
    def __init__(self, message: str, *, outcome_unknown: bool = False):
        super().__init__(message)
        self.outcome_unknown = outcome_unknown


class McpCancelled(McpError):
    pass


def _cancelled(event):
    return event is not None and event.is_set()


def _encoded(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def validate_input_schema(schema):
    """Limit model-visible schemas; do not fetch external $ref resources."""
    try:
        if not isinstance(schema, dict) or schema.get("type") != "object" or len(_encoded(schema)) > MAX_SCHEMA_BYTES:
            raise ValueError()
        remaining = [2048]

        def visit(value, depth=0):
            remaining[0] -= 1
            if depth > 16 or remaining[0] < 0:
                raise ValueError()
            if isinstance(value, dict):
                for key, child in value.items():
                    if key in ("$ref", "$dynamicRef") and (not isinstance(child, str) or not child.startswith("#")):
                        raise ValueError()
                    visit(child, depth + 1)
            elif isinstance(value, list):
                for child in value:
                    visit(child, depth + 1)
        visit(schema)
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise McpError("MCP tool schema is invalid or exceeds the supported size/depth limit") from None
    return json.loads(_encoded(schema))


class _McpStdioTransport(StdioJsonRpcTransport):
    # Codex App Server omits this member; MCP requires the JSON-RPC 2.0 envelope.
    def _write(self, message, pending_id=None):
        if message.get("method") == "tools/call":
            self._interactive = getattr(self, "_next_interactive", None)
        if (getattr(self, '_app_resource_uri', None) is not None
                and message.get('method') == 'resources/read'
                and message.get('params') == {'uri': self._app_resource_uri}):
            self._app_resource_id = message['id']
        return super()._write({"jsonrpc": "2.0", **message}, pending_id=pending_id)

    def _queue_event(self, message):
        exchange = getattr(self, "_interactive", None)
        try:
            if exchange is not None and exchange.enqueue(message):
                return
        except McpError as exc:
            raise ValueError("Invalid MCP request") from exc
        if message.get("method") == "elicitation/create" and type(message.get("id")) in (str, int):
            self.respond(message["id"], error={"code": -32601, "message": "No matching interactive call"})
        else:
            super()._queue_event(message)

    def _read_message(self):
        # Incremental reads allow a request admitted after the reader began
        # waiting to opt in. Other IDs/notifications retain the original bound.
        raw = bytearray()
        while True:
            chunk = self._process.stdout.readline(65536)
            raw.extend(chunk)
            app_id = getattr(self, '_app_resource_id', None)
            limit = MAX_APP_WIRE_BYTES if app_id is not None else self._MAX_MESSAGE_BYTES
            if len(raw) > limit:
                raise ValueError('oversized message')
            if not chunk or chunk.endswith(b'\n'):
                break
        if len(raw) > self._MAX_MESSAGE_BYTES:
            message = json.loads(raw)
            if (not isinstance(message, dict) or 'method' in message
                    or app_id is None or message.get('id') != app_id):
                raise ValueError('oversized unrelated message')
        return bytes(raw)


class McpClient:
    """One initialized connection. Failed/closed connections are never replayed.

    Supported configuration: id, transport, enabled, timeout_seconds; stdio uses
    command/args/cwd/env, HTTP uses url/headers. Only explicit env values plus a
    small OS bootstrap set are inherited by a stdio server. No server keys are
    written to a Codex home, returned by this object, or included in errors.
    """
    def __init__(self, config: Mapping[str, Any], *, workdir=None, owner_lease=None, apps_enabled=False):
        if owner_lease is not None:
            from .owner_process_lease import OwnerProcessLease
            if type(owner_lease) is not OwnerProcessLease or owner_lease._live()['kind'] != 'parent_session':
                raise McpError("Invalid private MCP resource owner")
        if not isinstance(config, Mapping):
            raise McpError("Invalid MCP configuration")
        server_id = config.get("id")
        if not isinstance(server_id, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", server_id):
            raise McpError("MCP server requires a unique short identifier")
        self.server_id = server_id
        self.transport_kind = config.get("transport", "stdio")
        if self.transport_kind not in ("stdio", "http"):
            raise McpError("MCP transport must be stdio or http")
        timeout = config.get("timeout_seconds", 30)
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0.1 <= timeout <= 60:
            raise McpError("MCP timeout must be between 0.1 and 60 seconds")
        self.timeout = float(timeout)
        self._lock = threading.RLock()
        self._serial = threading.Lock()
        self._closed = False
        self._initialized = False
        self._ready_tools = None
        self._resources_only = False
        self._has_resources = False
        self._apps_enabled = apps_enabled is True
        self.elicitation_enabled = False
        self._app_resource_uri = None
        self._stdio = None
        self._http = None
        self._parent_lease, self._owner_resource = owner_lease, None
        self._session_id = None
        self._version = PROTOCOL_VERSION
        self._next_id = 1
        self._secrets = []
        if self.transport_kind == "stdio":
            command, args, supplied = config.get("command"), config.get("args", []), config.get("env", {})
            if (not isinstance(command, str) or not command or len(command) > 4096
                    or not isinstance(args, (list, tuple)) or len(args) > 64
                    or any(not isinstance(arg, str) or len(arg) > 8192 for arg in args)
                    or not isinstance(supplied, Mapping) or len(supplied) > 64
                    or any(not isinstance(k, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", k)
                           or not isinstance(v, str) or "\x00" in v for k, v in supplied.items())):
                raise McpError("Invalid MCP stdio command or explicit environment")
            self._command = [command, *args]
            self._env = {k: v for k, v in os.environ.items() if k.upper() in _BASE_ENV}
            self._env.update(supplied)
            self._secrets = [v for v in supplied.values() if v]
            cwd = config.get("cwd", workdir)
            if cwd is not None and (not isinstance(cwd, (str, Path)) or not Path(cwd).is_dir()):
                raise McpError("MCP working directory does not exist")
            self._cwd = str(Path(cwd).resolve()) if cwd is not None else None
        else:
            url, headers = config.get("url"), config.get("headers", {})
            try:
                parsed = urlsplit(url)
                loopback = parsed.hostname == "localhost"
                if not loopback:
                    try:
                        loopback = ipaddress.ip_address(parsed.hostname).is_loopback
                    except (ValueError, TypeError):
                        pass
                if (not isinstance(url, str) or len(url) > 8192 or not parsed.hostname
                        or parsed.username is not None or parsed.password is not None or parsed.fragment
                        or not (parsed.scheme == "https" or (parsed.scheme == "http" and loopback))):
                    raise ValueError()
                if (not isinstance(headers, Mapping) or len(headers) > 32
                        or any(not isinstance(k, str) or not isinstance(v, str) or len(v) > 8192
                               or "\r" in k + v or "\n" in k + v for k, v in headers.items())
                        or any(k.lower() in {"host", "content-length", "mcp-session-id", "mcp-protocol-version"} for k in headers)):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError):
                raise McpError("Invalid MCP HTTP URL or headers; use HTTPS or loopback HTTP") from None
            self._url = url
            self._headers = dict(headers)
            self._secrets = [v for v in headers.values() if v] + [v for _, v in parse_qsl(parsed.query) if v]
            for name, value in headers.items():
                if name.lower() in {"authorization", "proxy-authorization"} and " " in value:
                    self._secrets.append(value.split(" ", 1)[1])

    def redact(self, value):
        """Redact server-returned text before it reaches model/UI/log consumers."""
        if isinstance(value, str):
            for secret in sorted(self._secrets, key=len, reverse=True):
                value = value.replace(secret, "[REDACTED]")
            value = re.sub(r"(?i)\bBearer\s+[^\s\"'<>]+", "Bearer [REDACTED]", value)
            value = re.sub(r"\bsk-[A-Za-z0-9_-]{8,}", "[REDACTED]", value)
            value = re.sub(r"(?i)((?:api[_-]?key|token|password|secret|authorization)\s*[:=]\s*)[^\s,;]+",
                           r"\1[REDACTED]", value)
            return value
        if isinstance(value, list):
            return [self.redact(item) for item in value]
        if isinstance(value, dict):
            return {self.redact(key): self.redact(item) for key, item in value.items()}
        return value

    def _check(self, cancel_event=None):
        if _cancelled(cancel_event):
            raise McpCancelled("MCP operation cancelled")
        if self._closed:
            raise McpError("MCP connection is closed; reconnect explicitly before new work")

    def connect(self, cancel_event=None):
        with self._serial:
            self._check(cancel_event)
            if self._initialized:
                return
            try:
                if self._parent_lease is not None and self._owner_resource is None:
                    self._owner_resource = self._parent_lease.open_host(self.transport_kind)
                if self.transport_kind == "stdio":
                    try:
                        self._stdio = _McpStdioTransport(self._command, cwd=self._cwd, env=self._env,
                            redact_values=self._secrets, stderr_limit=1024,
                            **({'owner_lease': self._owner_resource} if self._owner_resource is not None else {}))
                    except TransportStartError as error:
                        self._stdio = error.cleanup_transport
                        raise
                else:
                    if self._owner_resource is not None:
                        self._owner_resource.starting_http()
                    self._http = httpx.Client(timeout=httpx.Timeout(self.timeout, connect=min(10, self.timeout)),
                                              follow_redirects=False, trust_env=False)
                capabilities = {"extensions": {"io.modelcontextprotocol/ui": {"mimeTypes": ["text/html;profile=mcp-app"]}}} if self._apps_enabled else {}
                if self.elicitation_enabled:
                    capabilities["elicitation"] = {"form": {}, "url": {}}
                result = self._exchange("initialize", {"protocolVersion": "2025-11-25" if self.elicitation_enabled else PROTOCOL_VERSION,
                    "capabilities": capabilities,
                    "clientInfo": {"name": "890-workbench", "version": "1.0"}}, cancel_event)
                if not isinstance(result, dict) or result.get("protocolVersion") not in SUPPORTED_VERSIONS:
                    raise McpError("MCP server returned an unsupported protocol version")
                capabilities = result.get("capabilities")
                if not isinstance(capabilities, dict) or not any(isinstance(capabilities.get(key), dict) for key in ('tools', 'resources')):
                    raise McpError("MCP server does not advertise tools or resources")
                self._has_resources = isinstance(capabilities.get('resources'), dict)
                self._resources_only = not isinstance(capabilities.get('tools'), dict)
                self._version = result["protocolVersion"]
                self._exchange("notifications/initialized", {}, cancel_event, notification=True)
                self._initialized = True
            except McpError:
                self.close()
                raise
            except Exception:
                self.close()
                raise McpError("MCP initialization failed; check the server configuration") from None

    def _http_exchange(self, message, cancel_event, deadline, notification, request_timeout=None, interactive=None):
        self._check(cancel_event)
        headers = {**self._headers, "Accept": "application/json, text/event-stream",
                   "Content-Type": "application/json", "MCP-Protocol-Version": self._version}
        if self._session_id:
            headers["Mcp-Session-Id"] = self._session_id
        options = {} if request_timeout is None else {"timeout": httpx.Timeout(request_timeout, connect=min(10, request_timeout))}
        if interactive is not None:
            # The owning exchange enforces its deadline outside time spent waiting for a user.
            options["timeout"] = httpx.Timeout(self.timeout, read=None, connect=min(10, self.timeout))
        with self._http.stream("POST", self._url, headers=headers, content=_encoded(message), **options) as response:
            if response.status_code in (401, 403):
                raise McpError("MCP authentication was rejected")
            if response.status_code == 404 and self._session_id:
                raise McpError("MCP session was lost; request was not retried", outcome_unknown=not notification)
            if response.status_code not in ((202, 204) if notification else (200,)):
                raise McpError("MCP server returned HTTP status %d; request was not retried" % response.status_code,
                               outcome_unknown=not notification)
            session = response.headers.get("Mcp-Session-Id")
            if session is not None:
                if (self._session_id and session != self._session_id and
                        (interactive is not None or "result" in message or "error" in message)):
                    raise McpError("MCP session changed during the original tool call", outcome_unknown=True)
                if len(session) > 256 or not session or any(ord(c) < 33 or ord(c) > 126 for c in session):
                    raise McpError("MCP server returned an invalid session identifier")
                self._session_id = session
                self._secrets.append(session)
            if notification:
                return None
            mime = response.headers.get("content-type", "").split(";")[0].strip().lower()
            if mime not in ("application/json", "text/event-stream"):
                raise McpError("MCP response has an unsupported content type")
            total, pending, data_lines = 0, b"", []
            for chunk in response.iter_bytes():
                self._check(cancel_event)
                if (interactive.remaining(deadline) if interactive is not None else deadline-time.monotonic()) <= 0:
                    raise McpError("MCP request timed out; outcome may be unknown", outcome_unknown=True)
                total += len(chunk)
                app_read = (self._app_resource_uri is not None and message.get('method') == 'resources/read'
                            and message.get('params') == {'uri': self._app_resource_uri})
                if total > (MAX_APP_WIRE_BYTES if app_read else MAX_RESPONSE_BYTES):
                    raise McpError("MCP response exceeded the size limit", outcome_unknown=True)
                pending += chunk
                if mime == "application/json":
                    continue
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    line = line.rstrip(b"\r")
                    if line.startswith(b"data:"):
                        data_lines.append(line[5:].lstrip())
                    elif not line and data_lines:
                        event = json.loads(b"\n".join(data_lines))
                        data_lines = []
                        if isinstance(event, dict) and event.get("id") == message.get("id") and "method" not in event:
                            return self._unwrap(event, message["id"])
                        if isinstance(event, dict) and "method" in event and interactive is not None and interactive.enqueue(event):
                            continue
                        if isinstance(event, dict) and "id" in event and "method" in event:
                            raise McpError("MCP server requested an unsupported client capability")
            if mime == "application/json":
                return self._unwrap(json.loads(pending), message["id"])
            raise McpError("MCP stream ended without a result; request was not retried", outcome_unknown=True)

    def _unwrap(self, response, request_id):
        if (not isinstance(response, dict) or response.get("jsonrpc") != "2.0"
                or response.get("id") != request_id or ("result" in response) == ("error" in response)):
            raise McpError("MCP server returned an invalid JSON-RPC response", outcome_unknown=True)
        if "error" in response:
            # Server error messages/data can contain URLs and credentials: never echo them.
            raise McpError("MCP server rejected the request")
        return response["result"]

    def _exchange(self, method, params, cancel_event=None, *, notification=False, timeout=None, before_submit=None, submission_guard=None, interactive=None):
        if submission_guard is not None and (submission_guard is not cancel_event
                or self.transport_kind != 'stdio' or notification or before_submit is None
                or method != 'tools/call'):
            raise McpError('Invalid browser submission boundary')
        self._check(cancel_event)
        request_id = self._next_id
        self._next_id += 1
        message = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notification:
            message["id"] = request_id
        result_queue = queue.Queue(maxsize=1)
        request_timeout = self.timeout if timeout is None else timeout
        deadline = time.monotonic() + request_timeout

        submitted = False
        submission_lock = threading.Lock()
        abandoned = False

        def stop_private(error):
            # Commit and revocation share one boundary. An abandoned worker may
            # never submit later, even after cancellation has been cleared.
            nonlocal abandoned
            with submission_lock:
                abandoned = not submitted
                error.outcome_unknown = method == "tools/call" and submitted
            if submitted:
                try:
                    self.close()
                except Exception:
                    pass  # Cleanup cannot turn a committed effect into known-unsent.
            raise error

        def perform():
            nonlocal submitted
            try:
                if before_submit is not None:
                    before_submit()
                    with submission_lock:
                        if submission_guard is None:
                            if abandoned or time.monotonic() >= deadline:
                                raise McpError("MCP Hook expired or was revoked before transport submission")
                            self._check(cancel_event)
                            submitted = True
                        else:
                            def accept_browser_submission():
                                nonlocal submitted
                                if abandoned or time.monotonic() >= deadline:
                                    raise McpError("Browser call expired before transport acceptance")
                                self._check(cancel_event)
                                submitted = True
                            submission_guard.commit(self, deadline, accept_browser_submission)
                else:
                    self._check(cancel_event)
                    submitted = True
                if self.transport_kind == "stdio":
                    if method == "tools/call":
                        self._stdio._next_interactive = interactive
                    result = self._stdio.notify(method, params) if notification else self._stdio.request(method, params, timeout=None if interactive else request_timeout)
                else:
                    result = self._http_exchange(message, cancel_event, deadline, notification,
                                                 request_timeout=timeout, **({"interactive":interactive} if interactive else {}))
                result_queue.put((True, result))
            except BaseException as exc:
                result_queue.put((False, exc))
            finally:
                if interactive is not None:
                    interactive.close()

        worker = threading.Thread(target=perform, name="890-mcp-exchange", daemon=True)
        worker.start()
        while True:
            if _cancelled(cancel_event):
                if before_submit is not None:
                    stop_private(McpCancelled("MCP operation cancelled; an already submitted operation may still complete"))
                self.close()
                raise McpCancelled("MCP operation cancelled; an already submitted operation may still complete",
                                   outcome_unknown=method == "tools/call" and (before_submit is None or submitted))
            remaining = interactive.remaining(deadline) if interactive is not None else deadline - time.monotonic()
            if remaining <= 0:
                if before_submit is not None:
                    stop_private(McpError("MCP request timed out; request was not retried"))
                self.close()
                raise McpError("MCP request timed out; request was not retried", outcome_unknown=method == "tools/call" and (before_submit is None or submitted))
            try:
                ok, result = result_queue.get(timeout=min(0.05, remaining))
            except queue.Empty:
                if interactive is not None and not interactive.closed.is_set():
                    try:
                        event = interactive.requests.get_nowait()
                    except queue.Empty:
                        continue
                    def reply(packet):
                        if self.transport_kind == "http":
                            self._http_exchange(packet, cancel_event, time.monotonic() + self.timeout, True)
                        elif "error" in packet:
                            self._stdio.respond(packet["id"], error=packet["error"])
                        else:
                            self._stdio.respond(packet["id"], packet["result"])
                    interactive.receive(event, reply)
                continue
            if ok:
                if _cancelled(cancel_event):
                    if before_submit is not None:
                        stop_private(McpCancelled("MCP operation completed as cancellation arrived; verify its result before retrying"))
                    self.close()
                    raise McpCancelled("MCP operation completed as cancellation arrived; verify its result before retrying",
                                       outcome_unknown=method == "tools/call" and (before_submit is None or submitted))
                try:
                    self._check()
                except McpError as exc:
                    if before_submit is not None:
                        stop_private(exc)
                    raise
                return result
            if before_submit is not None:
                if not isinstance(result, McpError):
                    result = McpError("MCP Hook call failed; request was not retried")
                stop_private(result)
            self.close()
            if isinstance(result, McpError):
                # Once tools/call was dispatched, even a malformed response or
                # server-side error cannot establish that no side effect occurred.
                result.outcome_unknown = result.outcome_unknown or method == "tools/call"
                raise result
            raise McpError("MCP connection failed; request was not retried", outcome_unknown=method == "tools/call" and (before_submit is None or submitted)) from None

    def list_tools(self, cancel_event=None):
        self.connect(cancel_event)
        tools, seen, cursor = [], set(), None
        if self._resources_only:
            with self._lock:
                self._check(cancel_event)
                self._ready_tools = []
            return []
        with self._serial:
            for _ in range(8):
                result = self._exchange("tools/list", {"cursor": cursor} if cursor else {}, cancel_event)
                if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
                    raise McpError("MCP server returned an invalid tool list")
                for tool in result["tools"]:
                    if not isinstance(tool, dict):
                        raise McpError("MCP server returned an invalid tool definition")
                    name = tool.get("name")
                    if not isinstance(name, str) or not name or len(name) > 128 or name in seen:
                        raise McpError("MCP tool names are missing, duplicated or too long")
                    schema = validate_input_schema(tool.get("inputSchema"))
                    description = tool.get("description", "")
                    if not isinstance(description, str):
                        raise McpError("MCP tool description must be text")
                    title = tool.get("title")
                    if not title and isinstance(tool.get("annotations"), dict):
                        title = tool["annotations"].get("title")
                    tools.append({"name": name, "description": self.redact(description)[:2000],
                                  **({"title": self.redact(title)[:200]} if isinstance(title, str) and title else {}),
                                  "inputSchema": self.redact(schema),
                                  **({"_meta": json.loads(_encoded(tool["_meta"]))} if "_meta" in tool else {})})
                    seen.add(name)
                    if len(tools) > MAX_TOOLS:
                        raise McpError("MCP server exceeds the 64-tool limit")
                next_cursor = result.get("nextCursor")
                if next_cursor is None:
                    with self._lock:
                        self._ready_tools = json.loads(_encoded(tools))
                    return tools
                if not isinstance(next_cursor, str) or not next_cursor or len(next_cursor) > 2048 or next_cursor == cursor:
                    raise McpError("MCP server returned an invalid pagination cursor")
                cursor = next_cursor
        raise McpError("MCP tool pagination exceeded the supported limit")

    def list_resources(self, cancel_event=None):
        self.connect(cancel_event)
        if not self._has_resources:
            return []
        resources, seen, cursors, cursor = [], set(), set(), None
        with self._serial:
            for _ in range(8):
                result = self._exchange('resources/list', {'cursor': cursor} if cursor else {}, cancel_event)
                if not isinstance(result, dict) or not isinstance(result.get('resources'), list):
                    raise McpError('MCP server returned an invalid resource list')
                for row in result['resources']:
                    if (not isinstance(row, dict) or not isinstance(row.get('uri'), str) or not row['uri']
                            or len(row['uri']) > 4096 or any(ord(c) < 32 for c in row['uri'])
                            or not isinstance(row.get('name'), str) or not row['name'] or len(row['name']) > 512 or any(ord(c) < 32 or ord(c) == 127 for c in row['name'])
                            or row['uri'] in seen):
                        raise McpError('MCP server returned an invalid resource')
                    # A redacted URI is no longer the same opaque resource identifier.
                    if self.redact(row['uri']) != row['uri']:
                        raise McpError('MCP resource identifier contains private connection information')
                    item = {'uri': row['uri'], 'name': self.redact(row['name'])}
                    for key in ('title', 'description', 'mimeType'):
                        if key in row:
                            if not isinstance(row[key], str) or len(row[key]) > 2000 or key != 'description' and any(ord(c) < 32 or ord(c) == 127 for c in row[key]):
                                raise McpError('MCP resource metadata is invalid')
                            item[key] = self.redact(row[key])
                    resources.append(item)
                    seen.add(row['uri'])
                    if len(resources) > 256:
                        raise McpError('MCP resource list exceeds the 256-resource limit')
                cursor = result.get('nextCursor')
                if cursor is None:
                    return resources
                if not isinstance(cursor, str) or not cursor or len(cursor) > 2048 or cursor in cursors:
                    raise McpError('MCP resource pagination cursor is invalid')
                cursors.add(cursor)
        raise McpError('MCP resource pagination exceeded the supported limit')

    def read_resource(self, uri, cancel_event=None):
        if not isinstance(uri, str) or not uri or len(uri) > 4096 or any(ord(c) < 32 for c in uri):
            raise McpError('Invalid MCP resource identifier')
        self.connect(cancel_event)
        if not self._has_resources:
            raise McpError('MCP server does not advertise resources')
        with self._serial:
            result = self._exchange('resources/read', {'uri': uri}, cancel_event)
        if (not isinstance(result, dict) or not isinstance(result.get('contents'), list)
                or not 1 <= len(result['contents']) <= 32 or len(_encoded(result)) > MAX_RESPONSE_BYTES):
            raise McpError('MCP server returned invalid resource contents')
        for row in result['contents']:
            if (not isinstance(row, dict) or not isinstance(row.get('uri'), str) or not row['uri']
                    or ('text' in row) == ('blob' in row)
                    or not isinstance(row.get('text', row.get('blob')), str)
                    or 'mimeType' in row and not isinstance(row['mimeType'], str)):
                raise McpError('MCP server returned invalid resource contents')
        return self.redact(result)

    def read_app_resource(self, uri, cancel_event=None):
        """A registered App UI read; never silently rewrite executable HTML."""
        if (not self._apps_enabled or not isinstance(uri, str) or not uri.startswith('ui://')
                or len(uri) > 4096 or any(ord(c) < 32 or ord(c) == 127 for c in uri)):
            raise McpError('Invalid registered MCP App resource')
        try:
            self.connect(cancel_event)
            if not self._has_resources:
                raise McpError('MCP App server does not advertise resources')
            with self._serial:
                self._app_resource_uri = uri
                if self._stdio is not None:
                    self._stdio._app_resource_uri = uri
                try:
                    result = self._exchange('resources/read', {'uri': uri}, cancel_event)
                    if (not isinstance(result, dict) or not isinstance(result.get('contents'), list)
                            or len(result['contents']) != 1 or len(_encoded(result)) > MAX_APP_WIRE_BYTES):
                        raise McpError('MCP App returned invalid resource contents')
                    row = result['contents'][0]
                    if (not isinstance(row, dict) or row.get('uri') != uri
                            or row.get('mimeType', '').replace(' ', '').lower() != 'text/html;profile=mcp-app'
                            or ('text' in row) == ('blob' in row)):
                        raise McpError('MCP App returned an unsupported resource')
                    if 'blob' in row:
                        raw = base64.b64decode(row['blob'], validate=True)
                        text = raw.decode('utf8')
                    else:
                        text = row['text']
                        raw = text.encode('utf8')
                    if len(raw) > MAX_APP_HTML_BYTES:
                        raise McpError('MCP App resource exceeds 20000000 UTF-8 bytes')
                    if any(secret in text for secret in self._secrets if secret):
                        raise McpError('MCP App resource contains private connection information')
                    metadata = row.get('_meta', {})
                    if not isinstance(metadata, dict) or self.redact(metadata) != metadata:
                        raise McpError('MCP App resource metadata contains private information')
                    return {'contents': [{'uri': uri, 'mimeType': 'text/html;profile=mcp-app',
                                          'text': text, '_meta': json.loads(_encoded(metadata))}]}
                finally:
                    self._app_resource_uri = None
                    if self._stdio is not None:
                        self._stdio._app_resource_uri = None
                        self._stdio._app_resource_id = None
        except Exception as error:
            self.close()
            if isinstance(error, McpError):
                raise
            raise McpError('MCP App resource could not be read safely') from None

    def call_tool(self, name, arguments, cancel_event=None, *, before_submit=None, submission_guard=None, user_request=None,
                  host_metadata=None):
        try:
            if not isinstance(name, str) or not isinstance(arguments, dict) or len(_encoded(arguments)) > MAX_ARGUMENT_BYTES:
                raise ValueError()
        except (ValueError, TypeError, UnicodeError, RecursionError):
            raise McpError("Invalid MCP tool arguments") from None
        self.connect(cancel_event)
        with self._serial:
            kwargs = {'before_submit': before_submit} if before_submit is not None else {}
            if submission_guard is not None:
                kwargs['submission_guard'] = submission_guard
            interactive = None
            if user_request is not None and self.elicitation_enabled:
                from .mcp_interactive import InteractiveMcpCall
                interactive = InteractiveMcpCall(self, user_request, cancel_event)
                kwargs["interactive"] = interactive
            delivered = False
            try:
                params = {"name": name, "arguments": arguments}
                if host_metadata is not None:
                    params["_meta"] = host_metadata
                result = self._exchange("tools/call", params, cancel_event, **kwargs)
                if not isinstance(result, dict) or not isinstance(result.get("content", []), list):
                    raise McpError("MCP tool returned an invalid result", outcome_unknown=True)
                delivered = True
            except Exception:
                if interactive is not None:
                    interactive.close()
                    self.close()
                raise
            finally:
                if interactive is not None:
                    interactive.finish(delivered)
        return self.redact(result)

    def hook_configuration_identity(self):
        """Private digest of this constructed client, never transport credentials."""
        with self._lock:
            self._check()
            value = {'id': self.server_id, 'transport': self.transport_kind, 'timeout': self.timeout}
            if self.transport_kind == 'stdio':
                value.update(command=self._command, env=self._env, cwd=self._cwd)
            else:
                value.update(url=self._url, headers=self._headers)
            return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'),
                                            ensure_ascii=False).encode('utf8')).hexdigest()

    def ready_tools(self):
        """Return the last complete catalog, including model-hidden tools, without I/O."""
        with self._lock:
            self._check()
            if not self._initialized or self._ready_tools is None:
                raise McpError("MCP catalog is not ready; no connection was started")
            return json.loads(_encoded(self._ready_tools))

    def call_tool_ready(self, name, arguments, *, metadata, timeout, cancel_event=None, before_submit=None):
        """Use an already initialized client. Caller must verify the private Hook grant.

        Waiting for another call uses this call's deadline and cancellation token;
        unavailable clients are never connected or retried by this method.
        """
        try:
            if (not isinstance(name, str) or not name or not isinstance(arguments, dict)
                    or not isinstance(metadata, dict) or isinstance(timeout, bool)
                    or not isinstance(timeout, (int, float)) or not math.isfinite(timeout)
                    or timeout <= 0 or len(_encoded(arguments)) > MAX_ARGUMENT_BYTES
                    or len(_encoded(metadata)) > MAX_ARGUMENT_BYTES):
                raise ValueError()
            if before_submit is not None and not callable(before_submit):
                raise ValueError()
            # Snapshot caller data before waiting, preserving typed nested arguments.
            params = json.loads(_encoded({"name": name, "arguments": arguments, "_meta": metadata}))
        except (ValueError, TypeError, UnicodeError, RecursionError, OverflowError):
            raise McpError("Invalid ready MCP call") from None
        deadline = time.monotonic() + min(timeout, self.timeout)
        self._check(cancel_event)
        if not self._initialized:
            raise McpError("MCP server is not ready; no connection was started")
        while True:
            self._check(cancel_event)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise McpError("MCP call expired before submission; request was not sent")
            if self._serial.acquire(timeout=min(0.05, remaining)):
                break
        try:
            self._check(cancel_event)
            if not self._initialized:
                raise McpError("MCP server is not ready; no connection was started")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise McpError("MCP call expired before submission; request was not sent")
            result = self._exchange("tools/call", params, cancel_event, timeout=remaining, before_submit=before_submit)
        finally:
            self._serial.release()
        if not isinstance(result, dict) or not isinstance(result.get("content", []), list):
            raise McpError("MCP tool returned an invalid result", outcome_unknown=True)
        return self.redact(result)

    def close(self):
        with self._lock:
            self._closed = True
            stdio, http = self._stdio, self._http
        if stdio is not None:
            stdio.close()
            with self._lock:
                if self._stdio is stdio:
                    self._stdio = None
        if http is not None:
            http.close()
            with self._lock:
                if self._http is http:
                    self._http = None
        with self._lock:
            if self._owner_resource is not None and self._stdio is None and self._http is None:
                self._owner_resource.client_closed()
                self._owner_resource = None

    def __enter__(self):
        self.connect()
        return self

    def __exit__(self, *_args):
        self.close()
