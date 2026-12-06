"""Rebuildable text-only search over persisted conversations, with SQL pagination."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import threading


_LOCK = threading.RLock()
_TEXT_VERSION = 5
_INLINE_DATA = re.compile(r"data:(?:[a-z0-9.+-]+/[a-z0-9.+-]+)?(?:;[^,\s\"'<>)]*)?,[^\s\"'<>)]*", re.IGNORECASE)


def message_text(content):
    if isinstance(content, str):
        return _INLINE_DATA.sub("", content)
    if isinstance(content, list):
        return "\n".join(message_text(part.get("text", "")) for part in content
                         if isinstance(part, dict) and part.get("type", "text") in
                         {"text", "input_text", "output_text"})
    return ""


def archive_snapshot(owner, record):
    if not record.get("archived") or not record.get("id"):
        return None
    identity = [owner, record["id"], record.get("created_at", 0), record.get("metadata_revision", 0),
                (record.get("local_project") or {}).get("id")]
    return hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()


def conversation_summary(data):
    messages = data.get("messages", [])
    last = next((item for item in reversed(messages) if item.get("role") != "system"
                 and item.get("local_queue_state") not in {"editing", "consumed"}), {})
    return {
        "id": data.get("id"), "title": data.get("title", "新对话"),
        "created_at": data.get("created_at", 0), "updated_at": data.get("updated_at", 0),
        "last_message": message_text(last.get("content", ""))[:200],
        **({"metadata_revision": data.get("metadata_revision", 0)} if data.get("archived") else {}),
        "local_project": data.get("local_project"),
        "has_bound_workdir": bool(data.get("wsl_target") or data.get("local_workspace")),
        "pinned": bool(data.get("pinned", False)), "archived": bool(data.get("archived", False)),
        "unread": bool(data.get("unread", False)), "read_state_revision": data.get("read_state_revision", 0),
    }


def _read_record(path):
    with path.open(encoding="utf-8-sig") as source:
        return json.load(source)


def _signature(path):
    stat = path.stat()
    return f"{_TEXT_VERSION}:{stat.st_mtime_ns}:{stat.st_ctime_ns}:{stat.st_size}"


def _index_text(record, title):
    parts, spans, offset = [str(title)], [[0, len(str(title)), None]], len(str(title)) + 1
    for message in record.get("messages", []):
        if message.get("role") == "system" or message.get("local_queue_state") in {"editing", "consumed"}:
            continue
        text = message_text(message.get("content", ""))
        parts.append(text)
        spans.append([offset, offset + len(text), message.get("id")])
        offset += len(text) + 1
    return "\n".join(parts), spans


def _match_preview(text, spans, query):
    """Keep the original spelling and return only a bounded, plain-text excerpt."""
    for begin, end, message_id in spans:
        part = text[begin:end]
        match = part.casefold().find(query)
        if match < 0:
            continue
        offset, folded = 0, 0
        while offset < len(part) and folded + len(part[offset].casefold()) <= match:
            folded += len(part[offset].casefold())
            offset += 1
        left = max(0, offset - 48)
        right = min(len(part), left + 180)
        snippet = ("…" if left else "") + part[left:right] + ("…" if right < len(part) else "")
        return {"match_snippet": snippet, "match_message_id": message_id if isinstance(message_id, str) else None}
    return {}


def add_task_summaries(result, database, load_conversation=None):
    from tools.local_agent.ledger import conversation_task_summaries
    from tools.local_agent.scheduler import sidebar_schedules
    rows = result.get("conversations", []) + result.get("project_previews", [])
    schedules = sidebar_schedules(database, (item["id"] for item in rows))
    tasks = conversation_task_summaries(database, (item["id"] for item in rows), load_conversation)
    empty = {"last_task_id": None, "last_task_status": None, "last_task_updated_at": None,
             "sidebar_attention_reason": None, "sidebar_attention_task_id": None}
    for key in ("conversations", "project_previews"):
        if key in result:
            # Summaries may be shared cached objects; task state is response-only.
            result[key] = [{**item, **tasks.get(item["id"], empty), "sidebar_schedules": schedules.get(item["id"], [])} for item in result[key]]
    return result


def search_conversations(directory, database, query, *, archived=False, offset=0, limit=40, order=None):
    """JSON remains authoritative; unchanged files only incur a stat, not a JSON read."""
    directory, database = Path(directory), Path(database)
    database.parent.mkdir(parents=True, exist_ok=True)
    start, count = max(0, offset), max(1, min(limit, 100))
    with _LOCK, closing(sqlite3.connect(database, timeout=15)) as db:
        db.create_function("casefold", 1, str.casefold, deterministic=True)
        from tools.local_agent.sidebar_order import conversation_rank
        rank = conversation_rank(order or {})
        db.create_function("sidebar_rank", 2, lambda filename, pinned: rank(filename[:-5], bool(pinned)), deterministic=True)
        db.execute("""CREATE TABLE IF NOT EXISTS conversation_search (
            filename TEXT PRIMARY KEY, signature TEXT NOT NULL, summary TEXT NOT NULL,
            search_text TEXT NOT NULL, archived INTEGER NOT NULL,
            pinned INTEGER NOT NULL, updated_at INTEGER NOT NULL)""")
        if "message_spans" not in {column[1] for column in db.execute("PRAGMA table_info(conversation_search)")}:
            db.execute("ALTER TABLE conversation_search ADD COLUMN message_spans TEXT NOT NULL DEFAULT '[]'")
        db.execute("""CREATE INDEX IF NOT EXISTS conversation_search_order
            ON conversation_search(archived, pinned DESC, updated_at DESC, filename)""")
        with db:
            db.execute("BEGIN IMMEDIATE")
            signatures = dict(db.execute("SELECT filename, signature FROM conversation_search"))
            seen = set()
            for path in directory.glob("*.json"):
                seen.add(path.name)
                try:
                    signature = _signature(path)
                    if signatures.get(path.name) == signature:
                        continue
                    # A file changed during a read must not get an up-to-date cache marker.
                    for attempt in range(2):
                        record = _read_record(path)
                        after = _signature(path)
                        if after == signature:
                            break
                        signature = after
                    else:
                        db.execute("DELETE FROM conversation_search WHERE filename = ?", (path.name,))
                        continue
                    summary = conversation_summary(record)
                    content, spans = _index_text(record, summary["title"])
                    db.execute("""INSERT OR REPLACE INTO conversation_search
                        (filename, signature, summary, search_text, archived, pinned, updated_at, message_spans)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)""", (
                        path.name, signature, json.dumps(summary, ensure_ascii=False), content,
                        summary["archived"], summary["pinned"], summary["updated_at"], json.dumps(spans)))
                except (OSError, ValueError, TypeError, AttributeError):
                    # Match the normal list: unreadable records are not searchable stale copies.
                    db.execute("DELETE FROM conversation_search WHERE filename = ?", (path.name,))
            db.executemany("DELETE FROM conversation_search WHERE filename = ?",
                           ((name,) for name in signatures.keys() - seen))
            arguments = (int(archived), query.strip().casefold())
            where = "archived = ? AND instr(casefold(search_text), ?) > 0"
            total = db.execute(f"SELECT count(*) FROM conversation_search WHERE {where}", arguments).fetchone()[0]
            rows = db.execute(f"""SELECT summary, search_text, message_spans FROM conversation_search WHERE {where}
                ORDER BY pinned DESC, sidebar_rank(filename, pinned), updated_at DESC, filename LIMIT ? OFFSET ?""",
                (*arguments, count, start)).fetchall()
            return {"conversations": [{**json.loads(row[0]), **(_match_preview(row[1], json.loads(row[2]), arguments[1]) if arguments[1] else {})} for row in rows],
                    "total": total, "has_more": start + len(rows) < total}
