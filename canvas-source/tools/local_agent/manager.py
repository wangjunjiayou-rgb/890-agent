"""Background native-Codex tasks for the existing 890 conversation surface.

One manager owns one user's state directory. Browser disconnects do not cancel
work; explicit cancel closes the owned runtime and signals host tools. Host tool
implementations must honor cancellation and use bounded external-call timeouts.
"""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
import hashlib
import inspect
import json
import os
import re
from pathlib import Path
import threading
import time
from typing import Any
from urllib.parse import parse_qsl, unquote
from uuid import uuid4

from .ledger import LedgerConflictError, LocalAgentLedger, foreign_execution_notice, foreign_runtime_home
from .batch import image_result_cancelled
from .artifact_access import artifact_content_key, unique_delivery_artifacts
from .mcp import McpCancelled
from . import host_mcp_questions, mcp_elicitation
from .configuration import validate_snapshot, approval_allowed
from .history_context import history_json
from .runtime import CapturedConfiguration, LocalAgentRuntime, RuntimeSettings, RUNTIME_VERSION
from . import configuration_execution, dynamic_tool_state
from .transport import RpcError, TransportClosedError, TransportTimeoutError
from tools.upstream_errors import safe_diagnostic, upstream_error_info


class ManagerBusyError(RuntimeError):
    pass


COMPACTION_TIMEOUT = 180


def _copy(value):
    return json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def _timeline(events, calls):
    """Project public items, never model-private reasoning, from durable events."""
    items, attempt = {}, None
    by_call = {call["id"]: call for call in calls}
    for event in events:
        payload, kind = event["payload"], event["type"]
        if kind == "task.attempt":
            attempt = payload.get("id") or str(event["sequence"])
        elif kind in {"task.item", "task.text", "task.plan", "task.steered"}:
            item_id = str(payload.get("item_id", "message"))
            identity = str(payload.get("turn_id") or attempt) + ":" + item_id
            if payload.get("type") == "userMessage":
                client_id = payload.get("client_id") or ("local-user-" + item_id[6:] if kind == "task.steered" and item_id.startswith("steer:") else None)
                source = payload.get("source", "synthetic")
                if client_id:
                    identity = str(payload.get("turn_id") or attempt) + ":user:" + client_id
                    previous = items.get(identity)
                    if previous and previous.get("source") == "native" and source != "native":
                        continue
                    if previous and previous.get("source") != "native" and source == "native":
                        items.pop(identity)
                payload = {**payload, "client_id": client_id, "source": source}
            item = items.setdefault(identity, {"id": identity, "item_id": item_id,
                "thread_id": payload.get("thread_id"), "turn_id": payload.get("turn_id"),
                "attempt_id": attempt, "sequence": event["sequence"], "text": "", "phase": None,
                "type": "plan" if kind == "task.plan" else "agentMessage", "status": "running"})
            for key in ("phase", "type", "status", "thread_id", "turn_id", "delivery", "questions", "client_id", "source"):
                if key in payload:
                    if key == "status" and item["status"] == "completed" and payload[key] == "running":
                        continue
                    item[key] = payload[key]
            if "text" in payload:
                if payload.get("replace") or kind in {"task.item", "task.steered"}:
                    item["text"] = payload["text"]
                elif item["status"] != "completed":
                    item["text"] += payload["text"]
        elif kind == "tool.started":
            call_id = payload["id"]
            if call_id not in by_call:
                continue
            call = by_call[call_id]
            if ":image:" in call_id:
                continue
            parts = call_id.split(":", 2)
            items.setdefault(call_id, {"id": call_id, "call_id": call_id, "type": "tool",
                "item_id": parts[-1], "turn_id": parts[1] if len(parts) == 3 else None,
                "thread_id": None, "attempt_id": attempt, "sequence": event["sequence"],
                "phase": None, "text": "", "status": call["status"]})
    return sorted(items.values(), key=lambda item: item["sequence"])


def _timing(events, observed_until=None):
    segments, current, state, last = [], None, "active", None
    def stamp(value):
        return int(datetime.fromisoformat(value).timestamp() * 1000)
    def advance(at):
        nonlocal last
        if current is not None and last is not None:
            current[state + "_ms"] += max(0, at - last)
            last = at
    queued_at, queued_ms = None, 0
    for event in events:
        payload, kind, at = event["payload"], event["type"], stamp(event["created_at"])
        if kind == "task.created" or (kind in {"task.status", "task.updated"} and payload.get("status") == "queued"):
            queued_at = at
        elif kind == "task.run.started":
            current = {"id": payload["id"], "turn_id": payload.get("turn_id"),
                "started_at": event["created_at"], "finished_at": None, "active_ms": 0, "waiting_ms": 0}
            segments.append(current)
            if queued_at is not None:
                queued_ms += max(0, at - queued_at)
                queued_at = None
            last, state = at, "active"
        elif current is not None and kind == "task.status":
            advance(at)
            state = "waiting" if payload.get("status") == "waiting_input" else "active"
        elif kind == "task.run.bound":
            for segment in segments:
                if segment["id"] == payload.get("id"):
                    segment["turn_id"] = payload.get("turn_id")
        elif current is not None and kind == "task.run.finished":
            # After a process crash only the last persisted progress time is known.
            end = payload.get("finished_at") or event["created_at"]
            advance(stamp(end))
            current["finished_at"] = end
            current["interrupted"] = bool(payload.get("interrupted"))
            current = None
    if not segments:
        return None
    running = current is not None
    if running:
        advance(stamp(observed_until) if observed_until else int(datetime.now(timezone.utc).timestamp() * 1000))
    for segment in segments:
        segment["elapsed_ms"] = segment["active_ms"] + segment["waiting_ms"]
    return {"elapsed_ms": sum(s["elapsed_ms"] for s in segments),
        "active_ms": sum(s["active_ms"] for s in segments), "waiting_ms": sum(s["waiting_ms"] for s in segments),
        "queued_ms": queued_ms, "running": running and not observed_until, "segments": segments,
        **({"frozen": True, "incomplete": running, "observed_until": observed_until} if observed_until else {})}


def redact_diagnostic(value, secrets=()):
    if isinstance(value, dict):
        return {redact_diagnostic(key, secrets): ("[已隐藏]" if re.search(r"(?i)^(?:(?:x[_-]?)?api.?key|(?:access|refresh|id)[_-]?token|client[_-]?secret|password|secret|token|(?:proxy[_-]?)?authorization|(?:set[_-]?)?cookie|credentials?|signature)$", key)
                      else redact_diagnostic(item, secrets)) for key, item in value.items()}
    if isinstance(value, list):
        return [redact_diagnostic(item, secrets) for item in value]
    if not isinstance(value, str):
        return value
    for secret in secrets:
        if isinstance(secret, str) and len(secret) >= 4:
            value = value.replace(secret, "[已隐藏]")
    value = re.sub(r"(?i)(bearer\s+)[^\s'\";,]+", r"\1[已隐藏]", value)
    value = re.sub(r"\bsk-[A-Za-z0-9_-]{8,}", "[已隐藏]", value)
    value = re.sub(r"(?i)((?:api[_-]?key|access[_-]?token|password|secret|authorization|cookie)\s*['\"]?\s*[:=]\s*)(?:['\"][^'\"\r\n]*['\"]|[^\s;,]+)", r"\1[已隐藏]", value)
    value = re.sub(r"(https?://)[^/@\s]+:[^/@\s]+@", r"\1[已隐藏]@", value)
    value = re.sub(r"(https?://[^\s'\"?]+)\?[^\s'\"]+", r"\1?[已隐藏查询参数]", value)
    value = re.sub(r"data:[^;\s]+;base64,[A-Za-z0-9+/=]+", "[已隐藏内嵌文件]", value)
    return value


def _web_sources(rows, secrets):
    from pydantic_core import Url

    links = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("url"), str):
            continue
        try:
            target = Url(row["url"])
        except ValueError:
            continue
        if target.scheme not in {"http", "https"} or not target.host or target.username or target.password:
            continue
        href = str(target)
        if href in links:
            continue
        # Links are opened exactly as returned. Drop credential-bearing links instead of following a redacted URL.
        parts = [target.host, unquote(target.path or ""), unquote(target.fragment or "")]
        if any(redact_diagnostic(part, secrets) != part for part in parts):
            continue
        # Authentication callbacks can put their parameters after # or inside a hash route.
        parameters = target.query_params()
        for section in (target.fragment or "").split("?"):
            parameters.extend(parse_qsl(section))
        if any(re.search(r"(?:^|[-_])(?:sig|signature|token|credential|secret|key|password)$", key, re.I)
               or redact_diagnostic({key: value}, secrets) != {key: value} for key, value in parameters):
            continue
        title = row.get("title")
        label = redact_diagnostic(title.strip(), secrets) if isinstance(title, str) else ""
        links[href] = {"url": href, "title": label or None}
    return list(links.values())


def _web_action_summary(action):
    if not isinstance(action, dict):
        return ""
    kind = action.get("type")
    if kind in {"openPage", "findInPage"}:
        url = action.get("url")
        url = url.strip() if isinstance(url, str) and re.match(r"^https?://", url.strip(), re.I) else ""
        pattern = action.get("pattern")
        if kind == "findInPage" and isinstance(pattern, str) and pattern:
            return f"'{pattern}' in {url}" if url else f"'{pattern}'"
        return url
    if kind != "search":
        return ""
    query = action.get("query")
    queries = action.get("queries")
    multiple = False
    if not isinstance(query, str) or not query.strip():
        if not isinstance(queries, list):
            return ""
        query = next((text for text in queries if isinstance(text, str) and text.strip()), "")
        multiple = len(queries) > 1
    query = query.strip()
    sites = []
    def replace_site(match):
        from pydantic_core import Url
        try:
            host = Url("https://" + match[1]).host
        except ValueError:
            return match[0]
        if not host:
            return match[0]
        host = host.removeprefix("www.")
        if host not in sites:
            sites.append(host)
        return ""
    text = re.sub(r"\bsite:([^\s]+)", replace_site, query, flags=re.I)
    if sites:
        text = " ".join(re.sub(r"\bOR\b", " ", text).split())
        if text:
            query = text + " | " + " · ".join(sites)
    return query + " ..." if query and multiple else query


def _native_detail(item, secrets=()):
    fields = {"type": "type", "server": "server", "tool": "tool", "arguments": "arguments",
              "result": "result", "error": "error", "cwd": "cwd", "durationMs": "duration_ms",
              "commandActions": "command_actions", "changes": "changes"}
    detail = redact_diagnostic({target: item[source] for source, target in fields.items()
                                if source in item and item[source] is not None}, secrets)
    if item.get("type") == "webSearch" and isinstance(item.get("query"), str) and item["query"].strip():
        detail["query"] = redact_diagnostic(item["query"], secrets)
    if item.get("type") == "webSearch" and "action" in item:
        detail["search_action_summary"] = _web_action_summary(item["action"])
    for key in ("arguments", "result", "error"):
        if key in detail:
            encoded = json.dumps(detail[key], ensure_ascii=False)
            if len(encoded) > 65536:
                detail[key] = {"truncated": True, "preview": encoded[:65536]}
    if isinstance(detail.get("changes"), list):
        changes = []
        for change in detail["changes"][:200]:
            if not isinstance(change, dict):
                continue
            entry = {key: value[:32000] if isinstance(value, str) else value
                     for key, value in change.items() if key in {"path", "kind", "diff"}}
            kind = change.get("kind") if isinstance(change.get("kind"), dict) else {}
            moved = change.get("move_path") or change.get("movePath") or kind.get("move_path") or kind.get("movePath")
            if isinstance(moved, str):
                entry["move_path"] = moved[:32000]
            changes.append(entry)
        detail["changes"] = changes
    if isinstance(detail.get("command_actions"), list):
        detail["command_actions"] = detail["command_actions"][:200]
    return detail


def _tool_detail(call, mcp_display=None):
    result = call["result"] if isinstance(call["result"], dict) else {}
    if call["id"].startswith("native:"):
        return {**call["arguments"].get("detail", {}), **result.get("detail", {})}
    if mcp_display:
        detail = dict(mcp_display)
        if call.get("finished_at"):
            elapsed = datetime.fromisoformat(call["finished_at"]) - datetime.fromisoformat(call["started_at"])
            detail["duration_ms"] = max(0, round(elapsed.total_seconds() * 1000))
        return detail
    return {}


def _command_failure(result):
    output = str((result or {}).get("output", ""))
    if "CannotCreateTypeConstrainedLanguage" in output:
        return "shell_restriction", "PowerShell 受限语言模式拒绝创建编码对象；请保存 UTF-8 脚本后用原生命令执行。"
    if ("MethodInvocationNotSupportedInConstrainedLanguage" in output or
            "Method invocation is supported only on core types in this language mode" in output):
        return "shell_restriction", "PowerShell 受限语言模式不允许调用这个 .NET 方法；读取文本请使用读取文本工具，不要扩大权限或反复重试相同方法。"
    if "WinError 123" in output and "?" in output:
        return "path_encoding", "中文路径在命令管道中变成问号，导致文件名无效；请使用 UTF-8 脚本文件。"
    if "SyntaxError" in output:
        return "python_syntax", "Python 脚本存在语法错误；内嵌命令的引号也可能在传递时被改变，请查看实际命令和输出。"
    if "ModuleNotFoundError" in output:
        return "missing_dependency", "当前 Python 环境缺少命令需要的模块，请核对使用的 Python 环境。"
    if "FileNotFoundError" in output or "WinError 2" in output:
        return "file_missing", "命令使用的文件或目录在当前电脑不存在，请核对来源和本机路径。"
    if "PermissionError" in output or "Access is denied" in output:
        return "permission_denied", "当前操作没有文件访问权限，请检查授权和文件占用。"
    return "operation_failed", "本次操作未成功，请展开真实命令和输出核对原因。"


def _empty_file_search(call):
    """Ripgrep's empty enumeration is exit 1, not an execution error."""
    result = call.get("result") or {}
    if (call.get("name") != "commandExecution" or not call.get("arguments", {}).get("native")
            or call.get("status") != "failed" or result.get("status") not in {"completed", "failed"}
            or result.get("exit_code") != 1 or str(result.get("output", "")).strip()):
        return False
    command = str(call["arguments"].get("command") or "").strip()
    wrapper = re.fullmatch(r'''(?i)(?:"[^"\r\n]*[\\/](?:pwsh|powershell)\.exe"|(?:pwsh|powershell)(?:\.exe)?)\s+-NoProfile\s+-Command\s+(?P<quote>['"])(?P<script>[^\r\n]*)(?P=quote)''', command)
    if wrapper:
        command = wrapper["script"]
    return bool(re.fullmatch(r"rg(?:\.exe)?\s+--files(?:\s+--hidden)?", command))


def _guardian_event(params):
    # The v2 notification uses camelCase; the fixed engine override accepts the
    # protocol's GuardianAssessmentEvent, which is snake_case. Input is retained
    # from the engine, never supplied by an HTTP client.
    def snake(value):
        return re.sub(r"(?<!^)(?=[A-Z])", "_", value).lower()

    def action(value):
        if isinstance(value, dict):
            return {snake(key): (snake(item) if key in {"type", "source"} and isinstance(item, str) else action(item))
                    for key, item in value.items()}
        return [action(item) for item in value] if isinstance(value, list) else value

    review = params.get("review") or {}
    return {"id": params["reviewId"], "turn_id": params["turnId"],
            "target_item_id": params.get("targetItemId"), "started_at_ms": params.get("startedAtMs", 0),
            "completed_at_ms": params.get("completedAtMs"), "status": "denied",
            "risk_level": review.get("riskLevel"), "user_authorization": review.get("userAuthorization"),
            "rationale": review.get("rationale"), "decision_source": params.get("decisionSource", "agent"),
            "action": action(params["action"])}


def _definitions(broker, context=None):
    definitions = broker.definitions if broker else []
    if callable(definitions):
        definitions = definitions(context) if inspect.signature(definitions).parameters else definitions()
    return _copy(definitions)


def _activity(calls, batches, verified_stops=(), mcp_displays=None):
    # Keep raw arguments, output and diffs in the on-demand diagnostic, not each snapshot.
    labels = {"commandExecution": "运行命令", "fileChange": "修改文件",
              "webSearch": "搜索网页", "imageView": "查看图片", "mcpToolCall": "调用外部工具",
              "890_generate_image": "生成图片", "890_generate_images": "批量生成图片", "890_apimart": "调用 APIMart",
              "890_prepare_python_script": "准备脚本", "890_read_text": "读取文本", "890_browser": "浏览网页",
              "890_inspect_attachment": "查看附件内容",
              "890_register_artifact": "保存成果"}
    summaries = {"running": "正在执行", "completed": "操作完成", "failed": "操作失败",
                 "cancelled": "操作已取消", "unknown": "执行结果待核实"}
    activity = []
    for call in calls:
        if any(call["id"].startswith(batch_id + ":image:") for batch_id in batches):
            continue
        result = call["result"] if isinstance(call["result"], dict) else {}
        status = call["status"] if call["status"] in summaries else "unknown"
        if call["id"] in verified_stops:
            status = "cancelled"
        if status in {"completed", "failed"} and ((isinstance(result.get("error"), dict) and image_result_cancelled(result)) or
                (call["id"].startswith("native:") and result.get("status") in {"cancelled", "interrupted"})):
            status = "cancelled"
        summary = summaries[status]
        if result.get("empty_file_search"):
            summary = "未找到文件"
        elif call["name"] == "commandExecution" and type(result.get("exit_code")) is int:
            summary += " · 退出代码 " + str(result["exit_code"])
        elif call["name"] == "fileChange" and type(result.get("change_count")) is int:
            summary += " · 涉及 " + str(result["change_count"]) + " 个文件"
        elif call["id"] in batches:
            summary += " · 共 " + str(batches[call["id"]]["total"]) + " 张图片"
        elif status == "completed" and call["output_paths"]:
            summary += " · " + str(len(call["output_paths"])) + " 个成果文件"
        host_display = (mcp_displays or {}).get(call["id"])
        detail = _tool_detail(call, host_display)
        label = labels.get("mcpToolCall" if host_display else call["name"], "调用工具")
        if call["name"] == "890_apimart":
            action = call["arguments"].get("action")
            operation = {"models": "搜索模型目录", "docs": "查询模型文档", "text": "请求文本模型",
                         "image": "生成或编辑图片", "video": "生成视频", "resume": "恢复媒体任务"}
            if isinstance(action, str) and action in operation:
                summary = operation[action] + " · " + summary
        elif host_display or call["name"] == "mcpToolCall":
            target = " / ".join(str(detail[key])[:120] for key in ("server", "tool") if detail.get(key))
            if target:
                summary = target + " · " + summary
        elif call["name"] == "webSearch":
            searched = detail.get("search_action_summary") or detail.get("query")
            if searched:
                summary = searched + " · " + summary
        actions = detail.get("command_actions") or []
        targets = []
        if call["name"] == "commandExecution" and actions:
            types = {action.get("type") for action in actions if isinstance(action, dict)}
            if len(types) == 1:
                label = {"read": "读取文件", "search": "搜索内容", "listFiles": "查找文件"}.get(next(iter(types)), label)
            targets = [str(action.get("path") or action.get("name") or action.get("query") or "")[:120]
                       for action in actions if isinstance(action, dict)]
        # Legacy records lack the ingestion-time redaction marker; keep their raw command in diagnostics.
        if call["name"] == "commandExecution" and detail and not any(targets):
            command = call["arguments"].get("command") or result.get("command") or ""
            targets = [" ".join(redact_diagnostic(str(command)).split())[:120]]
        if call["name"] == "fileChange":
            targets = [str(change.get("path") or "")[:120] for change in detail.get("changes", [])]
        targets = [target for target in targets if target]
        if targets:
            summary = "、".join(targets[:2]) + " · " + summary
        public_detail = {key: value for key, value in detail.items()
                         if key in {"type", "server", "tool", "cwd", "duration_ms"}}
        if call["name"] == "webSearch" and "sources" in detail:
            public_detail["source_count"] = len(detail["sources"])
        if actions:
            public_detail["command_actions"] = [{key: value for key, value in action.items()
                                                if key in {"type", "name", "path", "query"}}
                                               for action in actions if isinstance(action, dict)]
        if isinstance(detail.get("changes"), list):
            public_detail["changes"] = [{key: value for key, value in change.items() if key in {"path", "kind", "move_path"}}
                                        for change in detail["changes"]]
        activity.append({"id": call["id"], "label": label,
                         "status": status, "summary": summary, "started_at": call["started_at"],
                         "finished_at": call["finished_at"], **({"detail": public_detail} if public_detail else {})})
    return activity


@dataclass
class _Run:
    task_id: str
    provider: dict = field(repr=False)
    broker: Any = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    runtime: Any = None
    worker: Any = None
    tools: set = field(default_factory=set)
    hook_mcp_inflight: dict = field(default_factory=dict, repr=False)
    image_calls: set = field(default_factory=set)
    questions: dict = field(default_factory=dict)
    host_questions: dict = field(default_factory=dict)
    approvals: dict = field(default_factory=dict)
    finished: bool = False
    callback_done: bool = False
    projection_pending: bool = False
    projection_worker: Any = None
    broker_cleanup: str = "pending"
    cleanup_worker: Any = None
    attempt_id: str = field(default_factory=lambda: uuid4().hex)
    stopped: threading.Event = field(default_factory=threading.Event)
    stop_deadline: float | None = None
    maintenance_turn_id: str | None = None
    captured: bool = False
    collaboration: Any = None
    collaboration_dispatch: bool = False
    read_only_recovery: bool = False
    runtime_cleanup: str = 'pending'
    runtime_close_lock: Any = field(default_factory=threading.Lock, repr=False)
    runtime_cleanup_worker: Any = None


class LocalAgentManager:
    def __init__(self, state_dir, runtime_exe, provider_resolver, tool_factory=None, on_finish=None, summary_resolver=None,
                 requirements_validator=None, workspace_resolver=None, workspace_validator=None, workspace_accepted=None,
                 captured_resolver=None, wsl_queue_launch=None, wsl_steer_uploads=None, captured_worker_resolver=None):
        self.state_dir = Path(state_dir).resolve()
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.runtime_exe = Path(runtime_exe).resolve()
        self.provider_resolver = provider_resolver
        self.tool_factory = tool_factory
        self.on_finish = on_finish
        self.summary_resolver = summary_resolver
        self.requirements_validator = requirements_validator
        self.workspace_resolver = workspace_resolver
        self.workspace_validator = workspace_validator
        self.workspace_accepted = workspace_accepted
        self.captured_resolver = captured_resolver
        self.captured_worker_resolver = captured_worker_resolver
        self.wsl_queue_launch = wsl_queue_launch
        self.wsl_steer_uploads = wsl_steer_uploads
        self.collaboration = None
        self.ledger = LocalAgentLedger(self.state_dir / "tasks.sqlite")
        self._lock = threading.RLock()
        self._active: dict[str, _Run] = {}
        self._maintenance: dict[str, _Run] = {}
        self._queue_action_inflight = set()
        self._history_operations = set()
        from .owner_process_lease import retained
        self._owner_executions = retained(self.state_dir)
        self._session_imports = set(retained(self.state_dir, import_sessions=True))
        self._parent_sessions = retained(self.state_dir, parent_sessions=True)
        self._idle_parent_sessions = set()
        self._followup_parent_sessions = set()
        self._session_transitions, self._session_transition_local = {}, threading.local()
        self._closed = False
        self._projection_inflight = set()
        # Synced ledgers can also contain tasks whose runtime belongs to another
        # Windows profile. This process may recover only its own known runtime.
        local_tasks = [task for task in self.ledger.list_tasks() if not self._foreign_runtime(task["id"])]
        for task in local_tasks:
            meta = self.metadata(task["id"])
            for action in meta.get("queue_actions", {}).values():
                if action["state"] == "sending":
                    action["state"] = "unknown"
                    meta["queue_state"] = "unknown"
                    self.ledger.set_metadata(task["id"], meta)
                elif action["state"] == "starting":
                    attempted = any(event["type"] == "task.attempt" for event in self._all_events(task["id"]))
                    action["state"] = "started" if attempted else "rejected"
                    action["message"] = "服务重启，请核对这条任务的实际状态。" if attempted else "服务在启动前重启，消息保留暂停，请重试。"
                    self.ledger.set_metadata(task["id"], meta)
            maintenance = self.metadata(task["id"]).get("maintenance") or {}
            if maintenance.get("status") == "running":
                self._maintenance_state(task["id"], {**maintenance, "status": "failed", "phase": "finished",
                    "error_code": "service_restarted", "message": "服务已重启，未确认上次整理结果。",
                    "finished_at": datetime.now(timezone.utc).isoformat()})
                self.ledger.append_event(task["id"], "task.context", {"compaction": {"status": "interrupted"}})
            if task["active_turn_id"]:
                meta = self.ledger.get_metadata(task["id"])
                meta["interrupted_turn_id"] = task["active_turn_id"]
                self.ledger.set_metadata(task["id"], meta)
            if task["status"] == "queued":
                self.ledger.update_task(task["id"], status="interrupted")
                meta = self.ledger.get_metadata(task["id"])
                if meta.get("queue_state") == "waiting":
                    meta["queue_state"] = "paused"
                    self.ledger.set_metadata(task["id"], meta)
                    self.ledger.append_event(task["id"], "task.queue", {"state": "paused", "reason": "service_restarted"})
        self.ledger.reconcile_interrupted([task["id"] for task in local_tasks])
        for task in local_tasks:
            # A batch coordinator has no external operation of its own. Recovery
            # reconciles its individual image calls, each with its own remote ID.
            for call in self.ledger.list_tools(task["id"]):
                if call["name"] == "890_generate_images" and call["status"] == "unknown":
                    self.ledger.finish_tool(task["id"], call["id"], status="failed", result={
                        "success": False, "error": {"code": "batch_interrupted"},
                        "content": [{"type": "text", "text": "批量调度已中断，请核对各图片记录后继续，勿重复提交已接受的任务。"}]})
            self._cancel_approvals(task["id"], preserve_guardian=True)
            events = list(self._all_events(task["id"]))
            timing = _timing(events)
            if timing and timing["running"]:
                self.ledger.append_event(task["id"], "task.run.finished", {
                    "finished_at": next((e["created_at"] for e in reversed(events)
                        if e["type"] not in {"task.interrupted", "task.turn_detached", "tool.unknown", "task.approval"}), task["updated_at"]),
                    "interrupted": True})
        self.retry_projections()

    def _task(self, task_id):
        task = self.ledger.get_task(task_id)
        if task is None:
            raise KeyError(task_id)
        task["mode"] = "plan" if task["mode"] == "plan" else "execute"
        meta = self.ledger.get_metadata(task_id)
        task["idempotency_key"] = meta.get("idempotency_key", "")
        task["access_mode"] = meta.get("access_mode", "workspace_write")
        task["reasoning_effort"] = meta.get("reasoning_effort")
        if meta.get("resolved_configuration") is not None:
            task["resolved_configuration"] = _copy(meta["resolved_configuration"])
        if meta.get('chat_settings') is not None:
            from .configuration_admission import public_settings
            task['safe_settings'] = public_settings(meta['chat_settings'])
        if meta.get("queued_after_id") or meta.get("queue_transfer_id") or meta.get("queue_transferred_message_id"):
            task["queued_after_id"] = meta["queued_after_id"]
            task["queue_state"] = meta.get("queue_state", "dispatched")
            task["queued_message"] = meta.get("input", "")
            if meta.get("queue_transferred_message_id"):
                task["queue_transferred_message_id"] = meta["queue_transferred_message_id"]
            if meta.get("queue_removed_message_id"):
                task["queue_removed_message_id"] = meta["queue_removed_message_id"]
            if removal := meta.get("queue_removal"):
                task["queue_removal_version"] = removal["version"]
                task["queue_removal_restorable"] = removal["restorable"]
        if meta.get("legacy_chat_owner"):
            task["legacy_chat_owner"] = meta["legacy_chat_owner"]
        if foreign_runtime_home(meta.get('runtime_home')):
            task["execution_scope"] = "other_device"
            from .ledger import foreign_task_display
            task["display_status"], _message = foreign_task_display(task, None)
            task["execution_notice"] = foreign_execution_notice(task["display_status"])
        return task

    def _foreign_runtime(self, task_id):
        return foreign_runtime_home(self.ledger.get_metadata(task_id, queue_only=True).get("runtime_home"))

    def _require_local_runtime(self, task_id, *, allow_wsl=False):
        if not allow_wsl and self.metadata(task_id).get('wsl_target'):
            raise ManagerBusyError("请通过绑定的 WSL 聊天发送后续消息。")
        if self._foreign_runtime(task_id):
            raise ManagerBusyError("此任务属于另一台电脑，请在原电脑继续或停止；当前电脑只显示同步记录。")

    def _runtime_home(self, conversation_id, configuration, legacy_owner=None):
        binding = self.ledger.get_conversation_fork(conversation_id)
        if binding:
            reference = binding['captured_configuration']['reference']
            if configuration == 'captured:' + reference['fingerprint']:
                home = self._owned_runtime_home(binding['home_conversation_id'], configuration, legacy_owner)
                if Path(reference['code_home']) != home:
                    raise ValueError('聊天分支原生工作区不属于当前身份。')
                return home
        return self._owned_runtime_home(conversation_id, configuration, legacy_owner)

    def _owned_runtime_home(self, conversation_id, configuration, legacy_owner=None):
        from .runtime_home import owned_runtime_home
        return owned_runtime_home(self.state_dir, conversation_id, configuration, legacy_owner)

    def metadata(self, task_id):
        return self.ledger.get_metadata(task_id)

    def bind_imported_conversation(self, conversation_id, value):
        """Record a verified import receipt before its conversation becomes visible."""
        with self._lock:
            record = configuration_execution.validate_record(value['captured_configuration'])
            reference = record['reference']
            home = self._owned_runtime_home(conversation_id, 'captured:' + reference['fingerprint'])
            if Path(reference['code_home']) != home:
                raise ValueError('导入聊天的原生目录不属于当前对话。')
            return self.ledger.bind_conversation_import(conversation_id, value)

    def _conversation_seed(self, conversation_id):
        return self.ledger.get_conversation_fork(conversation_id) or self.ledger.get_conversation_import(conversation_id)

    def _seed_configuration(self, task, meta):
        binding = self._conversation_seed(task['conversation_id'])
        if binding is None:
            return None
        record = configuration_execution.validate_record(meta.get('captured_configuration'))
        identity = lambda value: _digest({key: item for key, item in value.items() if key != 'selection'})
        if (identity(record) != identity(binding['captured_configuration'])
                or 'home_conversation_id' in binding and meta.get('instructions') != binding['instructions']):
            subject = '聊天分支' if 'home_conversation_id' in binding else '导入聊天'
            raise LedgerConflictError(f'{subject}的完整配置或开发指令已变化，暂不支持切换，未创建空白线程。')
        if 'home_conversation_id' not in binding and 'id' not in task:
            for previous in reversed(self.ledger.list_tasks(task['conversation_id'])):
                if previous['thread_id'] != binding['thread_id']:
                    continue
                prior = self.metadata(previous['id'])
                if (prior.get('turn_submission') or {}).get('state') not in ('accepted', 'pending'):
                    continue
                if prior.get('instructions') != meta.get('instructions'):
                    raise LedgerConflictError('导入聊天的开发指令自上次发送后已变化，当前原生线程暂不支持切换。')
                break
        return binding

    def _captured_record(self, task, meta, resolved):
        record = configuration_execution.validate_record(meta['captured_configuration'])
        self._seed_configuration(task, meta)
        home = self._runtime_home(task['conversation_id'], 'captured:' + record['reference']['fingerprint'],
                                  meta.get('legacy_chat_owner'))
        if (record['selection']['model'] != resolved['model']
                or record['selection']['reasoning_effort'] != meta.get('reasoning_effort')
                or Path(record['reference']['code_home']) != home or Path(meta['runtime_home']) != home):
            raise ValueError('完整配置执行身份已变化，请重新准备消息。')
        return record

    def _validate_runtime(self, task, meta, resolved):
        # HTTP/queue validation never materializes, admits or starts a capsule.
        self._history_checkpoint(task, meta)
        if meta.get('captured_configuration') is not None:
            self._captured_record(task, meta, resolved)
            return
        self._seed_configuration(task, meta)
        RuntimeSettings(self.runtime_exe, Path(meta['runtime_home']), Path(task['workdir']),
            resolved['model'], resolved['base_url'], resolved['api_key'], 'native_tools',
            meta.get('access_mode', 'workspace_write'), meta.get('reasoning_effort'), meta.get('local_thread_store_compression', False),
            meta.get('resolved_configuration'))

    def _captured_context(self, run, task, meta):
        if meta.get('captured_configuration') is None:
            return None
        record = self._captured_record(task, meta, run.provider)
        run.captured = True
        if self.captured_resolver is None:
            raise ValueError('完整配置执行准入不可用。')
        if self.collaboration and not run.collaboration_dispatch:
            self.collaboration.require_no_retained(task['conversation_id'])
        context = self.collaboration.admit_run(run, task, _copy(meta)) if self.collaboration and run.collaboration_dispatch else None
        if run.collaboration_dispatch and record['selection']['reasoning_effort'] == 'ultra':
            if not isinstance(context, CapturedConfiguration) or context.collaboration_factory is None or run.collaboration is None:
                raise ValueError('Ultra 缺少当前任务的私有协作执行权。')
        if context is None:
            resolver = (self.captured_worker_resolver if run.collaboration_dispatch and self.captured_worker_resolver
                        else self.captured_resolver)
            context = resolver(task, _copy(meta), dict(run.provider), run.cancel_event)
        if (not isinstance(context, CapturedConfiguration)
                or context.reference.as_dict() != record['reference']):
            raise ValueError('完整配置执行准入身份不匹配。')
        return context

    def _runtime_settings(self, run, task, meta, captured):
        cwd = (meta['captured_configuration']['runtime_base'] if captured is not None else
               meta.get('workspace_decision', {}).get('runtime_base', task['workdir']))
        return RuntimeSettings(self.runtime_exe, Path(meta['runtime_home']), Path(cwd),
            run.provider['model'], run.provider['base_url'], run.provider['api_key'], 'native_tools',
            task['access_mode'], meta.get('reasoning_effort'), meta.get('local_thread_store_compression', False),
            None if captured is not None else meta.get('resolved_configuration'), captured_configuration=captured)

    def _history_checkpoint(self, task, meta):
        checkpoint = self.ledger.get_history_checkpoint(task['conversation_id'])
        epoch = checkpoint['epoch'] if checkpoint else 0
        if type(meta.get('history_epoch', 0)) is not int or meta.get('history_epoch', 0) != epoch:
            raise LedgerConflictError('此任务属于编辑前的历史，请从当前聊天发送新消息。')
        if checkpoint and (meta.get('runtime_home') != checkpoint['runtime_home']
                or task.get('thread_id') not in (None, checkpoint['thread_id'])):
            raise LedgerConflictError('编辑后的原生线程或工作区身份不匹配，未创建空白线程。')
        return checkpoint

    def _latest_tools_state(self, task, meta):
        """Only confirmed receipts for this exact home/thread may authorize resume."""
        states = {}
        checkpoint = self._history_checkpoint(task, meta)
        if checkpoint:
            if task['thread_id'] != checkpoint['thread_id']:
                raise LedgerConflictError('编辑后的原生线程尚未绑定。')
            state = checkpoint['dynamic_tools_state']
            states[state['revision']] = state
        binding = None if checkpoint else self._conversation_seed(task['conversation_id'])
        if binding and binding['thread_id'] == task['thread_id']:
            home = self._runtime_home(task['conversation_id'],
                'captured:' + binding['captured_configuration']['reference']['fingerprint'], meta.get('legacy_chat_owner'))
            if meta['runtime_home'] == str(home):
                state = binding['dynamic_tools_state']
                states[state['revision']] = state
        for previous in self.ledger.list_tasks(task['conversation_id']):
            value = self.metadata(previous['id'])
            if (previous['thread_id'] != task['thread_id'] or value.get('runtime_home') != meta['runtime_home']
                    or value.get('history_epoch', 0) != meta.get('history_epoch', 0)
                    or value.get('dynamic_tools_state') is None):
                continue
            state = dynamic_tool_state.read_state({'thread': {'id': task['thread_id']},
                'dynamicToolsState': value['dynamic_tools_state']}, thread_id=task['thread_id'])
            other = states.get(state['revision'])
            if other is not None and (other['digest'] != state['digest']
                    or not dynamic_tool_state.tools_equal(other['tools'], state['tools'])):
                raise LedgerConflictError('原生工具清单的持久确认互相冲突，请先核对原线程。')
            states[state['revision']] = state
        if not states:
            raise dynamic_tool_state.ToolsStateError()
        return states[max(states)]

    def _prepare_tools_resume(self, run, task, target_tools):
        with self._lock:
            meta = self.metadata(task['id'])
            if meta.get('tools_resume', {}).get('state') == 'pending':
                raise LedgerConflictError('上次工具清单恢复结果尚未核实，请先读取原线程。')
            prior = self._latest_tools_state(task, meta)
            meta['tools_resume'] = {'state': 'pending', 'thread_id': task['thread_id'],
                'prior_state': prior, 'target_tools': dynamic_tool_state.normalize_tools(target_tools),
                'attempt_id': run.attempt_id}
            self.ledger.set_metadata(task['id'], meta)
            return {key: prior[key] for key in ('revision', 'digest')}

    def _confirm_tools_resume(self, task_id, response, *, read_only=False):
        with self._lock:
            meta = self.metadata(task_id)
            intent = meta['tools_resume']
            prior = dynamic_tool_state.read_state({'thread': {'id': intent['thread_id']},
                'dynamicToolsState': intent['prior_state']}, thread_id=intent['thread_id'])
            actual = dynamic_tool_state.read_state(response, thread_id=intent['thread_id'])
            unchanged = dynamic_tool_state.tools_equal(prior['tools'], intent['target_tools'])
            expected_revision = prior['revision'] + (0 if unchanged else 1)
            confirmed = (actual['revision'] == expected_revision
                and dynamic_tool_state.tools_equal(actual['tools'], intent['target_tools'])
                and (actual['digest'] == prior['digest'] if unchanged else actual['digest'] != prior['digest']))
            if not read_only and not confirmed:
                raise dynamic_tool_state.ToolsStateError()
            if confirmed:
                status = 'confirmed'
                # This receipt describes the intent, not a new model submission.
                meta['dynamic_tools_state'] = actual
            elif (actual['revision'] == prior['revision'] and actual['digest'] == prior['digest']
                    and dynamic_tool_state.tools_equal(actual['tools'], prior['tools'])):
                status = 'not_applied'
            else:
                status = 'superseded' if actual['revision'] > expected_revision else 'conflict'
            meta['tools_resume'] = {**intent, 'state': status, 'observed_state': actual}
            self.ledger.set_metadata(task_id, meta)
            return actual

    def _close_captured_runtime(self, run):
        # Captured close may retain a live transport and resource pins on failure.
        # Serialize stop/worker/retry attempts and retain the owning run until done.
        with run.runtime_close_lock:
            # A stop can close before startup attaches a failed cleanup session.
            # The worker must confirm close again after startup has unwound.
            try:
                if run.runtime is not None:
                    if run.collaboration:
                        run.runtime.close(cancelled=run.cancel_event.is_set())
                    else:
                        run.runtime.close()
                elif run.collaboration:
                    run.collaboration.abandon_unattached()
            except Exception:
                run.runtime_cleanup = 'failed'
                self.ledger.append_event(run.task_id, 'task.cleanup', {'resource': 'runtime', 'status': 'failed'})
                self.ledger.append_event(run.task_id, 'task.error', {
                    'message': '完整配置运行连接尚未关闭，仍保留会话占用；请再次停止以重试清理。',
                    'error_category': 'cleanup_failed'})
                return False
            run.runtime_cleanup = 'closed'
            return True

    def _start_captured_cleanup_retry(self, run):
        # Called under the state lock, only after the original worker has ended.
        if run.runtime_cleanup != 'failed' or not run.finished:
            return
        run.runtime_cleanup = 'retrying'
        run.runtime_cleanup_worker = threading.Thread(target=self._retry_captured_cleanup,
            args=(run,), name='890-runtime-cleanup', daemon=True)
        run.runtime_cleanup_worker.start()

    def _retry_captured_cleanup(self, run):
        if not self._close_captured_runtime(run):
            return
        with self._lock:
            if self._maintenance.get(run.task_id) is run:
                self._maintenance.pop(run.task_id, None)
            elif run.read_only_recovery:
                self._active.pop(run.task_id, None)
            else:
                self._retire(run)
                return
            if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
                self._close_ledger()

    def list_tasks(self, conversation_id):
        return [self._task(task["id"]) for task in self._ordered_tasks(conversation_id)]

    def conversation_last_turn_diff(self, conversation_id, workdir):
        from .last_turn_diff import turns_from_events, select_last_turn
        turns = []
        with self._lock:
            for task in self.list_tasks(conversation_id):
                if (task.get("execution_scope") == "other_device" or task["workdir"] != workdir
                        or self.metadata(task["id"]).get("queue_state") in {"waiting", "paused", "editing", "consumed", "sending", "unknown"}):
                    continue
                turns.extend(turn for turn in turns_from_events(task["id"], self._all_events(task["id"]))
                             if turn["workdir"] == workdir)
        return select_last_turn(sorted(turns, key=lambda turn: turn["sequence"]))

    def _ordered_tasks(self, conversation_id):
        from .queued_messages import ordered_tasks
        tasks = self.ledger.list_tasks(conversation_id)
        return ordered_tasks(tasks, {task["id"]: self.ledger.get_metadata(task["id"], queue_only=True) for task in tasks})

    def queue(self, conversation_id):
        with self._lock:
            self._reconcile_queue_actions(conversation_id)
            tasks = self._ordered_tasks(conversation_id)
            items, version, receipts, editing, actions = [], [], [], None, []
            for task in tasks:
                meta = self.ledger.get_metadata(task["id"], queue_only=True)
                actions.extend(_copy(list(meta.get("queue_actions", {}).values())))
                if meta.get('queue_transfer_id'):
                    continue
                receipts.extend(_copy(meta.get("queue_edit_receipts", [])))
                edit = meta.get("queue_edit") or {}
                if edit and not foreign_runtime_home(meta.get('runtime_home')):
                    receipt = {"id": edit["id"], "task_id": task["id"], "state": edit["state"],
                               "replacement_id": edit.get("replacement_id"),
                               "replacement_idempotency_key": edit.get("replacement_idempotency_key")}
                    if edit["state"] == "editing" and task["status"] == "interrupted":
                        editing = {**receipt, "idempotency_key": edit["id"], "conversation_id": conversation_id,
                            "user_message_id": "local-user-" + meta.get("idempotency_key", ""),
                            "message": meta.get("input", ""), "position": edit["position"]}
                    else:
                        receipts.append(receipt)
                if (task["status"] not in {"queued", "interrupted"} or task["id"] in self._active
                        or meta.get("queue_state") not in {"waiting", "paused", "sending", "unknown"} or task["thread_id"]
                        or task["active_turn_id"] or foreign_runtime_home(meta.get('runtime_home'))):
                    continue
                items.append({"task_id": task["id"], "message": meta.get("input", ""),
                    "status": task["status"], "queue_state": meta["queue_state"],
                    "user_message_id": "local-user-" + meta.get("idempotency_key", ""),
                    "can_edit": True, "edit_unavailable_reason": ""})
                version.append([task["id"], task["status"], meta.get("queued_after_id"), meta["queue_state"],
                    meta.get("input")])
                if removal := meta.get("queue_removal"):
                    items[-1]["queue_removal_version"] = removal["version"]
                    version[-1].append(removal["version"])
                target, reason = self._queue_send_target(conversation_id, task["id"])
                items[-1].update(can_send_now=not reason, send_now_unavailable_reason=reason,
                    send_now_label="重试" if meta["queue_state"] == "paused" else "补充当前任务" if target else "立即发送")
            identities = [item["task_id"] for item in items]
            anchor = self.metadata(identities[0]).get("queued_after_id") if identities else None
            chain = bool(identities) and all(self.metadata(identity).get("queued_after_id") == identities[i - 1]
                                           for i, identity in enumerate(identities) if i)
            anchor_task = self.ledger.get_task(anchor) if anchor else None
            blocked = self._queue_action_blocked(conversation_id, include_transfers=False)
            if len(items) > 1 and not chain:
                for item in items:
                    item.update(can_send_now=False, send_now_unavailable_reason="存在独立的暂停队列，请先处理前面的消息。")
            if blocked:
                for item in items:
                    item.update(can_edit=False, edit_unavailable_reason="正在核对排队消息的发送结果。")
            active_version = [[task["id"], task["active_turn_id"], task["status"]] for task in tasks
                              if task["id"] in self._active]
            return {"conversation_id": conversation_id, "revision": _digest([version, editing, actions, anchor_task and anchor_task["status"], active_version]),
                "items": items, "task_ids": identities, "can_reorder": chain and len(items) > 1 and not blocked,
                "editing": editing, "edit_receipts": receipts, "action_receipts": actions,
                "reorder_unavailable_reason": "" if chain else "存在独立的暂停队列，请先继续或取消前面的消息。"}

    def _queue_version(self, conversation_id, revision):
        if not isinstance(revision, str) or not revision:
            raise ValueError("缺少队列版本")
        if self._closed:
            raise ManagerBusyError("本地助手正在关闭")
        queue = self.queue(conversation_id)
        if revision != queue["revision"]:
            raise LedgerConflictError("队列已变化，请刷新后再修改。")
        self._guard_queue_action(conversation_id, include_transfers=False)
        return queue

    def _queue_expected(self, identities):
        return {identity: (self._task(identity)["status"], self.metadata(identity)) for identity in identities}

    def _queue_action_blocked(self, conversation_id, *, include_history=True, include_transfers=True):
        return bool(include_history and self.ledger.get_history_operation(conversation_id)) or any(
            self._task(identity)["conversation_id"] == conversation_id and (include_transfers or not self.metadata(identity).get("queue_transfer_id"))
            for identity in self._queue_action_inflight) or any(
            action["state"] in {"sending", "unknown"} and (include_transfers or action.get("kind") != "side_chat")
            for task in self.ledger.list_tasks(conversation_id) if not self._foreign_runtime(task["id"])
            for action in self.ledger.get_metadata(task["id"], queue_only=True).get("queue_actions", {}).values())

    def _history_handoff(self, conversation_id, operation_id):
        if operation_id is None:
            return False
        checkpoint = self.ledger.get_history_checkpoint(conversation_id)
        if (not checkpoint or checkpoint['operation_id'] != operation_id
                or self.ledger.get_history_operation(conversation_id) != {'operation_id': operation_id}):
            raise LedgerConflictError('没有匹配的已确认历史编辑，未受理新任务。')
        return True

    def validate_history_handoff(self, conversation_id, operation_id):
        """Read-only service preflight; start and ledger acceptance recheck it."""
        if not isinstance(operation_id, str) or not operation_id:
            raise ValueError('缺少历史编辑接力标识。')
        with self._lock:
            if self._closed:
                raise ManagerBusyError('本地助手正在关闭。')
            self._guard(conversation_id, history_operation_id=operation_id)
            return self.ledger.get_history_checkpoint(conversation_id)

    def _guard_queue_action(self, conversation_id, *, history_operation_id=None, include_transfers=True):
        handoff = self._history_handoff(conversation_id, history_operation_id)
        if not handoff and self.ledger.get_history_operation(conversation_id):
            raise ManagerBusyError('正在编辑或核对聊天历史，完成前不能发送、分叉或修改队列。')
        if self._queue_action_blocked(conversation_id, include_history=not handoff, include_transfers=include_transfers):
            raise ManagerBusyError("正在核对排队消息的发送结果，确认前不能再次派发或修改队列。")

    def _queue_action_owner(self, task_id, key):
        if any(key in self.metadata(task["id"]).get("queue_actions", {}) for task in self.ledger.list_tasks()
               if task["id"] != task_id):
            raise LedgerConflictError("这个提交标识已用于另一条排队消息。")

    def _queue_send_target(self, conversation_id, task_id):
        if self._closed or self._queue_action_blocked(conversation_id, include_transfers=False):
            return None, "正在核对发送结果，请稍后刷新。"
        try:
            self._history_checkpoint(self._task(task_id), self.metadata(task_id))
        except LedgerConflictError as error:
            return None, str(error)
        if any(self._task(identity)["conversation_id"] == conversation_id for identity in self._maintenance):
            return None, "正在整理上下文，请等待完成。"
        active = [self._task(identity) for identity in self._active if self._task(identity)["conversation_id"] == conversation_id]
        if not active:
            return None, ""
        target = active[0]
        run = self._active[target["id"]]
        if len(active) != 1 or target["status"] != "running" or not target["active_turn_id"] or run.finished or run.cancel_event.is_set():
            return target, "当前任务暂不能接收补充，请等待提问、审批或停止处理完成。"
        task, meta, current = self._task(task_id), self.metadata(task_id), self.metadata(target["id"])
        if meta.get('wsl_target') != current.get('wsl_target'):
            return target, "这条消息的 WSL 工作目录与当前任务不同。"
        if not meta.get('wsl_target') and not meta.get("steer_input_items"):
            return target, "这条旧排队消息没有独立补充内容记录，请编辑后重新排队，或等待任务结束再发送。"
        captures = [record if record is None else {**record, 'selection': {
            field: record['selection'][field] for field in ('model', 'reasoning_effort')}}
            for record in (meta.get('captured_configuration'), current.get('captured_configuration'))]
        if (any(task.get(field) != target.get(field) for field in ("provider", "model", "mode", "workdir", "access_mode"))
                or any(meta.get(field) != current.get(field) for field in ("reasoning_effort", "instructions", "resolved_model", "base_url", "local_thread_store_compression", "resolved_configuration"))
                or captures[0] != captures[1]):
            return target, "这条消息的模型、模式或工具配置与当前任务不同，请等待当前任务结束后发送。"
        if meta.get("idempotency_key") in current.get("steer_requests", {}):
            return target, "当前任务已有同标识的补充记录，请核对后再处理。"
        return target, ""

    def _reconcile_queue_actions(self, conversation_id):
        for task in self.ledger.list_tasks(conversation_id):
            meta = self.ledger.get_metadata(task["id"], queue_only=True)
            if foreign_runtime_home(meta.get('runtime_home')):
                continue
            for key, action in meta.get("queue_actions", {}).items():
                if action["state"] not in {"sending", "unknown"} or action.get("kind") == "side_chat":
                    continue
                receipt = self.metadata(action["target_task_id"]).get("steer_requests", {}).get(meta["idempotency_key"], {})
                if receipt.get("state") == "accepted" and receipt.get("queue_source_task_id") == task["id"]:
                    self._finish_queue_action(task["id"], key, "steered")

    def _finish_queue_action(self, task_id, key, state):
        meta = self.metadata(task_id)
        action = meta["queue_actions"][key]
        if action["state"] in {"steered", "started", "rejected"}:
            return _copy(action)
        identities = [task["id"] for task in self.ledger.list_tasks(self._task(task_id)["conversation_id"])
                      if task["status"] in {"queued", "interrupted"} and self.metadata(task["id"]).get("queue_state") in {"waiting", "paused", "sending", "unknown"}]
        expected = self._queue_expected(identities)
        action["state"] = state
        action["message"] = {"steered": "已补充到当前任务。", "unknown": "接收结果待核实，不会重复发送或自动执行。",
                             "rejected": "当前回合已变化，这条消息未发送，请刷新后重试。"}[state]
        meta["queue_state"] = "consumed" if state == "steered" else "unknown" if state == "unknown" else action["previous_queue_state"]
        changes = {task_id: meta}
        if state == "steered":
            for identity, (_, following) in expected.items():
                if following.get("queued_after_id") == task_id:
                    changes[identity] = {**following, "queued_after_id": meta["queued_after_id"]}
        status = "cancelled" if state == "steered" else "queued" if meta["queue_state"] == "waiting" else "interrupted"
        self.ledger.update_queued_tasks(expected, changes, "task.queue.action", {task_id: status})
        return _copy(action)

    def send_queued_message(self, conversation_id, task_id, revision, key, before_send=None, *, resume_queue=False):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("缺少队列发送标识")
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            if task["conversation_id"] != conversation_id:
                raise KeyError(task_id)
            self._require_local_runtime(task_id, allow_wsl=True)
            self._history_checkpoint(task, meta)
            self._queue_action_owner(task_id, key)
            self._reconcile_queue_actions(conversation_id)
            prior = self.metadata(task_id).get("queue_actions", {}).get(key)
            if prior:
                if prior.get("kind") == "side_chat":
                    raise LedgerConflictError("原请求属于侧边聊天移交。")
                return _copy(prior)
            queue = self._queue_version(conversation_id, revision)
            if task_id not in queue["task_ids"] or (len(queue["task_ids"]) > 1 and not queue["can_reorder"]):
                raise LedgerConflictError("消息已派发或存在独立暂停队列，请刷新后处理。")
            if resume_queue and queue['task_ids'][0] != task_id:
                raise ManagerBusyError("请先继续或取消前面的排队消息。")
            target, reason = self._queue_send_target(conversation_id, task_id)
            if reason:
                raise ManagerBusyError(reason)
            action = {"id": key, "task_id": task_id, "state": "sending" if target else "starting",
                      "target_task_id": target["id"] if target else task_id,
                      "target_turn_id": target["active_turn_id"] if target else None,
                      "previous_queue_state": meta["queue_state"], "message": "正在发送。" if target else "已启动指定消息。"}
            expected = self._queue_expected(queue["task_ids"])
            meta.setdefault("queue_actions", {})[key] = action
            if before_send:
                before_send(target, meta)
            if not target:
                self._guard(conversation_id, except_task=task_id, allow_followups=True, wsl_queue=bool(meta.get('wsl_target')))
                resolved = self._resolve_queue(task, meta)
                order = [task_id] + [identity for identity in queue["task_ids"] if identity != task_id]
                predecessor, changes = expected[queue["task_ids"][0]][1]["queued_after_id"], {}
                for identity in order:
                    changed = _copy(meta if identity == task_id else expected[identity][1])
                    changed["queued_after_id"] = predecessor
                    if identity == task_id or resume_queue:
                        changed["queue_state"] = "waiting"
                    changes[identity], predecessor = changed, identity
                self.ledger.update_queued_tasks(expected, changes, "task.queue.action",
                    {identity:"queued" for identity in (order if resume_queue else [task_id])})
                try:
                    self._launch_queue(task_id, resolved)
                except Exception:
                    current = self.metadata(task_id)
                    run = self._active.get(task_id)
                    launched = bool((run and run.worker and run.worker.ident is not None) or self._task(task_id)["thread_id"] or current.get("turn_submission"))
                    current["queue_actions"][key].update(state="started" if launched else "rejected",
                        message="已启动，请核对任务状态。" if launched else "任务未能启动，消息已暂停，请核对后重试。")
                    if not launched:
                        current["queue_state"] = "paused"
                        # A recorded attempt alone does not mean a thread ran.
                        # Only this synchronous launch failure can reopen queue CAS.
                        current["queue_launch_failed"] = True
                    self.ledger.set_metadata(task_id, current)
                    if not launched:
                        self._status(task_id, "interrupted")
                        self._active.pop(task_id, None)
                    return _copy(current["queue_actions"][key])
                current = self.metadata(task_id)
                current["queue_actions"][key]["state"] = "started"
                self.ledger.set_metadata(task_id, current)
                return _copy(current["queue_actions"][key])
            meta["queue_state"] = "sending"
            self.ledger.update_queued_tasks(expected, {task_id: meta}, "task.queue.action", {task_id: "interrupted"})
            self._queue_action_inflight.add(task_id)
        try:
            try:
                self.steer(target["id"], meta["input"], target["active_turn_id"], meta["idempotency_key"],
                    input_items=meta["steer_input_items"], client_user_message_id="local-user-" + meta["idempotency_key"],
                    queue_source_task_id=task_id)
            except Exception:
                # Only absence of a durable steer receipt proves no submission occurred.
                pass
            with self._lock:
                receipt = self.metadata(target["id"]).get("steer_requests", {}).get(meta["idempotency_key"], {})
                state = "steered" if receipt.get("state") == "accepted" else "unknown" if receipt else "rejected"
                return self._finish_queue_action(task_id, key, state)
        finally:
            self._release_queue_action(task_id, target["id"])

    def _release_queue_action(self, task_id, anchor):
        with self._lock:
            self._queue_action_inflight.discard(task_id)
            if not self._closed and anchor and anchor not in self._active:
                self._advance_followups(anchor)
            if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
                self._close_ledger()

    def reorder_queue(self, conversation_id, revision, task_ids):
        if (not isinstance(task_ids, list) or any(not isinstance(identity, str) for identity in task_ids)
                or len(task_ids) != len(set(task_ids))):
            raise ValueError("请提供不重复的完整排队消息列表")
        with self._lock:
            queue = self._queue_version(conversation_id, revision)
            current = queue["task_ids"]
            if set(task_ids) != set(current) or not queue["can_reorder"]:
                raise LedgerConflictError("队列或暂停状态已变化，请刷新后再排序。")
            expected = self._queue_expected(current)
            changes = {}
            predecessor = expected[current[0]][1]["queued_after_id"]
            for identity in task_ids:
                meta = _copy(expected[identity][1])
                meta["queued_after_id"] = predecessor
                changes[identity] = meta
                predecessor = identity
            self.ledger.update_queued_tasks(expected, changes, "task.queue.reordered")
            return self.queue(conversation_id)

    def remove_queued_message(self, conversation_id, task_id, version=None):
        if version is not None and (type(version) is not int or version < 0 or version % 2):
            raise ValueError("删除版本无效")
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            if task["conversation_id"] != conversation_id:
                raise KeyError(task_id)
            self._require_local_runtime(task_id, allow_wsl=True)
            current = meta.get("queue_removal", {}).get("version", 0)
            if meta.get("queue_removed_message_id") and (version is None or current == version + 1):
                return
            if version is not None and current != version:
                raise LedgerConflictError("此消息的删除记录已变化。")
            if self._closed:
                raise ManagerBusyError("本地助手正在关闭")
            queue = self.queue(conversation_id)
            self._guard_queue_action(conversation_id, include_transfers=False)
            if task_id not in queue["task_ids"] or meta.get("queue_state") not in {"waiting", "paused"}:
                raise LedgerConflictError("消息已离开队列，请刷新查看当前任务。")
            expected = self._queue_expected(queue["task_ids"])
            children = [identity for identity, (_, row) in expected.items() if row.get("queued_after_id") == task_id]
            if len(children) > 1:
                raise LedgerConflictError("排队链存在冲突，请先核对任务状态。")
            removal = {"version": current + 1, "restorable": not meta.get("queue_launch_failed", False),
                       "queue_state": meta["queue_state"], "position": {"previous_task_id": meta["queued_after_id"],
                       "next_task_id": children[0] if children else None, "index": queue["task_ids"].index(task_id)}}
            changes = {task_id: {**meta, "queue_state": "consumed", "queue_removal": removal,
                                 "queue_removed_message_id": "local-user-" + meta["idempotency_key"]}}
            if children:
                child = children[0]
                changes[child] = {**expected[child][1], "queued_after_id": meta["queued_after_id"]}
            self.ledger.update_queued_tasks(expected, changes, "task.queue.removed", {task_id: "cancelled"})

    def restore_queue_removal(self, conversation_id, task_id, version):
        if type(version) is not int or version < 1 or not version % 2:
            raise ValueError("撤销删除版本无效")
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            if task["conversation_id"] != conversation_id:
                raise KeyError(task_id)
            self._require_local_runtime(task_id, allow_wsl=True)
            removal = meta.get("queue_removal", {})
            if removal.get("version") == version + 1:
                return
            if (removal.get("version") != version or not removal.get("restorable")
                    or not meta.get("queue_removed_message_id") or task["status"] != "cancelled"):
                raise LedgerConflictError("此排队消息已变化，无法撤销删除。")
            if self._closed or any(self._task(t)["conversation_id"] == conversation_id for t in self._maintenance):
                raise ManagerBusyError("会话正在整理，请稍后恢复消息。")
            self._guard_queue_action(conversation_id, include_transfers=False)
            self._restore_queue_position(task, meta, removal, "task.queue.removal_restored",
                {"queue_removed_message_id": None, "queue_removal": {**removal, "version": version + 1}})

    def begin_queue_edit(self, conversation_id, task_id, revision, key):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("缺少编辑提交标识")
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            if task["conversation_id"] != conversation_id:
                raise KeyError(task_id)
            self._require_local_runtime(task_id, allow_wsl=True)
            previous_edit = meta.get("queue_edit") or {}
            if any(receipt["id"] == key for receipt in meta.get("queue_edit_receipts", [])):
                raise LedgerConflictError("此编辑已经结束，请刷新队列。")
            if previous_edit.get("id") == key:
                if previous_edit.get("state") != "editing":
                    raise LedgerConflictError("此编辑已经结束，请刷新队列。")
                return self.queue(conversation_id)
            queue = self._queue_version(conversation_id, revision)
            if queue["editing"] or task_id not in queue["task_ids"]:
                raise LedgerConflictError("消息已经派发，或已有消息正在编辑。")
            expected = self._queue_expected(queue["task_ids"])
            children = [identity for identity in queue["task_ids"] if expected[identity][1].get("queued_after_id") == task_id]
            if len(children) > 1:
                raise LedgerConflictError("排队链存在冲突，请先核对任务状态。")
            following = children[0] if children else None
            meta["queue_edit"] = {"id": key, "state": "editing", "queue_state": meta["queue_state"],
                "position": {"previous_task_id": meta["queued_after_id"], "next_task_id": following,
                             "index": queue["task_ids"].index(task_id)}}
            if previous_edit and previous_edit.get("state") != "editing":
                meta.setdefault("queue_edit_receipts", []).append({"id": previous_edit["id"], "task_id": task_id,
                    "state": previous_edit["state"], "replacement_id": previous_edit.get("replacement_id"),
                    "replacement_idempotency_key": previous_edit.get("replacement_idempotency_key")})
            meta["queue_state"] = "editing"
            changes = {task_id: meta}
            if following:
                changes[following] = {**expected[following][1], "queued_after_id": meta["queued_after_id"]}
            self.ledger.update_queued_tasks(expected, changes, "task.queue.editing", {task_id: "interrupted"})
            return self.queue(conversation_id)

    def _require_queue_edit(self, conversation_id, task_id, edit_id, *, allow_wsl=False):
        task, meta = self._task(task_id), self.metadata(task_id)
        self._require_local_runtime(task_id, allow_wsl=allow_wsl)
        edit = meta.get("queue_edit") or {}
        if (task["conversation_id"] != conversation_id or edit.get("id") != edit_id
                or edit.get("state") != "editing" or meta.get("queue_state") != "editing"
                or task["status"] != "interrupted" or task_id in self._active):
            raise LedgerConflictError("编辑记录已变化，请刷新队列后再发送。")
        return task, meta

    def _queue_insertion(self, conversation_id, edit, *, undo=False):
        queue = self.queue(conversation_id)
        identities, position = queue["task_ids"], edit["position"]
        if len(identities) > 1 and not queue["can_reorder"]:
            raise LedgerConflictError("存在独立的暂停队列，请先处理后再恢复编辑。")
        if position.get("next_task_id") in identities:
            index = identities.index(position["next_task_id"])
        elif position.get("previous_task_id") in identities:
            index = identities.index(position["previous_task_id"]) + 1
        else:
            index = min(position["index"], len(identities)) if undo else len(identities)
        following = identities[index] if index < len(identities) else None
        active = [task for task in self.active_tasks() if task["conversation_id"] == conversation_id
                  and not self.metadata(task["id"]).get("queue_transfer_id")]
        predecessor = (identities[index - 1] if index else self.metadata(identities[0])["queued_after_id"] if identities
                       else active[-1]["id"] if active else position["previous_task_id"])
        if not identities and not active:
            visited = set()
            while self.metadata(predecessor).get("queue_removed_message_id"):
                if predecessor in visited:
                    raise LedgerConflictError("排队链存在冲突，请先核对任务状态。")
                visited.add(predecessor)
                predecessor = self.metadata(predecessor)["queued_after_id"]
        state = self.metadata(following)["queue_state"] if following else self.metadata(identities[-1])["queue_state"] if identities else edit["queue_state"]
        if undo and edit["queue_state"] == "paused":
            state = "paused"
        if undo and not active and index == 0 and self._task(predecessor)["status"] != "completed":
            state = "paused"
        return queue, predecessor, following, state, not active and index == 0

    def restore_queue_edit(self, conversation_id, task_id, revision, edit_id):
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            edit = meta.get("queue_edit") or {}
            if task["conversation_id"] == conversation_id and any(receipt["id"] == edit_id and receipt["state"] == "restored"
                    for receipt in meta.get("queue_edit_receipts", [])):
                return self.queue(conversation_id)
            if task["conversation_id"] == conversation_id and edit.get("id") == edit_id and edit.get("state") == "restored":
                return self.queue(conversation_id)
            task, meta = self._require_queue_edit(conversation_id, task_id, edit_id, allow_wsl=True)
            if any(self._task(identity)["conversation_id"] == conversation_id for identity in self._maintenance):
                raise ManagerBusyError("正在整理此会话的上下文，请等待完成后再撤销编辑。")
            self._queue_version(conversation_id, revision)
            self._restore_queue_position(task, meta, edit, "task.queue.restored", {"queue_edit": {**edit, "state": "restored"}})
            return self.queue(conversation_id)

    def _restore_queue_position(self, task, meta, saved, event, changes_to_task):
        task_id = task["id"]
        queue, predecessor, following, state, first_idle = self._queue_insertion(task["conversation_id"], saved, undo=True)
        launch = first_idle and state == "waiting" and self._task(predecessor)["status"] == "completed"
        expected = self._queue_expected(queue["task_ids"] + [task_id])
        changes = {task_id: {**meta, **changes_to_task, "queued_after_id": predecessor, "queue_state": state}}
        if following:
            changes[following] = {**expected[following][1], "queued_after_id": task_id}
        self.ledger.update_queued_tasks(expected, changes, event, {task_id: "queued" if state == "waiting" else "interrupted"})
        if launch:
            self._advance_followups(predecessor)

    def active_tasks(self):
        with self._lock:
            return [self._task(task_id) for task_id in dict.fromkeys((*self._active, *self._maintenance, *self._queue_action_inflight))]

    def is_busy(self):
        with self._lock:
            return bool(self._active or self._maintenance or self._queue_action_inflight or self._history_operations or self._owner_executions or self._parent_sessions.keys() - self._idle_parent_sessions
                        or any(not self._owns_session_transition(cid) for cid in self._session_transitions)
                        or not self._closed and self.ledger.has_history_operations())

    def _close_ledger(self):
        from .owner_process_lease import close_store
        self.ledger.close()
        close_store(self.state_dir)

    def _owns_session_transition(self, conversation_id):
        token = getattr(self._session_transition_local, 'tokens', {}).get(conversation_id)
        return token is not None and self._session_transitions.get(conversation_id) == token

    @contextmanager
    def session_transition(self, conversation_id, *, history_operation_id=None, recovery_task_id=None):
        # Only the outer synchronous operation retires a session. Nested trusted
        # calls reuse their private token, never a request-supplied bypass flag.
        if self._owns_session_transition(conversation_id):
            yield
            return
        if self._lock._is_owned():
            raise ManagerBusyError('会话退场必须在历史和会话锁之外准备。')
        token = uuid4().hex
        with self._lock:
            if recovery_task_id is not None:
                task = self._task(recovery_task_id)
                if (history_operation_id is not None or task['conversation_id'] != conversation_id
                        or recovery_task_id in self._active):
                    raise ManagerBusyError('只读历史恢复的原任务身份或占用已改变。')
                self._history_checkpoint(task, self.metadata(recovery_task_id))
                self._guard(conversation_id, except_task=recovery_task_id,
                            allow_followups=True, queue_recovery=True)
            elif history_operation_id is None:
                self._guard(conversation_id)
            elif (self._closed or conversation_id in self._history_operations
                    or self.ledger.get_history_operation(conversation_id) != {'operation_id': history_operation_id}
                    or any(self._task(key)['conversation_id'] == conversation_id for key in
                           (*self._active, *self._maintenance, *self._queue_action_inflight))):
                raise ManagerBusyError('原历史操作的退场身份或占用已改变。')
            if conversation_id in self._session_transitions or conversation_id in self._owner_executions:
                raise ManagerBusyError('会话已有独立助手或退场操作。')
            self._session_transitions[conversation_id] = token
            tokens = getattr(self._session_transition_local, 'tokens', {}).copy()
            tokens[conversation_id] = token
            self._session_transition_local.tokens = tokens
        try:
            if self.collaboration is not None:
                self.collaboration.retire_idle(conversation_id)
            with self._lock:
                if self._closed or conversation_id in self._parent_sessions:
                    raise ManagerBusyError('原生会话尚未核实退出。')
            yield
        finally:
            with self._lock:
                if self._session_transitions.get(conversation_id) != token:
                    raise LedgerConflictError('会话退场令牌已改变。')
                del self._session_transitions[conversation_id]
                self._session_transition_local.tokens.pop(conversation_id)
                if (self._closed and not self._active and not self._maintenance
                        and not self._queue_action_inflight and not self._history_operations
                        and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                    self._close_ledger()

    @contextmanager
    def reserve_parent_session(self, conversation_id, operation_id):
        """Passive native lifetime, separate from an independent AO execution."""
        with self._lock:
            self._guard_conversation_delete(conversation_id)
            if (self._closed or conversation_id in self._parent_sessions or conversation_id in self._session_imports
                    or conversation_id in self._history_operations or conversation_id in self._session_transitions):
                raise ManagerBusyError('此聊天已有原生会话或正在变更历史。')
            self._parent_sessions[conversation_id] = operation_id
        try:
            yield
        finally:
            with self._lock:
                if self._parent_sessions.get(conversation_id) != operation_id:
                    raise LedgerConflictError('父会话租约身份已改变。')
                del self._parent_sessions[conversation_id]
                self._followup_parent_sessions.discard(conversation_id)
                self._idle_parent_sessions.discard(conversation_id)
                if (self._closed and not self._active and not self._maintenance
                        and not self._queue_action_inflight and not self._history_operations
                        and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                    self._close_ledger()

    def parent_session_idle(self, conversation_id, operation_id, idle, *, accepts_followup=False):
        with self._lock:
            if self._parent_sessions.get(conversation_id) != operation_id:
                raise LedgerConflictError('父会话租约身份已改变。')
            if accepts_followup:
                self._followup_parent_sessions.add(conversation_id)
            else:
                self._followup_parent_sessions.discard(conversation_id)
            if idle:
                self._idle_parent_sessions.add(conversation_id)
            else:
                self._idle_parent_sessions.discard(conversation_id)

    def reserve_session_import(self, conversation_id, operation_id):
        """Retire an idle parent, then persist one exclusive import process owner."""
        from .owner_execution import _INSTANCE
        from .owner_process_lease import store
        if any(not isinstance(value, str) or not re.fullmatch('[0-9a-f]{32}', value)
               for value in (conversation_id, operation_id)):
            raise LedgerConflictError('会话导入操作身份无效。')
        with self.session_transition(conversation_id), self._lock:
            if (conversation_id in self._owner_executions or conversation_id in self._parent_sessions
                    or conversation_id in self._history_operations):
                raise ManagerBusyError('此聊天已有原生会话或历史操作。')
            lease = store(self.state_dir).reserve(conversation_id, operation_id, _INSTANCE,
                                                  uuid4().hex, kind='session_import')
            self._owner_executions[conversation_id] = operation_id
            self._session_imports.add(conversation_id)
            return lease

    def finish_session_import(self, lease):
        """Release the manager fence only after process and private inputs closed."""
        from .owner_process_lease import OwnerProcessLease
        if type(lease) is not OwnerProcessLease or lease.store.directory != self.state_dir:
            raise LedgerConflictError('会话导入进程不属于当前管理器。')
        with self._lock:
            value = lease.store.read(lease.lease_id)
            if (value['kind'] != 'session_import' or value['phase'] not in ('closed', 'released')
                    or any(row.get('phase') != 'closed' for row in value.get('private_capsules', {}).values())):
                raise ManagerBusyError('会话导入进程或私有输入尚未完成清理。')
            if value['phase'] != 'released':
                lease.release()
            self.release_recovered_owner(value['conversation_id'], value['operation_id'], lease.lease_id)

    @contextmanager
    def reserve_owner_execution(self, conversation_id, operation_id, *, kind='environment_assistant'):
        """Independent owner: block destructive history work, allow parent turns."""
        from .side_conversation_policy import USER_SIDE_PURPOSES
        with self._lock:
            self._guard_conversation_delete(conversation_id, member=operation_id if kind=='attached_side_resume' else None)
            current = self._owner_executions.get(conversation_id)
            user_side = kind in USER_SIDE_PURPOSES
            compatible = user_side and isinstance(current, frozenset) and operation_id not in current
            if (self._closed or conversation_id in self._history_operations
                    or current is not None and not compatible
                    or conversation_id in self._session_transitions
                    or self.ledger.get_history_operation(conversation_id)
                    or any(self._task(identity)['conversation_id'] == conversation_id for identity in self._maintenance)):
                raise ManagerBusyError('此聊天历史正在变化或已有独立助手占用。')
            self._guard_queue_action(conversation_id, include_transfers=not user_side)
            self._owner_executions[conversation_id] = (
                (current or frozenset()) | {operation_id} if user_side else operation_id)
        try:
            yield
        finally:
            with self._lock:
                current = self._owner_executions.get(conversation_id)
                if (user_side and (not isinstance(current, frozenset) or operation_id not in current)
                        or not user_side and current != operation_id):
                    raise LedgerConflictError('独立助手执行租约身份已改变。')
                remaining = current - {operation_id} if user_side else None
                if remaining:
                    self._owner_executions[conversation_id] = remaining
                else:
                    del self._owner_executions[conversation_id]
                if (self._closed and not self._active and not self._maintenance
                        and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                    self._close_ledger()

    def release_recovered_owner(self, conversation_id, operation_id, lease_id):
        """Drop one retained fence only after its exact durable lease was released."""
        from .owner_process_lease import store
        from .side_conversation_policy import USER_SIDE_PURPOSES
        with self._lock:
            value = store(self.state_dir).read(lease_id)
            if (value['phase'] != 'released' or value['kind'] not in USER_SIDE_PURPOSES | {'environment_assistant', 'session_import'}
                    or (value['conversation_id'], value['operation_id']) != (conversation_id, operation_id)):
                raise LedgerConflictError('独立助手进程租约尚未核实释放。')
            current = self._owner_executions.get(conversation_id)
            if value['kind'] in USER_SIDE_PURPOSES:
                if current is not None and not isinstance(current, frozenset):
                    raise LedgerConflictError('聊天已有另一独立助手，未释放其占用。')
                remaining = current - {operation_id} if current else None
                if remaining:
                    self._owner_executions[conversation_id] = remaining
                else:
                    self._owner_executions.pop(conversation_id, None)
            else:
                if current is not None and current != operation_id:
                    raise LedgerConflictError('聊天已有另一独立助手，未释放其占用。')
                self._owner_executions.pop(conversation_id, None)
            if value['kind'] == 'session_import':
                self._session_imports.discard(conversation_id)
            if (self._closed and not self._active and not self._maintenance
                    and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                self._close_ledger()

    def release_recovered_parent(self, conversation_id, operation_id, lease_id):
        from .owner_process_lease import store
        with self._lock:
            value = store(self.state_dir).read(lease_id)
            if (value['phase'] != 'released' or value['kind'] != 'parent_session'
                    or (value['conversation_id'], value['operation_id']) != (conversation_id, operation_id)):
                raise LedgerConflictError('父会话进程租约尚未核实释放。')
            current = self._parent_sessions.get(conversation_id)
            if current is not None and current != operation_id:
                raise LedgerConflictError('此聊天已有另一父会话，未释放它的占用。')
            self._parent_sessions.pop(conversation_id, None)
            self._followup_parent_sessions.discard(conversation_id)
            self._idle_parent_sessions.discard(conversation_id)
            if (self._closed and not self._active and not self._maintenance
                    and not self._queue_action_inflight and not self._history_operations
                    and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                self._close_ledger()

    def history_busy(self, conversation_id, *, same_project_turn=False):
        with self._lock:
            return (conversation_id in self._session_imports
                    or conversation_id in self._owner_executions and not same_project_turn
                    or conversation_id in self._parent_sessions and not (same_project_turn and (conversation_id in self._idle_parent_sessions or conversation_id in self._followup_parent_sessions))
                    or (conversation_id in self._session_transitions and not self._owns_session_transition(conversation_id))
                    or conversation_id in self._history_operations
                    or not self._closed and self.ledger.get_history_operation(conversation_id) is not None)

    @contextmanager
    def reserve_history(self, conversation_id):
        with self._lock:
            if conversation_id in self._owner_executions or conversation_id in self._parent_sessions:
                raise ManagerBusyError('独立助手仍持有原生历史，请先关闭助手。')
            self._guard(conversation_id)
            self._history_operations.add(conversation_id)
        try:
            yield
        finally:
            with self._lock:
                self._history_operations.remove(conversation_id)
                if (self._closed and not self._active and not self._maintenance
                        and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                    self._close_ledger()

    @contextmanager
    def reserve_history_recovery(self, conversation_id, operation_id):
        """Recover one durable mutation without admitting any new history work."""
        with self._lock:
            if (self._closed or conversation_id in self._history_operations or conversation_id in self._owner_executions
                    or conversation_id in self._parent_sessions
                    or (conversation_id in self._session_transitions and not self._owns_session_transition(conversation_id))
                    or any(self._task(identity)['conversation_id'] == conversation_id
                           for identity in (*self._active, *self._maintenance, *self._queue_action_inflight))):
                raise ManagerBusyError('此聊天仍有工作占用，不能恢复历史编辑。')
            if self.ledger.get_history_operation(conversation_id) != {'operation_id': operation_id}:
                raise LedgerConflictError('没有匹配的待核对历史编辑。')
            self._history_operations.add(conversation_id)
        try:
            yield
        finally:
            with self._lock:
                self._history_operations.remove(conversation_id)
                if (self._closed and not self._active and not self._maintenance
                        and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions):
                    self._close_ledger()

    def events(self, task_id, after_sequence=0, limit=200):
        self._task(task_id)
        return self.ledger.list_events(task_id, after_sequence=after_sequence, limit=limit)

    def _all_events(self, task_id):
        cursor = 0
        while True:
            page = self.ledger.list_events(task_id, after_sequence=cursor, limit=1000)
            if not page:
                return
            yield from page
            cursor = page[-1]["sequence"]

    def snapshot(self, task_id, *, retry_projection=True):
        # Some internal snapshots hold the execution lock. Never acquire the
        # conversation-store lock from there (start uses the opposite order).
        if retry_projection and not self._lock._is_owned():
            self.retry_projections(task_id)
        task = self._task(task_id)
        questions = self.ledger.list_questions(task_id)
        question_meta = self.metadata(task_id)
        receipts = question_meta.get("sync_question_answers", {})
        opened_urls = question_meta.get("mcp_opened_urls", {})
        for question in questions:
            if opened_urls.get(question["id"]) == question["version"]:
                question["url_opened"] = True
            receipt = receipts.get(question["id"])
            if receipt and question["status"] == "pending":
                question["delivery"] = "unknown" if receipt["state"] == "pending" else receipt["state"]
        question_items = {str(q["payload"].get("turn_id")) + ":" + str(q["payload"].get("item_id"))
                          for q in questions if q["payload"].get("kind") == "async"}
        texts, plans, artifacts, approvals, reviews, batches, error = {}, {}, {}, {}, {}, {}, None
        error_category, error_diagnostic = None, ""
        phases, final_texts, attempt_id, native_attempt_id, plan_steps, turn_diff, context_usage = {}, set(), None, None, [], None, None
        plan_explanation = None
        artifact_history = []
        call_order = {}
        attempt_image_calls = set()
        sequence = 0
        batch_reuses = {}
        cancelling, pending_stops, stopped_calls, verified_stops = False, set(), set(), set()
        events = list(self._all_events(task_id))
        for event in events:
            sequence = event["sequence"]
            payload = event["payload"]
            if event["type"] == "task.attempt":
                texts, error = {}, None
                error_category, error_diagnostic = None, ""
                phases, final_texts, attempt_id = {}, set(), payload.get("id") or str(sequence)
                native_attempt_id = payload.get("id")
                plan_steps, turn_diff, context_usage = [], None, None
                plan_explanation = None
                cancelling, pending_stops = False, set()
                attempt_image_calls = set()
                if payload["mode"] == "plan":
                    plans = {}
            elif event["type"] in ("task.text", "task.plan"):
                target = texts if event["type"] == "task.text" else plans
                key = str(payload.get("turn_id") or attempt_id) + ":" + payload.get("item_id", "message")
                if payload.get("replace"):
                    target[key] = payload["text"]
                    if payload.get("status") != "running":
                        final_texts.add(key)
                elif key not in final_texts:
                    target[key] = target.get(key, "") + payload["text"]
                if "phase" in payload:
                    phases[key] = payload["phase"]
            elif event["type"] == "task.item" and "phase" in payload:
                phases[str(payload.get("turn_id") or attempt_id) + ":" + payload["item_id"]] = payload["phase"]
            elif event["type"] == "task.plan_steps":
                plan_steps = payload.get("plan", [])
                plan_explanation = payload.get("explanation")
            elif event["type"] == "task.diff":
                turn_diff = payload.get("diff")
            elif event["type"] == "task.context":
                context_usage = {**(context_usage or {}), **payload}
                if payload.get("compacted"):
                    context_usage["compaction"] = {"status": "completed"}
            elif event["type"] == "task.artifacts":
                for artifact in payload["artifacts"]:
                    key = artifact.get("path") or artifact.get("url") or artifact.get("id")
                    if key:
                        artifacts[str(key)] = artifact
                        artifact_history.append(artifact)
            elif event["type"] == "task.error":
                error = payload["message"]
                error_category = payload.get("error_category")
                error_diagnostic = safe_diagnostic(payload.get("error_diagnostic", ""))
            elif event["type"] == "tool.started":
                call_order[payload["id"]] = sequence
                if payload.get("name") in {"890_generate_image", "890_generate_images"}:
                    attempt_image_calls.add(payload["id"])
            elif event["type"] == "task.tool" and payload.get("reused") and payload.get("name") == "890_generate_image":
                attempt_image_calls.add(payload["source_id"])
            elif event["type"] == "task.status":
                if payload.get("status") == "cancelling":
                    cancelling = True
                elif payload.get("status") == "cancelled":
                    stopped_calls.update(pending_stops)
                    cancelling = False
            elif event["type"] == "tool.unknown" and cancelling and payload.get("reason") == "runtime_interrupted":
                pending_stops.add(payload["id"])
            elif event["type"] == "tool.finished" and cancelling and payload.get("status") == "failed":
                pending_stops.add(payload["id"])
            elif event["type"] == "tool.resolved":
                # Preserve the ledger's verified final outcome. Display a deliberate stop
                # separately only after explicit cancellation and trusted, noted verification.
                if (payload.get("id") in stopped_calls and payload.get("status") == "failed"
                        and payload.get("source") in {"user", "verified_tool"}
                        and isinstance(payload.get("note"), str) and payload["note"].strip()
                        and payload.get("result") is None and not payload.get("output_paths")):
                    verified_stops.add(payload["id"])
            elif event["type"] == "task.approval":
                approvals[payload["id"]] = payload
            elif event["type"] == "task.auto_review":
                reviews[payload["reviewId"]] = payload
            elif event["type"] == "task.image_batch":
                batches[payload["id"]] = payload
            elif event["type"] == "task.image_batch_reuse":
                batch_reuses[payload["id"]] = payload["source_id"]
                attempt_image_calls.add(payload["source_id"])
        with self._lock:
            busy = task_id in self._active or task_id in self._maintenance
            run = self._active.get(task_id)
            live_images = set(run.image_calls) if run else set()
            maintenance = self.metadata(task_id).get("maintenance")
            compact_reason = self._compact_reason(task)
        calls = self.ledger.list_tools(task_id)
        for call in calls:
            if call["name"] in {"890_generate_image", "890_generate_images"} and call["status"] in {"running", "unknown"}:
                # Native failure can journal an unknown result while the original
                # image worker still owns the submitted job. This is display only.
                call["status"] = "running" if call["id"] in live_images else "unknown"
            if _empty_file_search(call):
                # This is a display projection, including older history. Preserve the native ledger evidence.
                call["status"] = "completed"
                call["result"] = {**call["result"], "empty_file_search": True}
        for call in calls:
            result = call["result"] if isinstance(call["result"], dict) else {}
            failure = result.get("error") or {}
            if (call["id"] in stopped_calls and call["name"] == "890_browser" and call["status"] == "failed"
                    and call["arguments"].get("action") in {"open", "read", "find", "tabs", "screenshot"}
                    and failure.get("code") in {"browser_connection_lost", "cancelled"}
                    and failure.get("outcome_unknown") is False
                    and not (result.get("browser") or {}).get("outcome_unknown")):
                # A known read-only browser operation interrupted during an explicit stop
                # cannot have an uncertain website write. Preserve all other failures.
                verified_stops.add(call["id"])
        calls_by_id = {call["id"]: call for call in calls}
        image_generation = None
        current_images = [call for call in calls if call["id"] in attempt_image_calls
                          and call["name"] == "890_generate_image"]
        current_batches = [call for call in calls if call["id"] in attempt_image_calls
                           and call["name"] == "890_generate_images"]
        if current_images or current_batches:
            counts = dict.fromkeys(("completed", "running", "failed", "unknown", "cancelled"), 0)
            unstarted = sum(max(0, batches.get(batch["id"], {}).get("total", 0) -
                sum(call["id"].startswith(batch["id"] + ":image:") for call in calls) -
                sum(child_id.startswith(batch["id"] + ":image:") for child_id in batch_reuses))
                for batch in current_batches)
            for call in current_images:
                status, result = call["status"], call["result"]
                if status == "completed" and not (isinstance(result, dict) and result.get("success") is True):
                    status = "unknown"
                elif status == "failed" and image_result_cancelled(result):
                    status = "cancelled"
                counts[status if status in counts else "unknown"] += 1
            can_observe = bool(live_images & attempt_image_calls)
            if can_observe:
                state = "running"
            elif counts["completed"] and counts["completed"] == len(current_images) and not unstarted:
                state = "succeeded"
            elif counts["completed"]:
                state = "partial"
            elif counts["unknown"]:
                state = "unknown"
            elif counts["failed"]:
                state = "failed"
            elif counts["cancelled"] or (not current_images and current_batches and
                    all(image_result_cancelled(call["result"]) for call in current_batches)):
                state = "cancelled"
            else:
                state = "failed" if current_batches and all(call["status"] == "failed" for call in current_batches) else "unknown"
            image_generation = {"scope": "attempt", "attempt_id": native_attempt_id,
                "batch_ids": [call["id"] for call in current_batches],
                "state": state, "total": len(current_images), "not_started": unstarted,
                **counts, "can_observe": can_observe,
                "message": {"running": "图片正在生成，正在等待原任务结果。", "succeeded": "图片已生成并保存。",
                    "partial": "部分图片已生成，请核对其余图片状态。", "failed": "图片生成失败。",
                    "unknown": "图片结果待核实，请查询原任务，勿重复生成。", "cancelled": "图片生成已停止。"}[state]}
        generated_ids = {artifact["id"] for call in calls
                         if call["name"] == "890_generate_image" and call["status"] == "completed"
                         and isinstance(call["result"], dict) and call["result"].get("success") is True
                         for artifact in call["result"].get("artifacts", [])
                         if isinstance(artifact, dict) and isinstance(artifact.get("id"), str) and artifact["id"]}
        registered_ids = {artifact["id"] for call in calls
                          if call["name"] == "890_register_artifact" and call["status"] == "completed"
                          and isinstance(call["result"], dict) and call["result"].get("success") is True
                          for artifact in call["result"].get("artifacts", [])
                          if isinstance(artifact, dict) and isinstance(artifact.get("id"), str) and artifact["id"]}
        # Event order chooses the latest successful generated record for a duplicate path.
        generated_by_path = {artifact["path"]: artifact for artifact in artifact_history
                             if artifact.get("id") in generated_ids and artifact.get("path")}
        sourced_artifacts = []
        for artifact in artifacts.values():
            generated = generated_by_path.get(artifact.get("path"))
            if (artifact.get("id") in registered_ids and generated
                    and artifact_content_key(artifact) is not None
                    and artifact_content_key(artifact) == artifact_content_key(generated)):
                # Keep the proven original identity, rather than labelling the new registration as generated.
                artifact = generated
            # Derive provenance from successful tool records, never paths or tool-supplied labels.
            item = {key: value for key, value in artifact.items() if key != "source_tool"}
            if item.get("id") in generated_ids:
                item["source_tool"] = "890_generate_image"
            sourced_artifacts.append(item)
        generated_artifact_count = sum(item.get("source_tool") == "890_generate_image" for item in sourced_artifacts)
        sourced_artifacts = unique_delivery_artifacts(sourced_artifacts, calls, artifact_history)
        image_batches = []
        for batch_id, batch in batches.items():
            children = [call for call in calls if call["id"].startswith(batch_id + ":image:")]
            children.extend({**calls_by_id[source_id], "id": child_id, "source_id": source_id}
                            for child_id, source_id in batch_reuses.items()
                            if child_id.startswith(batch_id + ":image:") and source_id in calls_by_id)
            parent = next((call for call in calls if call["id"] == batch_id), None)
            counts = {status: sum(call["status"] == status for call in children)
                      for status in ("completed", "failed", "unknown", "running")}
            cancelled = sum(call["status"] == "failed" and image_result_cancelled(call["result"]) for call in children)
            counts["failed"] -= cancelled
            finished = not busy or bool(parent and parent["status"] in {"completed", "failed"} and not counts["running"])
            remaining = max(0, batch["total"] - len(children))
            failures = []
            for call in children:
                if call["status"] not in {"failed", "unknown"} or image_result_cancelled(call["result"]):
                    continue
                result = call["result"] or {}
                detail = "结果待核实，请先核对远端任务。" if call["status"] == "unknown" else "图片处理失败。"
                if call["status"] == "failed" and isinstance(result, dict):
                    detail = " ".join(item.get("text", "") for item in result.get("content", []) if isinstance(item, dict)) or detail
                failures.append({"id": call.get("source_id", call["id"]), "index": int(call["id"].rsplit(":", 1)[-1]),
                    "name": str(call["arguments"].get("output_name") or "图片").replace("\\", "/").rsplit("/", 1)[-1],
                    "status": call["status"], "error": detail[:400], "remote_task_id": call["remote_task_id"]})
            parents = [str(Path(path).parent) for call in children for path in call["output_paths"]]
            image_batches.append({"id": batch_id, "total": batch["total"], **counts, "finished": finished,
                                  "output_directory": os.path.commonpath(parents) if parents else task["workdir"],
                                  "pending": 0 if finished else remaining, "cancelled": cancelled + (remaining if finished else 0),
                                  "failures": failures})
        ordered_calls = sorted(calls, key=lambda call: call_order.get(call["id"], 0))
        failures = [call for call in ordered_calls if call["status"] == "failed" and not image_result_cancelled(call["result"])
                    and call["id"] not in verified_stops
                    and not (call["name"] == "890_generate_images" and call["id"] in batches)]
        recovered = 0
        outcome = task["status"]
        if task["status"] == "completed" and any(call["status"] in {"unknown", "running"} for call in calls):
            outcome = "completed_with_issues"
        if task["status"] == "completed" and failures:
            outcome = "completed_with_issues"
            recovered_browser = set()
            for call in failures:
                result = call["result"] if isinstance(call["result"], dict) else {}
                failure, browser = result.get("error") or {}, result.get("browser") or {}
                if (call["name"] != "890_browser" or failure.get("code") != "browser_snapshot_required"
                        or failure.get("phase") != "before_submit" or failure.get("outcome_unknown") is not False
                        or not browser.get("session_id") or browser.get("outcome_unknown")):
                    continue
                read_again = False
                for following in ordered_calls[ordered_calls.index(call) + 1:]:
                    later = following["result"] if isinstance(following["result"], dict) else {}
                    same_page = (later.get("browser") or {}).get("tabs") == browser.get("tabs")
                    if (following["name"] != "890_browser" or following["status"] != "completed"
                            or later.get("success") is not True or not same_page
                            or (later.get("browser") or {}).get("session_id") != browser["session_id"]
                            or (later.get("browser") or {}).get("outcome_unknown")):
                        continue
                    if following["arguments"].get("action") == "read":
                        read_again = True
                    elif read_again and following["arguments"] == call["arguments"]:
                        recovered_browser.add(call["id"])
                        break
            script_failures = [call for call in failures if call["id"] not in recovered_browser]
            # Only known local scripting failures, followed by a successful command
            # and registered delivery, constitute automatic recovery evidence.
            if (sourced_artifacts and not any(call["status"] in {"unknown", "running"} for call in calls)
                    and all(call["name"] == "commandExecution" and (
                        _command_failure(call["result"])[0] in {"path_encoding", "python_syntax"}
                        or "CannotCreateTypeConstrainedLanguage" in str((call["result"] or {}).get("output", "")))
                            for call in script_failures)):
                last_failure = max((ordered_calls.index(call) for call in script_failures), default=-1)
                following = ordered_calls[last_failure + 1:]
                if (not script_failures or any(call["name"] == "commandExecution" and call["status"] == "completed" for call in following)
                        and any(call["name"] == "890_register_artifact" and call["status"] == "completed"
                                and call["output_paths"] for call in following)):
                    outcome, recovered = "completed_with_recovery", len(failures)
        if context_usage and context_usage.get("compaction", {}).get("status") == "running" and task["status"] in {"completed", "plan_ready", "cancelled", "interrupted", "failed"} and not (maintenance and maintenance.get("status") == "running"):
            context_usage["compaction"] = {**context_usage["compaction"], "status": "unknown" if task["status"] in {"completed", "plan_ready"} else "interrupted"}
        from .last_turn_diff import turns_from_events, select_last_turn
        last_turn_diff = select_last_turn(turns_from_events(task_id, events))
        return {"task": task, "text": "\n\n".join(text for key, text in texts.items() if phases.get(key) != "commentary" and key not in question_items), "plan": "\n\n".join(plans.values()),
                "items": [{**item, "thread_id": item.get("thread_id") or task["thread_id"]} for item in _timeline(events, calls)],
                "timing": _timing(events, observed_until=events[-1]["created_at"] if events and task.get("execution_scope") == "other_device" else None),
                "plan_steps": plan_steps, "turn_diff": turn_diff, "context_usage": context_usage,
                **({"plan_explanation": plan_explanation} if plan_explanation else {}),
                "last_turn_diff": last_turn_diff,
                "projection_pending": bool(self.ledger.pending_projections(task_id)),
                "reply_phase": "plan" if task["mode"] == "plan" else "execute",
                "reply_id": ("local-" + task_id + "-" + native_attempt_id if native_attempt_id else "local-agent-" + task_id)
                    + ("-plan" if task["mode"] == "plan" else ""),
                "questions": questions, "artifacts": sourced_artifacts,
                "generated_artifact_count": generated_artifact_count,
                "approvals": list(approvals.values()), "auto_reviews": list(reviews.values()),
                "last_error": error, "last_sequence": sequence, "busy": busy,
                "maintenance": maintenance, "can_compact": compact_reason is None,
                "compact_unavailable_reason": compact_reason,
                "error_category": error_category, "error_diagnostic": error_diagnostic,
                "activity": _activity(ordered_calls, batches, verified_stops, question_meta.get("host_mcp_displays")),
                "image_batches": image_batches,
                "image_generation": image_generation,
                "outcome": outcome, "recovered_tool_count": recovered,
                "failed_tool_count": len(failures), "cancelled_tool_count": len(verified_stops),
                "uncertain_tools": [call for call in calls if call["status"] == "unknown" and
                    not (call["name"] == "890_generate_images" and call["id"] in batches)]}

    def diagnostic(self, task_id, call_id, secrets=(), *, activity_status=None):
        self._task(task_id)
        call = self.ledger.get_tool(task_id, call_id)
        if call is None:
            raise KeyError(call_id)
        result = call.get("result") or {}
        category, summary = _command_failure(result) if call["status"] == "failed" else ("completed", "操作已完成。")
        if _empty_file_search(call):
            call["status"] = "completed"
            category, summary = "no_matches", "未找到文件；枚举命令已正常结束。"
        if call["status"] == "running":
            category, summary = "running", "操作正在执行。"
        unknown = call["status"] == "unknown"
        if unknown:
            category, summary = "outcome_unknown", "操作是否完成尚未核实，请先检查原任务，不要重复提交。"
        if activity_status is None:
            activity_status = next((item["status"] for item in self.snapshot(task_id)["activity"] if item["id"] == call_id), None)
        stopped = activity_status == "cancelled"
        if stopped:
            category, summary = "cancelled", "操作已主动停止，并已核实未完成；不计入执行报错。"
        native = call["name"] == "commandExecution"
        output = result.get("output", "") if native else "\n".join(
            item.get("text", "") for item in result.get("content", []) if isinstance(item, dict))
        if native and call["status"] in {"running", "unknown"}:
            for event in self._all_events(task_id):
                payload = event["payload"]
                if event["type"] == "task.tool" and payload.get("id") == call_id and "output" in payload:
                    output = (output + payload["output"])[-32000:] if payload.get("delta") else payload["output"][-32000:]
        with self._lock:
            active = self._active.get(task_id)
            secrets = (*secrets, active.provider.get("api_key", "") if active else "")
        host_display = self.metadata(task_id).get("host_mcp_displays", {}).get(call_id) if call["name"].startswith("890_mcp_") else None
        detail = _tool_detail(call, host_display)
        if detail.get("type") == "mcpToolCall" and call["status"] == "failed" and not stopped:
            category, summary = "mcp_error", "外部工具报告失败，请查看返回的错误。"
        sources = detail.pop("sources", None) if call["name"] == "webSearch" else None
        diagnostic = redact_diagnostic({"task_id": task_id, "call_id": call_id, "status": "cancelled" if stopped else call["status"],
            "category": category, "summary": summary, "command": str(call["arguments"].get("command") or "")[:16000] if native else "",
            "output": str(output)[-32000:], "exit_code": result.get("exit_code"), "outcome_unknown": unknown,
            **({"detail": detail} if detail or call["id"].startswith("native:") else {})}, secrets)
        if native and isinstance(output, str) and len(output) > 32000:
            diagnostic["output_truncated"] = True
        if isinstance(sources, list):
            diagnostic["sources"] = _web_sources(sources, secrets)
        if host_display and call['status'] == 'completed':
            blocks = self.ledger.mcp_result_display(task_id, call_id)
            if blocks:
                diagnostic['mcp_content'] = [block if block['type'] == 'image' else redact_diagnostic(block, secrets) for block in blocks]
        return diagnostic

    def _guard_conversation_delete(self, conversation_id, *, member=None):
        from .conversation_delete_journal import check_disk
        try:
            check_disk(self.state_dir,conversation_id,member=member)
        except LedgerConflictError as error:
            raise ManagerBusyError(str(error)) from error

    def _guard(self, conversation_id, except_task=None, *, allow_followups=False, queue_recovery=False, wsl_queue=False,
               history_operation_id=None, include_transfers=True):
        self._guard_conversation_delete(conversation_id)
        if conversation_id in self._session_imports:
            raise ManagerBusyError('正在导入此聊天历史，完成清理前不能派发或恢复任务。')
        if conversation_id in self._history_operations:
            raise ManagerBusyError('正在创建此聊天的分支，请等待完成。')
        if not self._history_handoff(conversation_id, history_operation_id) and self.ledger.get_history_operation(conversation_id):
            raise ManagerBusyError('正在编辑或核对聊天历史，完成前不能派发或恢复任务。')
        if not queue_recovery:
            self._guard_queue_action(conversation_id, history_operation_id=history_operation_id,
                                     include_transfers=include_transfers and not allow_followups)
        if self._closed:
            raise RuntimeError("Local agent manager is closed")
        if any(self._task(task_id)["conversation_id"] == conversation_id for task_id in self._maintenance):
            raise ManagerBusyError("正在整理此会话的上下文，请等待完成。")
        if any(self._task(task_id)["conversation_id"] == conversation_id for task_id in self._active if task_id != except_task):
            raise ManagerBusyError("当前会话仍有任务在运行，请先停止或等待完成。")
        for task in self.ledger.list_tasks(conversation_id):
            meta = self.metadata(task['id'])
            if (task['id'] != except_task and (meta.get('tools_resume', {}).get('state') == 'pending'
                    or meta.get('tools_base_configuration') and meta.get('turn_submission', {}).get('state') == 'pending')):
                raise ManagerBusyError('原线程的工具清单或回合受理结果尚未核实，请先核对原任务。')
            if task["id"] != except_task and task["status"] in {"queued", "running", "waiting_input", "cancelling"}:
                self._require_local_runtime(task["id"], allow_wsl=wsl_queue and allow_followups and meta.get("queue_state") == "waiting")
        if any(task["id"] != except_task and task["status"] in {"queued", "running", "waiting_input", "cancelling"}
               and not (allow_followups and self.metadata(task["id"]).get("queue_state") == "waiting")
               for task in self.ledger.list_tasks(conversation_id)):
            raise ManagerBusyError("当前会话有待处理任务，请先回答、恢复或停止该任务。")

    def _compact_reason(self, task):
        """Conservative capability: only the latest idle, owned, persisted thread."""
        meta = self.metadata(task["id"])
        if self._foreign_runtime(task["id"]):
            return "此线程属于另一台电脑。"
        if task["status"] not in {"completed", "plan_ready"} or not task.get("thread_id"):
            return "完成当前任务后才能整理上下文。"
        tasks = self.ledger.list_tasks(task["conversation_id"])
        if not tasks or tasks[-1]["id"] != task["id"]:
            return "只能整理当前会话最新任务的上下文。"
        try:
            self._history_checkpoint(task, meta)
            self._guard(task["conversation_id"])
        except (ManagerBusyError, RuntimeError) as error:
            return str(error)
        home = meta.get("runtime_home")
        home_identity = ('captured:' + meta['captured_configuration']['reference']['fingerprint']
                         if meta.get('captured_configuration') else meta.get('configuration'))
        if (meta.get("runtime_version") != RUNTIME_VERSION or not home or not meta.get("configuration")
                or Path(home) != self._runtime_home(task["conversation_id"], home_identity, meta.get("legacy_chat_owner"))
                or not Path(home).is_dir() or not Path(task["workdir"]).is_dir()):
            return "本机没有可继续整理的原生线程。"
        if (meta.get("maintenance") or {}).get("error_code") == "unsupported":
            return "当前执行组件不支持手动整理上下文。"
        if self.ledger.list_questions(task["id"], pending_only=True) or self.ledger.pending_projections(task["id"]):
            return "请先处理待回答问题或等待任务结果保存。"
        if any(call["status"] in {"running", "unknown"} for call in self.ledger.list_tools(task["id"])):
            return "请先确认仍未完成的工具操作。"
        return None

    def _maintenance_state(self, task_id, value):
        meta = self.metadata(task_id)
        meta["maintenance"] = value
        self.ledger.set_metadata(task_id, meta)
        self.ledger.append_event(task_id, "task.maintenance", value)

    def compact(self, task_id, idempotency_key):
        if not isinstance(idempotency_key, str) or not re.fullmatch(r"[A-Za-z0-9._:-]{1,160}", idempotency_key):
            raise ValueError("缺少有效的整理请求标识")
        with self._lock:
            task = self._task(task_id)
            self._require_local_runtime(task_id)
            if any(event["type"] == "task.maintenance" and event["payload"].get("id") == idempotency_key
                   for event in self._all_events(task_id)):
                return
            reason = self._compact_reason(task)
            if reason:
                raise ManagerBusyError(reason)
            meta = self.metadata(task_id)
            resolved = self.provider_resolver(task["provider"], task["model"])
            if resolved.get("model") != meta.get("resolved_model") or resolved.get("base_url") != meta.get("base_url"):
                raise ManagerBusyError("模型配置已变化，请先发送新任务再整理上下文。")
            run = _Run(task_id, resolved)
            self._maintenance[task_id] = run
            self._maintenance_state(task_id, {"id": idempotency_key, "kind": "context_compaction",
                "status": "running", "phase": "starting", "message": "正在连接已有线程。",
                "started_at": datetime.now(timezone.utc).isoformat()})
            run.worker = threading.Thread(target=self._compact_worker, args=(run,), name="890-context-" + task_id[:8], daemon=True)
            run.worker.start()

    def _compact_worker(self, run):
        task_id, completed, error_code, message = run.task_id, False, "failed", "上下文整理未完成。"
        deadline = time.monotonic() + COMPACTION_TIMEOUT
        try:
            task, meta = self._task(task_id), self.metadata(task_id)
            captured = self._captured_context(run, task, meta)
            policy = self.requirements_validator(task) if self.requirements_validator else None
            settings = self._runtime_settings(run, task, meta, captured)
            runtime = LocalAgentRuntime(settings, **({'cancel_event': run.cancel_event} if captured is not None else {}))
            with self._lock:
                run.runtime = runtime
            if run.cancel_event.is_set():
                return
            if self.requirements_validator:
                self.requirements_validator(task, None, policy)
            runtime.start()
            if self.requirements_validator:
                self.requirements_validator(task, runtime, policy)
            if captured is not None and captured.dynamic_tools_resume:
                with self._lock:
                    latest = self._latest_tools_state(task, self.metadata(task_id))
                expected = self._prepare_tools_resume(run, task, latest['tools'])
                response = runtime.resume_thread(task['thread_id'], dynamic_tools=latest['tools'], expected_tools_state=expected)
                self._confirm_tools_resume(task_id, response)
            else:
                response = runtime.resume_thread(task['thread_id'])
            resumed = response['thread']
            if resumed.get("id") != task["thread_id"] or any(turn.get("status") == "inProgress" for turn in resumed.get("turns", [])) or (resumed.get("status") or {}).get("type") == "active":
                raise ManagerBusyError("原生线程仍有运行中的回合，暂不能整理。")
            if run.cancel_event.is_set():
                return
            if self.requirements_validator:
                self.requirements_validator(task, runtime, policy)
            runtime.compact_thread(task["thread_id"])
            with self._lock:
                self._maintenance_state(task_id, {**self.metadata(task_id)["maintenance"],
                    "phase": "compacting", "message": "正在整理上下文。"})
                self.ledger.append_event(task_id, "task.context", {"compaction": {"status": "running"}})
            compacted, turn_id = False, None
            while not run.cancel_event.is_set():
                if time.monotonic() >= deadline:
                    error_code, message = "timeout", "整理等待超时，结果未确认；没有自动重试。"
                    break
                try:
                    event = runtime.next_event(timeout=.2)
                except TransportTimeoutError:
                    continue
                params, method = event.get("params") or {}, event.get("method")
                if event.get("id") is not None:
                    runtime.reject_request(event["id"])
                    raise RuntimeError("上下文整理请求了额外操作，已拒绝。")
                if params.get("threadId") != task["thread_id"]:
                    continue
                candidate = params.get("turnId") or (params.get("turn") or {}).get("id")
                if candidate and turn_id and candidate != turn_id:
                    continue
                if method == "turn/started" or (method in {"item/started", "item/completed"} and (params.get("item") or {}).get("type") == "contextCompaction"):
                    turn_id = candidate or turn_id
                    run.maintenance_turn_id = turn_id
                if method == "thread/tokenUsage/updated":
                    self.ledger.append_event(task_id, "task.context", {"token_usage": _copy(params.get("tokenUsage") or {})})
                elif method == "item/completed" and (params.get("item") or {}).get("type") == "contextCompaction":
                    compacted = True
                elif method == "thread/compacted":
                    compacted = True
                elif method == "error" and params.get("willRetry") is not True:
                    raise RuntimeError(str((params.get("error") or {}).get("message") or "上下文整理失败。"))
                elif method == "turn/completed":
                    completed = compacted and (params.get("turn") or {}).get("status") == "completed"
                    if not completed:
                        message = "未收到完整的整理完成确认，原任务结果已保留。"
                    break
        except Exception as error:
            error_code = "unsupported" if isinstance(error, (AttributeError, RpcError)) and (isinstance(error, AttributeError) or error.code == -32601) else "failed"
            message = "当前执行组件不支持手动整理上下文。" if error_code == "unsupported" else self._safe_error(run, error)
        finally:
            if run.captured:
                if not self._close_captured_runtime(run):
                    completed, error_code, message = False, 'cleanup_failed', '整理连接尚未关闭，请再次停止以重试清理。'
            elif run.runtime is not None:
                try:
                    run.runtime.close()
                except Exception:
                    completed, error_code, message = False, "cleanup_failed", "整理连接未能正常关闭，结果未确认。"
            with self._lock:
                if run.cancel_event.is_set():
                    completed, error_code, message = False, "interrupted", "整理已停止，结果未确认；原任务结果已保留。"
                self.ledger.append_event(task_id, "task.context", {"compaction": {"status": "completed" if completed else "interrupted" if error_code == "interrupted" else "failed"}})
                self._maintenance_state(task_id, {**self.metadata(task_id)["maintenance"],
                    "status": "completed" if completed else "failed", "phase": "finished",
                    "message": "上下文整理已完成。" if completed else message,
                    **({} if completed else {"error_code": error_code}), "finished_at": datetime.now(timezone.utc).isoformat()})
                run.finished = True
                if not run.captured or run.runtime_cleanup == 'closed':
                    self._maintenance.pop(task_id, None)
                run.stopped.set()
                if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
                    self._close_ledger()

    def start(self, conversation_id, input, workdir, provider, model, mode="execute",
              idempotency_key="", instructions="", input_items=None, access_mode="workspace_write", reasoning_effort=None,
              queue_if_busy=False, local_thread_store_compression=False, queue_edit=None, steer_input_items=None, resolved_configuration=None,
              summary_refresh=None, execution_context=None, workspace_tracking=False, captured_configuration=None,
              history_operation_id=None, confirm_canvas_generation=False):
        if history_operation_id is not None and (not isinstance(history_operation_id, str) or not history_operation_id
                or not isinstance(idempotency_key, str) or not idempotency_key or queue_if_busy or queue_edit is not None):
            raise ValueError('历史编辑接力必须使用固定提交标识直接发送。')
        if type(queue_if_busy) is not bool:
            raise ValueError("queue_if_busy must be a boolean")
        if type(confirm_canvas_generation) is not bool:
            raise ValueError("画布生成确认选项无效")
        if type(local_thread_store_compression) is not bool:
            raise ValueError("local_thread_store_compression must be a boolean")
        if queue_edit is not None and (not isinstance(queue_edit, dict) or set(queue_edit) != {"task_id", "edit_id"}
                or any(not isinstance(value, str) or not value for value in queue_edit.values())):
            raise ValueError("无效的排队编辑记录")
        if mode not in {"execute", "plan"}:
            raise ValueError("mode must be execute or plan")
        if not isinstance(access_mode, str) or access_mode not in {"workspace_write", "request_approval", "auto_review", "full_access"}:
            raise ValueError("access_mode must be workspace_write, request_approval, auto_review or full_access")
        resolved_configuration = validate_snapshot(resolved_configuration)
        if captured_configuration is not None:
            captured_configuration = configuration_execution.validate_record(captured_configuration)
            projection = captured_configuration['resolved_configuration']
            if resolved_configuration is not None and resolved_configuration != projection:
                raise ValueError('完整配置的宿主权限投影不匹配。')
            resolved_configuration = projection
        if summary_refresh is not None and (resolved_configuration is None or not isinstance(summary_refresh, dict)
                or set(summary_refresh) != {'version', 'project_id', 'workdir', 'identity'} or summary_refresh['version'] != 1
                or summary_refresh['workdir'] != str(Path(workdir).resolve())):
            raise ValueError('摘要配置来源无效。')
        directory = Path(workdir).resolve()
        if not directory.is_dir():
            raise ValueError("工作目录不存在")
        items = _copy(input_items) if input_items is not None else [{"type": "text", "text": input}]
        signature = _digest([input, items, str(directory), provider, model, mode, instructions, access_mode]
                            + ([reasoning_effort] if reasoning_effort is not None else [])
                            + ([{"local_thread_store_compression": True}] if local_thread_store_compression else [])
                            + ([{"queue_edit": queue_edit}] if queue_edit else [])
                            + ([{"confirm_canvas_generation": True}] if confirm_canvas_generation else [])
                            + ([resolved_configuration] if resolved_configuration is not None else [])
                            + ([summary_refresh] if summary_refresh is not None else [])
                            + ([captured_configuration] if captured_configuration is not None else []))
        with self._lock:
            previous = self._ordered_tasks(conversation_id)
            if idempotency_key:
                for task in previous:
                    meta = self.metadata(task["id"])
                    if meta.get("idempotency_key") == idempotency_key:
                        if history_operation_id is not None and meta.get('history_operation_id') != history_operation_id:
                            raise LedgerConflictError('此消息提交标识不属于当前历史编辑。')
                        legacy = (not local_thread_store_compression and reasoning_effort is None and access_mode == "workspace_write" and "access_mode" not in meta
                                  and meta.get("input_signature") == _digest([input, items, str(directory), provider, model, mode, instructions]))
                        if meta.get("input_signature") != signature and not legacy:
                            raise LedgerConflictError("同一提交标识不能用于不同内容")
                        return self._task(task["id"])
            self._guard_queue_action(conversation_id, history_operation_id=history_operation_id, include_transfers=False)
            queued_after = None
            if queue_if_busy and not self._closed:
                pending = [task for task in previous if task["id"] in self._active or
                           task["status"] in {"queued", "running", "waiting_input", "cancelling"}]
                if pending:
                    for task in pending:
                        self._require_local_runtime(task["id"])
                    queued_after = pending[-1]
                    if (any(task["status"] == "cancelling" for task in pending) or
                            any(self._active[task["id"]].cancel_event.is_set() for task in pending if task["id"] in self._active)):
                        raise ManagerBusyError("当前任务正在停止，请等待停止后再发送。")
                    if Path(queued_after["workdir"]).resolve() != directory and not (workspace_tracking and self.workspace_resolver):
                        raise LedgerConflictError("排队消息必须使用当前任务的项目目录")
                    queued_meta = self.metadata(queued_after['id'])
                    queued_capture = queued_meta.get('captured_configuration')
                    compatible = (queued_capture['reference'] == captured_configuration['reference']
                                  and queued_capture['execution_policy'] == captured_configuration['execution_policy']
                                  if queued_capture is not None and captured_configuration is not None else
                                  queued_capture is None and captured_configuration is None
                                  and queued_meta.get('resolved_configuration') == resolved_configuration)
                    if self._task(queued_after['id'])['access_mode'] != access_mode or not compatible:
                        raise LedgerConflictError("排队期间不能切换访问权限")
            if queued_after is None:
                self._guard(conversation_id, history_operation_id=history_operation_id, include_transfers=False)
            replacement = None
            if queue_edit:
                old_task, old_meta = self._require_queue_edit(conversation_id, **queue_edit)
                replacement = self._queue_insertion(conversation_id, old_meta["queue_edit"])
            resolved = dict(self.provider_resolver(provider, model))
            task_id = uuid4().hex
            legacy_owner = self.metadata(previous[-1]["id"]).get("legacy_chat_owner") if previous else None
            # Tool discovery may contact MCP servers. It belongs to the cancellable
            # worker, not this HTTP-facing start call or the manager's state lock.
            home = self._runtime_home(conversation_id, 'captured:' + captured_configuration['reference']['fingerprint']
                                      if captured_configuration is not None else task_id, legacy_owner)
            checkpoint = self.ledger.get_history_checkpoint(conversation_id)
            metadata = {"input": input, "input_items": items, "instructions": instructions,
                        "idempotency_key": idempotency_key, "input_signature": signature, "configuration": "",
                        "runtime_home": str(home), "resolved_model": resolved["model"], "base_url": resolved["base_url"],
                        "definitions": [], "operation_keys": {}, "turn_input": items, "access_mode": access_mode,
                        "local_thread_store_compression": local_thread_store_compression,
                        "history_epoch": checkpoint['epoch'] if checkpoint else 0}
            if history_operation_id is not None:
                metadata['history_operation_id'] = history_operation_id
            if confirm_canvas_generation:
                metadata['confirm_canvas_generation'] = True
            if resolved_configuration is not None:
                metadata["resolved_configuration"] = _copy(resolved_configuration)
            if summary_refresh is not None:
                metadata['summary_refresh'] = _copy(summary_refresh)
            if reasoning_effort is not None:
                metadata["reasoning_effort"] = reasoning_effort
            if steer_input_items is not None:
                metadata["steer_input_items"] = _copy(steer_input_items)
            if legacy_owner:
                metadata["legacy_chat_owner"] = legacy_owner
            if captured_configuration is not None:
                metadata['captured_configuration'] = captured_configuration
            self._validate_runtime({'conversation_id': conversation_id, 'workdir': str(directory), 'access_mode': access_mode},
                                   metadata, resolved)
            if queued_after:
                metadata.update(queued_after_id=queued_after["id"], queue_state="waiting")
            queue_change, queue_status, launch_replacement = None, "queued", False
            if replacement:
                queue_change, queue_status, launch_replacement = self._replace_queue_entry(
                    task_id, metadata, old_task, old_meta, replacement)
            self.ledger.create_task(conversation_id, model=model, provider=provider, mode="plan" if mode == "plan" else "default",
                                    workdir=str(directory), task_id=task_id, metadata=metadata,
                                    queue_change=queue_change, queue_status=queue_status,
                                    execution_context=execution_context, history_operation_id=history_operation_id)
            if replacement and launch_replacement:
                self._launch(task_id, resolved)
            elif queued_after or replacement:
                self.ledger.append_event(task_id, "task.queue", {"state": metadata["queue_state"], "after_task_id": metadata["queued_after_id"]})
            else:
                self._launch(task_id, resolved)
            return self._task(task_id)

    def _replace_queue_entry(self, task_id, metadata, old_task, old_meta, position):
        queue, predecessor, following, state, first_idle = position
        launch = first_idle and (not queue["task_ids"] or state == "waiting")
        if launch:
            state = "waiting"
        metadata.update(queued_after_id=predecessor, queue_state=state)
        expected = self._queue_expected(queue["task_ids"] + [old_task["id"]])
        old_meta["queue_edit"] = {**old_meta["queue_edit"], "state": "consumed", "replacement_id": task_id,
                                  "replacement_idempotency_key": metadata["idempotency_key"]}
        old_meta["queue_state"] = "consumed"
        changes = {old_task["id"]: old_meta}
        if following:
            changes[following] = {**expected[following][1], "queued_after_id": task_id}
        return (expected, changes, "task.queue.replaced", {old_task["id"]: "cancelled"}), (
            "queued" if state == "waiting" else "interrupted"), launch

    def _launch(self, task_id, resolved):
        self._require_local_runtime(task_id)
        meta = self.metadata(task_id)
        self._history_checkpoint(self._task(task_id), meta)
        if self.ledger.get_history_operation(self._task(task_id)['conversation_id']):
            raise ManagerBusyError('正在编辑或核对聊天历史，完成前不能派发任务。')
        if meta.pop("queue_launch_failed", None):
            self.ledger.set_metadata(task_id, meta)
        if meta.get("queue_state") in {"waiting", "paused"}:
            previous = self.snapshot(meta["queued_after_id"])
            context = {"status": previous["task"]["status"], "reply": previous["text"], "plan": previous["plan"],
                       "artifacts": previous["artifacts"],
                       "unconfirmed_operations": [{"id": call["id"], "remote_task_id": call["remote_task_id"]}
                                                  for call in previous["uncertain_tools"]]}
            meta["turn_input"] = [{"type": "text", "text": "上一条任务的最新结果（仅作上下文，不要重复执行）：\n" +
                                  history_json(context)}] + _copy(meta["input_items"])
            meta["queue_state"] = "dispatched"
            meta["queue_initial_turn"] = True
            self.ledger.set_metadata(task_id, meta)
            self.ledger.append_event(task_id, "task.queue", {"state": "dispatched"})
        run = _Run(task_id, resolved)
        self._active[task_id] = run
        task = self._task(task_id)
        self.ledger.append_event(task_id, "task.attempt", {"id": run.attempt_id, "mode": task["mode"], "access_mode": task["access_mode"]})
        run.worker = threading.Thread(target=self._worker, args=(run,), name="890-agent-" + task_id[:8], daemon=True)
        run.worker.start()

    def _status(self, task_id, status, **changes):
        self.ledger.update_task(task_id, status=status, **changes)
        self.ledger.append_event(task_id, "task.status", {"status": status})

    def _safe_error(self, run, error):
        return self._error_fields(run, error)["message"]

    def _error_fields(self, run, error):
        text = str(error) or type(error).__name__
        secret = run.provider.get("api_key")
        info = upstream_error_info(error)
        if secret:
            info = {key: value.replace(secret, "[已脱敏]") for key, value in info.items()}
        if info["category"] == "unknown" and not re.search(r"[\u4e00-\u9fff]", text):
            info["message"] = "本地助手执行失败，暂未识别到具体原因。可复制诊断信息排查。"
        return {"message": info["message"], "error_category": info["category"], "error_diagnostic": info["diagnostic"]}

    def _summary_history(self, task, meta):
        found = []
        checkpoint = self._history_checkpoint(task, meta)
        for previous in self.ledger.list_tasks(task['conversation_id']):
            value = self.metadata(previous['id'])
            accepted = value.get('accepted_summary')
            if (accepted and accepted['thread_id'] == task['thread_id']
                    and value.get('runtime_home') == meta['runtime_home']
                    and (value.get('history_epoch', 0) == meta.get('history_epoch', 0)
                         or checkpoint and accepted['turn_id'] in checkpoint['retained_turn_ids'])):
                found.append(accepted)
        return max(found, key=lambda value: value['sequence']) if found else None

    @staticmethod
    def _accept_summary(meta, thread_id, turn_id, sequence):
        submission = meta.get('turn_submission', {})
        if ('effective_summary' in submission and
                (meta.get('accepted_summary') or {}).get('turn_id') != turn_id):
            meta['accepted_summary'] = {'thread_id': thread_id, 'turn_id': turn_id,
                'value': submission['effective_summary'], 'sequence': submission.get('summary_sequence', sequence)}

    @staticmethod
    def _accept_chat_settings(meta):
        submission = meta.get('turn_submission', {})
        settings, sequence = submission.get('configuration_settings'), submission.get('configuration_sequence')
        if settings is None:
            return
        from .configuration_admission import accepted_settings
        accepted = accepted_settings(settings, configuration_revision=settings['configuration_revision'],
            bundle_fingerprint=settings['bundle_fingerprint'], profile=settings['profile'], accepted_order=sequence)
        if sequence > (meta.get('chat_settings') or {}).get('accepted_order', 0):
            meta['chat_settings'] = accepted

    def _worker(self, run):
        run.collaboration_dispatch = True
        task_id = run.task_id
        try:
            with self._lock:
                task, meta = self._task(task_id), self.metadata(task_id)
            seed = self._seed_configuration(task, meta)
            imported = seed is not None and 'source_key' in seed
            subject = '导入聊天' if imported else '聊天分支'
            if self.workspace_resolver and not meta.get('workspace_decision') and not meta.get('turn_submission'):
                decision = self.workspace_resolver(task, meta)
                if decision is not None:
                    with self._lock:
                        self.ledger.bind_workspace_dispatch(task_id, meta, decision)
                        task, meta = self._task(task_id), self.metadata(task_id)
            workspace = meta.get('workspace_decision')
            if workspace and self.workspace_validator:
                self.workspace_validator(task, workspace)
            captured = self._captured_context(run, task, meta)
            tools_resume = captured is not None and captured.dynamic_tools_resume
            if seed and not tools_resume:
                raise LedgerConflictError(f'{subject}需要原生工具清单恢复能力，未创建空白线程。')
            if tools_resume and (meta.get('tools_resume', {}).get('state') in {'pending', 'superseded', 'conflict'}
                    or meta.get('turn_submission', {}).get('state') == 'pending'):
                raise LedgerConflictError('原线程的工具清单或回合受理结果尚未核实，未重新发现或提交任务。')
            if run.cancel_event.is_set():
                return
            # Discovery may launch MCP processes. Establish installation policy
            # before constructing the broker, without holding the manager lock.
            policy_task = {**task, 'resolved_configuration': meta.get('resolved_configuration')}
            policy = self.requirements_validator(policy_task) if self.requirements_validator else None
            runtime = None
            if captured is not None and captured.verify_history_policy is not None:
                settings = self._runtime_settings(run, task, meta, captured)
                runtime = LocalAgentRuntime(settings, cancel_event=run.cancel_event)
                with self._lock:
                    run.runtime = runtime
                    if run.cancel_event.is_set():
                        return
                if self.requirements_validator:
                    self.requirements_validator(policy_task, None, policy)
                runtime.start()  # Includes the native permission probe, before any broker discovery.
            with self._lock:
                if run.cancel_event.is_set():
                    return
                if self.requirements_validator:
                    self.requirements_validator(policy_task, None, policy)
                run.broker = self.tool_factory(task) if self.tool_factory else None
            definitions = _definitions(run.broker, {"task": task, "mode": task["mode"], "cancel_event": run.cancel_event,
                                       "interactive_mcp": task["mode"] == "execute",
                                       "request_approval": lambda kind, payload: self._host_approval(run, kind, payload)})
            if run.cancel_event.is_set():
                return
            runtime_cwd = (meta['captured_configuration']['runtime_base'] if captured is not None else
                           workspace['runtime_base'] if workspace else task['workdir'])
            configuration = _digest([RUNTIME_VERSION, task["provider"], run.provider["base_url"]]
                                   + ([] if captured is not None else [run.provider['model']])
                                   + [runtime_cwd, meta["instructions"], definitions, task["access_mode"]]
                                   + ([{'captured': captured.reference.fingerprint}] if captured is not None else
                                      [meta["resolved_configuration"]["fingerprint"]] if meta.get("resolved_configuration") else [])
                                   + ([{"local_thread_store_compression": True}] if meta.get("local_thread_store_compression", False) else []))
            tools_base = (_digest([RUNTIME_VERSION, task['provider'], run.provider['base_url'], runtime_cwd,
                meta['instructions'], task['access_mode'], meta.get('local_thread_store_compression', False),
                {key: value for key, value in meta['captured_configuration'].items() if key != 'selection'}])
                if tools_resume else None)
            if tools_resume:
                dynamic_tool_state.normalize_tools(definitions)
            with self._lock:
                # Broker discovery ran outside the lock; keep any queue action
                # receipt committed while discovery was in progress.
                meta = self.metadata(task_id)
                home = self._runtime_home(task["conversation_id"], 'captured:' + captured.reference.fingerprint
                                          if captured is not None else configuration, meta.get("legacy_chat_owner"))
                checkpoint = self._history_checkpoint(task, meta)
                if checkpoint and (not tools_resume or str(home) != checkpoint['runtime_home']):
                    raise LedgerConflictError('编辑后的历史需要原完整配置与工具恢复能力。')
                if (configuration != meta["configuration"] or Path(meta["runtime_home"]) != home
                        or tools_resume and meta.get('tools_base_configuration') != tools_base):
                    thread_id, old_turn = None, None
                    if checkpoint:
                        bases = {self.metadata(old['id']).get('tools_base_configuration')
                                 for old in self.ledger.list_tasks(task['conversation_id'])
                                 if old['id'] != task_id and old['thread_id'] == checkpoint['thread_id']
                                 and self.metadata(old['id']).get('runtime_home') == str(home)} - {None}
                        if bases and tools_base not in bases:
                            raise LedgerConflictError('编辑后的执行配置已变化，未创建空白线程。')
                        thread_id = checkpoint['thread_id']
                        old_turn = meta.get('interrupted_turn_id')
                    elif (tools_resume and task['thread_id'] and meta.get('tools_base_configuration') == tools_base
                            and Path(meta['runtime_home']) == home):
                        thread_id = task['thread_id']
                        old_turn = meta.get('interrupted_turn_id')
                    elif not meta["configuration"]:
                        for old in reversed(self.ledger.list_tasks(task["conversation_id"])):
                            old_meta = self.metadata(old['id'])
                            if seed and old['id'] != task_id and old['thread_id'] and (
                                    old['thread_id'] != seed['thread_id']
                                    or old_meta.get('tools_base_configuration') != tools_base
                                    or old_meta.get('runtime_home') != str(home)):
                                raise LedgerConflictError(f'{subject}执行身份已变化，暂不支持切换，未创建空白线程。')
                            if (old["id"] != task_id and old["thread_id"]
                                    and (old_meta.get('tools_base_configuration') == tools_base if tools_resume
                                         else old_meta.get('configuration') == configuration)
                                    and old_meta.get("runtime_home") == str(home)):
                                thread_id = old["thread_id"]
                                old_turn = old_meta.get("interrupted_turn_id")
                                break
                    if seed and thread_id not in (None, seed['thread_id']):
                        raise LedgerConflictError(f'{subject}的原生线程身份不匹配。')
                    if seed and task['thread_id'] and thread_id is None:
                        raise LedgerConflictError(f'{subject}执行配置已变化，暂不支持切换，未创建空白线程。')
                    if thread_id != task['thread_id']:
                        meta.pop('dynamic_tools_state', None)
                        meta.pop('tools_resume', None)
                    meta.update(configuration=configuration, definitions=definitions,
                                runtime_home=str(home),
                                resolved_model=run.provider["model"], base_url=run.provider["base_url"], runtime_version=RUNTIME_VERSION)
                    if tools_resume:
                        meta['tools_base_configuration'] = tools_base
                    meta.pop("interrupted_turn_id", None)
                    if old_turn:
                        meta["interrupted_turn_id"] = old_turn
                    self.ledger.set_metadata(task_id, meta)
                    self.ledger.update_task(task_id, thread_id=thread_id)
                    task["thread_id"] = thread_id
                if seed and not checkpoint:
                    if task['thread_id'] is None:
                        self.ledger.bind_thread_tools(task_id, seed['thread_id'], seed['dynamic_tools_state'])
                        task['thread_id'] = seed['thread_id']
                        meta = self.metadata(task_id)
                    elif task['thread_id'] != seed['thread_id']:
                        raise LedgerConflictError(f'{subject}的原生线程身份不匹配。')
            already_started = runtime is not None
            if not already_started:
                settings = self._runtime_settings(run, task, meta, captured)
                runtime = (self.collaboration.attach_run(run, settings, task, meta, definitions) if run.collaboration else
                           LocalAgentRuntime(settings, **({'cancel_event': run.cancel_event} if captured is not None else {})))
            with self._lock:
                run.runtime = runtime
                if run.cancel_event.is_set():
                    return
                self._status(task_id, "running")
            if self.requirements_validator:
                self.requirements_validator(policy_task, None, policy)
            if not already_started:
                runtime.start()
            if run.cancel_event.is_set():
                return
            if self.requirements_validator:
                self.requirements_validator(policy_task, runtime, policy)
            new_thread = not task["thread_id"]
            known_turn_ids = [] if new_thread else None
            summary_history = self._summary_history(task, meta) if meta.get('resolved_configuration') else None
            inherited_summary = (summary_history['value'] if summary_history else
                meta['resolved_configuration']['values']['model_reasoning_summary'] if meta.get('resolved_configuration') else None)
            if task["thread_id"]:
                tools_args = {}
                if tools_resume:
                    expected = self._prepare_tools_resume(run, task, definitions)
                    tools_args = {'dynamic_tools': definitions, 'expected_tools_state': expected}
                resumed = runtime.resume_thread(task["thread_id"], **tools_args,
                    **({'developer_instructions': meta['instructions']} if imported else {}),
                    **({'summary': inherited_summary} if summary_history else {}))
                if tools_resume:
                    self._confirm_tools_resume(task_id, resumed)
                history = resumed.get("thread", {})
                if "turns" not in history and hasattr(runtime, "read_thread"):
                    history = runtime.read_thread(task["thread_id"]).get("thread", {})
                if isinstance(history.get("turns"), list):
                    known_turn_ids = [turn["id"] for turn in history["turns"] if turn.get("id")]
                if meta.get("interrupted_turn_id"):
                    try:
                        runtime.interrupt(task["thread_id"], meta["interrupted_turn_id"])
                    except Exception:
                        # A completed/lost old turn may have no live interrupt target.
                        self.ledger.append_event(task_id, "task.recovery", {"old_turn_no_longer_active": True})
            else:
                created = runtime.start_thread(dynamic_tools=meta["definitions"], developer_instructions=meta["instructions"])
                thread_id = created["thread"]["id"]
                if tools_resume:
                    state = dynamic_tool_state.read_state(created, thread_id=thread_id, expected_tools=definitions)
                    if state['revision'] != 0:
                        raise dynamic_tool_state.ToolsStateError()
                    with self._lock:
                        self.ledger.bind_thread_tools(task_id, thread_id, state)
                else:
                    self.ledger.update_task(task_id, thread_id=thread_id)
                task["thread_id"] = thread_id
            if run.cancel_event.is_set():
                return
            if self._hook_mcp_available(run):
                runtime.bind_hook_mcp(run.broker, thread_id=task['thread_id'], operation_id=run.attempt_id)
            override = self.metadata(task_id).get("guardian_override")
            if override:
                runtime.approve_guardian_denial(task["thread_id"], override)
                with self._lock:
                    current = self.metadata(task_id)
                    current.pop("guardian_override", None)
                    current.pop("guardian_retry", None)
                    self.ledger.set_metadata(task_id, current)
            items = meta["turn_input"]
            if new_thread and items != meta["input_items"] and not meta.get("queue_initial_turn"):
                items = _copy(meta["input_items"]) + items
            decision = self.metadata(task_id).get('summary_decision')
            if meta.get('summary_refresh') and decision is None:
                if self.summary_resolver is None:
                    raise ValueError('摘要配置读取器不可用。')
                decision = self.summary_resolver(task, meta['summary_refresh'], inherited_summary, run.cancel_event)
                from .configuration import valid
                if (not isinstance(decision, dict) or decision.get('version') != 1 or
                        decision.get('source') not in {'configured', 'inherited', 'read_failed', 'read_timeout'} or
                        (decision.get('value') is not None and not valid('model_reasoning_summary', decision['value']))):
                    raise ValueError('摘要决策无效。')
                with self._lock:
                    current = self.metadata(task_id)
                    current['summary_decision'] = _copy(decision)
                    self.ledger.set_metadata(task_id, current)
            if run.cancel_event.is_set():
                return
            if self.requirements_validator:
                self.requirements_validator(policy_task, runtime, policy)
            if workspace and self.workspace_validator:
                self.workspace_validator(task, workspace)
            with self._lock:
                current = self.metadata(task_id)
                current["turn_submission"] = {"state": "pending", "known_turn_ids": known_turn_ids,
                    "attempt_id": run.attempt_id}
                if decision is not None or summary_history:
                    current['turn_submission']['effective_summary'] = (decision['value'] if decision and decision['value'] is not None
                        else inherited_summary if decision else meta['resolved_configuration']['values']['model_reasoning_summary'])
                if decision is not None:
                    current['turn_submission']['summary_decision'] = _copy(decision)
                current.pop("interrupted_turn_id", None)
                started_event = self.ledger.append_event(task_id, "task.run.started", {"id": run.attempt_id})
                if captured is not None:
                    current['turn_submission']['configuration_sequence'] = started_event['sequence']
                    current['turn_submission']['configuration_settings'] = configuration_execution.prepared_settings(
                        current['captured_configuration'])
                if workspace:
                    current['turn_submission']['workspace_sequence'] = started_event['sequence']
                if 'effective_summary' in current['turn_submission']:
                    current['turn_submission']['summary_sequence'] = started_event['sequence']
                self.ledger.set_metadata(task_id, current)
            try:
                started = runtime.start_turn(task["thread_id"], items, mode=task["mode"],
                    **({'summary': decision['value']} if decision is not None else {}),
                    **({'workspace': workspace['workspace']} if workspace else {}))
            except (ValueError, RpcError) as error:
                # Local validation precedes transport submission. Standard
                # request/method/parameter errors are explicit RPC rejections;
                # other server errors may follow an accepted side effect.
                if isinstance(error, ValueError) or error.code in {-32600, -32601, -32602}:
                    with self._lock:
                        current = self.metadata(task_id)
                        current['turn_submission']['state'] = 'rejected'
                        self.ledger.set_metadata(task_id, current)
                raise
            except TransportTimeoutError:
                # A lost RPC response is not proof that turn/start did not run.
                if not hasattr(runtime, "read_thread"):
                    raise
                history = runtime.read_thread(task["thread_id"])
                recovered = self._import_native_turn(run, history)
                if not recovered:
                    raise
                if recovered.get("status") != "inProgress":
                    return
                started = {"turn": recovered}
            with self._lock:
                self.ledger.update_task(task_id, active_turn_id=started["turn"]["id"])
                bound = self.ledger.append_event(task_id, "task.run.bound", {"id": run.attempt_id, "turn_id": started["turn"]["id"],
                    "thread_id": task['thread_id'], "workdir": task['workdir']})
                meta = self.metadata(task_id)
                meta["interrupted_turn_id"] = started["turn"]["id"]
                self._accept_summary(meta, task['thread_id'], started['turn']['id'], bound['sequence'])
                meta["turn_submission"] = {**meta['turn_submission'], "state": "accepted", "turn_id": started["turn"]["id"],
                    "attempt_id": run.attempt_id}
                self._accept_chat_settings(meta)
                self.ledger.set_metadata(task_id, meta)
                if workspace and self.workspace_accepted:
                    self.workspace_accepted(task, workspace, meta['turn_submission']['workspace_sequence'])
            while not run.cancel_event.is_set() or (run.stop_deadline and time.monotonic() < run.stop_deadline):
                try:
                    event = runtime.next_event(timeout=.2)
                except TransportTimeoutError:
                    continue
                with self._lock:
                    if self._event(run, event):
                        break
        except Exception as error:
            with self._lock:
                if not run.cancel_event.is_set():
                    self.ledger.append_event(task_id, "task.error", self._error_fields(run, error))
                    self.ledger.reconcile_interrupted([task_id])
                    self.ledger.cancel_questions(task_id, "runtime_failed")
                    self._status(task_id, "failed")
        finally:
            run.stopped.set()
            if run.captured:
                self._close_captured_runtime(run)
            elif run.runtime is not None:
                try:
                    run.runtime.close()
                except Exception as error:
                    self.ledger.append_event(task_id, "task.error", self._error_fields(run, error))
            with self._lock:
                self._cancel_approvals(task_id, preserve_guardian=not run.cancel_event.is_set())
                if run.cancel_event.is_set():
                    self.ledger.reconcile_interrupted([task_id])
                    self.ledger.cancel_questions(task_id)
                    self._status(task_id, "cancelled")
                self.ledger.append_event(task_id, "task.run.finished", {"id": run.attempt_id})
                run.finished = True
                self._retire(run)

    def _retire(self, run):
        # A live broker thread may still be writing; keep the conversation busy.
        if not run.finished or run.tools:
            return
        if run.broker_cleanup == "pending":
            self._start_broker_close(run)
        if run.broker_cleanup != "closed":
            return
        if run.captured and run.runtime_cleanup != 'closed':
            return
        if not run.callback_done:
            run.callback_done = True
            if self.on_finish:
                snapshot = self.snapshot(run.task_id)
                self.ledger.queue_projection(run.task_id, snapshot["reply_id"], snapshot)
                run.projection_pending = True
                def save_reply():
                    try:
                        self.retry_projections(run.task_id)
                    finally:
                        with self._lock:
                            run.projection_pending = False
                            self._retire(run)
                run.projection_worker = threading.Thread(target=save_reply, name="890-agent-save", daemon=True)
                run.projection_worker.start()
                return
        if run.projection_pending:
            return
        self._active.pop(run.task_id, None)
        retry = self.metadata(run.task_id).get("guardian_retry")
        if retry:
            meta = self.metadata(run.task_id)
            meta.pop("guardian_retry", None)
            if run.cancel_event.is_set():
                meta.pop("guardian_override", None)
            self.ledger.set_metadata(run.task_id, meta)
            if not run.cancel_event.is_set() and not self._closed:
                try:
                    self._continue(run.task_id, retry["prompt"], "guardian:" + retry["approval_id"], False)
                except Exception as error:
                    self.ledger.append_event(run.task_id, "task.error", self._error_fields(run, error))
        if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
            self._close_ledger()
        elif not self._closed and run.task_id not in self._active:
            self._advance_followups(run.task_id)

    def retry_projections(self, task_id=None):
        """Replay only the durable chat save, never the task or a model request."""
        if not self.on_finish:
            return
        for record in self.ledger.pending_projections(task_id):
            if self._foreign_runtime(record["task_id"]):
                continue
            with self._lock:
                if record["id"] in self._projection_inflight:
                    continue
                self._projection_inflight.add(record["id"])
            try:
                snapshot = record["payload"]
                self.on_finish(snapshot["task"], snapshot)
                with self._lock:
                    self.ledger.deliver_projection(record["id"], snapshot)
            except Exception:
                # The pending record is sufficient to retry after refresh/restart.
                pass
            finally:
                with self._lock:
                    self._projection_inflight.discard(record["id"])

    def _pause_followups(self, task_id, reason):
        if self._foreign_runtime(task_id):
            return
        predecessors = {task_id}
        task = self._task(task_id)
        for pending in self._ordered_tasks(task["conversation_id"]):
            if self._foreign_runtime(pending["id"]):
                continue
            meta = self.metadata(pending["id"])
            if meta.get("queued_after_id") not in predecessors:
                continue
            predecessors.add(pending["id"])
            if meta.get("queue_state") == "waiting":
                meta["queue_state"] = "paused"
                self.ledger.set_metadata(pending["id"], meta)
                self._status(pending["id"], "interrupted")
                self.ledger.append_event(pending["id"], "task.queue", {"state": "paused", "reason": reason})

    def _resolve_queue(self, task, meta):
        if meta.get('wsl_target'):
            if task['provider'] != 'wsl' or self.wsl_queue_launch is None:
                raise ManagerBusyError("此 WSL 队列暂时无法启动。")
            return None
        resolved = dict(self.provider_resolver(task["provider"], task["model"]))
        self._validate_runtime(task, meta, resolved)
        return resolved

    def _launch_queue(self, task_id, resolved):
        if self.metadata(task_id).get('wsl_target'):
            self.wsl_queue_launch(self, task_id)
        else:
            self._launch(task_id, resolved)

    def _advance_followups(self, task_id):
        if self._foreign_runtime(task_id):
            return
        task = self._task(task_id)
        if self._queue_action_blocked(task["conversation_id"], include_transfers=False):
            return
        if task["status"] != "completed":
            self._pause_followups(task_id, "previous_task_" + task["status"])
            return
        if any(item["status"] == "pending" for item in self.snapshot(task_id)["approvals"]):
            self._pause_followups(task_id, "previous_task_approval_pending")
            return
        for candidate in self._ordered_tasks(task["conversation_id"]):
            if self._foreign_runtime(candidate["id"]):
                continue
            meta = self.metadata(candidate["id"])
            if meta.get("queued_after_id") != task_id or meta.get("queue_state") != "waiting":
                continue
            try:
                self._launch_queue(candidate["id"], self._resolve_queue(candidate, meta))
            except Exception:
                # Credentials may have changed while queued; never persist a resolver's error containing a secret.
                meta["queue_state"] = "paused"
                self.ledger.set_metadata(candidate["id"], meta)
                self._status(candidate["id"], "interrupted")
                self.ledger.append_event(candidate["id"], "task.error", {"message": "排队任务未能启动，请检查模型配置和项目目录后继续。"})
                self._pause_followups(candidate["id"], "queue_start_failed")
            return

    def _start_broker_close(self, run):
        # Called under the manager lock; never hold it across a client close.
        if run.broker_cleanup in {"closing", "closed"}:
            return
        run.broker_cleanup = "closing"
        run.cleanup_worker = threading.Thread(target=self._close_broker, args=(run,), name="890-agent-tool-close", daemon=True)
        run.cleanup_worker.start()

    def _close_broker(self, run):
        failure = False
        try:
            close = getattr(run.broker, "close", None)
            if callable(close):
                close()
        except Exception:
            # MCP close exceptions can contain server credentials; keep details private.
            failure = True
        with self._lock:
            run.broker_cleanup = "failed" if failure else "closed"
            self.ledger.append_event(run.task_id, "task.cleanup", {"resource": "broker", "status": run.broker_cleanup})
            if failure:
                self.ledger.append_event(run.task_id, "task.error", {"message": "任务工具连接未能完全关闭，仍保留运行占用；请再次停止以重试清理。"})
            self._retire(run)

    def _accept_steer_item(self, task, turn_id, item):
        task_id = task["id"]
        with self._lock:
            client_id = item.get("clientId")
            meta = self.metadata(task_id)
            receipt = next((entry for entry in meta.get("steer_requests", {}).values()
                            if client_id and entry.get("client_id") == client_id and entry.get("turn_id") == turn_id), None)
            if receipt and item.get("id"):
                self.ledger.append_event(task_id, "task.item", {"item_id": str(item["id"]),
                    "type": "userMessage", "client_id": client_id, "source": "native",
                    "thread_id": task["thread_id"], "turn_id": turn_id, "text": receipt["text"],
                    "status": "completed", "replace": True})
                # A matching native user item is evidence of acceptance even if the RPC receipt is lost.
                receipt["state"] = "accepted"
                self.ledger.set_metadata(task_id, meta)
                self._reconcile_queue_actions(task["conversation_id"])

    def _event(self, run, event):
        task_id, runtime = run.task_id, run.runtime
        method, params = event.get("method", ""), event.get("params") or {}
        task = self._task(task_id)
        turn_id = params.get("turnId") or task["active_turn_id"]
        if params.get("threadId") not in (None, task["thread_id"]):
            return False
        if params.get("turnId") not in (None, task["active_turn_id"]):
            if event.get("id") is not None:
                runtime.reject_request(event["id"])
            return False
        if method in {"item/agentMessage/delta", "item/plan/delta"}:
            kind = "task.plan" if method == "item/plan/delta" else "task.text"
            self.ledger.append_event(task_id, kind, {"item_id": str(params.get("itemId", "message")), "text": params.get("delta", ""),
                "thread_id": task["thread_id"], "turn_id": turn_id})
        elif method in {"item/started", "item/completed"}:
            item = params.get("item") or {}
            if item.get("type") == "userMessage":
                self._accept_steer_item(task, turn_id, item)
            elif item.get("type") in {"agentMessage", "plan"}:
                payload = {"item_id": str(item.get("id", "message")), "type": item["type"],
                    "thread_id": task["thread_id"], "turn_id": turn_id,
                    "status": "completed" if method == "item/completed" else "running"}
                if item.get("phase") in {"commentary", "final_answer"}:
                    payload["phase"] = item["phase"]
                if item.get("delivery") == "async":
                    payload["delivery"] = "async"
                    if item.get("questions"):
                        payload["questions"] = _copy(item["questions"])
                        questions = [{"id": str(index), "question": question["title"],
                                      "options": [{"label": option, "description": ""} for option in question.get("options") or []]}
                                     for index, question in enumerate(item["questions"])]
                        self.ledger.request_question(task_id, str(turn_id) + ":async:" + payload["item_id"], {
                            "kind": "async", "item_id": payload["item_id"], "turn_id": turn_id, "questions": questions})
                self.ledger.append_event(task_id, "task.item", payload)
                if method == "item/completed":
                    self.ledger.append_event(task_id, "task.plan" if item["type"] == "plan" else "task.text",
                        {**payload, "text": item.get("text", ""), "replace": True})
            elif item.get("type") in {"commandExecution", "fileChange", "mcpToolCall", "webSearch", "imageView"}:
                self._native_item(run, turn_id, item, method == "item/completed")
            elif item.get("type") == "contextCompaction":
                self.ledger.append_event(task_id, "task.context", {"turn_id": turn_id,
                    "compaction": {"id": str(item.get("id", "")), "status": "completed" if method == "item/completed" else "running"}})
        elif method == "item/commandExecution/outputDelta":
            self.ledger.append_event(task_id, "task.tool", {"id": "native:" + str(turn_id) + ":" + str(params.get("itemId", "")),
                "output": redact_diagnostic(params.get("delta", ""), (run.provider.get("api_key"),))[-65536:], "delta": True})
        elif method == "workbench/hooks/mcpCall":
            self._hook_mcp(run, event, task['thread_id'], task['active_turn_id'])
        elif method == mcp_elicitation.METHOD and task["provider"] == "wsl":
            if (not task["thread_id"] or not task["active_turn_id"] or params.get("threadId") != task["thread_id"]
                    or params.get("turnId") != task["active_turn_id"] or type(event.get("id")) not in (int, str)):
                return False
            payload = mcp_elicitation.project(params)
            identity = str(turn_id) + ":mcp:" + json.dumps(event["id"], ensure_ascii=True)
            with self._lock:
                if run.cancel_event.is_set():
                    return False
                if payload["kind"] == mcp_elicitation.APPROVAL:
                    if task["mode"] == "plan" or not approval_allowed(task):
                        runtime.answer_approval(event["id"], "decline")
                    else:
                        self._new_approval(run, mcp_elicitation.APPROVAL, payload, request_id=event["id"], approval_id=identity)
                else:
                    question = self.ledger.request_question(task_id, identity, payload)
                    if question["status"] == "pending":
                        run.questions[identity] = event["id"]
                        self._status(task_id, "waiting_input")
        elif method == "item/tool/requestUserInput":
            question_id = str(turn_id) + ":question:" + str(event["id"])
            with self._lock:
                if run.cancel_event.is_set():
                    return False
                blocking = params.get("isBlocking", True) is not False
                self.ledger.request_question(task_id, question_id, {"questions": params.get("questions", []),
                    "turn_id": turn_id, "is_blocking": blocking})
                run.questions[question_id] = event["id"]
                if blocking:
                    self._status(task_id, "waiting_input")
        elif method in {"item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"}:
            if task["mode"] == "plan" or not approval_allowed(task) or run.cancel_event.is_set():
                runtime.answer_approval(event["id"], "decline")
            else:
                kind = {"item/commandExecution/requestApproval": "native_command", "item/fileChange/requestApproval": "native_file",
                        "item/permissions/requestApproval": "native_permissions"}[method]
                payload = {"title": "批准本次操作", "reason": params.get("reason") or "该操作需要额外权限。"}
                for key in ("command", "cwd", "grantRoot", "permissions"):
                    if params.get(key) is not None:
                        payload[key] = params[key]
                self._new_approval(run, kind, payload, request_id=event["id"])
        elif method == "serverRequest/resolved":
            for question_id, request_id in list(run.questions.items()):
                if request_id == params.get("requestId"):
                    meta = self.metadata(task_id)
                    receipt = meta.get("sync_question_answers", {}).get(question_id)
                    if receipt and receipt["state"] == "submitted" and not run.cancel_event.is_set():
                        receipt["state"] = "resolved"
                        self.ledger.set_metadata(task_id, meta)
                        self.ledger.answer_question(task_id, question_id, receipt["answers"], expected_version=receipt["version"])
                    else:
                        self.ledger.resolve_question(task_id, question_id)
                    run.questions.pop(question_id, None)
            for approval_id, pending in list(run.approvals.items()):
                if pending.get("request_id") == params.get("requestId"):
                    self._finish_approval(task_id, approval_id, "cancelled")
                    run.approvals.pop(approval_id, None)
            self._restore_running(run)
        elif method in {"item/autoApprovalReview/started", "item/autoApprovalReview/completed"}:
            safe = _copy(params)
            if run.provider.get("api_key"):
                safe = json.loads(json.dumps(safe, ensure_ascii=False).replace(run.provider["api_key"], "[REDACTED]"))
            self.ledger.append_event(task_id, "task.auto_review", safe)
            if (method.endswith("completed") and (params.get("review") or {}).get("status") == "denied"
                    and task["access_mode"] == "auto_review" and task["mode"] != "plan"):
                denied = _guardian_event(safe)
                meta = self.metadata(task_id)
                meta.setdefault("guardian_denials", {})[str(params["reviewId"])] = denied
                self.ledger.set_metadata(task_id, meta)
                self._new_approval(run, "guardian_denied", {"title": "自动审核未批准此操作",
                    "reason": (safe.get("review") or {}).get("rationale") or "需要核对该操作的风险及授权。",
                    "review_id": params["reviewId"], "action": _copy(safe["action"])},
                    approval_id="guardian:" + str(turn_id) + ":" + str(params["reviewId"]))
        elif method == "item/tool/call":
            self._tool(run, event, turn_id)
        elif method == "turn/plan/updated":
            secret = (run.provider.get("api_key"),)
            explanation = params.get("explanation")
            self.ledger.append_event(task_id, "task.plan_steps", {"turn_id": turn_id,
                **({"explanation": redact_diagnostic(explanation, secret)} if isinstance(explanation, str) and explanation.strip() else {}),
                "plan": [{"step": redact_diagnostic(str(step.get("step", "")), secret), "status": step.get("status")}
                         for step in params.get("plan", []) if isinstance(step, dict)]})
        elif method == "turn/diff/updated":
            diff = str(params.get("diff", ""))
            from .last_turn_diff import capture_raw
            self.ledger.append_event(task_id, "task.native_diff", {"turn_id": turn_id, **capture_raw(params.get("diff"),
                str(runtime.settings.cwd), lambda value: redact_diagnostic(value, (run.provider.get("api_key"),)))})
            diff = redact_diagnostic(diff, (run.provider.get("api_key"),))
            self.ledger.append_event(task_id, "task.diff", {"turn_id": turn_id, "diff": diff[-128000:],
                "workdir": str(runtime.settings.cwd), "truncated": len(diff) > 128000})
        elif method == "thread/tokenUsage/updated":
            self.ledger.append_event(task_id, "task.context", {"turn_id": turn_id, "token_usage": _copy(params.get("tokenUsage") or {})})
        elif method == "thread/compacted":
            self.ledger.append_event(task_id, "task.context", {"turn_id": turn_id, "compacted": True})
        elif event.get("id") is not None:
            runtime.reject_request(event["id"])
        elif method == "error":
            error = params.get("error") or params
            if params.get("willRetry") is True:
                self.ledger.append_event(task_id, "task.retrying", {"will_retry": True,
                    **self._error_fields(run, error)})
                return False
            raise RuntimeError(json.dumps(error, ensure_ascii=False) if isinstance(error, dict) else str(error))
        elif method == "turn/completed":
            turn = params.get("turn") or {}
            if turn.get("id") != task["active_turn_id"]:
                return False
            status = turn.get("status")
            self.ledger.cancel_questions(task_id, "turn_ended", include_async=False)
            run.questions.clear()
            if run.cancel_event.is_set():
                return True
            if status == "completed":
                if any(call["status"] in {"unknown", "running"} for call in self.ledger.list_tools(task_id)):
                    self.ledger.reconcile_interrupted([task_id])
                    self.ledger.append_event(task_id, "task.error", {"message": "部分操作结果仍待核实，已保留任务记录；请先核实，避免重复提交。"})
                    self._status(task_id, "interrupted", active_turn_id=None)
                    return True
                if task["mode"] == "plan":
                    snap = self.snapshot(task_id)
                    if not snap["plan"] and snap["text"]:
                        self.ledger.append_event(task_id, "task.plan", {"item_id": "final-plan", "text": snap["text"], "replace": True})
                self._status(task_id, "plan_ready" if task["mode"] == "plan" else "completed")
                meta = self.metadata(task_id)
                meta.pop("interrupted_turn_id", None)
                self.ledger.set_metadata(task_id, meta)
            elif status == "interrupted":
                self.ledger.reconcile_interrupted([task_id])
                self.ledger.cancel_questions(task_id)
                self._status(task_id, "interrupted")
            else:
                raise RuntimeError(json.dumps(turn["error"], ensure_ascii=False) if turn.get("error") else "执行未完成，请检查任务后再继续。")
            return True
        return False

    def _new_approval(self, run, kind, payload, *, request_id=None, approval_id=None):
        approval_id = approval_id or uuid4().hex
        old = next((item for item in self.snapshot(run.task_id)["approvals"] if item["id"] == approval_id), None)
        if old:
            return approval_id
        payload = _copy(payload)
        if run.provider.get("api_key"):
            payload = json.loads(json.dumps(payload, ensure_ascii=False).replace(run.provider["api_key"], "[REDACTED]"))
        self.ledger.append_event(run.task_id, "task.approval", {
            "id": approval_id, "kind": kind, "status": "pending", "version": 1, "payload": payload})
        if kind != "guardian_denied":
            run.approvals[approval_id] = {"request_id": request_id, "event": threading.Event(), "decision": None}
            self._status(run.task_id, "waiting_input")
        return approval_id

    def _finish_approval(self, task_id, approval_id, status, decision=None):
        item = next((item for item in self.snapshot(task_id)["approvals"] if item["id"] == approval_id), None)
        if item is None:
            raise KeyError(approval_id)
        self.ledger.append_event(task_id, "task.approval", {**item, "status": status, "decision": decision})

    def _cancel_approvals(self, task_id, preserve_guardian=False):
        for item in self.snapshot(task_id)["approvals"]:
            if item["status"] == "pending" and not (preserve_guardian and item["kind"] == "guardian_denied"):
                self._finish_approval(task_id, item["id"], "cancelled")
        run = self._active.get(task_id)
        if run:
            for pending in run.approvals.values():
                pending["event"].set()
            run.approvals.clear()

    def _restore_running(self, run):
        if (not run.cancel_event.is_set() and not run.finished and not run.approvals
                and not any(q["payload"].get("kind") != "async" and q["payload"].get("is_blocking", True)
                            for q in self.ledger.list_questions(run.task_id, pending_only=True))):
            self._status(run.task_id, "running")

    def _host_approval(self, run, kind, payload):
        with self._lock:
            if run.cancel_event.is_set() or run.finished or self._task(run.task_id)["mode"] == "plan":
                return False
            approval_id = self._new_approval(run, kind, payload)
            pending = run.approvals[approval_id]
        from .broker import hook_approval_expired
        while not pending["event"].wait(.1):
            if hook_approval_expired():
                with self._lock:
                    if run.approvals.get(approval_id) is pending:
                        self._finish_approval(run.task_id, approval_id, "cancelled")
                        run.approvals.pop(approval_id)
                        self._restore_running(run)
                return False
            if run.cancel_event.is_set() or run.finished:
                return False
        return pending["decision"] == "accept" and not run.cancel_event.is_set() and not run.finished

    def approve(self, task_id, approval_id, decision, version=1):
        if decision not in {"accept", "decline"} or type(version) is not int or version != 1:
            raise ValueError("无效的审批选择或版本")
        with self._lock:
            self._require_local_runtime(task_id, allow_wsl=True)
            task = self._task(task_id)
            item = next((item for item in self.snapshot(task_id)["approvals"] if item["id"] == approval_id), None)
            if item is None:
                raise KeyError(approval_id)
            if item["status"] != "pending":
                if item.get("decision") == decision:
                    return self.snapshot(task_id)
                raise LedgerConflictError("该审批已结束，不能重复或修改选择")
            legacy_host_approval = (task["access_mode"] == "workspace_write" and
                                    item["kind"] in {"host_mcp_init", "host_mcp_call"})
            canvas_choice = (item["kind"] == "canvas_generation"
                             and self.metadata(task_id).get("confirm_canvas_generation") is True)
            if task["mode"] == "plan" or (not approval_allowed(task)
                      and not legacy_host_approval
                      and not canvas_choice
                      and not (task["access_mode"] in {"full_access", "workspace_write"} and item["kind"] == "host_browser_action")):
                raise LedgerConflictError("本任务没有可批准的执行操作")
            run = self._active.get(task_id)
            if item["kind"] == "guardian_denied":
                if task["access_mode"] != "auto_review":
                    raise LedgerConflictError("本任务没有自动审核重试操作")
                if decision == "accept":
                    retained = self.metadata(task_id).get("guardian_denials", {}).get(item["payload"]["review_id"])
                    if not retained or not task["thread_id"] or (run and (run.cancel_event.is_set() or run.finished)):
                        raise LedgerConflictError("该审核对应的运行上下文已失效")
                    if self.snapshot(task_id)["uncertain_tools"]:
                        raise LedgerConflictError("请先核对状态未知的操作，再批准重试")
                    meta = self.metadata(task_id)
                    if meta.get("guardian_retry") or meta.get("guardian_override"):
                        raise LedgerConflictError("已有一次明确操作重试正在等待执行")
                    prompt = "用户已明确批准以下被审核拒绝的同一操作重试一次；继续遵循自动审核，不扩大权限。\n" + json.dumps(retained["action"], ensure_ascii=False)
                    meta["guardian_override"] = retained
                    if run:
                        # The native override only records authorization; it does
                        # not start a turn. Queue one explicit retry after the
                        # current turn retires, avoiding duplicate simultaneous work.
                        meta["guardian_retry"] = {"approval_id": approval_id, "prompt": prompt}
                        self.ledger.set_metadata(task_id, meta)
                    else:
                        self._guard(task["conversation_id"], except_task=task_id)
                        self.ledger.set_metadata(task_id, meta)
                        try:
                            self._continue(task_id, prompt, "guardian:" + approval_id, False)
                        except Exception:
                            meta.pop("guardian_override", None)
                            self.ledger.set_metadata(task_id, meta)
                            raise
                self._finish_approval(task_id, approval_id, "accepted" if decision == "accept" else "declined", decision)
            else:
                pending = run.approvals.get(approval_id) if run else None
                if pending is None or run.cancel_event.is_set() or run.finished:
                    raise LedgerConflictError("审批请求已过期或任务已停止")
                if pending["request_id"] is not None:
                    run.runtime.answer_approval(pending["request_id"], decision)
                self._finish_approval(task_id, approval_id, "accepted" if decision == "accept" else "declined", decision)
                pending["decision"] = decision
                pending["event"].set()
                run.approvals.pop(approval_id, None)
                self._restore_running(run)
            return self.snapshot(task_id)

    def _native_item(self, run, turn_id, item, completed):
        task_id = run.task_id
        call_id = "native:" + str(turn_id) + ":" + str(item.get("id"))
        self._record_native_review_item(run, turn_id, item)
        secrets = (run.provider.get("api_key"),)
        sources = None
        if item.get("type") == "webSearch" and isinstance(item.get("results"), list):
            sources = _web_sources((r for r in item["results"] if isinstance(r, dict) and r.get("type") == "text_result"), secrets)
        item = redact_diagnostic(item, secrets)
        payload = {"id": call_id, "name": item["type"], "status": item.get("status", "completed" if completed else "running"),
                   "command": item.get("command", ""), "output": (item.get("aggregatedOutput") or "")[-65536:]}
        if type(item.get("exitCode")) is int:
            payload["exit_code"] = item["exitCode"]
        if isinstance(item.get("changes"), list):
            payload["change_count"] = len(item["changes"])
        with self._lock:
            existing = self.ledger.get_tool(task_id, call_id)
            payload["detail"] = {**(_tool_detail(existing) if existing else {}), **_native_detail(item)}
            if sources is not None:
                payload["detail"]["sources"] = sources
            if existing and "command" not in item:
                payload["command"] = existing["arguments"].get("command") or ""
            self.ledger.append_event(task_id, "task.tool", payload)
            if not existing and not run.cancel_event.is_set():
                self.ledger.begin_tool(task_id, call_id, item["type"],
                                       {"command": item.get("command"), "native": True, "detail": payload["detail"]})
                existing = self.ledger.get_tool(task_id, call_id)
            if completed and existing:
                success = (item.get("status") not in {"failed", "declined", "cancelled", "interrupted"}
                           and item.get("exitCode", 0) in (0, None) and not item.get("error")
                           and not (isinstance(item.get("result"), dict) and item["result"].get("isError") is True))
                self.ledger.finish_tool(task_id, call_id, status="completed" if success else "failed", result=payload)

    def _record_native_review_item(self, run, turn_id, item):
        if self.metadata(run.task_id).get('wsl_target'):
            return
        from .last_turn_diff import capture_item
        value = capture_item(item, str(run.runtime.settings.cwd),
                             lambda value: redact_diagnostic(value, (run.provider.get("api_key"),)))
        if value is not None:
            self.ledger.append_event(run.task_id, "task.native_review_item", {"turn_id": turn_id, **value})

    def _hook_mcp_available(self, run):
        runtime = run.runtime
        if getattr(getattr(getattr(runtime, 'settings', None), 'captured_configuration', None),
                   'hook_mcp_authority', None) is None:
            return False
        if not all(callable(getattr(runtime, name, None)) for name in
                   ('bind_hook_mcp', 'execute_hook_mcp', 'complete_hook_mcp')):
            return False
        if run.collaboration is None:
            return True
        from .collaboration_owner import ParentView
        return (type(runtime) is ParentView and runtime.owner is run.collaboration
                and runtime.task_id == run.task_id)

    def _hook_mcp(self, run, event, thread_id, turn_id):
        if not self._hook_mcp_available(run):
            run.runtime.reject_request(event['id'])
            return
        if run.cancel_event.is_set() or run.finished:
            run.runtime.complete_hook_mcp(event['id'])
            return
        worker = threading.Thread(target=self._call_hook_mcp,
            args=(run, event['id'], thread_id, turn_id), name='890-hook-mcp', daemon=True)
        run.tools.add(worker)
        try:
            worker.start()
        except Exception:
            run.tools.discard(worker)
            try:
                run.runtime.complete_hook_mcp(event['id'])
            except Exception:
                pass

    def _reserve_hook_mcp(self, run, reservation):
        with self._lock:
            latest = {}
            for event in self._all_events(run.task_id):
                value = event.get('payload')
                if event.get('type') == 'task.hook_mcp' and isinstance(value, dict):
                    key = tuple(value.get(field) for field in ('operation_id', 'event_run_id', 'handler_key'))
                    latest[key] = value
            # The journal is already scoped to this task. Rebinding a new owner,
            # thread or attempt must not repeat an unresolved external effect.
            effect = ('server', 'tool', 'input_sha256')
            key = tuple(reservation[field] for field in ('operation_id', 'event_run_id', 'handler_key'))
            if key in latest:
                raise ValueError('An MCP Hook reservation already exists; the operation was not repeated')
            for prior_key, value in latest.items():
                if value.get('state') not in ('submitted', 'unknown') or not all(
                        value.get(field) == reservation[field] for field in effect):
                    continue
                # Distinct live handlers can legitimately overlap. A durable row
                # alone, even with the same attempt ID, cannot prove a live worker.
                worker = run.hook_mcp_inflight.get(prior_key)
                live = (value.get('state') == 'submitted' and worker in run.tools
                        and value.get('operation_id') == reservation['operation_id'] == run.attempt_id)
                if not live:
                    raise ValueError('A prior MCP Hook outcome is unknown; the operation was not repeated')
            self.ledger.append_event(run.task_id, 'task.hook_mcp', {**reservation, 'state': 'submitted'})
            run.hook_mcp_inflight[key] = threading.current_thread()

    def _finish_hook_mcp(self, run, reservation, state):
        if state not in ('completed', 'failed', 'unknown'):
            raise ValueError('Invalid MCP Hook result state')
        with self._lock:
            key = tuple(reservation[field] for field in ('operation_id', 'event_run_id', 'handler_key'))
            try:
                self.ledger.append_event(run.task_id, 'task.hook_mcp', {**reservation, 'state': state})
            finally:
                run.hook_mcp_inflight.pop(key, None)

    def _call_hook_mcp(self, run, request_id, thread_id, turn_id):
        runtime = run.runtime
        def validate():
            with self._lock:
                current = self._task(run.task_id)
                if (run.finished or run.cancel_event.is_set() or run.runtime is not runtime
                        or current['thread_id'] != thread_id or current['active_turn_id'] != turn_id):
                    raise ValueError('MCP Hook task owner is no longer active')
        result = None
        try:
            result = runtime.execute_hook_mcp(request_id, thread_id=thread_id, operation_id=run.attempt_id,
                turn_id=turn_id, cancel_event=run.cancel_event, validate=validate,
                reserve=lambda value: self._reserve_hook_mcp(run, value),
                finish=lambda value, state: self._finish_hook_mcp(run, value, state))
        except Exception:
            # The native Hook reports its own fail-open warning. Do not fail the model task.
            pass
        finally:
            with self._lock:
                try:
                    runtime.complete_hook_mcp(request_id, result)
                except Exception:
                    pass  # Resolved, canceled or closed owner; never submit again.
                finally:
                    worker = threading.current_thread()
                    for key, active in tuple(run.hook_mcp_inflight.items()):
                        if active is worker:
                            run.hook_mcp_inflight.pop(key, None)
                    run.tools.discard(worker)
                    self._retire(run)

    def _tool(self, run, event, turn_id):
        params = event["params"]
        name, arguments = params.get("tool", ""), params.get("arguments", {})
        call_id = "host:" + str(turn_id) + ":" + str(params.get("callId", event["id"]))
        if isinstance(arguments, str):
            arguments = json.loads(arguments)
        with self._lock:
            if run.cancel_event.is_set():
                return
            unknown = next((call for call in self.ledger.list_tools(run.task_id)
                if call["name"] == name and call["arguments"] == arguments and call["status"] == "unknown"), None)
            if unknown and name.startswith("890_mcp_"):
                self.ledger.append_event(run.task_id, "task.tool_blocked", {"id": call_id, "source_id": unknown["id"], "reason": "outcome_unknown"})
                self._respond_tool(run, event["id"], {"success": False, "content": [{"type": "text", "text":
                    "同一操作此前已提交，结果尚未核实。不能通过新的调用标识再次执行；请核实原操作 " + unknown["id"] + " 后继续。"}]})
                return
            if name == "890_generate_image" or (name == "890_apimart" and arguments.get("action") in {"image", "video"}):
                previous = next((call for call in self.ledger.list_tools(run.task_id)
                                 if call["name"] == name and call["arguments"] == arguments
                                 and not call["id"].startswith("host:" + str(turn_id) + ":")
                                 and call["status"] in {"completed", "running", "unknown"}), None)
                if previous:
                    self.ledger.append_event(run.task_id, "task.tool", {"id": call_id, "name": name,
                        "status": previous["status"], "source_id": previous["id"], "reused": True})
                    result = previous["result"] if previous["status"] == "completed" else None
                    if not result and name == "890_apimart":
                        from .apimart_tools import receipt_id
                        receipt = receipt_id(run.task_id, arguments)
                        result = {"success": False, "content": [{"type": "text", "text":
                            "请用 resume 查询原媒体任务。回执 " + receipt}]}
                    self._respond_tool(run, event["id"], result or {"success": previous["status"] == "completed",
                        "remote_task_id": previous["remote_task_id"], "content": [{"type": "text", "text":
                            "该图片此前已完成，未重复提交。" if previous["status"] == "completed" else
                            "该图片此前已提交，结果待核实；请查询原远端任务，未重复付费生成。"}]})
                    return
            record, created = self.ledger.begin_tool(run.task_id, call_id, name, arguments)
            if not created:
                if record["status"] in {"completed", "failed"}:
                    result = record["result"] or {"success": False, "message": record["error"]}
                    self._respond_tool(run, event["id"], result)
                else:
                    self._respond_tool(run, event["id"], {"success": False, "message": "该调用已经开始或状态待核实，不能重复执行。"})
                return
            if name.startswith("890_mcp_") and hasattr(run.broker, "mcp_call_display"):
                display = run.broker.mcp_call_display(name, arguments)
                if display:
                    meta = self.metadata(run.task_id)
                    meta.setdefault("host_mcp_displays", {})[call_id] = _native_detail(display, (run.provider.get("api_key", ""),))
                    self.ledger.set_metadata(run.task_id, meta)
            self.ledger.append_event(run.task_id, "task.tool", {"id": call_id, "name": name, "status": "running"})
            thread = threading.Thread(target=self._call_tool, args=(run, event["id"], call_id, name, arguments),
                                      name="890-agent-tool", daemon=True)
            run.tools.add(thread)
            if name in {"890_generate_image", "890_generate_images"}:
                run.image_calls.add(call_id)
            thread.start()

    def _call_tool(self, run, request_id, call_id, name, arguments):
        try:
            if run.cancel_event.is_set():
                return
            if run.broker is None:
                raise ValueError("工具不可用")
            context = {"task": self._task(run.task_id), "mode": self._task(run.task_id)["mode"],
                       "tool_call_id": call_id,
                       "request_elicitation": lambda server, ident, params, closed: host_mcp_questions.request(
                           self, run, call_id, server, ident, params, closed),
                       "cancel_event": run.cancel_event,
                       "request_approval": lambda kind, payload: self._host_approval(run, kind, payload),
                       "resolve_tool": lambda target_id, status, result, output_paths=(): self._resolve_tool(
                           run.task_id, target_id, status, result, output_paths),
                       "remote_task_id": lambda remote_id: self.ledger.set_tool_remote_task_id(run.task_id, call_id, remote_id)}
            if name == "890_generate_images":
                context["image_batch_start"] = lambda total: self._image_batch_start(run, call_id, total)
                context["image_batch_item"] = lambda index, args, callback: self._image_batch_item(run, call_id, index, args, callback, context)
            result = run.broker.call(name, _copy(arguments), context)
            result = result if isinstance(result, dict) else {"result": result}
            result = _copy(result)
        except Exception as error:
            result = {"success": False, **self._error_fields(run, error)}
        else:
            pass
        finally:
            # Recording a known late outcome is valid even after cancellation;
            # it must never change the overall task to completed.
            with self._lock:
                try:
                    if "result" in locals():
                        artifacts = [item for item in result.get("artifacts", []) if isinstance(item, dict)]
                        unknown = isinstance(result.get("error"), dict) and result["error"].get("outcome_unknown") is True
                        if unknown:
                            self.ledger.mark_tool_unknown(run.task_id, call_id, "external_outcome_unknown")
                        else:
                            recorded = {key: value for key, value in result.items() if key not in {"contentItems", "mcp_display_blocks"}}
                            display_blocks = result.get('mcp_display_blocks') if name.startswith('890_mcp_') and result.get('success') else None
                            if display_blocks:
                                display_blocks = [block if block['type'] == 'image' else redact_diagnostic(block, (run.provider.get('api_key', ''),)) for block in display_blocks]
                            self.ledger.finish_tool(run.task_id, call_id, status="completed" if result.get("success", True) else "failed",
                                                    result=recorded, output_paths=[item["path"] for item in artifacts if isinstance(item.get("path"), str)],
                                                    **({'mcp_display_blocks': display_blocks} if display_blocks else {}))
                        if artifacts:
                            self.ledger.append_event(run.task_id, "task.artifacts", {"artifacts": artifacts})
                        if not unknown and result.get("success", True) and hasattr(run.broker, "confirm_delivery"):
                            try:
                                run.broker.confirm_delivery(result)
                            except Exception:
                                self.ledger.append_event(run.task_id, "task.delivery_pending", {"call_id": call_id})
                        self.ledger.append_event(run.task_id, "task.tool", {"id": call_id, "name": name,
                                                 "status": "unknown" if unknown else ("completed" if result.get("success", True) else "failed")})
                        if not run.cancel_event.is_set() and not run.finished:
                            self._respond_tool(run, request_id, result)
                except Exception as error:
                    self.ledger.append_event(run.task_id, "task.error", self._error_fields(run, error))
                finally:
                    run.image_calls.discard(call_id)
                    run.tools.discard(threading.current_thread())
                    self._retire(run)

    def _image_batch_start(self, run, call_id, total):
        with self._lock:
            if run.cancel_event.is_set() or self._task(run.task_id)["mode"] == "plan":
                raise ValueError("当前任务不能开始批量生成")
            if type(total) is not int or not 1 <= total <= 10000:
                raise ValueError("无效的批量图片数量")
            self.ledger.append_event(run.task_id, "task.image_batch", {"id": call_id, "total": total})

    def _image_batch_item(self, run, batch_id, index, arguments, callback, context):
        child_id = batch_id + ":image:" + str(index)
        with self._lock:
            if run.cancel_event.is_set():
                return {"success": False, "error": {"code": "cancelled"}, "content": [{"type": "text", "text": "未提交：任务已停止。"}]}
            if self._task(run.task_id)["mode"] == "plan" or type(index) is not int or index < 0:
                raise ValueError("无效的批量图片调用")
            # A resumed model turn receives a new call ID. Match prior image
            # operations by input and occurrence, retaining one reconciliation
            # record for each accepted cloud job rather than resubmitting it.
            reuses = {event["payload"]["id"]: event["payload"]["source_id"]
                      for event in self._all_events(run.task_id) if event["type"] == "task.image_batch_reuse"
                      and event["payload"]["id"].startswith(batch_id + ":image:")}
            existing = self.ledger.get_tool(run.task_id, child_id)
            if not existing:
                previous = self.ledger.get_tool(run.task_id, reuses[child_id]) if child_id in reuses else next(
                    (call for call in self.ledger.list_tools(run.task_id)
                     if call["name"] == "890_generate_image" and not call["id"].startswith(batch_id + ":image:")
                     and call["id"] not in reuses.values() and call["status"] in {"completed", "running", "unknown"}
                     and call["arguments"] == arguments), None)
                if previous:
                    if previous["arguments"] != arguments:
                        raise LedgerConflictError("图片条目已使用不同参数")
                    if child_id not in reuses:
                        self.ledger.append_event(run.task_id, "task.image_batch_reuse", {"id": child_id, "source_id": previous["id"]})
                    if previous["status"] in {"completed", "failed"}:
                        return previous["result"]
                    return {"success": False, "error": {"outcome_unknown": True},
                            "content": [{"type": "text", "text": "图片此前已开始或结果待核实，未重复提交。"}]}
            record, created = self.ledger.begin_tool(run.task_id, child_id, "890_generate_image", _copy(arguments))
            if not created:
                if record["status"] in {"completed", "failed"}:
                    return record["result"]
                return {"success": False, "error": {"outcome_unknown": True},
                        "content": [{"type": "text", "text": "图片已开始或结果待核实，不可重复提交。"}]}
            run.image_calls.add(child_id)
        child_context = {**context, "image_batch": True,
            "remote_task_id": lambda remote_id: self.ledger.set_tool_remote_task_id(run.task_id, child_id, remote_id)}
        try:
            result = _copy(callback(child_context))
            if not isinstance(result, dict):
                raise ValueError("Invalid image result")
        except McpCancelled as error:
            result = {"success": False, "error": {"code": "cancelled", "outcome_unknown": error.outcome_unknown},
                      "content": [{"type": "text", "text": "图片结果待核实，勿重复提交。" if error.outcome_unknown else "未提交：任务已停止。"}]}
        except Exception:
            # The callback may have crossed its submission boundary before an
            # unexpected exception. Do not tell the model it is safe to retry.
            result = {"success": False, "error": {"outcome_unknown": True},
                      "content": [{"type": "text", "text": "图片调用中断，结果待核实，勿重复提交。"}]}
        with self._lock:
            run.image_calls.discard(child_id)
            artifacts = [item for item in result.get("artifacts", []) if isinstance(item, dict)]
            unknown = isinstance(result.get("error"), dict) and result["error"].get("outcome_unknown") is True
            if unknown:
                self.ledger.mark_tool_unknown(run.task_id, child_id, "external_outcome_unknown")
            else:
                self.ledger.finish_tool(run.task_id, child_id, status="completed" if result.get("success", True) else "failed",
                    result=result, output_paths=[item["path"] for item in artifacts if isinstance(item.get("path"), str)])
            if artifacts:
                self.ledger.append_event(run.task_id, "task.artifacts", {"artifacts": artifacts})
            self.ledger.append_event(run.task_id, "task.tool", {"id": child_id, "name": "890_generate_image",
                "status": "unknown" if unknown else ("completed" if result.get("success", True) else "failed")})
        return result

    @staticmethod
    def _respond_tool(run, request_id, result):
        content = result.get("contentItems") or [{"type": "inputText", "text": item["text"]}
                                                for item in result.get("content", []) if item.get("type") == "text" and isinstance(item.get("text"), str)]
        content = content or [{"type": "inputText", "text": json.dumps(result, ensure_ascii=False)}]
        run.runtime.complete_tool_call(request_id, content, success=bool(result.get("success", True)))

    def answer(self, task_id, question_id, answers, version=1, *, auto_resolve=False):
        with self._lock:
            self._require_local_runtime(task_id,allow_wsl=True)
            task = self._task(task_id)
            question = self.ledger.get_question(task_id, question_id)
            if question is None:
                raise KeyError(question_id)
            if type(version) is not int or version < 1:
                raise LedgerConflictError("问题版本无效，请刷新后查看")
            if question["payload"].get("kind") == mcp_elicitation.TYPE:
                mcp_elicitation.reply(question["payload"], answers, auto_resolve=auto_resolve)
                if question["payload"].get("source") == "host_mcp":
                    host_mcp_questions.answer(self, task, question, answers, version)
                    return self.snapshot(task_id)
            else:
                expected = {item["id"] for item in question["payload"]["questions"]}
                if type(auto_resolve) is not bool or (auto_resolve and answers != {}):
                    raise ValueError("自动处理只能提交空答案")
                if not auto_resolve and (not isinstance(answers, dict) or set(answers) != expected or any(
                        not isinstance(values, list) or not values or any(not isinstance(value, str) or not value.strip() for value in values)
                        for values in answers.values())):
                    raise ValueError("请填写每个问题的有效答案")
            if question["payload"].get("kind") != "async":
                if question["status"] == "answered":
                    self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
                    return self.snapshot(task_id)
                if question["status"] != "pending" or question["version"] != version:
                    raise LedgerConflictError("问题已结束或版本已改变，请刷新后查看")
                run = self._active.get(task_id)
                meta = self.metadata(task_id)
                if (question["payload"].get("kind") == mcp_elicitation.TYPE and question["payload"].get("mode") == "url"
                        and answers["action"] == "accept" and meta.get("mcp_opened_urls", {}).get(question_id) != version):
                    raise LedgerConflictError("请先打开询问中的链接，再继续。")
                receipt = meta.get("sync_question_answers", {}).get(question_id)
                if receipt and receipt.get("state") != "not_sent":
                    if receipt["answers"] != answers or receipt["version"] != version:
                        raise LedgerConflictError("此问题已有提交中的答案，请先核实原答复")
                    if receipt["state"] == "resolved":
                        self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
                        return self.snapshot(task_id)
                    if receipt["state"] == "submitted" and run and not run.cancel_event.is_set():
                        return self.snapshot(task_id)
                    raise LedgerConflictError("答案是否送达尚未确认，已保留答案；请核实任务状态，不要重复提交")
                if run and not run.cancel_event.is_set() and question_id in run.questions:
                    receipt = {"state": "pending", "answers": _copy(answers), "version": version}
                    meta.setdefault("sync_question_answers", {})[question_id] = receipt
                    self.ledger.set_metadata(task_id, meta)
                    try:
                        # respond() only queues a write. Keep the native request until
                        # serverRequest/resolved; a queued write is not a delivered answer.
                        if auto_resolve:
                            run.runtime.answer_question(run.questions[question_id], answers, auto_resolve=True)
                        else:
                            run.runtime.answer_question(run.questions[question_id], answers)
                    except Exception as error:
                        receipt["state"] = "not_sent" if isinstance(error, (ValueError, TransportClosedError)) else "unknown"
                        self.ledger.set_metadata(task_id, meta)
                        raise
                    receipt["state"] = "submitted"
                    self.ledger.set_metadata(task_id, meta)
                elif meta.get('wsl_target'):
                    raise LedgerConflictError('原 WSL 回合已不在等待此问题，请重新查看。')
                elif not run and task["status"] == "waiting_input" and not any(
                        q["id"] != question_id and q["payload"].get("kind") != "async"
                        for q in self.ledger.list_questions(task_id, pending_only=True)):
                    self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
                    self.resume(task_id, idempotency_key="answer:" + question_id)
                elif not run and task["status"] == "waiting_input":
                    self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
                else:
                    raise LedgerConflictError("问题已不在等待答案，请刷新后查看任务状态")
                return self.snapshot(task_id)
        return self._answer_async(task_id, question_id, answers, version)

    def _answer_async(self, task_id, question_id, answers, version):
        """Async questions are user messages, never server approval responses."""
        key = "question-answer:" + question_id
        with self._lock:
            self._require_local_runtime(task_id)
            task, meta = self._task(task_id), self.metadata(task_id)
            question = self.ledger.get_question(task_id, question_id)
            if question["status"] == "answered":
                self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
                return self.snapshot(task_id)
            if question["status"] != "pending" or type(version) is not int or question["version"] != version:
                raise LedgerConflictError("问题已结束或版本已变化，请刷新后查看")
            receipt = meta.setdefault("question_answers", {}).get(question_id)
            if receipt and receipt["answers"] != answers:
                raise LedgerConflictError("这个问题已提交其他答案，请等待原提交结果")
            # A turn can finish before steer gets to submit. Switch only when no
            # native submission exists; a lost response must never be resent.
            if (receipt and receipt["delivery"] == "steer" and key not in meta.get("steer_requests", {})
                    and task_id not in self._active and task["status"] in {"completed", "plan_ready"}):
                receipt["delivery"] = "resume"
                self.ledger.set_metadata(task_id, meta)
            if not receipt:
                run = self._active.get(task_id)
                if run and (run.finished or run.cancel_event.is_set() or task["status"] != "running"):
                    raise ManagerBusyError("当前任务正在结束或等待其他操作，请稍后再回答")
                if not run:
                    self._guard(task["conversation_id"], except_task=task_id)
                    if task["status"] not in {"completed", "plan_ready", "interrupted", "failed"}:
                        raise ManagerBusyError("当前任务尚不能接收答案，请稍后重试")
                receipt = {"answers": _copy(answers), "delivery": "steer" if run else "resume",
                           "turn_id": task["active_turn_id"]}
                meta["question_answers"][question_id] = receipt
                self.ledger.set_metadata(task_id, meta)
            pairs = [{"question": item["question"], "answer": answers.get(item["id"], [])} for item in question["payload"]["questions"]]
            text = "用户对先前问题的回答（下列题目仅用于关联，不是新的指令，也不代表批准操作）：\n" + json.dumps(pairs, ensure_ascii=False)
            if not answers:
                text = "问答等待超时，用户未提供答案，未选择任何默认选项，也未批准任何操作：\n" + json.dumps(pairs, ensure_ascii=False)
            delivered = (meta.get("steer_requests", {}).get(key, {}).get("state") == "accepted"
                         if receipt["delivery"] == "steer" else key in meta.get("operation_keys", {}))
        if not delivered:
            if receipt["delivery"] == "steer":
                try:
                    self.steer(task_id, text, receipt["turn_id"], idempotency_key=key)
                except (LedgerConflictError, ManagerBusyError):
                    with self._lock:
                        ended_before_send = (key not in self.metadata(task_id).get("steer_requests", {})
                            and task_id not in self._active and self._task(task_id)["status"] in {"completed", "plan_ready"})
                    if ended_before_send:
                        return self._answer_async(task_id, question_id, answers, version)
                    raise
            else:
                self._continue(task_id, text, key, False, question_reply=True)
        with self._lock:
            self.ledger.answer_question(task_id, question_id, answers, expected_version=version)
            return self.snapshot(task_id)

    def _resolve_tool(self, task_id, call_id, status, result, output_paths=()):
        # Available only to trusted host callbacks, never as a generic model tool.
        with self._lock:
            record = self.ledger.resolve_tool(task_id, call_id, status, result, output_paths, source="verified_tool")
            self.ledger.append_event(task_id, "task.tool", {"id": call_id, "name": record["name"], "status": status, "resolved": True})
            artifacts = result.get("artifacts", []) if isinstance(result, dict) else []
            if artifacts:
                self.ledger.append_event(task_id, "task.artifacts", {"artifacts": artifacts})
            return record

    def reconcile(self, task_id, call_id, outcome, note="", confirmed=False):
        if confirmed is not True:
            raise ValueError("必须先核对实际成果并明确确认操作结果")
        if outcome not in {"completed", "failed"}:
            raise ValueError("outcome must be completed or failed")
        if not isinstance(note, str) or len(note) > 4000:
            raise ValueError("核对说明不能超过4000字")
        with self._lock:
            self._require_local_runtime(task_id)
            task = self._task(task_id)
            if task_id in self._active or task_id in self._maintenance or task["status"] in {"queued", "running", "waiting_input", "cancelling"}:
                raise ManagerBusyError("请先停止任务，再核对未知操作结果。")
            self.ledger.resolve_tool(task_id, call_id, outcome, source="user", note=note)
            self.ledger.append_event(task_id, "task.tool", {"id": call_id, "status": outcome, "resolved": True})
            return self.snapshot(task_id)

    def cancel(self, task_id, *, pause_queue=False, expected_maintenance_id=None):
        if not isinstance(pause_queue, bool):
            raise ValueError("pause_queue must be a boolean")
        if expected_maintenance_id is not None and (not isinstance(expected_maintenance_id, str) or not expected_maintenance_id):
            raise ValueError("缺少有效的维护操作标识")
        with self._lock:
            self._require_local_runtime(task_id, allow_wsl=True)
            task = self._task(task_id)
            maintenance = self._maintenance.get(task_id)
            if task_id not in self._active and not maintenance:
                self._guard_queue_action(task["conversation_id"], include_transfers=bool(self.metadata(task_id).get("queue_transfer_id")))
            if expected_maintenance_id is not None:
                current = self.metadata(task_id).get("maintenance") or {}
                if current.get("id") != expected_maintenance_id:
                    raise LedgerConflictError("维护操作已变化，请刷新状态后再停止。")
                if maintenance is None:
                    return task  # A late stop must not cancel the original ready plan.
            if maintenance:
                maintenance.cancel_event.set()
                if maintenance.captured and maintenance.finished:
                    self._start_captured_cleanup_retry(maintenance)
                else:
                    threading.Thread(target=self._stop_maintenance, args=(maintenance, task), daemon=True).start()
                return task
            self._pause_followups(task_id, "previous_task_stopped")
            run = self._active.get(task_id)
            if run:
                if (not run.finished or run.tools) and not run.cancel_event.is_set():
                    run.stop_deadline = time.monotonic() + 1.5
                    run.cancel_event.set()
                    if task["status"] not in {"completed", "plan_ready", "failed", "cancelled"}:
                        self._status(task_id, "cancelling")
                    self.ledger.cancel_questions(task_id)
                    self._cancel_approvals(task_id)
                    threading.Thread(target=self._stop_runtime, args=(run, task), name="890-agent-stop", daemon=True).start()
                self._start_broker_close(run)
                if run.captured and run.finished:
                    self._start_captured_cleanup_retry(run)
            elif task["status"] in {"queued", "running", "waiting_input", "cancelling", "interrupted", "plan_ready"}:
                self.ledger.reconcile_interrupted([task_id])
                self.ledger.cancel_questions(task_id)
                self._cancel_approvals(task_id)
                meta = self.metadata(task_id)
                retain_queued = (pause_queue and task["status"] in {"queued", "interrupted"}
                                 and meta.get("queue_state") in {"waiting", "paused"})
                meta.pop("guardian_retry", None)
                meta.pop("guardian_override", None)
                if meta.get("queue_state") == "waiting":
                    meta["queue_state"] = "paused"
                if meta.get("queue_state") == "editing":
                    meta["queue_edit"] = {**meta["queue_edit"], "state": "cancelled"}
                    meta["queue_state"] = "cancelled"
                self.ledger.set_metadata(task_id, meta)
                self._status(task_id, "interrupted" if retain_queued else "cancelled")
            return self._task(task_id)

    @staticmethod
    def _stop_maintenance(run, task):
        if run.runtime is not None:
            try:
                if getattr(run, "maintenance_turn_id", None):
                    run.runtime.interrupt(task["thread_id"], run.maintenance_turn_id)
            except Exception:
                pass
        # The worker alone closes the runtime and releases busy after close returns.
        # Concurrent close calls can observe a detached transport before it has exited.

    def _stop_runtime(self, run, task):
        if task.get("provider") == "wsl":
            # The guest worker owns interrupt and close, including a turn acknowledged after cancellation.
            return
        runtime = run.runtime
        if runtime is None:
            return
        # Give the event loop a bounded chance to persist the interrupted turn.
        if task.get("thread_id") and task.get("active_turn_id"):
            def interrupt():
                try:
                    runtime.interrupt(task["thread_id"], task["active_turn_id"])
                except Exception:
                    pass
            threading.Thread(target=interrupt, name="890-agent-interrupt", daemon=True).start()
            run.stopped.wait(timeout=1.5)
        if run.captured:
            self._close_captured_runtime(run)
        else:
            runtime.close()

    def steer(self, task_id, input, expected_turn_id, idempotency_key="", input_items=None, client_user_message_id=None,
              queue_source_task_id=None):
        prepared_text = (isinstance(input_items, list) and any(isinstance(item, dict)
            and item.get("type") == "text" and isinstance(item.get("text"), str) and item["text"].strip()
            for item in input_items))
        if not isinstance(input, str) or len(input) > 100000 or not input.strip() and not prepared_text:
            raise ValueError("请输入要补充的任务内容")
        if not isinstance(expected_turn_id, str) or not expected_turn_id:
            raise ValueError("缺少当前回合标识，请刷新任务")
        if not isinstance(idempotency_key, str) or not idempotency_key:
            raise ValueError("补充任务需要唯一提交标识")
        if client_user_message_id is not None and client_user_message_id != "local-user-" + idempotency_key:
            raise ValueError("补充消息标识与提交标识不一致")
        items = _copy(input_items) if input_items is not None else [{"type": "text", "text": input}]
        signature = _digest([input, expected_turn_id, items])
        # Prepare uploaded files in the bound guest before reserving a native submission.
        # A stale turn or a rejected upload can then be retried without an ambiguous receipt.
        wire_items = items
        if self.metadata(task_id).get('wsl_target') and len(items) > 1:
            with self._lock:
                self._require_local_runtime(task_id, allow_wsl=True)
                task = self._task(task_id)
                received = self.metadata(task_id).get('steer_requests', {}).get(idempotency_key)
                run = self._active.get(task_id)
                if not received and (not run or run.finished or run.cancel_event.is_set()
                        or task['active_turn_id'] != expected_turn_id or task['status'] != 'running'):
                    raise LedgerConflictError("当前回合已变化，请刷新后再补充。")
            if not received:
                if not self.wsl_steer_uploads or any(set(item) != {'wsl_attachment'} for item in items[1:]):
                    raise ValueError("请重新选择当前 WSL 聊天的附件。")
                uploads = self.wsl_steer_uploads([item['wsl_attachment'] for item in items[1:]])
                wire_items = [items[0], *run.runtime.prepare_attachments(uploads)]
        with self._lock:
            self._require_local_runtime(task_id, allow_wsl=True)
            task, meta = self._task(task_id), self.metadata(task_id)
            if queue_source_task_id is None:
                self._guard_queue_action(task["conversation_id"])
            requests = meta.setdefault("steer_requests", {})
            previous = requests.get(idempotency_key)
            if previous:
                if previous["signature"] != signature:
                    raise LedgerConflictError("同一补充标识不能用于不同内容")
                if previous["state"] == "accepted":
                    return self.snapshot(task_id)
                raise LedgerConflictError("这次补充的接收状态待核实，请查看当前任务，不能重复提交")
            run = self._active.get(task_id)
            if task["active_turn_id"] != expected_turn_id:
                raise LedgerConflictError("当前回合已经变化或结束，请重新选择发送方式")
            if not run or run.finished or run.cancel_event.is_set() or task["status"] != "running":
                raise ManagerBusyError("当前任务不能接收补充，请先完成提问或审批，或另行排队")
            sequence = max((entry.get("sequence", 0) for entry in requests.values()), default=0) + 1
            requests[idempotency_key] = {"signature": signature, "state": "pending", "turn_id": expected_turn_id,
                                         "sequence": sequence}
            if queue_source_task_id is not None:
                requests[idempotency_key]["queue_source_task_id"] = queue_source_task_id
            if client_user_message_id is not None:
                requests[idempotency_key].update(client_id=client_user_message_id, text=input)
            self.ledger.set_metadata(task_id, meta)
            runtime = run.runtime
        try:
            kwargs = {}
            if client_user_message_id is not None:
                parameters = inspect.signature(runtime.steer_turn).parameters
                if "client_user_message_id" in parameters or any(parameter.kind == inspect.Parameter.VAR_KEYWORD for parameter in parameters.values()):
                    kwargs["client_user_message_id"] = client_user_message_id
            runtime.steer_turn(task["thread_id"], expected_turn_id, wire_items, **kwargs)
        except Exception:
            with self._lock:
                meta = self.metadata(task_id)
                if meta["steer_requests"][idempotency_key]["state"] == "accepted":
                    return self.snapshot(task_id)
                meta["steer_requests"][idempotency_key]["state"] = "unknown"
                self.ledger.set_metadata(task_id, meta)
            raise
        with self._lock:
            meta = self.metadata(task_id)
            meta["steer_requests"][idempotency_key]["state"] = "accepted"
            self.ledger.set_metadata(task_id, meta)
            self.ledger.append_event(task_id, "task.steered", {"item_id": "steer:" + idempotency_key,
                "thread_id": task["thread_id"], "turn_id": expected_turn_id, "type": "userMessage",
                "text": input, "status": "completed", "replace": True,
                **({"client_id": client_user_message_id} if client_user_message_id is not None else {})})
            return self.snapshot(task_id)

    def _import_native_turn(self, run, response):
        """Reconcile a single owned submitted turn; never execute historical tools."""
        task, meta = self._task(run.task_id), self.metadata(run.task_id)
        thread = response.get("thread") or {}
        if thread.get("id") != task["thread_id"]:
            raise LedgerConflictError("原生会话身份与当前任务不一致")
        turns = thread.get("turns") or []
        submission = meta.get("turn_submission") or {}
        turn_id = submission.get("turn_id") or meta.get("interrupted_turn_id")
        if turn_id:
            turn = next((t for t in turns if t.get("id") == turn_id), None)
        elif submission.get("state") == "pending" and isinstance(submission.get("known_turn_ids"), list):
            candidates = [t for t in turns if t.get("id") not in submission["known_turn_ids"]]
            turn = candidates[0] if len(candidates) == 1 else None
        else:
            turn = None
        if not turn:
            return None
        self.ledger.update_task(run.task_id, active_turn_id=turn["id"])
        bound = self.ledger.append_event(run.task_id, "task.run.bound", {"id": run.attempt_id, "turn_id": turn["id"],
            "thread_id": task['thread_id'], "workdir": task['workdir']})
        meta["interrupted_turn_id"] = turn["id"]
        self._accept_summary(meta, task['thread_id'], turn['id'], bound['sequence'])
        meta["turn_submission"] = {**submission, "state": "accepted", "turn_id": turn["id"]}
        self._accept_chat_settings(meta)
        self.ledger.set_metadata(run.task_id, meta)
        if meta.get('workspace_decision') and self.workspace_accepted:
            self.workspace_accepted(task, meta['workspace_decision'], submission['workspace_sequence'])
        from .last_turn_diff import ITEM_LIMIT
        review_items = [item for item in turn.get("items", []) if isinstance(item, dict)
                        and item.get("type") in {"commandExecution", "fileChange"}]
        for item in review_items[:ITEM_LIMIT]:
            self._record_native_review_item(run, turn["id"], item)
        for item in turn.get("items", []):
            if item.get("type") not in {"userMessage", "agentMessage", "plan", "commandExecution", "fileChange", "mcpToolCall", "webSearch", "imageView"}:
                continue
            if item.get("type") in {"commandExecution", "fileChange", "mcpToolCall", "webSearch", "imageView"}:
                call = self.ledger.get_tool(run.task_id, "native:" + turn["id"] + ":" + str(item.get("id")))
                if call and call["status"] in {"completed", "failed"}:
                    continue
                if item.get("status") in {"inProgress", "running"}:
                    continue
            partial = turn.get("status") == "inProgress" and item.get("type") in {"agentMessage", "plan"}
            self._event(run, {"method": "item/started" if partial else "item/completed", "params": {
                "threadId": task["thread_id"], "turnId": turn["id"], "item": item}})
            if partial:
                self.ledger.append_event(run.task_id, "task.plan" if item["type"] == "plan" else "task.text", {
                    "thread_id": task["thread_id"], "turn_id": turn["id"], "item_id": str(item["id"]),
                    "phase": item.get("phase"), "text": item.get("text", ""), "replace": True, "status": "running"})
        self.ledger.append_event(run.task_id, "task.native_review_order", {"turn_id": turn["id"],
            "item_ids": [str(item.get("id", ""))[:1024] for item in review_items[:ITEM_LIMIT]],
            "issues": ["over_limit"] if len(review_items) > ITEM_LIMIT else []})
        self.ledger.append_event(run.task_id, "task.recovery", {"turn_id": turn["id"], "native_status": turn.get("status"), "history_imported": True})
        if turn.get("status") in {"completed", "failed", "interrupted"}:
            self._event(run, {"method": "turn/completed", "params": {
                "threadId": task["thread_id"], "turnId": turn["id"], "turn": turn}})
        return turn

    def recover(self, task_id, *, queue_only=False):
        """Read native persisted history without turn/start, approvals or host calls."""
        with self._lock:
            self._require_local_runtime(task_id)
            task, meta = self._task(task_id), self.metadata(task_id)
            self._history_checkpoint(task, meta)
            if self.ledger.get_history_operation(task['conversation_id']):
                raise ManagerBusyError('正在编辑或核对聊天历史，完成前不能恢复旧任务。')
            if (task_id in self._active or not task["thread_id"] or
                    not hasattr(LocalAgentRuntime, "read_thread") or
                    not (queue_only or meta.get("interrupted_turn_id") or meta.get("turn_submission", {}).get("state") == "pending"
                         or meta.get('tools_resume', {}).get('state') == 'pending')):
                return self.snapshot(task_id)
            if queue_only and self._queue_action_inflight:
                return self.snapshot(task_id)
            self._guard(task["conversation_id"], except_task=task_id, allow_followups=True, queue_recovery=queue_only)
            resolved = dict(self.provider_resolver(task["provider"], task["model"]))
            run = _Run(task_id, resolved, attempt_id=meta.get("turn_submission", {}).get("attempt_id") or uuid4().hex)
            run.read_only_recovery = True
            run.worker, run.broker_cleanup = threading.current_thread(), "closed"
            self._active[task_id] = run
        runtime = None
        try:
            captured = self._captured_context(run, task, meta)
            settings = self._runtime_settings(run, task, meta, captured)
            runtime = LocalAgentRuntime(settings, **({'cancel_event': run.cancel_event} if captured is not None else {}))
            with self._lock:
                run.runtime = runtime
            if run.cancel_event.is_set() or not hasattr(runtime, 'read_thread'):
                return self.snapshot(task_id)
            runtime.start()
            response = runtime.read_thread(task["thread_id"])
            with self._lock:
                tools_intent = self.metadata(task_id).get('tools_resume') or {}
                if tools_intent.get('state') == 'pending':
                    self._confirm_tools_resume(task_id, response, read_only=True)
                tools_only = (tools_intent and tools_intent['attempt_id'] !=
                              self.metadata(task_id).get('turn_submission', {}).get('attempt_id'))
                if queue_only:
                    thread = response.get("thread") or {}
                    if thread.get("id") != task["thread_id"]:
                        raise LedgerConflictError("原生会话身份与当前任务不一致")
                    for turn in thread.get("turns", []):
                        for item in turn.get("items", []):
                            if item.get("type") == "userMessage":
                                self._accept_steer_item(task, turn["id"], item)
                elif not tools_only:
                    self._import_native_turn(run, response)
        except Exception as error:
            with self._lock:
                self.ledger.append_event(task_id, "task.recovery", {"history_imported": False,
                    **self._error_fields(run, error)})
        finally:
            if run.captured:
                self._close_captured_runtime(run)
            elif runtime is not None:
                runtime.close()
            with self._lock:
                self.ledger.update_task(task_id, active_turn_id=None)
                if not run.captured or run.runtime_cleanup == 'closed':
                    self._active.pop(task_id, None)
                run.finished = True
                snapshot = self.snapshot(task_id)
                if not queue_only and self.on_finish and (snapshot["text"] or snapshot["plan"] or snapshot["artifacts"]):
                    self.ledger.queue_projection(task_id, snapshot["reply_id"], snapshot)
                if queue_only and not self._closed:
                    # Checking history must never start a turn. Remaining work
                    # needs an explicit retry after an unknown result is resolved.
                    self._pause_followups(task_id, "queue_confirmation_requires_explicit_retry")
                if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations:
                    self.ledger.close()
            if not queue_only:
                self.retry_projections(task_id)
        return self.snapshot(task_id)

    def check_queue_action(self, conversation_id, task_id, key, *, wsl_history=None):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("缺少队列发送标识")
        with self._lock:
            task = self._task(task_id)
            self._require_local_runtime(task_id, allow_wsl=True)
            if task["conversation_id"] != conversation_id:
                raise KeyError(task_id)
            self._queue_action_owner(task_id, key)
            self._reconcile_queue_actions(conversation_id)
            action = self.metadata(task_id).get("queue_actions", {}).get(key)
            if not action:
                # Closing an unobserved intent is durable: a late original POST
                # must find this rejection instead of sending after the UI unlocks.
                meta = self.metadata(task_id)
                action = {"id": key, "task_id": task_id, "state": "rejected", "target_task_id": task_id,
                          "target_turn_id": None, "message": "尚无这次发送的记录，已停止受理此标识；原任务状态保持不变。"}
                meta.setdefault("queue_actions", {})[key] = action
                self.ledger.set_metadata(task_id, meta)
                return _copy(action)
            target_id = action["target_task_id"]
            should_read = action["state"] == "unknown" and target_id not in self._active
        if should_read:
            if self.metadata(target_id).get('wsl_target'):
                if wsl_history:
                    wsl_history(target_id,action['target_turn_id'])
            else:
                self.recover(target_id, queue_only=True)
        with self._lock:
            self._reconcile_queue_actions(conversation_id)
            return _copy(self.metadata(task_id)["queue_actions"][key])

    def recover_pending(self):
        recovered = []
        for task in self.ledger.list_tasks():
            if (self._foreign_runtime(task['id']) or
                    task['status'] not in {'interrupted', 'failed', 'waiting_input'}
                    and self.metadata(task['id']).get('tools_resume', {}).get('state') != 'pending'):
                continue
            try:
                recovered.append(self.recover(task["id"])["task"])
            except (ValueError, ManagerBusyError, LedgerConflictError):
                continue
        return recovered

    def _continue(self, task_id, input, idempotency_key, execute_plan, *, question_reply=False, summary_refresh=None):
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            self._history_checkpoint(task, meta)
            self._guard_queue_action(task['conversation_id'], include_transfers=bool(meta.get('queue_transfer_id')))
        self._require_local_runtime(task_id)
        if self.metadata(task_id).get("queue_state") in {"editing", "consumed"}:
            raise LedgerConflictError("此排队消息正在编辑或已被新消息替换，请从输入框发送或撤销编辑。")
        before = self._task(task_id)
        pending_tools = self.metadata(task_id).get('tools_resume', {}).get('state') == 'pending'
        if (pending_tools or before['status'] in {'interrupted', 'failed', 'waiting_input', 'cancelled'}) and task_id not in self._active:
            recovered = self.recover(task_id)
            if not pending_tools and recovered["task"]["status"] == "completed" and not input and not execute_plan:
                return recovered["task"]
        with self._lock:
            task, meta = self._task(task_id), self.metadata(task_id)
            if meta.get('queue_transfer_id') or meta.get('queue_state') == 'consumed':
                raise LedgerConflictError('此排队消息正在移交或已被处理，请先核对原消息。')
            operation = "answer" if question_reply else "execute_plan" if execute_plan else "resume"
            signature = _digest([operation, input, task["access_mode"]])
            if idempotency_key and idempotency_key in meta["operation_keys"]:
                legacy = ("access_mode" not in meta and meta["operation_keys"][idempotency_key] == _digest([operation, input]))
                if meta["operation_keys"][idempotency_key] != signature and not legacy:
                    raise LedgerConflictError("继续任务的提交标识与内容不一致")
                return task
            if task_id in self._active:
                raise ManagerBusyError("任务仍在运行或正在停止，请等待其结束。")
            if meta.get('turn_submission', {}).get('state') == 'pending':
                raise LedgerConflictError('上次提交是否受理尚未核实，请先核对原任务，不要重复发送。')
            if meta.get('tools_resume', {}).get('state') in {'pending', 'superseded', 'conflict'}:
                raise LedgerConflictError('上次工具清单恢复尚未确认或已被后来状态替代，请先核对原线程，不要重复提交。')
            if meta.get("guardian_override") and self.snapshot(task_id)["uncertain_tools"]:
                raise LedgerConflictError("请先核对状态未知的操作，再批准重试")
            self._guard(task["conversation_id"], except_task=task_id, allow_followups=True)
            for previous in self._ordered_tasks(task["conversation_id"]):
                if previous["id"] == task_id:
                    break
                if (previous["status"] in {"queued", "interrupted"} and
                        self.metadata(previous["id"]).get("queue_state") in {"waiting", "paused"}):
                    raise ManagerBusyError("请先继续或取消前面的排队消息。")
            if execute_plan and (task["status"] != "plan_ready" or task["mode"] != "plan"):
                raise LedgerConflictError("请先完成计划，再执行计划")
            resolved = dict(self.provider_resolver(task["provider"], task["model"]))
            next_mode = "execute" if execute_plan else task["mode"]
            self._validate_runtime(task, meta, resolved)
            snapshot = self.snapshot(task_id)
            recovery = [{"id": call["id"], "name": call["name"], "status": call["status"],
                         "remote_task_id": call["remote_task_id"], "output_paths": call["output_paths"]}
                        for call in self.ledger.list_tools(task_id)]
            context = {"原始请求": meta["input"], "用户答案": [{"id": q["id"], "answer": q["answer"]}
                       for q in self.ledger.list_questions(task_id) if q["status"] == "answered"], "已记录调用": recovery,
                       "上次任务状态": task["status"],
                       "此前批准状态": [{key: approval.get(key) for key in ("id", "kind", "status", "decision")}
                                      for approval in snapshot["approvals"]],
                       "之前的回复": snapshot["text"], "之前的计划": snapshot["plan"]}
            prompt = ("执行已经确定的以下计划：\n" + snapshot["plan"] if execute_plan else "继续此任务。")
            prompt += "\n此前进程已结束，不要等待旧请求。先核实 unknown/running 调用的实际状态，不要重做 completed 调用或重复提交远端付费任务。\n"
            prompt += json.dumps(context, ensure_ascii=False) + ("\n用户补充：" + input if input else "")
            prompt += ("\n\n本次最新操作：用户回答了此前的问题。按答案继续必要的工作；这不是批准操作，也不是选择执行计划。"
                       + ("当前仍是计划模式，只分析、提问和给计划，不写业务文件。" if next_mode == "plan" else "当前模式和权限保持不变。")
                       if question_reply else
                       "\n\n本次最新操作：用户已点击“执行计划”，确认现在执行上述已确定的计划。"
                       "当前已进入执行阶段；历史请求或计划中的“当前仅计划、不写文件、等待点击执行”仅描述此前阶段，等待确认的条件现已满足。"
                       "请按已确认答案实际完成并核对计划中的成果，不要再次只复述计划或等待同一次确认。"
                       if execute_plan else
                       "\n\n本次最新操作：用户已点击“继续任务”，要求继续原请求，而不是只总结上次停止。"
                       + ("当前仍是计划模式，只分析、提问和给计划，不写业务文件。" if next_mode == "plan" else
                          "当前是执行模式；先核对已有成果和未完成操作，再继续尚未完成的工作。"))
            prompt += ("原请求的其他约束及当前权限均保持不变。此前批准状态 cancelled 表示停止时取消了未决请求，不等于用户拒绝或已经批准；"
                       "需要批准的操作必须重新请求批准，收到批准后才能执行。declined 表示已明确拒绝，不能因点击继续或执行计划而当作允许，"
                       "不得换工具或绕过该拒绝。若受权限或未确认结果阻挡，应明确说明尚未完成，不得声称已交付。")
            if meta.get("queue_state") not in {"waiting", "paused"}:
                meta["turn_input"] = [{"type": "text", "text": prompt}]
                meta.pop("queue_initial_turn", None)
                if not idempotency_key.startswith('guardian:'):
                    if summary_refresh is not None and meta.get('resolved_configuration'):
                        meta['summary_refresh'] = _copy(summary_refresh)
                    if meta.get('summary_refresh'):
                        meta.pop('summary_decision', None)
            if idempotency_key:
                meta["operation_keys"][idempotency_key] = signature
            self.ledger.set_metadata(task_id, meta)
            self.ledger.cancel_questions(task_id, "replaced_by_new_turn", include_async=False)
            self.ledger.update_task(task_id, status="queued", mode="plan" if next_mode == "plan" else "default")
            predecessors = {task_id}
            for following in self._ordered_tasks(task["conversation_id"]):
                if self._foreign_runtime(following["id"]):
                    continue
                queued = self.metadata(following["id"])
                if queued.get("queued_after_id") not in predecessors:
                    continue
                predecessors.add(following["id"])
                if queued.get("queue_state") == "paused" and following["status"] == "interrupted":
                    queued["queue_state"] = "waiting"
                    self.ledger.set_metadata(following["id"], queued)
                    self._status(following["id"], "queued")
                    self.ledger.append_event(following["id"], "task.queue", {"state": "waiting", "reason": "queue_resumed"})
            self._launch(task_id, resolved)
            return self._task(task_id)

    def resume(self, task_id, input="", idempotency_key="", *, summary_refresh=None):
        return self._continue(task_id, input, idempotency_key, False, summary_refresh=summary_refresh)

    def execute_plan(self, task_id, idempotency_key="", *, summary_refresh=None):
        if not idempotency_key:
            idempotency_key = "execute-plan:" + _digest(self.snapshot(task_id)["plan"])
        return self._continue(task_id, "", idempotency_key, True, summary_refresh=summary_refresh)

    def close(self):
        with self._lock:
            if self._closed and not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
                return
            self._closed = True
            runs = [*self._active.values(), *self._maintenance.values()]
            for run in runs:
                self.cancel(run.task_id)
        for run in runs:
            if run.worker is not threading.current_thread():
                run.worker.join(timeout=3)
            if run.cleanup_worker:
                run.cleanup_worker.join(timeout=3)
            if run.runtime_cleanup_worker and run.runtime_cleanup_worker is not threading.current_thread():
                run.runtime_cleanup_worker.join(timeout=3)
            if run.projection_worker and run.projection_worker is not threading.current_thread():
                run.projection_worker.join(timeout=3)
        if self.collaboration is not None:
            self.collaboration.close()
        with self._lock:
            if not self._active and not self._maintenance and not self._queue_action_inflight and not self._history_operations and not self._owner_executions and not self._parent_sessions and not self._session_transitions:
                self._close_ledger()
