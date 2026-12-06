"""Explicit, owner-scoped MCP settings. Never return connection arguments or secrets."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .mcp import McpClient
from .mcp_store import McpRevisionConflict, McpStore, McpStoreError, public_mcp_text as _safe_text

_SERVER_FIELDS = {"name", "transport", "command", "args", "cwd", "url", "enabled", "timeout_seconds", "env", "headers"}
_TARGET_FIELDS = ("transport", "url", "command", "args", "cwd")


def _public(revision, servers):
    return {"revision": revision, "servers": [{"id": item["id"],
        "name": _safe_text(item.get("name") or item["id"], item), "transport": item["transport"],
        "enabled": item.get("enabled", True), "has_auth": bool(item.get("env") or item.get("headers"))}
        for item in servers]}


def _transform(data, previous):
    operation, sid = data.get("operation"), data.get("id")
    allowed = {"revision", "operation", "server"} if operation == "create" else {"revision", "operation", "id", "server"} if operation == "replace" else {"revision", "operation", "id", "enabled"} if operation == "toggle" else {"revision", "operation", "id"}
    if set(data) - allowed or operation not in {"create", "replace", "toggle", "delete"}:
        raise McpStoreError("MCP 设置操作无效。")
    existing = next((item for item in previous if item["id"] == sid), None)
    if operation != "create" and existing is None:
        raise McpStoreError("MCP 连接不存在，请刷新后重试。")
    if operation == "delete":
        return [item for item in previous if item["id"] != sid]
    if operation == "toggle":
        if type(data.get("enabled")) is not bool:
            raise McpStoreError("请选择启用或停用连接。")
        return [{**item, "enabled": data["enabled"]} if item["id"] == sid else item for item in previous]
    submitted = data.get("server")
    if not isinstance(submitted, dict) or set(submitted) - _SERVER_FIELDS:
        raise McpStoreError("MCP 连接字段无效。")
    server = dict(submitted)
    if existing:
        server["id"] = sid
    same_target = existing and all(server.get(key, [] if key == "args" else None) == existing.get(key, [] if key == "args" else None) for key in _TARGET_FIELDS)
    for field in ("env", "headers"):
        incoming = server.get(field, {})
        if not isinstance(incoming, dict) or any(not isinstance(k, str) or not isinstance(v, str) for k, v in incoming.items()):
            raise McpStoreError("认证字段应为名称与文本值的对象。")
        server[field] = {**(existing.get(field, {}) if same_target else {}), **{k: v for k, v in incoming.items() if v.strip()}}
    return [server if item["id"] == sid else item for item in previous] if existing else [*previous, server]


def install_mcp_settings_routes(router, service, user, body):
    testing, test_lock = set(), threading.Lock()

    def store(owner):
        service.directory(owner)
        return McpStore(service.state, owner)

    def failure(error):
        if isinstance(error, McpRevisionConflict):
            return HTTPException(409, str(error))
        if isinstance(error, McpStoreError):
            return HTTPException(400, str(error))
        return HTTPException(400, "MCP 操作未完成，请检查配置和连接后重试。")

    def read(owner):
        return _public(*store(owner).read_versioned())

    def edit(owner, data):
        manager = service.manager(owner)
        with manager._lock:
            if manager._closed or manager.is_busy() or any(task["status"] in {"queued", "running", "waiting_input", "cancelling"} for task in manager.ledger.list_tasks()):
                raise McpRevisionConflict("本地任务运行中，请完成或停止任务后修改 MCP 配置。")
            saved = _public(*store(owner).edit(data.get("revision"), lambda previous: _transform(data, previous)))
        if data.get('operation') != 'create' and getattr(service, 'mcp_apps', None) is not None:
            service.mcp_apps.revoke_owner(owner, server_id=data['id'])
        return saved

    def test_connection(owner, sid, data):
        if set(data) != {"revision"}:
            raise McpStoreError("连接测试只接受配置版本。")
        revision, servers = store(owner).read_versioned()
        if data["revision"] != revision:
            raise McpRevisionConflict("MCP 配置已变化，请刷新后重新测试。")
        server = next((item for item in servers if item["id"] == sid), None)
        if server is None:
            raise McpStoreError("MCP 连接不存在，请刷新后重试。")
        identity = (owner, sid)
        with test_lock:
            if identity in testing:
                raise McpRevisionConflict("此连接正在测试，请等待完成。")
            testing.add(identity)
        client, timer = None, None
        try:
            cancelled = threading.Event()
            timer = threading.Timer(30, cancelled.set)
            timer.daemon = True
            timer.start()
            client = McpClient({**server, "timeout_seconds": min(server.get("timeout_seconds", 30), 5)})
            tools = client.list_tools(cancel_event=cancelled)
            return {"revision": revision, "id": sid, "tools": [{"name": _safe_text(tool["name"], server),
                "description": _safe_text(tool.get("description", ""), server)} for tool in tools]}
        finally:
            if timer:
                timer.cancel()
            try:
                if client:
                    client.close()
            finally:
                with test_lock:
                    testing.discard(identity)

    @router.get("/mcp/settings")
    async def list_settings(request: Request):
        owner = user(request)
        try:
            return JSONResponse(await asyncio.to_thread(read, owner), headers={"Cache-Control": "no-store"})
        except Exception as error:
            raise failure(error) from None

    @router.post("/mcp/settings")
    async def update_settings(request: Request):
        owner, data = user(request), await body(request)
        try:
            return JSONResponse(await asyncio.to_thread(edit, owner, data), headers={"Cache-Control": "no-store"})
        except Exception as error:
            raise failure(error) from None

    @router.post("/mcp/settings/{server_id}/test")
    async def test_settings(request: Request, server_id: str):
        owner, data = user(request), await body(request)
        try:
            return JSONResponse(await asyncio.to_thread(test_connection, owner, server_id, data), headers={"Cache-Control": "no-store"})
        except Exception as error:
            raise failure(error) from None
