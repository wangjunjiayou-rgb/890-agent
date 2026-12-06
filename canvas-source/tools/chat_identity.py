"""One chat workspace per local data package; migrate only before serving requests.

Legacy browser folders remain untouched. The completion marker prevents deleted
conversations from being re-imported on a later startup. Named API/QA identities
and remote callers retain their existing namespaces.
"""
from __future__ import annotations

import argparse
import copy
from contextlib import closing
import json
from pathlib import Path
import re
import shutil
import sqlite3
import uuid

from tools.workspace_state import atomic_json


TASK_TABLES = ("tasks", "task_metadata", "questions", "tool_calls", "reply_projections", "events")
SCHEDULE_TABLES = ("schedules", "schedule_runs")
TABLES = TASK_TABLES + SCHEDULE_TABLES
SETTINGS = ("plugins.json", "sidebar.json")
LOOPBACK = {"127.0.0.1", "::1"}


def browser_identity(value):
    return bool(re.fullmatch(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", value or "")
                or re.fullmatch(r"[0-9a-fA-F]{32}", value or "")
                or re.fullmatch(r"u-[0-9a-f]{12,64}", value or "")
                or re.fullmatch(r"browser_[0-9]{13}_[0-9a-f]{1,32}", value or "")
                or value in {"ip-127.0.0.1", "ip---1"})


def _read(path, default):
    return json.loads(path.read_text(encoding="utf-8-sig")) if path.is_file() else default


def _ledger(path):
    if not path.is_file():
        return {table: [] for table in TABLES}
    # Closed legacy ledgers have no WAL; immutable reads avoid creating sidecars.
    # A live dry-run must read its WAL through SQLite's normal read transaction.
    options = "?mode=ro" + ("" if Path(str(path) + "-wal").exists() else "&immutable=1")
    with closing(sqlite3.connect(path.resolve().as_uri() + options, uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        available = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        return {table: [dict(row) for row in db.execute("SELECT * FROM " + table +
                (" ORDER BY sequence" if table == "events" else ""))] if table in available else [] for table in TABLES}


def _merge_settings(stored, incoming, label):
    """Union independent owner settings; conflicting choices never silently win."""
    result = copy.deepcopy(stored)
    if not isinstance(result, dict) or not isinstance(incoming, dict):
        raise ValueError("工作区设置格式无效：" + label)
    for key, value in incoming.items():
        if key not in result:
            result[key] = copy.deepcopy(value)
        elif isinstance(result[key], dict) and isinstance(value, dict):
            result[key] = _merge_settings(result[key], value, label + "/" + key)
        elif key == "sections" and isinstance(result[key], list) and isinstance(value, list):
            sections = {item["id"]: item for item in result[key]}
            for section in value:
                if section["id"] in sections and sections[section["id"]] != section:
                    raise ValueError("工作区设置冲突，原件已保留：" + label)
                sections[section["id"]] = copy.deepcopy(section)
            result[key] = list(sections.values())
        elif result[key] != value:
            raise ValueError("工作区设置冲突，原件已保留：" + label + "/" + key)
    return result


def _merge_conversation(stored, incoming, identity):
    if not stored:
        return copy.deepcopy(incoming)
    result = copy.deepcopy(stored)
    for key, value in incoming.items():
        if key in {"messages", "created_at", "updated_at"}:
            continue
        if key in stored and stored[key] != value:
            raise ValueError("对话记录冲突，原件已保留：" + identity)
        result[key] = copy.deepcopy(value)
    messages = result.setdefault("messages", [])
    by_id = {item["id"]: item for item in messages if item.get("id")}
    for item in incoming.get("messages", []):
        previous = by_id.get(item.get("id"))
        if previous is not None and previous != item:
            raise ValueError("对话消息冲突，原件已保留：" + identity)
        if previous is None and item not in messages:
            messages.append(copy.deepcopy(item))
            if item.get("id"):
                by_id[item["id"]] = item
    messages.sort(key=lambda item: item.get("created_at") or 0)
    result["created_at"] = min(stored.get("created_at", 0), incoming.get("created_at", 0))
    result["updated_at"] = max(stored.get("updated_at", 0), incoming.get("updated_at", 0))
    return result


class ChatIdentity:
    def __init__(self, data_dir):
        self.data = Path(data_dir)
        self.conversations = self.data / "conversations"
        self.agents = self.data / "private" / "local_agent"
        self.marker = self.data / "private" / "chat_identity.json"
        self.owner = None

    def resolve(self, candidate, host):
        if host in LOOPBACK and (not candidate or browser_identity(candidate) or candidate == "local-workspace"):
            if self.owner is None:
                raise RuntimeError("对话共享数据尚未初始化")
            return self.owner
        return candidate

    def plan(self):
        """Read-only preflight. Return internal data plus a content-free summary."""
        marker = _read(self.marker, {})
        if marker and (marker.get("schema") != 1 or not marker.get("owner")):
            raise ValueError("对话共享身份记录无效")
        discovered = {p.name for root in (self.conversations, self.agents) if root.is_dir()
                      for p in root.iterdir() if p.is_dir() and browser_identity(p.name)}
        done = set(marker.get("migrated_sources", []))
        namespaces = sorted(discovered - done)
        ledgers = {name: _ledger(self.agents / name / "tasks.sqlite") for name in namespaces}
        from tools.local_agent.projects import registry_value
        registries = {name: _read(self.agents / name / "projects.json", []) for name in namespaces}
        projects = {name: registry_value(value)["projects"] for name, value in registries.items()}
        owner = marker.get("owner")
        if not owner:
            owner = max(namespaces, key=lambda name: (len(ledgers[name]["tasks"]), len(projects[name]),
                        len(list((self.conversations / name).glob("*.json"))), name), default="local-workspace")
        if owner not in namespaces:
            ledgers[owner] = _ledger(self.agents / owner / "tasks.sqlite")
            registries[owner] = _read(self.agents / owner / "projects.json", [])
            projects[owner] = registry_value(registries[owner])["projects"]
        ordered = [owner, *[name for name in namespaces if name != owner]]
        conversations, requests, all_projects = {}, {}, {}
        project_states, project_records = {}, {}
        settings = {filename: {} for filename in SETTINGS}
        scheduled = {table: {row["id"]: row for row in ledgers[owner][table]} for table in SCHEDULE_TABLES}
        schedule_occurrences = {(row["schedule_id"], row["scheduled_for"]): row
                                for row in ledgers[owner]["schedule_runs"]}
        new_schedules = []
        new_tasks, new_events = [], []
        known_tasks = {row["id"] for row in ledgers[owner]["tasks"]}
        task_sources = {row["id"]: owner for row in ledgers[owner]["tasks"]}
        counts = []
        for name in ordered:
            conversation_count = 0
            for filename in SETTINGS:
                incoming = _read(self.agents / name / filename, {})
                settings[filename] = _merge_settings(settings[filename], incoming, filename)
            folder = self.conversations / name
            for path in sorted(folder.glob("*.json")):
                if path.is_symlink():
                    raise ValueError("对话迁移不接受链接文件")
                record = _read(path, {})
                identity = record.get("id")
                if not isinstance(identity, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", identity) or path.stem != identity:
                    raise ValueError("对话记录标识无效：" + name + "/" + path.name)
                conversations[identity] = _merge_conversation(conversations.get(identity), record, identity)
                conversation_count += 1
            registry = registry_value(registries[name])
            incoming_projects = {row["id"]: row for row in registry["projects"]}
            for key, state in registry["states"].items():
                incoming = incoming_projects.get(key)
                if key in project_records:
                    if project_records[key] != incoming:
                        raise ValueError("项目注册或删除记录冲突，原件已保留：" + key)
                    previous = project_states[key]
                    if previous != state and previous["revision"] and state["revision"]:
                        raise ValueError("项目操作版本冲突，原件已保留：" + key)
                    if state["revision"] > previous["revision"]:
                        project_states[key] = state
                else:
                    project_records[key], project_states[key] = incoming, state
            for project in projects[name]:
                key = project["id"]
                if key in all_projects and all_projects[key] != project:
                    raise ValueError("项目记录冲突，原件已保留：" + key)
                all_projects[key] = project
            for path in sorted((self.agents / name / "requests").glob("*.json")):
                value = _read(path, {})
                if path.name in requests and requests[path.name] != value:
                    raise ValueError("任务提交记录冲突，原件已保留：" + path.name)
                requests[path.name] = value
            ledger = ledgers[name]
            imported = set()
            if name != owner:
                for task in ledger["tasks"]:
                    identity = task["id"]
                    if identity in known_tasks:
                        original = ledgers[task_sources[identity]]
                        for table in TASK_TABLES:
                            def rows(source):
                                records = [dict(row) for row in source[table]
                                           if row.get("task_id", row.get("id")) == identity]
                                for row in records:
                                    row.pop("sequence", None)
                                    if table == "task_metadata":
                                        payload = json.loads(row["payload"])
                                        payload.pop("legacy_chat_owner", None)
                                        row["payload"] = json.dumps(payload, sort_keys=True)
                                return records
                            if rows(original) != rows(ledger):
                                raise ValueError("任务台账冲突，原件已保留：" + identity)
                        continue
                    known_tasks.add(identity)
                    task_sources[identity] = name
                    imported.add(identity)
                for table in TASK_TABLES[:-1]:
                    for row in ledger[table]:
                        if row.get("task_id", row.get("id")) not in imported:
                            continue
                        value = dict(row)
                        if table == "task_metadata":
                            payload = json.loads(value["payload"])
                            payload["legacy_chat_owner"] = name
                            value["payload"] = json.dumps(payload, ensure_ascii=False)
                        new_tasks.append((table, value))
                new_events.extend({key: value for key, value in row.items() if key != "sequence"}
                                  for row in ledger["events"] if row["task_id"] in imported)
                for table in SCHEDULE_TABLES:
                    for row in ledger[table]:
                        previous = scheduled[table].get(row["id"])
                        if previous is not None and previous != row:
                            raise ValueError("定时任务记录冲突，原件已保留：" + row["id"])
                        if table == "schedule_runs":
                            occurrence = row["schedule_id"], row["scheduled_for"]
                            if occurrence in schedule_occurrences and schedule_occurrences[occurrence] != row:
                                raise ValueError("定时任务运行记录冲突，原件已保留：" + row["schedule_id"])
                            schedule_occurrences[occurrence] = row
                        if previous is None:
                            scheduled[table][row["id"]] = row
                            new_schedules.append((table, dict(row)))
            counts.append({"namespace": name, "conversations": conversation_count,
                           "tasks": len(ledger["tasks"]), "projects": len(projects[name])})
        project_registry = {"version": 1, "projects": list(all_projects.values()), "states": project_states} if any(isinstance(value, dict) for value in registries.values()) else list(all_projects.values())
        return {"owner": owner, "namespaces": namespaces, "conversations": conversations,
                "project_registry": project_registry,
                "projects": list(all_projects.values()), "requests": requests,
                "new_tasks": new_tasks, "new_events": new_events, "new_schedules": new_schedules, "settings": settings,
                "marker": {"schema": 1, "owner": owner, "migrated_sources": sorted(done | set(namespaces))},
                "summary": {"owner": owner, "sources": counts, "conversation_count": len(conversations),
                            "task_count": len(known_tasks), "project_count": len(all_projects),
                            "pending_sources": len(namespaces)}}

    def initialize(self):
        """Called once at server startup, after the previous process has stopped."""
        plan = self.plan()  # All JSON and ledger collisions are checked before writes.
        owner = plan["owner"]
        if not self.marker.exists() or plan["namespaces"]:
            backup = self.data / "private" / "chat_identity_backups" / uuid.uuid4().hex
            source = self.conversations / owner
            if source.is_dir():
                shutil.copytree(source, backup / "conversations")
            source = self.agents / owner
            for name in ("projects.json", "requests", *SETTINGS):
                path = source / name
                if path.is_dir():
                    shutil.copytree(path, backup / "agent" / name)
                elif path.is_file():
                    (backup / "agent").mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, backup / "agent" / name)
            database = source / "tasks.sqlite"
            if database.is_file():
                (backup / "agent").mkdir(parents=True, exist_ok=True)
                with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as original, \
                        closing(sqlite3.connect(backup / "agent" / "tasks.sqlite")) as target:
                    original.backup(target)
            for identity, record in plan["conversations"].items():
                atomic_json(self.conversations / owner / (identity + ".json"), record)
            if plan["project_registry"]:
                atomic_json(source / "projects.json", plan["project_registry"])
            for name, record in plan["requests"].items():
                atomic_json(source / "requests" / name, record)
            for name, record in plan["settings"].items():
                if record:
                    atomic_json(source / name, record)
            if plan["new_tasks"] or plan["new_schedules"]:
                from tools.local_agent.ledger import LocalAgentLedger
                with LocalAgentLedger(database):
                    pass
                if plan["new_schedules"]:
                    from tools.local_agent.scheduler import ScheduleStore
                    ScheduleStore(database, {"id": "migration", "name": "migration"})
                with sqlite3.connect(database) as db:
                    db.execute("PRAGMA foreign_keys=ON")
                    for table, row in [*plan["new_tasks"], *(("events", row) for row in plan["new_events"]), *plan["new_schedules"]]:
                        columns = list(row)
                        db.execute("INSERT INTO " + table + " (" + ",".join(columns) + ") VALUES (" +
                                   ",".join("?" for _ in columns) + ")", [row[key] for key in columns])
            atomic_json(self.marker, plan["marker"])
        self.owner = owner
        return plan["summary"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(ChatIdentity(args.data_dir).plan()["summary"], ensure_ascii=False, indent=2))
