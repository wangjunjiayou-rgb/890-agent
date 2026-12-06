"""Owner-bound sidebar receipts. Never replay an uncertain side effect."""
from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager, nullcontext
import copy
import hashlib
import json
import re
import sqlite3
import time

from fastapi import Request
from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError, foreign_runtime_home

HISTORY_MS = 60_000
PREPARE_MS = 300_000
RECEIPT_MS = 24 * 60 * 60_000
STOP_SECONDS = 10
BUSY = {"queued", "running", "waiting_input", "cancelling"}
INVERSE = {"pin", "archive", "section", "rename"}


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", value):
        raise ValueError("操作标识无效")
    return value


def _hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _revision(record, field="metadata_revision"):
    value = record.get(field, 0)
    if type(value) is not int or value < 0:
        raise LedgerConflictError("当前记录版本无效，请重新读取。")
    return value


def _metadata(conversation):
    return {"metadata_revision": _revision(conversation), "read_state_revision": _revision(conversation, "read_state_revision"),
            "pinned": bool(conversation.get("pinned", False)), "archived": bool(conversation.get("archived", False)),
            "unread": bool(conversation.get("unread", False)), "title": conversation.get("title", ""),
            "local_project": copy.deepcopy(conversation.get("local_project")),
            **({"title_edited": conversation["title_edited"]} if "title_edited" in conversation else {})}


def _tasks(service, owner, conversation_id, *, include_foreign=False):
    """Read an existing ledger without constructing/recovering a manager."""
    path = service.directory(owner) / "tasks.sqlite"
    rows = []
    if path.is_file():
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            with db:
                if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'").fetchone():
                    return {"ids": [], "running": [], "blocked": False, **({"foreign": False} if include_foreign else {})}
                for row in db.execute("SELECT t.id,t.status,t.active_turn_id,m.payload FROM tasks t LEFT JOIN task_metadata m ON m.task_id=t.id WHERE t.conversation_id=? ORDER BY t.id", (conversation_id,)):
                    meta = json.loads(row["payload"] or "{}")
                    blocked = (meta.get("turn_submission", {}).get("state") == "pending"
                               or meta.get("queue_edit", {}).get("state") == "editing"
                               or meta.get("queue_state") == "unknown"
                               or any(item.get("state") in {"pending", "sending", "unknown", "starting"} for item in meta.get("queue_actions", {}).values()))
                    rows.append({"id": row["id"], "status": row["status"], "turn_id": row["active_turn_id"],
                                 "maintenance_id": (meta.get("maintenance") or {}).get("id") if (meta.get("maintenance") or {}).get("status") == "running" else None,
                                 "foreign": foreign_runtime_home(meta.get("runtime_home")), "blocked": blocked})
    manager = service.managers.get(owner)
    active = set(manager._active) | set(manager._maintenance) if manager else set()
    return {**({"foreign": any(row["foreign"] for row in rows)} if include_foreign else {}),
            "ids": [row["id"] for row in rows],
            "running": [row for row in rows if row["status"] in BUSY or row["id"] in active],
            "blocked": any(row["blocked"] for row in rows) or bool(manager and
                conversation_id in getattr(manager, '_owner_executions', {}))}


@contextmanager
def _locked(service, owner):
    with service.lock:
        manager = service.managers.get(owner)
        with manager._lock if manager else nullcontext():
            with service.conversation_lock:
                yield manager


class SidebarActions:
    def __init__(self, service, clock=None):
        self.service = service
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.active = set()

    def _path(self, owner, identity):
        if not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{64}", identity):
            raise ValueError("操作标识无效")
        return self.service.directory(owner) / "sidebar-actions" / (identity + ".json")

    def _load(self, owner, identity):
        path = self._path(owner, identity)
        if not path.is_file():
            raise KeyError(identity)
        record = json.loads(path.read_text(encoding="utf-8"))
        if record.get("owner") != owner or record.get("action_id") != identity:
            raise LedgerConflictError("操作归属已变化。")
        if self.clock() > record["created_at"] + RECEIPT_MS:
            raise LedgerConflictError("操作记录已到期。")
        return record

    def _save(self, record):
        atomic_json(self._path(record["owner"], record["action_id"]), record)

    def _sidebar(self, owner):
        from .management_http import sidebar
        return sidebar(self.service, owner, internal=True)

    def _schedules(self, owner, cid):
        from .scheduler import followup_schedules
        return followup_schedules(self.service.directory(owner) / "tasks.sqlite", cid)

    def _public(self, record):
        fields = ("owner", "action_id", "request_id", "action", "value", "state", "revision", "expires_at", "confirmation", "created_section")
        result = {key: copy.deepcopy(record[key]) for key in fields if key in record}
        result["items"] = [{key: copy.deepcopy(item[key]) for key in ("conversation_id", "state", "message", "update", "effects") if key in item}
                           for item in record["items"]]
        direction = record.get("direction")
        position = "after" if direction == "undo" else "before"
        count = sum(item.get("position") == position and not item.get("uncertain") for item in record["items"])
        expiry = record.get("history_expires_at")
        uncertain = any(item.get("uncertain") for item in record["items"])
        result["undo"] = {"available": bool(not uncertain and direction and count and expiry and self.clock() <= expiry
                            and record["state"] == "committed" and not record.get("transition", {}).get("state") == "pending"),
                          "direction": direction, "count": count if direction else 0, "expires_at": expiry}
        if record.get("transition"):
            change = record["transition"]
            result["transition"] = {key: change[key] for key in ("request_id", "direction", "state")}
            result["transition"]["items"] = [{key: copy.deepcopy(item[key]) for key in ("conversation_id", "state", "message", "update", "effects") if key in item}
                                               for item in change["items"]]
        if record.get("section_creation"):
            result["section_creation"] = {"state": record["section_creation"]["state"]}
        return result

    def prepare(self, owner, data):
        if set(data) != {"request_id", "conversation_ids", "action", "value"}:
            raise ValueError("批量操作包含不支持的字段")
        request_id = _key(data["request_id"])
        ids, action, value = data["conversation_ids"], data["action"], data["value"]
        if (not isinstance(ids, list) or not ids or len(ids) > 1000
                or any(not isinstance(cid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", cid) for cid in ids)
                or len(set(ids)) != len(ids)):
            raise ValueError("请选择有效且不重复的聊天")
        if not isinstance(action, str) or action not in {"read", "pin", "archive", "project", "section", "rename"}:
            raise ValueError("不支持此批量操作")
        if action in {"read", "pin", "archive"} and type(value) is not bool:
            raise ValueError("操作值必须是布尔值")
        if action == "rename" and (len(ids) != 1 or not isinstance(value, str) or not value.strip() or len(value.strip()) > 80):
            raise ValueError("重命名仅支持一个聊天及 1–80 字名称")
        if action == "rename":
            value = value.strip()
        create = action == "section" and isinstance(value, dict)
        if create and (set(value) != {"create_name"} or not isinstance(value["create_name"], str)
                       or not value["create_name"].strip() or len(value["create_name"].strip()) > 80):
            raise ValueError("分组名称应为 1–80 个字符")
        if action in {"project", "section"} and not create and value is not None and (not isinstance(value, str) or not value):
            raise ValueError("请选择有效目标")
        identity = _hash([owner, request_id])
        request = {**data, "value": value}
        with _locked(self.service, owner):
            path = self._path(owner, identity)
            if path.exists():
                record = self._load(owner, identity)
                if record["request"] != request:
                    raise LedgerConflictError("此操作标识已用于其他内容。")
                return self._public(record)
            sidebar = self._sidebar(owner)
            if action == "section" and not create and value is not None and value not in {item["id"] for item in sidebar["sections"]}:
                raise KeyError(value)
            target = self.service.project_store(owner).get(value) if action == "project" and value is not None else None
            target_identity = None
            if target:
                info = self.service.workdir(target["path"]).stat()
                target_identity = [info.st_dev, info.st_ino]
            items = []
            for cid in ids:
                conversation = self.service.n["load_conversation"](owner, cid)
                tasks = _tasks(self.service, owner, cid)
                plans = self._schedules(owner, cid) if action == "archive" and value else []
                items.append({"conversation_id": cid, "state": "prepared", "before": _metadata(conversation),
                              "tasks": tasks, "schedules": plans,
                              "section_before": sidebar.get("conversation_sections", {}).get(cid),
                              "effects": {"stopped_task_ids": [], "deleted_schedule_ids": []}})
            running = sum(len(item["tasks"]["running"]) for item in items)
            schedules = sum(len(item["schedules"]) for item in items)
            mode = "apply"
            if action == "archive" and value:
                mode = ("stop_" if running else "") + ("remove_schedules_" if schedules else "") + "archive"
            stamp = self.clock()
            record = {"owner": owner, "action_id": identity, "request_id": request_id, "request": request,
                      "action": action, "value": value, "target": target, "target_identity": target_identity, "state": "prepared", "revision": 1,
                      "created_at": stamp, "expires_at": stamp + PREPARE_MS, "items": items,
                      "section_revision": sidebar["revision"],
                      "confirmation": {"mode": mode, "conversation_count": len(ids), "running_count": running, "schedule_count": schedules}}
            self._save(record)
            return self._public(record)

    def _proof(self, record, item, operation):
        current = self.service.n["load_conversation"](record["owner"], item["conversation_id"])
        read = record["action"] == "read"
        marker = current.get("sidebar_read_operation" if read else "sidebar_operation")
        if marker != {"id": operation, "revision": _revision(current, "read_state_revision" if read else "metadata_revision")}:
            return None
        if record["action"] == "section":
            side = self._sidebar(record["owner"])
            if side.get("action_operations", {}).get(item["conversation_id"], {}).get("id") != operation:
                return None
        return _metadata(current)

    def _effects(self, record, item, operation):
        """Recover only exact durable identities, never values that happen to match."""
        from .scheduler import deletion_receipt
        effects = copy.deepcopy(item["effects"])
        if any(attempt.get("state") == "pending" for attempt in item.get("stop_attempts", {}).values()):
            effects["stop_result_unknown"] = True
        for plan in item["schedules"]:
            proof = deletion_receipt(self.service.directory(record["owner"]) / "tasks.sqlite",
                _hash([record["action_id"], item["conversation_id"], plan["id"]]), plan["id"],
                expected_revision=plan["revision"], expected_device_id=plan["device_id"])
            if proof and plan["id"] not in effects["deleted_schedule_ids"]:
                effects["deleted_schedule_ids"].append(plan["id"])
        current = self.service.n["load_conversation"](record["owner"], item["conversation_id"])
        if current.get("sidebar_operation", {}).get("id") == operation:
            effects["metadata_changed"] = True
        if record["action"] == "section":
            if self._sidebar(record["owner"]).get("action_operations", {}).get(item["conversation_id"], {}).get("id") == operation:
                effects["section_changed"] = True
        return effects

    def _begin_write(self, record, cid, operation, section_target=None, *, causal=None, section_input=None):
        latest = self._load(record["owner"], record["action_id"])
        entries = latest["transition"]["items"] if latest.get("transition", {}).get("state") == "pending" else latest["items"]
        entry = next(row for row in entries if row["conversation_id"] == cid)
        entry.update(write_started=True, operation_id=operation)
        if causal:
            entry["causal"] = causal
        if record["action"] == "section":
            entry["section_target"] = section_target
            if latest.get("transition", {}).get("state") != "pending":
                entry["section_before_revision"] = section_input
                entry["section_after_revision"] = section_input + 1
        self._save(latest)

    def _causal_edges(self, owner, cid=None, pending=None):
        """Only committed inverse receipts can equate historical metadata states."""
        edges = {}
        directory = self.service.directory(owner) / "sidebar-actions"
        for path in directory.glob("*.json"):
            record = json.loads(path.read_text(encoding="utf8"))
            if record.get("owner") != owner or self.clock() > record["created_at"] + RECEIPT_MS:
                continue
            changes = [row.get("result", {}) for row in record.get("transitions", {}).values()]
            changes.append(record.get("transition", {}))
            if pending and record["action_id"] == pending["action_id"] and (owner, record["action_id"]) in self.active:
                # Earlier confirmed members of this same in-flight group are
                # needed to prove its final restoration; never another action.
                changes.append({**pending["transition"], "state": "committed"})
            for change in changes:
                if change.get("state") != "committed":
                    continue
                for row in change.get("items", []):
                    if row.get("state") != "succeeded" or (cid is not None and row["conversation_id"] != cid):
                        continue
                    edge = row.get("causal", {}).get("metadata" if cid is not None else "section")
                    if not edge:
                        continue
                    source, target, result = (edge.get(key) for key in ("input", "restored", "result"))
                    if not all(type(value) is int and value >= 0 for value in (source, target, result)) or result != source + 1 or target >= result:
                        continue
                    if cid is not None and row.get("update", {}).get("metadata_revision") != result:
                        continue
                    value = {"restored": target, "operation": row["operation_id"]}
                    if result in edges and edges[result] != value:
                        raise LedgerConflictError("撤销历史证明不一致。")
                    edges[result] = value
        if cid is not None:
            from .project_actions import metadata_edges
            for revision, value in metadata_edges(self.service, owner, cid, self.clock()).items():
                if revision in edges and edges[revision] != value:
                    raise LedgerConflictError("撤销历史证明不一致。")
                edges[revision] = value
        from .sidebar_placements import causal_edges
        for revision, value in causal_edges(self.service, owner, cid, self.clock()).items():
            if revision in edges and edges[revision] != value:
                raise LedgerConflictError("撤销历史证明不一致。")
            edges[revision] = value
        return edges

    def _same_causal_revision(self, owner, expected, current, marker, cid=None, pending=None):
        if expected == current:
            return True
        edges = self._causal_edges(owner, cid, pending)
        if current not in edges or marker != {"id": edges[current]["operation"], "revision": current}:
            return False
        def origin(revision):
            visited = set()
            while revision in edges:
                if revision in visited:
                    raise LedgerConflictError("撤销历史证明循环。")
                visited.add(revision)
                revision = edges[revision]["restored"]
            return revision
        return origin(expected) == origin(current)

    def _recover(self, record):
        if record["state"] != "pending" and record.get("transition", {}).get("state") != "pending":
            return
        transitioning = record.get("transition", {}).get("state") == "pending"
        creation = record.get("section_creation")
        if creation and creation["state"] == "pending":
            side = self._sidebar(record["owner"])
            if side.get("section_creation") == {"id": record["action_id"], "section": creation["section"]}:
                creation["state"] = "succeeded"
                record["created_section"] = creation["section"]
                record["section_revision"] = side["revision"]
            else:
                creation["state"] = "unknown"
        pending = record["transition"]["items"] if transitioning else record["items"]
        for entry in pending:
            if entry["state"] not in {"pending", "prepared"}:
                continue
            item = next(item for item in record["items"] if item["conversation_id"] == entry["conversation_id"])
            proof = None
            if entry["state"] == "pending":
                try:
                    proof = self._proof(record, item, entry["operation_id"])
                    item["effects"] = self._effects(record, item, entry["operation_id"])
                except Exception:
                    pass
            if proof is not None:
                entry.update(state="succeeded", update={"id": item["conversation_id"], **proof})
                item["expected"] = proof
                if not transitioning:
                    item["after"] = proof
                if record["action"] == "section":
                    item["section_expected"] = entry.get("section_target")
                    if not transitioning:
                        item["section_after"] = entry.get("section_target")
                item["position"] = ("before" if record["transition"]["direction"] == "undo" else "after") if transitioning else "after"
            else:
                entry.update(state="unknown" if entry["state"] == "pending" else "failed", message="操作结果未能确认；不会自动重试。")
                item["uncertain"] = entry["state"] == "unknown"
        if transitioning:
            record["transition"]["state"] = "committed"
            record.setdefault("transitions", {}).setdefault(record["transition"]["request_id"], {})["result"] = copy.deepcopy(record["transition"])
        record["state"] = "committed"
        self._finish_history(record, refresh=False)
        record["revision"] += 1
        self._save(record)

    def receipt(self, owner, identity):
        with _locked(self.service, owner):
            record = self._load(owner, identity)
            if (owner, identity) not in self.active:
                self._recover(record)
            return self._public(record)

    def _update_item(self, owner, identity, cid, **changes):
        with self.service.lock:
            record = self._load(owner, identity)
            item = next(item for item in record["items"] if item["conversation_id"] == cid)
            item.update(copy.deepcopy(changes))
            self._save(record)

    def _finish_history(self, record, refresh=True):
        positions = [item.get("position") for item in record["items"] if item.get("position")]
        if record["action"] in INVERSE and positions:
            record["direction"] = "redo" if all(value == "before" for value in positions) else "undo"
            if record["direction"] == "redo" and record.get("redo_invalidated"):
                record["direction"] = None
            if refresh:
                record["history_expires_at"] = self.clock() + HISTORY_MS
        else:
            record["direction"] = None

    def _invalidate_redo(self, owner, current):
        from .project_actions import invalidate_redo
        invalidate_redo(self.service, owner, current)
        from .sidebar_placements import invalidate_redo as invalidate_placements
        invalidate_placements(self.service, owner, current)
        directory = self._path(owner, current).parent
        for path in directory.glob("*.json"):
            if path.stem == current:
                continue
            record = json.loads(path.read_text(encoding="utf-8"))
            if record.get("owner") == owner and any(item.get("position") == "before" for item in record["items"]):
                record["redo_invalidated"] = True
                if record.get("direction") == "redo":
                    record["direction"] = None
                    record["history_expires_at"] = 0
                    record["revision"] += 1
                self._save(record)

    def perform(self, owner, identity, data):
        if set(data) != {"confirmation"}:
            raise ValueError("只接受此次操作的确认模式")
        with self.service.lock:
            record = self._load(owner, identity)
            if data["confirmation"] != record["confirmation"]["mode"]:
                raise LedgerConflictError("确认内容已变化，请重新准备。")
            if record["state"] != "prepared":
                return self.receipt(owner, identity)
            if self.clock() > record["expires_at"]:
                raise LedgerConflictError("确认已到期，请重新准备。")
            record["state"] = "pending"
            record["history_expires_at"] = self.clock() + HISTORY_MS
            record["revision"] += 1
            self._invalidate_redo(owner, identity)
            self._save(record)
            self.active.add((owner, identity))
        try:
            creation_failed = False
            if record["action"] == "section" and isinstance(record["value"], dict):
                try:
                    self._create_section(record)
                except Exception:
                    # A create failure cannot authorize any of the moves.
                    creation_failed = True
            ids = [] if creation_failed else [item["conversation_id"] for item in record["items"]]
            if record["action"] == "section":
                ids.reverse()
            if record["action"] in {"project", "section"}:
                for cid in ids:
                    self._perform_item(owner, identity, cid)
            else:
                with ThreadPoolExecutor(max_workers=8, thread_name_prefix="sidebar-action") as pool:
                    list(pool.map(lambda cid: self._perform_item(owner, identity, cid), ids))
        finally:
            with self.service.lock:
                record = self._load(owner, identity)
                self.active.discard((owner, identity))
                self._recover(record)
                record["state"] = "committed"
                self._finish_history(record, refresh=any(item["state"] == "succeeded" for item in record["items"]))
                record["revision"] += 1
                self._save(record)
        return self.receipt(owner, identity)

    def _create_section(self, record):
        with self.service.lock:
            sidebar = self._sidebar(record["owner"])
            if sidebar["revision"] != record["section_revision"]:
                raise LedgerConflictError("侧栏分组已变化，请重新准备。")
            section = {"id": "group-" + record["action_id"][:24], "name": record["value"]["create_name"].strip(), "collapsed": False}
            if len(sidebar["sections"]) >= 100:
                raise ValueError("分组数量过多")
            record["section_creation"] = {"state": "pending", "section": section}
            self._save(record)
            sidebar["sections"].append(section)
            sidebar["revision"] += 1
            sidebar["section_creation"] = {"id": record["action_id"], "section": section}
            atomic_json(self.service.directory(record["owner"]) / "sidebar.json", sidebar)
            record["created_section"] = section
            record["section_creation"]["state"] = "succeeded"
            record["section_revision"] = sidebar["revision"]
            self._save(record)

    def _perform_item(self, owner, identity, cid):
        operation = _hash([identity, cid, "perform"])
        self._update_item(owner, identity, cid, state="pending", operation_id=operation)
        with self.service.lock:
            record = self._load(owner, identity)
            item = next(item for item in record["items"] if item["conversation_id"] == cid)
        try:
            if record["action"] == "archive" and record["value"]:
                self._stop_for_archive(record, item)
            result, changed = self._mutate(record, item, item["before"], record["value"], operation)
            self._update_item(owner, identity, cid, state="succeeded" if changed else "unchanged", update={"id": cid, **result},
                              after=result, expected=result, **({"position": "after"} if changed else {}))
        except Exception as error:
            try:
                with _locked(self.service, owner):
                    proof = self._proof(record, item, operation)
            except Exception:
                proof = None
            if proof is not None:
                extra = {}
                if record["action"] == "section":
                    latest = self._load(owner, identity)
                    written = next(row for row in latest["items"] if row["conversation_id"] == cid)
                    extra = {"section_after": written.get("section_target"), "section_expected": written.get("section_target")}
                self._update_item(owner, identity, cid, state="succeeded", update={"id": cid, **proof}, after=proof, expected=proof, position="after", **extra)
            else:
                conflict = isinstance(error, (LedgerConflictError, KeyError)) or type(error).__name__ in {"ManagerBusyError", "WorkspaceConflict"}
                uncertain = not conflict and not isinstance(error, ValueError)
                with _locked(self.service, owner):
                    latest = self._load(owner, identity)
                    latest_item = next(row for row in latest["items"] if row["conversation_id"] == cid)
                    try:
                        effects = self._effects(record, latest_item, operation)
                    except Exception:
                        effects = latest_item["effects"]
                self._update_item(owner, identity, cid, state="conflict" if conflict else "unknown" if uncertain else "failed", uncertain=uncertain,
                    effects=effects, message="状态已变化，请重新准备。" if conflict else "未能确认完整操作结果；不会自动重试。")

    def _stop_for_archive(self, record, item):
        owner, cid = record["owner"], item["conversation_id"]
        with _locked(self.service, owner) as manager:
            current = self.service.n["load_conversation"](owner, cid)
            tasks = _tasks(self.service, owner, cid)
            if _revision(current) != item["before"]["metadata_revision"] or tasks != item["tasks"] or self._schedules(owner, cid) != item["schedules"]:
                raise LedgerConflictError("归档范围已变化。")
            if tasks["blocked"] or any(task["foreign"] for task in tasks["running"]):
                raise LedgerConflictError("先核对当前任务的执行结果。")
        effects = copy.deepcopy(item["effects"])
        stop_attempts = {}
        for plan in item["schedules"]:
            store = self.service.schedules().store(owner)
            store.delete(plan["id"], expected_revision=plan["revision"], expected_device_id=plan["device_id"],
                         operation_id=_hash([record["action_id"], cid, plan["id"]]))
            effects["deleted_schedule_ids"].append(plan["id"])
            self._update_item(owner, record["action_id"], cid, effects=effects)
        if tasks["running"]:
            if manager is None:
                raise LedgerConflictError("执行状态尚未核对，请先打开任务核对结果。")
            for task in tasks["running"]:
                with _locked(self.service, owner):
                    current_tasks = _tasks(self.service, owner, cid)
                    if (current_tasks["ids"] != tasks["ids"] or current_tasks["blocked"]
                            or _revision(self.service.n["load_conversation"](owner, cid)) != item["before"]["metadata_revision"]):
                        raise LedgerConflictError("停止范围已变化，请重新确认。")
                    current_task = next((row for row in current_tasks["running"] if row["id"] == task["id"]), None)
                    if current_task is None:
                        continue
                    if any(current_task[key] != task[key] for key in ("turn_id", "maintenance_id", "foreign")):
                        raise LedgerConflictError("当前执行轮次已变化，请重新确认。")
                    stop_attempts[task["id"]] = {"state": "pending", "turn_id": task["turn_id"], "maintenance_id": task["maintenance_id"]}
                    self._update_item(owner, record["action_id"], cid, stop_attempts=stop_attempts)
                    manager.cancel(task["id"], pause_queue=True, **({"expected_maintenance_id": task["maintenance_id"]} if task["maintenance_id"] else {}))
                    stop_attempts[task["id"]]["state"] = "requested"
                    effects.setdefault("stop_requested_task_ids", []).append(task["id"])
                    self._update_item(owner, record["action_id"], cid, effects=effects, stop_attempts=stop_attempts)
            deadline = time.monotonic() + STOP_SECONDS
            while True:
                with manager._lock:
                    remaining = [task["id"] for task in tasks["running"] if task["id"] in manager._active or task["id"] in manager._maintenance]
                if not remaining:
                    break
                if time.monotonic() >= deadline:
                    raise LedgerConflictError("停止尚未完成，暂不能归档。")
                time.sleep(.025)
            with manager._lock:
                for task_id in effects.get("stop_requested_task_ids", []):
                    result = manager.ledger.get_task(task_id)
                    meta = manager.metadata(task_id)
                    if result["status"] == "cancelled" or (result["status"] == "interrupted" and meta.get("queue_state") == "paused"):
                        effects["stopped_task_ids"].append(task_id)
            self._update_item(owner, record["action_id"], cid, effects=effects)

    def _mutate(self, record, item, expected, value, operation, *, section=None, pinned=None, transition=False, desired=None):
        owner, cid, action = record["owner"], item["conversation_id"], record["action"]
        with _locked(self.service, owner) as manager:
            current = self.service.n["load_conversation"](owner, cid)
            field = "read_state_revision" if action == "read" else "metadata_revision"
            if _revision(current, field) != expected[field]:
                comparable = lambda data: {key: value for key, value in data.items() if key not in {"metadata_revision", "read_state_revision", "unread"}}
                if (not transition or comparable(_metadata(current)) != comparable(expected)
                        or not self._same_causal_revision(owner, expected[field], _revision(current, field), current.get("sidebar_operation"), cid)):
                    raise LedgerConflictError("聊天信息已改变。")
                expected = _metadata(current)
            if action in {"archive", "project"}:
                tasks = _tasks(self.service, owner, cid)
                if tasks["running"] or tasks["blocked"]:
                    raise LedgerConflictError("聊天仍在执行或核对结果。")
                if manager:
                    manager._guard(cid)
                else:
                    from .conversation_delete_journal import check_disk
                    check_disk(self.service.directory(owner), cid)
                if action == "archive" and value:
                    if self._schedules(owner, cid) or (not transition and tasks["ids"] != item["tasks"]["ids"]):
                        raise LedgerConflictError("出现新的任务或计划，请重新确认。")
            if action == "project":
                if current.get("local_project") == record["target"]:
                    return _metadata(current), False
                result = self.service.bind_project(owner, cid, value, expected_metadata_revision=expected[field],
                                                  expected_target=record["target"], expected_target_identity=record.get("target_identity"), operation_id=operation)
                return _metadata(result["conversation"]), True
            changes = {"read": {"unread": not value}, "pin": {"pinned": value}, "archive": {"archived": value},
                       "rename": {"title": value, "title_edited": True}}.get(action, {})
            if action == "rename" and transition:
                if "title_edited" in desired:
                    changes["title_edited"] = desired["title_edited"]
                else:
                    changes.pop("title_edited")
            sidebar = None
            causal = {"metadata": {"input": _revision(current), "restored": desired["metadata_revision"], "result": _revision(current) + 1}} if transition else None
            if action == "section":
                sidebar = self._sidebar(owner)
                latest = self._load(owner, record["action_id"])
                if sidebar["revision"] != latest["section_revision"]:
                    if not transition or not self._same_causal_revision(owner, latest["section_revision"], sidebar["revision"], sidebar.get("sidebar_operation")):
                        raise LedgerConflictError("侧栏分组已变化。")
                target = section if transition else (record.get("created_section", {}).get("id") or value)
                if target is not None and target not in {"pinned", *(entry["id"] for entry in sidebar["sections"])}:
                    raise LedgerConflictError("目标分组已变化。")
                mapping = sidebar.setdefault("conversation_sections", {})
                before_target = item["section_before"] if not transition else item.get("section_expected")
                if mapping.get(cid) != before_target:
                    raise LedgerConflictError("聊天分组已变化。")
                changes["pinned"] = pinned if transition else False
                if mapping.get(cid) == target and bool(current.get("pinned")) == changes["pinned"]:
                    return _metadata(current), False
                if target is None:
                    mapping.pop(cid, None)
                else:
                    mapping[cid] = target
                sidebar["revision"] += 1
                sidebar.setdefault("action_operations", {})[cid] = {"id": operation, "revision": sidebar["revision"]}
                sidebar["sidebar_operation"] = {"id": operation, "revision": sidebar["revision"]}
                if transition:
                    undo = record["transition"]["direction"] == "undo"
                    source = item.get("section_after_revision" if undo else "section_before_revision")
                    restored = item.get("section_before_revision" if undo else "section_after_revision")
                    if type(source) is int and type(restored) is int and self._same_causal_revision(owner, source, sidebar["revision"] - 1, self._sidebar(owner).get("sidebar_operation"), pending=latest):
                        causal["section"] = {"input": sidebar["revision"] - 1, "restored": restored, "result": sidebar["revision"]}
            elif (all(current.get(key, False if isinstance(val, bool) else None) == val for key, val in changes.items())
                  and not (action == "rename" and transition and "title_edited" not in desired and "title_edited" in current)):
                return _metadata(current), False
            current.update(changes)
            if action == "rename" and transition and "title_edited" not in desired:
                current.pop("title_edited", None)
            current[field] = expected[field] + 1
            current["sidebar_read_operation" if action == "read" else "sidebar_operation"] = {"id": operation, "revision": current[field]}
            if action != "read":
                current["updated_at"] = self.clock()
            self._begin_write(record, cid, operation, target if sidebar is not None else None,
                              causal=causal, section_input=sidebar["revision"] - 1 if sidebar is not None else None)
            atomic_json(self.service.n["conversation_path"](owner, cid), current)
            if sidebar is not None:
                atomic_json(self.service.directory(owner) / "sidebar.json", sidebar)
                latest = self._load(owner, record["action_id"])
                latest["section_revision"] = sidebar["revision"]
                selected = next(row for row in latest["items"] if row["conversation_id"] == cid)
                selected["section_expected"] = target
                selected["section_after"] = target if not transition else selected.get("section_after")
                self._save(latest)
            return _metadata(current), True

    def transition(self, owner, identity, data):
        if set(data) != {"request_id", "revision", "direction"} or not isinstance(data["direction"], str) or data["direction"] not in {"undo", "redo"} or type(data["revision"]) is not int:
            raise ValueError("撤销请求格式无效")
        key = _key(data["request_id"])
        with self.service.lock:
            record = self._load(owner, identity)
            previous = record.get("transitions", {}).get(key)
            if previous:
                if previous["request"] != data:
                    raise LedgerConflictError("此撤销标识已用于其他内容。")
                return self.receipt(owner, identity)
            available = self._public(record)["undo"]
            if ((owner, identity) in self.active or not available["available"] or record["revision"] != data["revision"]
                    or available["direction"] != data["direction"]):
                raise LedgerConflictError("撤销记录已变化或到期。")
            position = "after" if data["direction"] == "undo" else "before"
            selected = [item for item in record["items"] if item.get("position") == position and not item.get("uncertain")]
            if record["action"] == "section" and data["direction"] == "redo":
                selected.reverse()
            transition = {"request_id": key, "direction": data["direction"], "state": "pending",
                          "items": [{"conversation_id": item["conversation_id"], "state": "prepared"} for item in selected]}
            record["transition"] = transition
            record.setdefault("transitions", {})[key] = {"request": data}
            record["revision"] += 1
            self._save(record)
            self.active.add((owner, identity))
        try:
            for item in selected:
                operation = _hash([identity, key, item["conversation_id"]])
                with self.service.lock:
                    record = self._load(owner, identity)
                    entry = next(row for row in record["transition"]["items"] if row["conversation_id"] == item["conversation_id"])
                    entry.update(state="pending", operation_id=operation)
                    self._save(record)
                desired = item["before"] if data["direction"] == "undo" else item["after"]
                value = desired.get({"pin": "pinned", "archive": "archived", "rename": "title"}.get(record["action"]))
                try:
                    section = item["section_before"] if data["direction"] == "undo" else item.get("section_after")
                    result, _ = self._mutate(record, item, item["expected"], value, operation, section=section, pinned=desired["pinned"], transition=True, desired=desired)
                    outcome = {"state": "succeeded", "update": {"id": item["conversation_id"], **result}}
                except Exception as error:
                    with _locked(self.service, owner):
                        try:
                            result = self._proof(record, item, operation)
                            effects = self._effects(record, item, operation)
                        except Exception:
                            result, effects = None, item["effects"]
                    if result is not None:
                        outcome = {"state": "succeeded", "update": {"id": item["conversation_id"], **result}, "effects": effects}
                    else:
                        known = isinstance(error, (LedgerConflictError, ValueError, KeyError)) or type(error).__name__ in {"ManagerBusyError", "WorkspaceConflict"}
                        outcome = {"state": "conflict" if known else "unknown", "effects": effects,
                                   "message": "此项已变化，未能撤销；其余成功项保留。" if known else "未能确认撤销结果；不会自动重试。"}
                with self.service.lock:
                    record = self._load(owner, identity)
                    entry = next(row for row in record["transition"]["items"] if row["conversation_id"] == item["conversation_id"])
                    entry.update(outcome)
                    if outcome["state"] == "succeeded":
                        row = next(row for row in record["items"] if row["conversation_id"] == item["conversation_id"])
                        row.update(expected=result, position="before" if data["direction"] == "undo" else "after")
                    elif outcome["state"] == "unknown":
                        next(row for row in record["items"] if row["conversation_id"] == item["conversation_id"])["uncertain"] = True
                    self._save(record)
        finally:
            with self.service.lock:
                self.active.discard((owner, identity))
                record = self._load(owner, identity)
                self._recover(record)
                record["transition"]["state"] = "committed"
                self._finish_history(record, refresh=any(item["state"] == "succeeded" for item in record["transition"]["items"]))
                record["revision"] += 1
                self._save(record)
        return self.receipt(owner, identity)


def install_routes(router, service, user, body, converted):
    actions = SidebarActions(service)
    @router.post("/sidebar/actions/prepare")
    async def prepare(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.prepare, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/sidebar/actions/{identity}/perform")
    async def perform(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.perform, owner, identity, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/sidebar/actions/{identity}")
    async def receipt(request: Request, identity: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(actions.receipt, owner, identity)
        except Exception as error:
            raise converted(error) from None

    @router.post("/sidebar/actions/{identity}/transition")
    async def transition(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.transition, owner, identity, data)
        except Exception as error:
            raise converted(error) from None
