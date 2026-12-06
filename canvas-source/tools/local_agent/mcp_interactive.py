"""One bidirectional MCP user exchange, owned by an already submitted ordinary tool call."""
import hashlib
import json
import queue
import threading
import time


class InteractiveMcpCall:
    def __init__(self, client, request, cancel):
        self.client, self.request, self.cancel = client, request, cancel
        self.requests = queue.Queue(maxsize=32)
        self.closed = threading.Event()
        self.lock = threading.Lock()
        self.paused_at = None
        self.user_seconds = 0
        self.seen = {}
        self.waiting = {}
        self.receipts = []

    def remaining(self, deadline):
        with self.lock:
            elapsed = 0 if self.paused_at is None else time.monotonic() - self.paused_at
            return deadline - time.monotonic() + self.user_seconds + elapsed

    def enqueue(self, event):
        from .mcp import McpError
        with self.lock:
            if self.closed.is_set() or event.get("jsonrpc") != "2.0":
                return False
            if event.get("method") == "notifications/cancelled" and "id" not in event:
                params = event.get("params")
                ident = params.get("requestId") if isinstance(params, dict) else None
                if type(ident) in (str, int) and ident in self.waiting:
                    self.waiting[ident].set()
                return True
            ident = event.get("id")
            if event.get("method") != "elicitation/create" or type(ident) not in (str, int):
                return False
            digest = hashlib.sha256(json.dumps(event.get("params"), sort_keys=True, separators=(",", ":")).encode()).digest()
            if ident in self.seen:
                if self.seen[ident] != digest:
                    raise McpError("MCP request ID was reused with different content", outcome_unknown=True)
                return True
            if self.requests.full():
                return False
            ended = threading.Event()
            self.waiting[ident] = ended
            self.seen[ident] = digest
            self.requests.put_nowait((event, ended))
            return True

    def receive(self, entry, send):
        from .mcp import McpCancelled
        event, ended = entry
        ident = event["id"]
        if ended.is_set():
            return
        fields = event.get("params")
        if (not isinstance(fields, dict) or not fields or self.client.redact(fields) != fields or
                set(fields) - {"mode", "message", "requestedSchema", "url", "elicitationId", "_meta"}
                or self.client._version == "2025-03-26" or fields.get("mode") == "url" and self.client._version != "2025-11-25"):
            send({"jsonrpc":"2.0", "id":ident, "error":{"code":-32602,"message":"Unsupported elicitation"}})
            return
        with self.lock:
            self.paused_at = time.monotonic()
        try:
            try:
                answer, receipt = self.request(self.client.server_id, ident, fields, ended)
            except McpCancelled:
                if ended.is_set():
                    return
                raise
            except ValueError:
                send({"jsonrpc":"2.0","id":ident,"error":{"code":-32602,"message":"Unsupported elicitation"}})
                return
        finally:
            with self.lock:
                self.user_seconds += time.monotonic() - self.paused_at
                self.paused_at = None
        if ended.is_set():
            receipt(False)
            return
        if self.cancel is not None and self.cancel.is_set():
            receipt(False)
            raise McpCancelled("The original MCP tool call is no longer active", outcome_unknown=True)
        result = {"action":answer["action"]}
        if answer["content"] is not None:
            result["content"] = answer["content"]
        self.receipts.append(receipt)
        send({"jsonrpc":"2.0","id":ident,"result":result})

    def close(self):
        with self.lock:
            self.closed.set()
            for ended in self.waiting.values():
                ended.set()

    def finish(self, delivered):
        self.close()
        for receipt in self.receipts:
            receipt(delivered)
