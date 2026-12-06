"""Answers to an MCP peer live on its original local tool call, outside native RPC."""
from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import threading

from . import mcp_elicitation
from .ledger import LedgerConflictError
from .mcp import McpCancelled


@dataclass
class Pending:
    call_id: str
    turn: str
    closed: threading.Event
    ready: threading.Event = field(default_factory=threading.Event)
    answer: dict | None = None


def verify_chat(service, owner, manager, task, conversation):
    if (task.get("provider") == "wsl" or conversation.get("archived") or conversation.get("wsl_target")
            or manager.metadata(task["id"]).get("wsl_target")):
        raise LedgerConflictError("请在原本机聊天中处理该 MCP 询问。")
    project = service._project_for_start(service.project_store(owner), conversation)
    if (project and service.workdir(project["path"]) != Path(task["workdir"]).resolve()
            and not service._workspace_turn_is_active(manager, conversation, task)):
        raise LedgerConflictError("原项目已变化，请在原项目中处理该 MCP 询问。")


def active(manager, task, run, question):
    if not run or run.finished or run.cancel_event.is_set() or manager._active.get(task["id"]) is not run:
        return False
    item = run.host_questions.get(question["id"])
    if not item or item.closed.is_set() or item.ready.is_set():
        return False
    call = manager.ledger.get_tool(task["id"], item.call_id)
    return bool(call and call["status"] == "running" and item.turn == task["active_turn_id"]
                and item.call_id == question["payload"].get("call_id") and task["provider"] != "wsl")


def request(manager, run, call_id, server, ident, params, closed):
    with manager._lock:
        task = manager._task(run.task_id)
        turn = task["active_turn_id"]
        call = manager.ledger.get_tool(run.task_id, call_id)
        if (manager._active.get(run.task_id) is not run or run.finished or run.cancel_event.is_set() or closed.is_set()
                or not turn or not task["thread_id"] or task["provider"] == "wsl" or task["mode"] != "execute"
                or not call or call["status"] != "running" or not call_id.startswith("host:" + turn + ":")):
            raise McpCancelled("原工具调用已经结束。", outcome_unknown=True)
        payload = mcp_elicitation.project({**params, "mode":params.get("mode","form"), "serverName":server, "turnId":turn})
        if payload["kind"] != mcp_elicitation.TYPE:
            raise ValueError("The MCP server cannot issue a native runtime authorization.")
        payload.update(source="host_mcp", call_id=call_id)
        key = hashlib.sha256(json.dumps([turn,call_id,server,ident], separators=(",",":")).encode()).hexdigest()
        qid = turn + ":host-mcp:" + key
        if manager.ledger.get_question(run.task_id, qid) is not None:
            raise McpCancelled("MCP 询问标识已使用。", outcome_unknown=True)
        manager.ledger.request_question(run.task_id, qid, payload)
        pending = run.host_questions[qid] = Pending(call_id,turn,closed)
        manager._status(run.task_id, "waiting_input")

    def finish(delivered):
        with manager._lock:
            if run.host_questions.pop(qid, None) is not pending:
                return
            question = manager.ledger.get_question(run.task_id,qid)
            if not question or question["status"] != "pending":
                return
            meta = manager.metadata(run.task_id)
            record = meta.get("sync_question_answers",{}).get(qid)
            if record:
                record["state"] = "resolved" if delivered else "unknown"
                manager.ledger.set_metadata(run.task_id,meta)
            if delivered and pending.answer is not None and not run.cancel_event.is_set():
                manager.ledger.answer_question(run.task_id,qid,pending.answer,expected_version=1)
            else:
                manager.ledger.resolve_question(run.task_id,qid)
            if manager._task(run.task_id)["status"] in ("running", "waiting_input"):
                manager._restore_running(run)

    while not pending.ready.wait(.1):
        if closed.is_set() or run.cancel_event.is_set() or run.finished:
            finish(False)
            raise McpCancelled("MCP 工具已取消或结束。", outcome_unknown=True)
    return pending.answer, finish


def answer(manager, task, question, response, version):
    tid, qid = task["id"], question["id"]
    if question["status"] == "answered":
        manager.ledger.answer_question(tid, qid, response, expected_version=version)
        return
    run = manager._active.get(tid)
    if question["status"] != "pending" or version != question["version"]:
        raise LedgerConflictError("原 MCP 工具已不在等待此问题。")
    pending = run.host_questions.get(qid) if run else None
    if pending and pending.answer is not None:
        if json.dumps(pending.answer, sort_keys=True) != json.dumps(response, sort_keys=True):
            raise LedgerConflictError("该询问已收到不同的答复。")
        return
    if not active(manager, task, run, question):
        raise LedgerConflictError("原 MCP 工具已不在等待此问题。")
    meta = manager.metadata(tid)
    if question["payload"]["mode"] == "url" and response["action"] == "accept" and meta.get("mcp_opened_urls",{}).get(qid) != version:
        raise LedgerConflictError("请先打开询问中的链接，再继续。")
    response = json.loads(json.dumps(response, allow_nan=False))
    meta.setdefault("sync_question_answers",{})[qid] = {"state":"submitted","version":version,"answers":response}
    manager.ledger.set_metadata(tid,meta)
    pending.answer = response
    pending.ready.set()
