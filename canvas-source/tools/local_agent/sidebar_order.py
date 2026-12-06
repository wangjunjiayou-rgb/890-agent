"""Owner-scoped sidebar order, separate from legacy section replacement writes."""
import json
from pathlib import Path
import re

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError


def read_order(directory):
    path = Path(directory) / "sidebar-order.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {
        "revision": 0, "sorting": {"chats": "updated_at", "pinned": "manual"},
        "conversation_order": [], "project_order": []}


def conversation_rank(order):
    positions = {identity: index for index, identity in enumerate(order.get("conversation_order", []))}
    pinned = [item["id"] for item in order.get("container_order", {}).get("pinned", [])
              if _typed_key(item) and item["kind"] == "conversation"]
    pinned_positions = {identity: index for index, identity in enumerate(dict.fromkeys([*pinned, *positions]))}
    sorting = order.get("sorting", {})
    def rank(identity, pinned):
        if sorting.get("pinned" if pinned else "chats", "manual" if pinned else "updated_at") != "manual":
            return 0
        ranks = pinned_positions if pinned else positions
        return ranks.get(identity, len(ranks))
    return rank


def sort_conversations(records, order):
    rank = conversation_rank(order)
    return sorted(records, key=lambda item: (not item["pinned"], rank(item["id"], item["pinned"]),
                                              -item["updated_at"], item["id"]))


def sort_projects(records, order):
    positions = {identity: index for index, identity in enumerate(order.get("project_order", []))}
    return sorted(records, key=lambda item: positions.get(item["id"], len(positions)))


def _complete_order(saved, owned):
    valid = set(owned)
    ordered = list(dict.fromkeys(identity for identity in saved if identity in valid))
    included = set(ordered)
    return ordered + [identity for identity in owned if identity not in included]


def _typed_key(item):
    if (isinstance(item, dict) and set(item) == {"kind", "id"}
            and isinstance(item["kind"], str) and item["kind"] in {"project", "conversation"}
            and isinstance(item["id"], str) and re.fullmatch(r"[A-Za-z0-9_-]{1,150}", item["id"])):
        return item["kind"], item["id"]
    return None


def _containers(directory, state, conversations, projects):
    path = directory / "sidebar.json"
    side = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    sections = {item["id"] for item in side.get("sections", [])}
    members = {"pinned": [], **{"custom:" + item["id"]: [] for item in side.get("sections", [])}}
    for kind, records in (("project", sort_projects(projects, state)),
                          ("conversation", sort_conversations(conversations, state))):
        for item in records:
            target = side.get(kind + "_sections", {}).get(item["id"])
            if kind == "conversation":
                target = "pinned" if item.get("pinned") else target if target in sections else None
            container = "pinned" if target == "pinned" else "custom:" + target if target in sections else None
            if container:
                members[container].append({"kind": kind, "id": item["id"]})
    saved = state.get("container_order", {})
    completed = {}
    for container, items in members.items():
        eligible = {_typed_key(item) for item in items}
        keys = list(dict.fromkeys(_typed_key(item) for item in saved.get(container, []) if _typed_key(item) in eligible))
        included = set(keys)
        completed[container] = [{"kind": kind, "id": identity} for kind, identity in keys] + [item for item in items if _typed_key(item) not in included]
    return completed


def sidebar_order(service, owner, changes=None):
    # Match project metadata's service -> conversation -> project-store order.
    # New/deleted records cannot slip between membership validation and persistence.
    with service.lock:
        directory = service.directory(owner)
        store = service.project_store(owner)
        with service.conversation_lock, store._lock:
            current = read_order(directory)
            conversations = service.n["list_conversations"](owner)
            projects = store.list()
            state = {**current,
                "conversation_order": _complete_order(current["conversation_order"], [item["id"] for item in conversations]),
                "project_order": _complete_order(current["project_order"], [item["id"] for item in projects])}
            state["container_order"] = _containers(directory, state, conversations, projects)
            if changes is not None:
                if (not isinstance(changes, dict) or set(changes) - {"revision", "sorting", "conversation_order", "project_order", "container_order"}
                        or not set(changes).intersection({"sorting", "conversation_order", "project_order", "container_order"})):
                    raise ValueError("请选择排序方式或完整顺序")
                if type(changes.get("revision")) is not int or changes["revision"] < 0:
                    raise ValueError("排序需要当前版本")
                if changes["revision"] != current["revision"]:
                    raise LedgerConflictError("侧栏顺序已在其他页面改变，请刷新后重试。")
                if "sorting" in changes:
                    sorting = changes["sorting"]
                    if (not isinstance(sorting, dict) or not sorting or set(sorting) - {"chats", "pinned"}
                            or any(not isinstance(value, str) or value not in {"manual", "updated_at"} for value in sorting.values())):
                        raise ValueError("排序方式应为最近活动或手动顺序")
                    state["sorting"] = {**state["sorting"], **sorting}
                for field in ("conversation_order", "project_order"):
                    if field not in changes:
                        continue
                    identities = changes[field]
                    if (not isinstance(identities, list) or len(identities) > 100000
                            or any(not isinstance(identity, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,150}", identity) for identity in identities)
                            or len(set(identities)) != len(identities)):
                        raise ValueError("顺序必须是没有重复的完整 ID 列表")
                    if set(identities) != set(state[field]):
                        raise LedgerConflictError("聊天或项目列表已变化，或包含不属于当前用户的 ID；请刷新完整列表后重试。")
                    moved = {identity for previous, identity in zip(state[field], identities) if previous != identity}
                    state[field] = list(identities)
                    # Preserve independent containers during a move. Legacy clients can still
                    # reassert an entire unchanged order to sync the corresponding mixed slots.
                    kind = field.removesuffix("_order")
                    ranks = {identity: index for index, identity in enumerate(identities)}
                    for container, items in state["container_order"].items():
                        if moved and not any(item['kind'] == kind and item['id'] in moved for item in items):
                            continue
                        ordered = iter(sorted((item for item in items if item["kind"] == kind), key=lambda item: ranks[item["id"]]))
                        state["container_order"][container] = [next(ordered) if item["kind"] == kind else item for item in items]
                if "container_order" in changes:
                    containers = changes["container_order"]
                    if not isinstance(containers, dict) or not containers or len(containers) > 101:
                        raise ValueError("请选择需要排序的完整分组")
                    for container, items in containers.items():
                        if container not in state["container_order"]:
                            raise LedgerConflictError("侧栏分组已变化，请刷新后重试。")
                        if not isinstance(items, list) or len(items) > 100000:
                            raise ValueError("分组顺序必须是完整的项目和聊天列表")
                        keys = [_typed_key(item) for item in items]
                        if None in keys or len(set(keys)) != len(keys):
                            raise ValueError("分组顺序包含无效或重复的项目、聊天标识")
                        if set(keys) != {_typed_key(item) for item in state["container_order"][container]}:
                            raise LedgerConflictError("分组成员已变化，或包含不属于当前分组的项目或聊天；请刷新后重试。")
                        state["container_order"][container] = [{"kind": kind, "id": identity} for kind, identity in keys]
                state["revision"] += 1
                atomic_json(directory / "sidebar-order.json", state)
            return {**state, "conversation_scope": "active_and_archived"}
