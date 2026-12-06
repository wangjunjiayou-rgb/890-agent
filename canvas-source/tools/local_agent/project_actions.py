"""Local project history. Receipts prove writes; GET never repeats a mutation."""
from __future__ import annotations

import asyncio
import copy
import json
import os
import re
import time

from fastapi import Request
from tools.workspace_state import atomic_json
from .file_open_with import _directory_grant
from .ledger import LedgerConflictError
from .sidebar_actions import HISTORY_MS, PREPARE_MS, RECEIPT_MS, SidebarActions, _hash, _key, _locked, _metadata


def _comparable(value):
    return {key: item for key, item in value.items() if key not in {"metadata_revision", "read_state_revision", "unread"}}


def _project_slots(containers, pid):
    return [{"container": container, "index": index}
            for container, items in containers.items() for index, item in enumerate(items)
            if item == {"kind": "project", "id": pid}]


def _merge_project_slot(containers, pid, slot):
    key = {"kind": "project", "id": pid}
    result = {container: [item for item in items if item != key] for container, items in containers.items()}
    if slot is not None:
        items = result.setdefault(slot["container"], [])
        items.insert(min(slot["index"], len(items)), key)
    return result


def metadata_edges(service, owner, cid, now):
    """Share only completed inverse proofs with the chat metadata history."""
    edges = {}
    for path in (service.directory(owner) / "project-actions").glob("*.json"):
        record = json.loads(path.read_text(encoding="utf8"))
        if record.get("owner") != owner or now > record["created_at"] + RECEIPT_MS:
            continue
        for change in record.get("transitions", {}).values():
            result = change.get("result", {})
            if result.get("state") != "committed" or result.get("items", [{}])[0].get("state") != "succeeded":
                continue
            plan = change.get("plan", {})
            for member in plan.get("members", []):
                if member["id"] != cid or "restored_revision" not in member:
                    continue
                current, restored = member["after"]["metadata_revision"], member["restored_revision"]
                if type(restored) is int and 0 <= restored < current and current == member["before"]["metadata_revision"] + 1:
                    edge = {"restored": restored, "operation": plan["operation"]}
                    if current in edges and edges[current] != edge:
                        raise LedgerConflictError("项目撤销证明不一致。")
                    edges[current] = edge
    return edges


def invalidate_redo(service, owner, current=None):
    for path in (service.directory(owner) / "project-actions").glob("*.json"):
        record = json.loads(path.read_text(encoding="utf8"))
        if record.get("owner") == owner and record.get("action_id") != current and record.get("direction") == "redo":
            record.update(redo_invalidated=True, direction=None, history_expires_at=0, revision=record["revision"] + 1)
            atomic_json(path, record)


class ProjectActions:
    def __init__(self, service, workspace, clock=None):
        self.service, self.workspace = service, workspace
        self.clock = clock or (lambda: int(time.time() * 1000))

    def _path(self, owner, identity):
        if not isinstance(identity, str) or not re.fullmatch(r"[a-f0-9]{64}", identity):
            raise ValueError("项目操作标识无效")
        return self.service.directory(owner) / "project-actions" / (identity + ".json")

    def _load(self, owner, identity):
        path = self._path(owner, identity)
        if not path.is_file():
            raise KeyError(identity)
        record = json.loads(path.read_text(encoding="utf8"))
        if record.get("owner") != owner or record.get("action_id") != identity or self.clock() > record["created_at"] + RECEIPT_MS:
            raise LedgerConflictError("项目操作记录已变化或到期。")
        return record

    def _save(self, record):
        atomic_json(self._path(record["owner"], record["action_id"]), record)

    def _public(self, record):
        fields = ("owner", "action_id", "request_id", "project_id", "action", "value", "state", "revision", "expires_at", "confirmation")
        result = {key: copy.deepcopy(record[key]) for key in fields}
        result["items"] = [copy.deepcopy(record["item"])]
        direction = record.get("direction")
        expires = record.get("history_expires_at")
        result["undo"] = {"available": bool(direction and expires and self.clock() <= expires and not record.get("uncertain") and record["state"] == "committed" and record.get("transition", {}).get("state") != "pending"),
                          "direction": direction, "count": 1 if direction else 0, "expires_at": expires}
        if record.get("transition"):
            result["transition"] = copy.deepcopy(record["transition"])
        return result

    def _side(self, owner):
        from .management_http import sidebar
        return sidebar(self.service, owner, internal=True)

    def _snapshot(self, owner, pid):
        from .sidebar_order import sidebar_order
        store = self.service.project_store(owner)
        state = store.snapshot(pid)
        members = {}
        for summary in self.service.n["list_conversations"](owner):
            if (summary.get("local_project") or {}).get("id") == pid:
                current = self.service.n["load_conversation"](owner, summary["id"])
                members[summary["id"]] = _metadata(current)
        side, order = self._side(owner), sidebar_order(self.service, owner)
        slots = _project_slots(order.get("container_order", {}), pid)
        if len(slots) > 1:
            raise LedgerConflictError("项目排序位置不一致，请刷新后重试。")
        return {"registry": state, "members": members,
                "section": side.get("project_sections", {}).get(pid), "section_revision": side["revision"],
                "order_revision": order["revision"], "order_index": order["project_order"].index(pid) if pid in order["project_order"] else None,
                "container_slot": slots[0] if slots else None}

    def prepare(self, owner, data):
        if not isinstance(data, dict) or set(data) != {"request_id", "project_id", "action", "value"}:
            raise ValueError("项目操作包含不支持的字段")
        key = _key(data["request_id"])
        pid, action, value = data["project_id"], data["action"], data["value"]
        if not isinstance(pid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", pid) or action not in ("rename", "remove"):
            raise ValueError("请选择有效项目操作")
        if action == "rename":
            if not isinstance(value, str) or not value.strip() or len(value.strip()) > 80:
                raise ValueError("项目名称应为 1–80 个字符")
            value = value.strip()
        elif value is not None:
            raise ValueError("移除项目不接受其他参数")
        request = {**data, "value": value}
        identity = _hash([owner, "project", key])
        with _locked(self.service, owner):
            if self._path(owner, identity).exists():
                record = self._load(owner, identity)
                if record["request"] != request:
                    raise LedgerConflictError("此操作标识已用于其他内容。")
                return self._public(record)
            before = self._snapshot(owner, pid)
            project = before["registry"]["record"]
            if project is None:
                raise KeyError(pid)
            root = self.service.workdir(project["path"])
            info = root.stat()
            record = {"owner": owner, "action_id": identity, "request_id": key, "request": request,
                "project_id": pid, "action": action, "value": value, "state": "prepared", "revision": 1,
                "created_at": self.clock(), "expires_at": self.clock() + PREPARE_MS,
                "confirmation": {"mode": "remove_project" if action == "remove" else "none", "project_name": project["name"], "member_count": len(before["members"])},
                "before": before, "expected": before, "root_identity": [info.st_dev, info.st_ino],
                "item": {"project_id": pid, "state": "prepared", "effects": {"members": []}}}
            self._save(record)
            return self._public(record)

    def _registry_same(self, record, expected, current):
        if current == expected:
            return True
        if current["record"] != expected["record"]:
            return False
        edges = {}
        for path in (self.service.directory(record["owner"]) / "project-actions").glob("*.json"):
            item = json.loads(path.read_text(encoding="utf8"))
            if item.get("owner") != record["owner"] or item.get("project_id") != record["project_id"] or self.clock() > item["created_at"] + RECEIPT_MS:
                continue
            for change in item.get("transitions", {}).values():
                if change.get("result", {}).get("state") != "committed" or change.get("result", {}).get("items", [{}])[0].get("state") != "succeeded":
                    continue
                plan = change.get("plan", {})
                restored = plan.get("restored_registry_revision")
                if restored is not None:
                    result = plan["registry_after"]["revision"]
                    if type(restored) is int and 0 <= restored < result:
                        edges[result] = (restored, plan["operation"])
        if current["revision"] not in edges or current["operation"] != edges[current["revision"]][1]:
            return False
        def origin(revision):
            seen = set()
            while revision in edges:
                if revision in seen:
                    raise LedgerConflictError("项目撤销证明循环。")
                seen.add(revision)
                revision = edges[revision][0]
            return revision
        return origin(current["revision"]) == origin(expected["revision"])

    def _plan(self, record, desired, operation, inverse=False):
        owner, pid, expected = record["owner"], record["project_id"], record["expected"]
        current = self._snapshot(owner, pid)
        target = desired["registry"]["record"]
        if target is not None and any(row["id"] != pid and os.path.normcase(row["path"]) == os.path.normcase(target["path"]) for row in self.service.project_store(owner).list()):
            raise LedgerConflictError("此目录已注册为另一个项目。")
        if not (self._registry_same(record, expected["registry"], current["registry"]) if inverse else expected["registry"] == current["registry"]):
            raise LedgerConflictError("项目注册或名称已变化。")
        if set(current["members"]) != set(expected["members"]):
            raise LedgerConflictError("项目成员已变化，请重新读取。")
        history = SidebarActions(self.service, self.clock)
        # On restore the expected membership is empty, but the formerly unbound
        # chats must still match the exact snapshots written by this action.
        member_ids = set(expected.get("detached", {})) | set(expected["members"])
        members = []
        for cid in sorted(member_ids):
            conversation = self.service.n["load_conversation"](owner, cid)
            original = _metadata(conversation)
            prior = expected["members"].get(cid, expected.get("detached", {}).get(cid))
            if _comparable(original) != _comparable(prior) or (original["metadata_revision"] != prior["metadata_revision"] and
                    (not inverse or not history._same_causal_revision(owner, prior["metadata_revision"], original["metadata_revision"], conversation.get("sidebar_operation"), cid))):
                raise LedgerConflictError("项目成员信息已变化，不能覆盖新的绑定。")
            after = {**original, "local_project": copy.deepcopy(desired["registry"]["record"]), "metadata_revision": original["metadata_revision"] + 1}
            member = {"id": cid, "before": original, "after": after}
            if inverse:
                target = desired["members"].get(cid, desired.get("detached", {}).get(cid))
                if target is not None:
                    member["restored_revision"] = target["metadata_revision"]
            members.append(member)
        if record["action"] == "remove":
            if current["section"] != expected["section"]:
                raise LedgerConflictError("项目分组已变化。")
            if not inverse and (current["section_revision"] != expected["section_revision"] or current["order_revision"] != expected["order_revision"]):
                raise LedgerConflictError("侧栏顺序或分组已变化。")
            side = self._side(owner)
            target = desired["section"]
            if target is not None and target not in {"pinned", *(row["id"] for row in side["sections"])}:
                raise LedgerConflictError("原项目分组已不存在。")
        plan = {"operation": operation, "registry_before": current["registry"],
                "registry_after": {"record": copy.deepcopy(desired["registry"]["record"]), "revision": current["registry"]["revision"] + 1, "operation": operation},
                "members": members, "section": desired["section"], "order_index": desired["order_index"]}
        if record["action"] == "remove" and "container_slot" in desired:
            from .sidebar_order import sidebar_order
            containers = sidebar_order(self.service, owner).get("container_order", {})
            slots = _project_slots(_merge_project_slot(containers, pid, desired["container_slot"]), pid)
            plan["container_slot"] = slots[0] if slots else None
        if inverse:
            plan["restored_registry_revision"] = desired["registry"]["revision"]
        return plan

    def _apply(self, record, plan):
        from .sidebar_order import read_order, sidebar_order, _complete_order
        owner, pid, op = record["owner"], record["project_id"], plan["operation"]
        self.service.project_store(owner).commit(pid, plan["registry_before"], plan["registry_after"]["record"], op)
        for member in plan["members"]:
            conversation = self.service.n["load_conversation"](owner, member["id"])
            conversation.update(local_project=copy.deepcopy(member["after"]["local_project"]),
                metadata_revision=member["after"]["metadata_revision"], updated_at=self.clock(),
                sidebar_operation={"id": op, "revision": member["after"]["metadata_revision"]})
            atomic_json(self.service.n["conversation_path"](owner, member["id"]), conversation)
        if record["action"] == "remove":
            side = self._side(owner)
            if plan["section"] is None:
                side["project_sections"].pop(pid, None)
            else:
                side["project_sections"][pid] = plan["section"]
            side["revision"] += 1
            side.setdefault("project_operations", {})[pid] = op
            atomic_json(self.service.directory(owner) / "sidebar.json", side)
            order = read_order(self.service.directory(owner))
            values = [value for value in _complete_order(order["project_order"], [row["id"] for row in self.service.project_store(owner).list()]) if value != pid]
            if plan["registry_after"]["record"] is not None:
                values.insert(min(plan["order_index"] if plan["order_index"] is not None else len(values), len(values)), pid)
            order.update(project_order=values, revision=order["revision"] + 1)
            if "container_slot" in plan:
                containers = sidebar_order(self.service, owner).get("container_order", {})
                order["container_order"] = _merge_project_slot(containers, pid, plan["container_slot"])
            order.setdefault("project_operations", {})[pid] = op
            atomic_json(self.service.directory(owner) / "sidebar-order.json", order)

    def _proof(self, record, plan):
        from .sidebar_order import read_order
        owner, pid, op = record["owner"], record["project_id"], plan["operation"]
        registry = self.service.project_store(owner).snapshot(pid)
        effects = {"registry_changed": registry == plan["registry_after"], "members": []}
        complete = effects["registry_changed"]
        for member in plan["members"]:
            try:
                current = self.service.n["load_conversation"](owner, member["id"])
                proven = current.get("sidebar_operation") == {"id": op, "revision": member["after"]["metadata_revision"]} and _comparable(_metadata(current)) == _comparable(member["after"]) and current.get("metadata_revision", 0) == member["after"]["metadata_revision"]
            except (KeyError, FileNotFoundError):
                proven = False
            complete = complete and proven
            effects["members"].append({"conversation_id": member["id"], "state": "succeeded" if proven else "unknown"})
        if record["action"] == "remove":
            side, order = self._side(owner), read_order(self.service.directory(owner))
            effects["section_changed"] = side.get("project_operations", {}).get(pid) == op and side["project_sections"].get(pid) == plan["section"]
            listed = pid in order["project_order"]
            effects["order_changed"] = order.get("project_operations", {}).get(pid) == op and listed == (plan["registry_after"]["record"] is not None)
            if "container_slot" in plan:
                slots = _project_slots(order.get("container_order", {}), pid)
                effects["order_changed"] = effects["order_changed"] and slots == ([plan["container_slot"]] if plan["container_slot"] else [])
            complete = complete and effects["section_changed"] and effects["order_changed"]
        return complete, effects

    def _finish(self, record, plan, state, message=None, inverse=None):
        complete, effects = self._proof(record, plan) if plan else (False, {"members": []})
        if complete:
            state = "succeeded"
        elif state == "succeeded":
            state = "unknown"
        outcome = {"project_id": record["project_id"], "state": state, "effects": effects}
        if message and state != "succeeded":
            outcome["message"] = message
        if state == "succeeded":
            outcome["update"] = plan["registry_after"]["record"]
            expected = self._snapshot(record["owner"], record["project_id"])
            expected["detached"] = {row["id"]: row["after"] for row in plan["members"]} if plan["registry_after"]["record"] is None else {}
            record["expected"] = expected
            if inverse is None:
                record["after"] = copy.deepcopy(expected)
            record["direction"] = "redo" if inverse == "undo" else "undo"
            if record["direction"] == "redo" and record.get("redo_invalidated"):
                record["direction"] = None
        if state == "unknown":
            record["uncertain"] = True
        if inverse is None:
            record["item"] = outcome
            record["state"] = "committed"
        else:
            record["transition"]["items"] = [outcome]
            record["transition"]["state"] = "committed"
            record["transitions"][record["transition"]["request_id"]]["result"] = copy.deepcopy(record["transition"])
        record["revision"] += 1
        self._save(record)
        return self._public(record)

    def _execute(self, record, desired, operation, inverse=None):
        owner, pid = record["owner"], record["project_id"]
        project = record["before"]["registry"]["record"]
        plan = None
        try:
            root = self.service.workdir(project["path"])
            with _directory_grant(root):
                info = root.stat()
                if [info.st_dev, info.st_ino] != record["root_identity"]:
                    raise LedgerConflictError("项目目录身份已变化，不能恢复原授权。")
                removing = desired["registry"]["record"] is None
                gate = self.workspace._hunks._admit(owner, pid, metadata_removal=True) if removing else self.workspace.lock(root)
                with gate:
                    if record["action"] == "remove":
                        self.workspace._hunks.require_settled(root)
                    if removing:
                        self.service._retain_project_execution(owner, pid, record["expected"]["members"])
                    plan = self._plan(record, desired, operation, inverse is not None)
                    if inverse:
                        record["transitions"][record["transition"]["request_id"]]["plan"] = plan
                    else:
                        record["plan"] = plan
                    self._save(record)  # Durable intent precedes every affected file.
                    try:
                        self._apply(record, plan)
                    finally:
                        from .conversation_terminals import reconcile_terminals
                        reconcile_terminals(self.service, owner, project_id=pid)
            return self._finish(record, plan, "succeeded", inverse=inverse)
        except Exception as error:
            known = plan is None and (isinstance(error, (ValueError, KeyError, OSError, LedgerConflictError)) or type(error).__name__ == "ManagerBusyError")
            return self._finish(record, plan, "conflict" if known else "unknown",
                "项目或成员已变化，请重新读取。" if known else "操作可能已部分完成；请核对结果，不会自动重放。", inverse)

    def receipt(self, owner, identity):
        with _locked(self.service, owner):
            record = self._load(owner, identity)
            inverse = record.get("transition", {}).get("direction") if record.get("transition", {}).get("state") == "pending" else None
            if record["state"] == "pending" or inverse:
                plan = record["transitions"][record["transition"]["request_id"]].get("plan") if inverse else record.get("plan")
                return self._finish(record, plan, "unknown", "结果未完全确认；不会自动重放。", inverse)
            return self._public(record)

    def perform(self, owner, identity, data):
        with _locked(self.service, owner):
            record = self._load(owner, identity)
            if not isinstance(data, dict) or data != {"confirmation": record["confirmation"]["mode"]}:
                raise ValueError("请确认当前项目操作")
            if record["state"] != "prepared":
                return self.receipt(owner, identity)
            if self.clock() > record["expires_at"]:
                raise LedgerConflictError("项目操作已到期，请重新确认。")
            desired = copy.deepcopy(record["before"])
            if record["action"] == "rename":
                if desired["registry"]["record"]["name"] == record["value"]:
                    if self.service.project_store(owner).snapshot(record["project_id"]) != record["expected"]["registry"]:
                        raise LedgerConflictError("项目已变化，请重新读取。")
                    record.update(state="committed", revision=record["revision"] + 1)
                    record["item"]["state"] = "unchanged"
                    self._save(record)
                    return self._public(record)
                desired["registry"]["record"]["name"] = record["value"]
            else:
                desired.update(section=None, order_index=None)
                if "container_slot" in desired:
                    desired["container_slot"] = None
                desired["registry"]["record"] = None
            record.update(state="pending", revision=record["revision"] + 1, history_expires_at=self.clock() + HISTORY_MS)
            SidebarActions(self.service, self.clock)._invalidate_redo(owner, identity)
            self._save(record)
            return self._execute(record, desired, _hash([identity, "perform"]))

    def transition(self, owner, identity, data):
        if not isinstance(data, dict) or set(data) != {"request_id", "revision", "direction"} or type(data["revision"]) is not int or data["direction"] not in ("undo", "redo"):
            raise ValueError("项目撤销请求格式无效")
        key = _key(data["request_id"])
        with _locked(self.service, owner):
            record = self._load(owner, identity)
            prior = record.get("transitions", {}).get(key)
            if prior:
                if prior["request"] != data:
                    raise LedgerConflictError("此撤销标识已用于其他内容。")
                return self.receipt(owner, identity)
            if not self._public(record)["undo"]["available"] or data["revision"] != record["revision"] or data["direction"] != record["direction"]:
                raise LedgerConflictError("项目撤销记录已变化或到期。")
            record["transition"] = {"request_id": key, "direction": data["direction"], "state": "pending", "items": [{"project_id": record["project_id"], "state": "pending"}]}
            record.setdefault("transitions", {})[key] = {"request": data}
            record["revision"] += 1
            record["history_expires_at"] = self.clock() + HISTORY_MS
            self._save(record)
            return self._execute(record, record["before"] if data["direction"] == "undo" else record["after"], _hash([identity, key]), data["direction"])


def install_routes(router, service, user, body, converted, workspace):
    actions = ProjectActions(service, workspace)
    @router.post("/sidebar/project-actions/prepare")
    async def prepare(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.prepare, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/sidebar/project-actions/{identity}/perform")
    async def perform(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.perform, owner, identity, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/sidebar/project-actions/{identity}")
    async def receipt(request: Request, identity: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(actions.receipt, owner, identity)
        except Exception as error:
            raise converted(error) from None

    @router.post("/sidebar/project-actions/{identity}/transition")
    async def transition(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.transition, owner, identity, data)
        except Exception as error:
            raise converted(error) from None
