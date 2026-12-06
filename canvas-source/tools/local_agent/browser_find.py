"""Private controls for the browser started by this workbench session."""
import asyncio
import json
import re
import secrets


def environment(session):
    session.find_channel = secrets.token_hex(24)
    session.find_token = secrets.token_hex(32)
    return {"WORKBENCH_FIND_CHANNEL": session.find_channel, "WORKBENCH_FIND_TOKEN": session.find_token}


def validate(value):
    if not isinstance(value, dict) or set(value) - {"command", "document_id", "query", "focus_page"}:
        raise ValueError("网页查找参数无效。")
    command = value.get("command")
    if command not in ("probe", "query", "next", "previous", "close"):
        raise ValueError("网页查找操作无效。")
    if "focus_page" in value and (command != "close" or type(value["focus_page"]) is not bool):
        raise ValueError("网页查找焦点参数无效。")
    doc = value.get("document_id")
    if (command != "probe" or "document_id" in value) and (not isinstance(doc, str) or not re.fullmatch(r"[a-f0-9]{32}", doc)):
        raise ValueError("请重新选择当前网页。")
    if ("query" in value) != (command == "query") or (command == "query" and (
            not isinstance(value["query"], str) or len(value["query"]) > 8192)):
        raise ValueError("网页查找文本无效或过长。")
    return value


def validate_navigation(value):
    if not isinstance(value, dict):
        raise ValueError("浏览器导航参数无效。")
    command = value.get("command")
    if command == "status" and set(value) == {"command"}:
        return value
    if command not in ("navigate", "history", "back", "forward", "reload", "stop"):
        raise ValueError("浏览器导航操作无效。")
    keys = {"command", "page_id", "entry_id"} | ({"url"} if command == "navigate" else set())
    if command=="history":
        keys.add("history_id")
        if not isinstance(value.get("history_id"),str) or not re.fullmatch(r"[a-f0-9]{32}",value["history_id"]):
            raise ValueError("浏览历史记录无效。")
    if (set(value) != keys or not isinstance(value["page_id"], str)
            or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", value["page_id"])
            or type(value["entry_id"]) is not int or value["entry_id"] < 0):
        raise ValueError("网页已变化，请刷新地址栏后再操作。")
    if command == "navigate" and (not isinstance(value["url"], str) or len(value["url"]) > 8192):
        raise ValueError("网页地址无效。")
    return value


def _navigation_result(value):
    if isinstance(value, dict):
        state = value.get("state")
        if state in ("changed", "unavailable", "invalid"):
            return {"state":state}
        if state == "pending" and type(value.get("pending")) is bool:
            return {"state":"pending","pending":value["pending"]}
        if (state in ("ready", "dispatched") and isinstance(value.get("url"), str)
                and len(value["url"]) <= 8192 and type(value.get("entry_id")) is int
                and isinstance(value.get("page_id"), str) and value.get("error") in (None, "navigation_failed")
                and all(type(value.get(key)) is bool for key in ("loading", "can_back", "can_forward"))):
            result = {key:value[key] for key in ("state","page_id","entry_id","url","loading","can_back","can_forward","error")}
            if isinstance(value.get("title"), str) and value["title"]:
                result["title"] = value["title"][:1024]
            if value.get("certificate_error") is True:
                result["certificate_error"] = True
            return result
    raise ValueError("浏览器导航状态无效。")


async def _exchange(session, request):
    loop = asyncio.get_running_loop()
    viewport = request.get("command") == "viewport"
    navigation = request.get("kind") == "navigation"
    image_limit = 64 if viewport and request["viewport"]["command"] == "screenshot" else 4
    reader = asyncio.StreamReader(limit=image_limit * 1024 * 1024 + 512 if viewport else 32768 if navigation or request.get("command") == "annotation" else 2048)
    protocol = asyncio.StreamReaderProtocol(reader)
    address = r"\\.\pipe\890-workbench-find-" + session.find_channel
    transport, _ = await loop.create_pipe_connection(lambda: protocol, address)
    try:
        transport.write(json.dumps({"token": session.find_token, "request": request},
                                   ensure_ascii=True, separators=(",", ":")).encode("ascii") + b"\n")
        raw = await reader.readline()
        value = json.loads(raw)
        if request['command'] == 'private-clear-data':
            return value
        if request['command'] == 'download-cancel':
            return {'state': 'accepted' if isinstance(value,dict) and value.get('state')=='accepted' else 'unavailable'}
        if request['command'] == 'annotation':
            if not isinstance(value, dict) or not isinstance(value.get('state'), str):
                raise ValueError
            return value
        if navigation:
            if request['command'] == 'bind-workspace-tab':
                return {'state': 'bound' if isinstance(value, dict) and value.get('state') == 'bound' else 'unavailable'}
            return _navigation_result(value)
        if viewport:
            from .browser_viewport import response
            return response(value, request["viewport"]["command"])
        if (not isinstance(value, dict) or value.get("state") not in {"ready", "changed", "unavailable"}
                or not isinstance(value.get("document_id"), str)
                or not re.fullmatch(r"(?:[a-f0-9]{32})?", value["document_id"])
                or type(value.get("active")) is not int or type(value.get("total")) is not int
                or not 0 <= value["active"] <= value["total"]):
            raise ValueError
        return {key: value[key] for key in ("state", "document_id", "active", "total")}
    finally:
        transport.close()


def request(session, data):
    navigation = data.get("kind") == "navigation"
    missing = {"state": "unavailable"} if navigation or data.get("command") == "viewport" else {
        "state": "unavailable", "document_id": "", "active": 0, "total": 0}
    if session.client is None or not getattr(session, "find_channel", None):
        return missing
    try:
        return asyncio.run(asyncio.wait_for(_exchange(session, data), 5))
    except (OSError, ValueError, asyncio.TimeoutError, AttributeError):
        if navigation and data["command"] not in ("status", "pending"):
            return {"state": "unknown"}
        return missing
