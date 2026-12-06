"""Project native MCP user requests and validate replies before writing to the guest."""
from datetime import date, datetime
import ipaddress
import json
import math
import os
import re
from urllib.parse import urlsplit


METHOD = "mcpServer/elicitation/request"
TYPE = "mcp_elicitation"
APPROVAL = "mcp_tool_approval"


def _require(condition):
    if not condition:
        raise ValueError("MCP 询问的格式或答案无效。")


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _number(value):
    return type(value) in (int, float) and (type(value) is int or math.isfinite(value))


def _url(value):
    _require(_text(value) and len(value) <= 8192 and not re.search(r"[\x00-\x20\x7f\\]", value))
    url = urlsplit(value)
    host = (url.hostname or "").rstrip(".").lower()
    _require(url.scheme == "https" and url.username is None and url.password is None and url.port != 0 and host)
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        name = host.encode("idna").decode("ascii")
        labels = name.split(".")
        _require(len(labels) > 1 and len(name) <= 253 and
                 all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in labels) and
                 re.fullmatch(r"[a-z][a-z0-9-]+", labels[-1]) and
                 labels[-1] not in {"localhost", "local", "localdomain", "lan", "internal", "test", "invalid", "onion"} and
                 not name.endswith(".home.arpa"))
    else:
        _require(address.is_global and not address.is_multicast)
    return value


def _choices(field, titled):
    if titled in field:
        items = field[titled]
        _require(isinstance(items, list) and all(isinstance(option, dict) and set(option) == {"const", "title"}
                 and isinstance(option["title"], str) and isinstance(option["const"], str) for option in items))
        values = [option["const"] for option in items]
    else:
        values = field.get("enum")
        _require(isinstance(values, list) and all(isinstance(option, str) for option in values))
    _require(values and len(set(values)) == len(values))
    return values


def _field(field):
    _require(isinstance(field, dict))
    kind = field.get("type")
    common = {"type", "title", "description", "default"}
    extra = {"boolean": set(), "integer": {"minimum", "maximum"}, "number": {"minimum", "maximum"},
             "string": {"enum", "enumNames", "oneOf", "minLength", "maxLength", "format"},
             "array": {"items", "minItems", "maxItems"}}
    _require(isinstance(kind, str) and kind in extra and not set(field) - common - extra[kind])
    _require(all(isinstance(field[key], str) for key in ("title", "description") if key in field))
    for low, high in (("minimum", "maximum"), ("minLength", "maxLength"), ("minItems", "maxItems")):
        bounds = [field[key] for key in (low, high) if key in field]
        _require(all(_number(v) if low == "minimum" else type(v) is int and v >= 0 for v in bounds))
        _require(len(bounds) < 2 or bounds[0] <= bounds[1])
    if kind == "string":
        _require(field.get("format") in (None, "email", "uri", "date", "date-time"))
        if "enum" in field or "oneOf" in field or "enumNames" in field:
            _require(not ("enum" in field and "oneOf" in field))
            choices = _choices(field, "oneOf")
            if "enumNames" in field:
                names = field["enumNames"]
                _require("enum" in field and isinstance(names, list) and len(names) == len(choices) and
                         all(isinstance(name, str) for name in names))
    if kind == "array":
        items = field.get("items")
        _require(isinstance(items, dict) and (set(items) == {"anyOf"} or
                 set(items) == {"type", "enum"} and items["type"] == "string"))
        _choices(items, "anyOf")
    if "default" in field:
        _validate(field, field["default"])


def _validate(field, value):
    kind = field["type"]
    if kind == "boolean":
        _require(type(value) is bool)
    elif kind in ("integer", "number"):
        _require(_number(value) and (kind != "integer" or type(value) is int or value.is_integer()))
        _require(field.get("minimum", value) <= value <= field.get("maximum", value))
    elif kind == "array":
        options = _choices(field["items"], "anyOf")
        _require(isinstance(value, list) and all(isinstance(v, str) and v in options for v in value))
        _require(len(value) == len(set(value)) and field.get("minItems", 0) <= len(value) <= field.get("maxItems", len(value)))
    else:
        _require(isinstance(value, str) and field.get("minLength", 0) <= len(value) <= field.get("maxLength", len(value)))
        if "enum" in field or "oneOf" in field:
            _require(value in _choices(field, "oneOf"))
        fmt = field.get("format")
        if fmt == "email":
            _require(re.fullmatch(r"[^@\s]+@[^@\s]+", value))
        elif fmt == "date":
            _require(re.fullmatch(r"\d{4}-\d{2}-\d{2}", value))
            date.fromisoformat(value)
        elif fmt == "date-time":
            _require(re.fullmatch(r"\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})", value))
            datetime.fromisoformat(value.upper().replace("Z", "+00:00"))
        elif fmt == "uri":
            _require(re.fullmatch(r"[A-Za-z][A-Za-z0-9+.\-]*:[^\s\x00-\x1f]*", value))


def project(params):
    _require(isinstance(params, dict) and len(json.dumps(params, allow_nan=False).encode()) <= 131072)
    mode, message, server = (params.get(key) for key in ("mode", "message", "serverName"))
    _require(mode in ("form", "url") and _text(message) and _text(server) and _text(params.get("turnId")))
    _require(server != "codex_apps")
    meta = params.get("_meta")
    if meta:
        # Native tool authorization precedes the ordinary form. Only the existing
        # single-call approval UI may respond; specialized reviews remain separate.
        _require(isinstance(meta, dict) and mode == "form" and meta.get("codex_approval_kind") == "mcp_tool_call"
                 and not set(meta) - {"codex_approval_kind", "persist", "tool_name", "tool_description", "tool_params", "tool_params_display"}
                 and isinstance(params.get("requestedSchema"), dict) and params["requestedSchema"].get("type") == "object"
                 and params["requestedSchema"].get("properties") == {})
        return {"kind": APPROVAL, "title": "批准此次 MCP 工具调用", "reason": message,
                "server": server, "tool": meta.get("tool_name"), "parameters": meta.get("tool_params")}
    _require(meta is None or meta == {})
    payload = dict(kind=TYPE, mode=mode, message=message, server_name=server, turn_id=params["turnId"])
    if mode == "url":
        payload["url"] = _url(params.get("url"))
    else:
        schema = params.get("requestedSchema")
        _require(isinstance(schema, dict) and schema.get("type") == "object" and
                 not set(schema) - {"$schema", "type", "properties", "required"})
        props, required = schema.get("properties"), schema.get("required", [])
        _require(isinstance(props, dict) and isinstance(required, list) and
                 all(isinstance(k, str) and k in props for k in required) and len(set(required)) == len(required))
        for field in props.values():
            _field(field)
        payload["schema"] = schema
    return payload


def reply(payload, answers, *, auto_resolve=False):
    _require(auto_resolve is False and isinstance(answers, dict) and set(answers) == {"action", "content"})
    action, content = answers["action"], answers["content"]
    _require(action in ("accept", "decline", "cancel"))
    if action != "accept" or payload["mode"] == "url":
        _require(content is None)
    else:
        schema = payload["schema"]
        _require(isinstance(content, dict) and set(schema.get("required", ())) <= set(content) <= set(schema["properties"]))
        _require(len(json.dumps(content, allow_nan=False).encode()) <= 131072)
        for key, value in content.items():
            _validate(schema["properties"][key], value)
    return {"action": action, "content": content, "_meta": None}


def verify_chat(task, conversation, binding):
    from .ledger import LedgerConflictError
    from .remote_host_files.wsl_chat_tasks import same_target
    if (not binding or task.get("provider") != "wsl" or task["workdir"] != binding.get("root") or
            conversation.get("archived") or conversation.get("local_project") or not same_target(conversation.get("wsl_target"), binding)):
        raise LedgerConflictError("请在原 WSL 工作目录的聊天中回答。")


def open_url(service, owner, task_id, question_id, version):
    from .ledger import LedgerConflictError
    _require(_text(question_id) and type(version) is int)
    manager = service.manager(owner)
    with manager._lock, service.conversation_lock:
        manager._require_local_runtime(task_id, allow_wsl=True)
        task = manager._task(task_id)
        conversation = service.n["load_conversation"](owner, task["conversation_id"])
        meta = manager.metadata(task_id)
        run = manager._active.get(task_id)
        question = manager.ledger.get_question(task_id, question_id)
        if (not run or run.cancel_event.is_set() or run.finished or
                not question or question["status"] != "pending" or type(version) is not int or question["version"] != version):
            raise LedgerConflictError("询问已结束或发生变化，请刷新后查看。")
        payload = question["payload"]
        if payload.get("kind") != TYPE or payload.get("mode") != "url" or payload["turn_id"] != task["active_turn_id"]:
            raise LedgerConflictError("当前询问没有可打开的地址。")
        if payload.get("source") == "host_mcp":
            from . import host_mcp_questions
            host_mcp_questions.verify_chat(service, owner, manager, task, conversation)
            if not host_mcp_questions.active(manager, task, run, question):
                raise LedgerConflictError("原 MCP 工具调用已经结束。")
            return _open_once(manager, task_id, question_id, version, payload, meta)
        verify_chat(task, conversation, meta.get("wsl_target"))
        if question_id not in run.questions:
            raise LedgerConflictError("原生询问已结束或发生变化。")
        with run.runtime.lock:
            runtime = run.runtime
            event = runtime.pending.get(run.questions[question_id])
            if (runtime.closed or runtime.thread != task["thread_id"] or runtime.turn != task["active_turn_id"] or
                    not event or event["method"] != METHOD or project(event["params"]) != payload):
                raise LedgerConflictError("原生询问已结束或发生变化。")
            runtime.transport.verify()
            return _open_once(manager, task_id, question_id, version, payload, meta)


def _open_once(manager, task_id, question_id, version, payload, meta):
    opened = meta.setdefault("mcp_opened_urls", {})
    if question_id not in opened:
        os.startfile(_url(payload["url"]), "open")
        opened[question_id] = version
        manager.ledger.set_metadata(task_id, meta)
        manager.ledger.append_event(task_id, "question.url_opened", {"id": question_id, "version": version})
    return {"opened": True}
