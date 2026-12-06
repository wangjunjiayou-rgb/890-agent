"""SQLite checkpoints for local agent tasks, questions, and external tool work.

The ledger never executes or retries work. In particular, an existing tool call
is not permission to repeat its side effects. After an interrupted runtime, the
caller must verify unknown outcomes before explicitly recording a final result.
"""
from __future__ import annotations

from contextlib import closing, contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import sqlite3
import threading
from typing import Any, Optional, Sequence
import uuid


TASK_STATUSES = frozenset({"queued", "running", "waiting_input", "plan_ready", "cancelling",
                           "cancelled", "interrupted", "completed", "failed"})
MODES = frozenset({"default", "plan"})
TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled", "interrupted", "plan_ready"})
_UNSET = object()


class LedgerConflictError(RuntimeError):
    """The stored revision or outcome differs from the caller's expectation."""


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _history_checkpoint(value):
    from . import dynamic_tool_state
    fields = {'version', 'operation_id', 'epoch', 'thread_id', 'runtime_home',
              'before_turn_id', 'retained_turn_ids', 'dynamic_tools_state'}
    if (not isinstance(value, dict) or set(value) != fields
            or type(value['version']) is not int or value['version'] != 1
            or type(value['epoch']) is not int or value['epoch'] < 1
            or not all(isinstance(value[key], str) and value[key]
                       for key in ('operation_id', 'thread_id', 'runtime_home', 'before_turn_id'))
            or not (Path(value['runtime_home']).is_absolute() or PureWindowsPath(value['runtime_home']).is_absolute())
            or not isinstance(value['retained_turn_ids'], list)
            or not all(isinstance(turn, str) and turn for turn in value['retained_turn_ids'])
            or len(set(value['retained_turn_ids'])) != len(value['retained_turn_ids'])
            or value['before_turn_id'] in value['retained_turn_ids']):
        raise ValueError('历史检查点无效。')
    try:
        dynamic_tool_state.read_state({'thread': {'id': value['thread_id']},
            'dynamicToolsState': value['dynamic_tools_state']}, thread_id=value['thread_id'])
    except dynamic_tool_state.ToolsStateError as exc:
        raise ValueError('历史检查点工具确认无效。') from exc
    return json.loads(_json(value))


def _conversation_fork(conversation_id, value):
    from . import configuration_execution, dynamic_tool_state
    fields = {'version', 'source_conversation_id', 'home_conversation_id', 'captured_configuration',
              'thread_id', 'dynamic_tools_state', 'instructions'}
    if (not isinstance(value, dict) or set(value) != fields
            or type(value['version']) is not int or value['version'] != 1
            or not all(isinstance(item, str) and item for item in
                       (conversation_id, value['source_conversation_id'], value['home_conversation_id'], value['thread_id']))
            or conversation_id in {value['source_conversation_id'], value['home_conversation_id']}
            or not isinstance(value['instructions'], str)):
        raise ValueError('聊天分支绑定无效。')
    record = configuration_execution.validate_record(value['captured_configuration'])
    if record['source_context']['conversation_id'] != conversation_id:
        raise ValueError('聊天分支配置身份不匹配。')
    state = dynamic_tool_state.read_state({'thread': {'id': value['thread_id']},
        'dynamicToolsState': value['dynamic_tools_state']}, thread_id=value['thread_id'])
    if state['revision'] != 0:
        raise ValueError('聊天分支必须保存新原生线程的初始工具确认。')
    return json.loads(_json({**value, 'captured_configuration': record, 'dynamic_tools_state': state}))


def _conversation_import(conversation_id, value):
    from . import configuration_execution, dynamic_tool_state
    fields = {'version', 'provider', 'source_key', 'source_sha256', 'operation_id', 'import_id',
              'captured_configuration', 'thread_id', 'dynamic_tools_state', 'instructions'}
    if (not isinstance(value, dict) or set(value) != fields or type(value['version']) is not int
            or value['version'] != 1 or value['provider'] not in ('claude-code', 'cursor', 'claude-cowork')
            or not all(isinstance(value[k], str) and re.fullmatch('[0-9a-f]{64}', value[k])
                       for k in ('source_key', 'source_sha256'))
            or not isinstance(value['operation_id'], str) or not re.fullmatch('[0-9a-f]{32}', value['operation_id'])
            or not all(isinstance(value[k], str) and re.fullmatch(
                '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', value[k])
                       for k in ('import_id', 'thread_id'))
            or not isinstance(value['instructions'], str)):
        raise ValueError('导入聊天的来源或原生回执无效。')
    record = configuration_execution.validate_record(value['captured_configuration'])
    if record['source_context']['conversation_id'] != conversation_id:
        raise ValueError('导入聊天的执行配置不属于当前对话。')
    state = dynamic_tool_state.read_state({'thread': {'id': value['thread_id']},
        'dynamicToolsState': value['dynamic_tools_state']}, thread_id=value['thread_id'])
    return json.loads(_json({**value, 'captured_configuration': record, 'dynamic_tools_state': state}))


def _check_import_thread(db, conversation_id, thread_id):
    if thread_id and db.execute('''SELECT 1 FROM conversation_imports
            WHERE (conversation_id=? AND thread_id<>?) OR (thread_id=? AND conversation_id<>?)''',
            (conversation_id, thread_id, thread_id, conversation_id)).fetchone():
        raise LedgerConflictError('导入历史与任务的聊天或线程不匹配。')


def _execution_binding(db, task_id, context):
    row = db.execute("SELECT conversation_id, workdir FROM tasks WHERE id=?", (task_id,)).fetchone()
    if row is None:
        raise KeyError(task_id)
    if (not isinstance(context, dict) or context.get('conversation_id') != row[0]
            or context.get('workdir') != row[1] or not context.get('owner')):
        raise LedgerConflictError('任务执行上下文不属于当前任务。')
    meta = db.execute("SELECT payload FROM task_metadata WHERE task_id=?", (task_id,)).fetchone()
    meta = json.loads(meta[0]) if meta else {}
    return {'context': context, 'input_signature': meta.get('input_signature'),
            'idempotency_key': meta.get('idempotency_key')}


def _put_execution_context(db, task_id, context):
    payload = _json(_execution_binding(db, task_id, context))
    db.execute('''CREATE TABLE IF NOT EXISTS task_execution_contexts (
        task_id TEXT PRIMARY KEY REFERENCES tasks(id), payload TEXT NOT NULL)''')
    row = db.execute('SELECT payload FROM task_execution_contexts WHERE task_id=?', (task_id,)).fetchone()
    if row is not None and row[0] != payload:
        raise LedgerConflictError('任务执行上下文已固定，不能替换。')
    if row is None:
        db.execute('INSERT INTO task_execution_contexts VALUES(?,?)', (task_id, payload))


def _read_execution_context(db, task_id):
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_workspace_contexts'").fetchone():
        dispatched = db.execute('SELECT payload FROM task_workspace_contexts WHERE task_id=?', (task_id,)).fetchone()
        if dispatched:
            saved = json.loads(dispatched[0])
            if saved != _execution_binding(db, task_id, saved['context']):
                raise LedgerConflictError('任务派发工作区与执行记录不一致。')
            return saved['context']
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_execution_contexts'").fetchone():
        return None
    row = db.execute('SELECT payload FROM task_execution_contexts WHERE task_id=?', (task_id,)).fetchone()
    if row is None:
        return None
    saved = json.loads(row[0])
    if saved != _execution_binding(db, task_id, saved['context']):
        raise LedgerConflictError('任务执行上下文与已准入请求不一致。')
    return saved['context']


def read_execution_context(database, task_id):
    """Read an admitted task's immutable context; never create a database/table."""
    path = Path(database)
    if not path.is_file():
        return None
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
        db.execute('BEGIN')
        return _read_execution_context(db, task_id)


def retain_execution_contexts(database, contexts):
    """Bind already admitted legacy tasks after the service verifies their roots."""
    if not contexts:
        return
    path = Path(database)
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=rw', uri=True, timeout=5)) as db:
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('BEGIN IMMEDIATE')
        try:
            for task_id, context in contexts.items():
                _put_execution_context(db, task_id, context)
            db.commit()
        except BaseException:
            db.rollback()
            raise


def recent_model_configurations(database, provider):
    """Return distinct model selections accepted by this owner's native turns."""
    from .configuration_admission import AdmissionError, public_settings

    path = Path(database)
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
        tables = {name for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {'tasks', 'task_metadata'} <= tables:
            return []
        scheduled = ''
        if 'schedule_runs' in tables:
            scheduled = """AND NOT EXISTS (SELECT 1 FROM schedule_runs AS run
                WHERE run.task_id=tasks.id OR 'schedule-' || run.id=json_extract(task_metadata.payload,'$.idempotency_key'))"""
        rows = db.execute(f"""
            SELECT json_extract(payload,'$.chat_settings')
            FROM tasks JOIN task_metadata ON task_id=tasks.id
            WHERE provider=? AND json_valid(payload)
                AND json_type(payload,'$.chat_settings.accepted_order')='integer'
                {scheduled}
            ORDER BY json_extract(payload,'$.chat_settings.accepted_order') DESC
        """, (provider,))
        recent = []
        for raw, in rows:
            try:
                accepted = public_settings(json.loads(raw))
            except AdmissionError:
                continue
            choice = {'model': accepted['model'], 'reasoning_effort': accepted['reasoning_effort']}
            if choice not in recent:
                recent.append(choice)
                if len(recent) == 3:
                    break
        return recent


def foreign_runtime_home(saved):
    """Recognize a synced foreign Windows runtime without probing its filesystem."""
    local = os.environ.get("LOCALAPPDATA")
    if not isinstance(saved, str) or not local:
        return False
    home, local_path = PureWindowsPath(saved), PureWindowsPath(local)
    if not home.is_absolute() or not local_path.is_absolute():
        return False
    parts = home.parts
    for index in range(1, len(parts) - 2):
        if [part.casefold() for part in parts[index:index + 2]] == ["890-workbench", "agent"]:
            return PureWindowsPath(*parts[:index]) != local_path
    return False


def foreign_task_display(task, reply_id, conversation=None):
    """Project a terminal reply only when its task and current attempt both match."""
    if task["status"] in TERMINAL_STATUSES:
        return task["status"], None
    if (not reply_id or not isinstance(conversation, dict)
            or conversation.get("id") != task["conversation_id"]):
        return "sync_pending", None
    for message in reversed(conversation.get("messages", [])):
        if (isinstance(message, dict) and message.get("role") == "assistant"
                and message.get("id") == reply_id and message.get("local_agent_task_id") == task["id"]
                and message.get("local_agent_status") in TERMINAL_STATUSES):
            return message["local_agent_status"], message
    return "sync_pending", None


def foreign_execution_notice(status):
    if status == "sync_pending":
        return "此任务来自另一台电脑，执行状态尚未同步；当前仅显示已同步记录。"
    if status == "completed":
        return "此任务已在原电脑完成，当前显示同步记录。"
    return "此任务已在原电脑结束，当前显示同步记录。"


def conversation_task_summaries(database, conversation_ids, load_conversation=None):
    """Read only the latest indexed task for each visible conversation."""
    path = Path(database)
    identities = set(conversation_ids)
    if not identities or not path.is_file():
        return {}
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        results = {}
        for identity in identities:
            row = db.execute("""SELECT id, status, updated_at, mode FROM tasks WHERE conversation_id = ?
                ORDER BY created_at DESC, id DESC LIMIT 1""", (identity,)).fetchone()
            if row:
                results[identity] = {"last_task_id": row[0], "last_task_status": row[1],
                                     "last_task_updated_at": row[2],
                                     "sidebar_attention_reason": None, "sidebar_attention_task_id": None}
                home = db.execute("SELECT json_extract(payload, '$.runtime_home') FROM task_metadata WHERE task_id=?", (row[0],)).fetchone()
                if home and foreign_runtime_home(home[0]):
                    conversation, reply_id = None, None
                    if row[1] not in TERMINAL_STATUSES:
                        attempt = db.execute("SELECT json_extract(payload, '$.id') FROM events WHERE task_id=? AND type='task.attempt' ORDER BY sequence DESC LIMIT 1", (row[0],)).fetchone()
                        if attempt and attempt[0]:
                            reply_id = "local-" + row[0] + "-" + attempt[0] + ("-plan" if row[3] == "plan" else "")
                            if load_conversation:
                                try:
                                    conversation = load_conversation(identity)
                                except Exception:
                                    # A deleted or not-yet-synced conversation cannot prove a terminal state.
                                    pass
                    status, _message = foreign_task_display({"id": row[0], "status": row[1], "conversation_id": identity}, reply_id, conversation)
                    results[identity].update(last_task_execution_scope="other_device", last_task_display_status=status)
        from .sidebar_attention import pending_attention
        for identity, attention in pending_attention(db, identities).items():
            if identity in results and results[identity].get('last_task_execution_scope') != 'other_device':
                results[identity].update(sidebar_attention_reason=attention['reason'],
                                         sidebar_attention_task_id=attention['task_id'])
        return results


class LocalAgentLedger:
    """One connection per instance; transactions also serialize other instances.

    All read methods return detached dictionaries. Runtime recovery should call
    ``reconcile_interrupted`` only after confirming the previous owner has stopped.
    The database is customer state and must not be included in a release package.
    """

    def __init__(self, db_path):
        path = str(db_path)
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._closed = False
        self._large_metadata = {}
        self._queue_metadata = {}
        self._metadata_version = None
        self._db = sqlite3.connect(path, timeout=5, isolation_level=None, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        try:
            self._db.execute("PRAGMA foreign_keys=ON")
            self._db.execute("PRAGMA busy_timeout=5000")
            version = self._db.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1):
                raise ValueError("Unsupported local agent ledger schema version")
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA synchronous=FULL")
            self._db.executescript("""
                BEGIN IMMEDIATE;
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, thread_id TEXT,
                    model TEXT NOT NULL, provider TEXT NOT NULL, mode TEXT NOT NULL,
                    workdir TEXT NOT NULL, status TEXT NOT NULL, active_turn_id TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS tasks_conversation ON tasks(conversation_id, created_at, id);
                CREATE TABLE IF NOT EXISTS task_metadata (
                    task_id TEXT PRIMARY KEY REFERENCES tasks(id), payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS conversation_forks (
                    conversation_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE,
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS conversation_imports (
                    conversation_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL UNIQUE,
                    provider TEXT NOT NULL, source_key TEXT NOT NULL, payload TEXT NOT NULL,
                    UNIQUE(provider, source_key)
                );
                CREATE TABLE IF NOT EXISTS history_checkpoints (
                    conversation_id TEXT NOT NULL, epoch INTEGER NOT NULL,
                    operation_id TEXT NOT NULL, payload TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, epoch), UNIQUE(conversation_id, operation_id)
                );
                CREATE TABLE IF NOT EXISTS history_operations (
                    conversation_id TEXT NOT NULL, operation_id TEXT NOT NULL, state TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, operation_id)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS history_operation_pending
                    ON history_operations(conversation_id) WHERE state='pending';
                CREATE TABLE IF NOT EXISTS events (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
                    task_id TEXT NOT NULL REFERENCES tasks(id), type TEXT NOT NULL,
                    payload TEXT NOT NULL, created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS events_task ON events(task_id, sequence);
                CREATE INDEX IF NOT EXISTS events_approval ON events(task_id, sequence)
                    WHERE type='task.approval';
                CREATE TABLE IF NOT EXISTS questions (
                    task_id TEXT NOT NULL REFERENCES tasks(id), id TEXT NOT NULL,
                    payload TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL,
                    answer TEXT, created_at TEXT NOT NULL, answered_at TEXT,
                    PRIMARY KEY(task_id, id)
                );
                CREATE TABLE IF NOT EXISTS tool_calls (
                    task_id TEXT NOT NULL REFERENCES tasks(id), id TEXT NOT NULL,
                    name TEXT NOT NULL, arguments TEXT NOT NULL, input_fingerprint TEXT NOT NULL,
                    status TEXT NOT NULL, remote_task_id TEXT, output_paths TEXT NOT NULL,
                    result TEXT, error TEXT, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    finished_at TEXT, PRIMARY KEY(task_id, id)
                );
                CREATE TABLE IF NOT EXISTS reply_projections (
                    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
                    payload TEXT NOT NULL, delivered INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS mcp_result_displays (
                    task_id TEXT NOT NULL, call_id TEXT NOT NULL, blocks TEXT NOT NULL,
                    PRIMARY KEY(task_id, call_id), FOREIGN KEY(task_id, call_id)
                    REFERENCES tool_calls(task_id, id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS mcp_app_calls (
                    task_id TEXT NOT NULL REFERENCES tasks(id), origin_call_id TEXT NOT NULL,
                    id TEXT NOT NULL, registration_id TEXT NOT NULL, source_identity TEXT NOT NULL,
                    name TEXT NOT NULL, arguments TEXT NOT NULL, input_fingerprint TEXT NOT NULL,
                    status TEXT NOT NULL, result TEXT, error TEXT,
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                    PRIMARY KEY(task_id, origin_call_id, id)
                );
                PRAGMA user_version=1;
                COMMIT;
            """)
        except Exception:
            self._db.close()
            self._closed = True
            raise

    def _check_open(self):
        if self._closed:
            raise RuntimeError("Local agent ledger is closed")

    @contextmanager
    def _transaction(self):
        with self._lock:
            self._check_open()
            self._db.execute("BEGIN IMMEDIATE")
            try:
                yield self._db
                self._db.execute("COMMIT")
            except BaseException:
                self._db.execute("ROLLBACK")
                raise

    @staticmethod
    def _decode(row, *json_fields) -> Optional[dict]:
        if row is None:
            return None
        result = dict(row)
        for key in json_fields:
            result[key] = json.loads(result[key]) if result[key] is not None else None
        return result

    @staticmethod
    def _require_task(db, task_id):
        row = db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        if row is None:
            raise KeyError(task_id)
        return row

    @staticmethod
    def _event(db, task_id, event_type, payload):
        created = _now()
        encoded = _json(payload)
        cursor = db.execute("INSERT INTO events(task_id,type,payload,created_at) VALUES(?,?,?,?)",
                            (task_id, event_type, encoded, created))
        return {"sequence": cursor.lastrowid, "task_id": task_id, "type": event_type,
                "payload": json.loads(encoded), "created_at": created}

    def create_task(self, conversation_id: str, *, model: str, provider: str, workdir: str,
                    mode: str = "default", task_id: Optional[str] = None,
                    thread_id: Optional[str] = None, metadata: Optional[dict] = None,
                    queue_change=None, queue_status="queued", execution_context=None,
                    history_operation_id=None) -> dict:
        if mode not in MODES:
            raise ValueError("Unsupported task mode")
        if queue_status not in {"queued", "interrupted"}:
            raise ValueError("Invalid initial queue status")
        if not all(isinstance(value, str) and value for value in (conversation_id, model, provider, workdir)):
            raise ValueError("Task conversation, model, provider and workdir are required")
        task_id = task_id or uuid.uuid4().hex
        now = _now()
        with self._transaction() as db:
            _check_import_thread(db, conversation_id, thread_id)
            if history_operation_id is not None:
                head = db.execute('SELECT payload FROM history_checkpoints WHERE conversation_id=? ORDER BY epoch DESC LIMIT 1',
                                  (conversation_id,)).fetchone()
                checkpoint = json.loads(head[0]) if head else None
                pending = db.execute("SELECT operation_id FROM history_operations WHERE conversation_id=? AND state='pending'",
                                     (conversation_id,)).fetchone()
                if (not isinstance(history_operation_id, str) or not history_operation_id
                        or not checkpoint or checkpoint['operation_id'] != history_operation_id
                        or not pending or pending[0] != history_operation_id
                        or not isinstance(metadata, dict) or metadata.get('history_operation_id') != history_operation_id
                        or type(metadata.get('history_epoch')) is not int or metadata['history_epoch'] != checkpoint['epoch']
                        or not isinstance(metadata.get('idempotency_key'), str) or not metadata['idempotency_key']
                        or metadata.get('runtime_home') != checkpoint['runtime_home']
                        or thread_id not in (None, checkpoint['thread_id']) or queue_change or queue_status != 'queued'):
                    raise LedgerConflictError('历史编辑接力身份不匹配，未受理新任务。')
                db.execute("UPDATE history_operations SET state='finished' WHERE conversation_id=? AND operation_id=?",
                           (conversation_id, history_operation_id))
            if metadata is not None and 'history_epoch' in metadata:
                epoch = db.execute('SELECT COALESCE(MAX(epoch),0) FROM history_checkpoints WHERE conversation_id=?',
                                   (conversation_id,)).fetchone()[0]
                if (type(metadata['history_epoch']) is not int or metadata['history_epoch'] != epoch
                        or db.execute("SELECT 1 FROM history_operations WHERE conversation_id=? AND state='pending'",
                                      (conversation_id,)).fetchone()):
                    raise LedgerConflictError('聊天历史已变化或正在编辑，未受理新任务。')
            if queue_change:
                self._update_queued_tasks(db, *queue_change)
            if db.execute("SELECT 1 FROM tasks WHERE id=?", (task_id,)).fetchone():
                raise LedgerConflictError("Task ID already exists")
            db.execute("""INSERT INTO tasks(id,conversation_id,thread_id,model,provider,mode,workdir,
                          status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,'queued',?,?)""",
                       (task_id, conversation_id, thread_id, model, provider, mode, workdir, now, now))
            if metadata is not None:
                db.execute("INSERT INTO task_metadata(task_id,payload) VALUES(?,?)", (task_id, _json(metadata)))
            if execution_context is not None:
                _put_execution_context(db, task_id, execution_context)
            if queue_status != "queued":
                db.execute("UPDATE tasks SET status=? WHERE id=?", (queue_status, task_id))
            self._event(db, task_id, "task.created", {"status": queue_status, "mode": mode})
            return dict(self._require_task(db, task_id))

    def get_task(self, task_id: str) -> Optional[dict]:
        with self._lock:
            self._check_open()
            return self._decode(self._db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone())

    def get_conversation_fork(self, conversation_id):
        with self._lock:
            self._check_open()
            row = self._db.execute('SELECT payload FROM conversation_forks WHERE conversation_id=?',
                                   (conversation_id,)).fetchone()
            return _conversation_fork(conversation_id, json.loads(row[0])) if row else None

    def get_conversation_import(self, conversation_id):
        with self._lock:
            self._check_open()
            row = self._db.execute('SELECT payload FROM conversation_imports WHERE conversation_id=?',
                                   (conversation_id,)).fetchone()
            return _conversation_import(conversation_id, json.loads(row[0])) if row else None

    def imported_conversation_for_source(self, provider, source_key):
        with self._lock:
            self._check_open()
            row = self._db.execute('SELECT conversation_id FROM conversation_imports WHERE provider=? AND source_key=?',
                                   (provider, source_key)).fetchone()
            return row[0] if row else None

    def bind_conversation_import(self, conversation_id, value):
        """Attach an actual import's verified thread to this owner's conversation without creating a turn."""
        value = _conversation_import(conversation_id, value)
        encoded = _json(value)
        with self._transaction() as db:
            row = db.execute('SELECT payload FROM conversation_imports WHERE conversation_id=?',
                             (conversation_id,)).fetchone()
            if row:
                if row[0] != encoded:
                    raise LedgerConflictError('导入的聊天已绑定，不能替换其来源或历史。')
                return json.loads(row[0])
            ids = (conversation_id, value['thread_id'])
            if (db.execute('SELECT 1 FROM tasks WHERE conversation_id=? OR thread_id=?', ids).fetchone()
                    or db.execute('SELECT 1 FROM conversation_forks WHERE conversation_id=? OR thread_id=?', ids).fetchone()):
                raise LedgerConflictError('聊天或原生线程已经使用，无法绑定导入。')
            try:
                db.execute('INSERT INTO conversation_imports(conversation_id,thread_id,provider,source_key,payload) '
                           'VALUES(?,?,?,?,?)', (*ids, value['provider'], value['source_key'], encoded))
            except sqlite3.IntegrityError as exc:
                raise LedgerConflictError('此导入来源或原生线程已绑定到其他聊天。') from exc
        return json.loads(encoded)

    def get_history_checkpoint(self, conversation_id):
        with self._lock:
            self._check_open()
            row = self._db.execute('SELECT payload FROM history_checkpoints WHERE conversation_id=? ORDER BY epoch DESC LIMIT 1',
                                   (conversation_id,)).fetchone()
            return _history_checkpoint(json.loads(row[0])) if row else None

    def commit_history_checkpoint(self, conversation_id, checkpoint, expected_epoch=0):
        """Commit a verified history cut, retaining every older audit checkpoint."""
        if (not isinstance(conversation_id, str) or not conversation_id
                or type(expected_epoch) is not int or expected_epoch < 0):
            raise ValueError('历史检查点身份或预期代次无效。')
        value = _history_checkpoint(checkpoint)
        encoded = _json(value)
        with self._transaction() as db:
            prior = db.execute('SELECT payload FROM history_checkpoints WHERE conversation_id=? AND operation_id=?',
                               (conversation_id, value['operation_id'])).fetchone()
            if prior:
                if prior[0] != encoded:
                    raise LedgerConflictError('历史编辑标识已用于不同的检查点。')
                return json.loads(prior[0])
            epoch = db.execute('SELECT COALESCE(MAX(epoch),0) FROM history_checkpoints WHERE conversation_id=?',
                               (conversation_id,)).fetchone()[0]
            if epoch != expected_epoch or value['epoch'] != epoch + 1:
                raise LedgerConflictError('聊天历史代次已变化，请核对后再提交。')
            db.execute('INSERT INTO history_checkpoints VALUES(?,?,?,?)',
                       (conversation_id, value['epoch'], value['operation_id'], encoded))
        return json.loads(encoded)

    def get_history_operation(self, conversation_id):
        with self._lock:
            self._check_open()
            row = self._db.execute("SELECT operation_id FROM history_operations WHERE conversation_id=? AND state='pending'",
                                   (conversation_id,)).fetchone()
            return {'operation_id': row[0]} if row else None

    def has_history_operations(self):
        with self._lock:
            self._check_open()
            return bool(self._db.execute("SELECT 1 FROM history_operations WHERE state='pending' LIMIT 1").fetchone())

    def begin_history_operation(self, conversation_id, operation_id):
        if not all(isinstance(value, str) and value for value in (conversation_id, operation_id)):
            raise ValueError('历史编辑身份无效。')
        with self._transaction() as db:
            prior = db.execute('SELECT operation_id,state FROM history_operations WHERE conversation_id=? AND (operation_id=? OR state=?)',
                               (conversation_id, operation_id, 'pending')).fetchall()
            if prior:
                if len(prior) != 1 or prior[0]['operation_id'] != operation_id or prior[0]['state'] != 'pending':
                    raise LedgerConflictError('聊天已有其他历史编辑，或该编辑已结束。')
            else:
                db.execute('INSERT INTO history_operations VALUES(?,?,?)', (conversation_id, operation_id, 'pending'))
        return {'operation_id': operation_id}

    def finish_history_operation(self, conversation_id, operation_id):
        with self._transaction() as db:
            prior = db.execute('SELECT state FROM history_operations WHERE conversation_id=? AND operation_id=?',
                               (conversation_id, operation_id)).fetchone()
            if prior is None:
                raise LedgerConflictError('没有匹配的历史编辑，不能清除操作锁。')
            if prior[0] == 'pending':
                db.execute("UPDATE history_operations SET state='finished' WHERE conversation_id=? AND operation_id=?",
                           (conversation_id, operation_id))

    def bind_conversation_fork(self, conversation_id, value):
        """Commit a private, verified native fork seed without creating a task."""
        value = _conversation_fork(conversation_id, value)
        encoded = _json(value)
        with self._transaction() as db:
            row = db.execute('SELECT payload FROM conversation_forks WHERE conversation_id=?',
                             (conversation_id,)).fetchone()
            if row:
                if row[0] != encoded:
                    raise LedgerConflictError('聊天分支已经绑定，不能替换其原生历史。')
                return json.loads(row[0])
            parent = db.execute('SELECT payload FROM conversation_forks WHERE conversation_id=?',
                                (value['source_conversation_id'],)).fetchone()
            anchor = (json.loads(parent[0])['home_conversation_id'] if parent else value['source_conversation_id'])
            if value['home_conversation_id'] != anchor:
                raise ValueError('聊天分支原始工作区身份不匹配。')
            if (db.execute('SELECT 1 FROM tasks WHERE conversation_id=?', (conversation_id,)).fetchone()
                    or db.execute('SELECT 1 FROM conversation_forks WHERE thread_id=?', (value['thread_id'],)).fetchone()
                    or db.execute('SELECT 1 FROM conversation_imports WHERE conversation_id=? OR thread_id=?',
                                  (conversation_id, value['thread_id'])).fetchone()):
                raise LedgerConflictError('聊天或原生线程已经使用，不能重新绑定分支。')
            db.execute('INSERT INTO conversation_forks(conversation_id,thread_id,payload) VALUES(?,?,?)',
                       (conversation_id, value['thread_id'], encoded))
        return json.loads(encoded)

    def list_tasks(self, conversation_id: Optional[str] = None) -> list[dict]:
        with self._lock:
            self._check_open()
            return [dict(row) for row in self._db.execute(
                "SELECT * FROM tasks WHERE (? IS NULL OR conversation_id=?) ORDER BY created_at,id", (conversation_id, conversation_id))]

    def get_metadata(self, task_id: str, *, queue_only=False) -> dict:
        with self._lock:
            self._check_open()
            # Conversations with image inputs can carry tens of MB in this row.
            # Invalidate on either this connection's writes or another writer's commit.
            version = (self._db.total_changes, self._db.execute("PRAGMA data_version").fetchone()[0])
            if version != self._metadata_version or self._db.in_transaction:
                self._large_metadata.clear()
                self._queue_metadata.clear()
                self._metadata_version = version
            if queue_only and task_id in self._queue_metadata:
                return deepcopy(self._queue_metadata[task_id])
            if task_id in self._large_metadata:
                value = self._large_metadata[task_id]
                large = True
            else:
                self._require_task(self._db, task_id)
                row = self._db.execute("SELECT payload FROM task_metadata WHERE task_id=?", (task_id,)).fetchone()
                if not row:
                    return {}
                value = json.loads(row[0])
                large = not self._db.in_transaction and 262144 <= len(row[0]) <= 64 * 1024 * 1024
            if queue_only:
                # Polling walks every task in a chat. Keep its small queue fields even
                # after the much larger native image inputs leave the two-row cache.
                summary = {k: value[k] for k in (
                    'runtime_home', 'input', 'idempotency_key', 'queued_after_id', 'queue_state',
                    'queue_actions', 'queue_edit', 'queue_edit_receipts', 'queue_transfer_id',
                    'queue_removal', 'queue_removed_message_id') if k in value}
                if large and len(_json(summary)) <= 262144:
                    if len(self._queue_metadata) >= 32 and task_id not in self._queue_metadata:
                        self._queue_metadata.pop(next(iter(self._queue_metadata)))
                    self._queue_metadata[task_id] = summary
                return deepcopy(summary)
            if large:
                if len(self._large_metadata) == 2 and task_id not in self._large_metadata:
                    self._large_metadata.pop(next(iter(self._large_metadata)))
                self._large_metadata[task_id] = value
                return deepcopy(value)
            return value

    def get_execution_context(self, task_id: str):
        # An already open manager must use its admitted database, not silently
        # treat a substituted directory/path with no table as a legacy task.
        with self._lock:
            self._check_open()
            return _read_execution_context(self._db, task_id)

    def set_metadata(self, task_id: str, metadata: dict):
        with self._transaction() as db:
            self._require_task(db, task_id)
            db.execute("INSERT INTO task_metadata(task_id,payload) VALUES(?,?) ON CONFLICT(task_id) DO UPDATE SET payload=excluded.payload",
                       (task_id, _json(metadata)))

    def begin_wsl_resume(self, task_id, expected, metadata, key, *, plan_confirmation=None):
        """Reserve the explicit resume and its queue transition in one commit."""
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            row = db.execute("SELECT payload FROM task_metadata WHERE task_id=?", (task_id,)).fetchone()
            eligible=(task['status']=='plan_ready' and task['mode']=='plan' if plan_confirmation else
                      task['status'] in {'interrupted','cancelled','failed'})
            if not eligible or not row or json.loads(row[0])!=metadata or task['status']!=expected or task['provider']!='wsl':
                raise LedgerConflictError('WSL 任务已变化，请刷新后再继续。')
            mode=task['mode']
            if plan_confirmation:
                updated=dict(metadata,wsl_plan_execution=plan_confirmation)
                mode='default'
            else:
                updated=dict(metadata,wsl_resume_keys=[*metadata.get('wsl_resume_keys', []),key])
            db.execute("UPDATE task_metadata SET payload=? WHERE task_id=?", (_json(updated),task_id))
            db.execute("UPDATE tasks SET status='queued',mode=?,updated_at=? WHERE id=?", (mode,_now(),task_id))
            self._event(db,task_id,'task.updated',{'status':'queued','mode':mode})

    def dispatch_wsl_queue(self, task_id, thread_id):
        """Claim the waiting message and its original Linux thread in one transaction."""
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            row = db.execute("SELECT payload FROM task_metadata WHERE task_id=?", (task_id,)).fetchone()
            meta = json.loads(row[0]) if row else {}
            if (not thread_id or task['provider'] != 'wsl' or task['status'] != 'queued' or task['thread_id']
                    or not meta.get('wsl_target') or meta.get('queue_state') != 'waiting'):
                raise LedgerConflictError('WSL 排队消息已变化。')
            _check_import_thread(db, task['conversation_id'], thread_id)
            meta['queue_state'] = 'dispatched'
            meta.pop('queue_launch_failed', None)
            db.execute("UPDATE tasks SET thread_id=?,updated_at=? WHERE id=?", (thread_id,_now(),task_id))
            db.execute("UPDATE task_metadata SET payload=? WHERE task_id=?", (_json(meta),task_id))
            self._event(db, task_id, 'task.queue', {'state':'dispatched'})

    def bind_thread_tools(self, task_id, thread_id, state):
        """Bind a new native thread and its verified tools receipt together."""
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            if task['thread_id'] or task['active_turn_id']:
                raise LedgerConflictError('任务已经绑定原生线程。')
            _check_import_thread(db, task['conversation_id'], thread_id)
            row = db.execute('SELECT payload FROM task_metadata WHERE task_id=?', (task_id,)).fetchone()
            metadata = json.loads(row[0]) if row else {}
            metadata['dynamic_tools_state'] = state
            db.execute('UPDATE tasks SET thread_id=?,updated_at=? WHERE id=?', (thread_id, _now(), task_id))
            db.execute('INSERT INTO task_metadata(task_id,payload) VALUES(?,?) ON CONFLICT(task_id) DO UPDATE SET payload=excluded.payload',
                       (task_id, _json(metadata)))
            self._event(db, task_id, 'task.updated', {'thread_id': thread_id})

    def bind_workspace_dispatch(self, task_id, expected_metadata, decision):
        """Freeze operation authority once, retaining the original admission row."""
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            current = db.execute('SELECT payload FROM task_metadata WHERE task_id=?', (task_id,)).fetchone()
            metadata = json.loads(current[0]) if current else {}
            if metadata != expected_metadata or metadata.get('workspace_decision') or metadata.get('turn_submission') or task['active_turn_id']:
                raise LedgerConflictError('任务已提交或派发工作区已经固定。')
            context = decision['execution_context']
            db.execute('UPDATE tasks SET workdir=? WHERE id=?', (context['workdir'], task_id))
            metadata['workspace_decision'] = decision
            if metadata.get('summary_refresh'):
                metadata['summary_refresh'] = {'version': 1, 'project_id': context['project_id'],
                    'workdir': context['workdir'], 'identity': context['identity']}
            db.execute('UPDATE task_metadata SET payload=? WHERE task_id=?', (_json(metadata), task_id))
            db.execute('CREATE TABLE IF NOT EXISTS task_workspace_contexts (task_id TEXT PRIMARY KEY REFERENCES tasks(id), payload TEXT NOT NULL)')
            db.execute('INSERT INTO task_workspace_contexts VALUES(?,?)', (task_id, _json(_execution_binding(db, task_id, context))))
            self._event(db, task_id, 'task.workspace.dispatched', {'revision': decision['revision'], 'workdir': context['workdir']})

    def update_queued_tasks(self, expected, changes, event_type, statuses=None):
        """Commit an entire queue mutation or nothing; no task is dispatched here."""
        with self._transaction() as db:
            self._update_queued_tasks(db, expected, changes, event_type, statuses)

    def _update_queued_tasks(self, db, expected, changes, event_type, statuses=None):
        for task_id, (status, metadata) in expected.items():
            task = self._require_task(db, task_id)
            row = db.execute("SELECT payload FROM task_metadata WHERE task_id=?", (task_id,)).fetchone()
            if task["status"] != status or (json.loads(row[0]) if row else {}) != metadata:
                raise LedgerConflictError("队列已变化，请刷新后再修改。")
        for task_id, metadata in changes.items():
            task = self._require_task(db, task_id)
            original = expected[task_id][1]
            removal = original.get("queue_removal") or {}
            restoring = (event_type == "task.queue.removal_restored" and task["status"] == "cancelled"
                         and original.get("queue_state") == "consumed" and removal.get("restorable")
                         and original.get("queue_removed_message_id") == "local-user-" + original["idempotency_key"]
                         and metadata.get("queue_removal", {}).get("version") == removal["version"] + 1
                         and metadata.get("queue_state") in {"waiting", "paused"})
            editable = (task["status"] in {"queued", "interrupted"}
                        and original.get("queue_state") in {"waiting", "paused", "editing", "sending", "unknown"})
            if (not (editable or restoring) or task["thread_id"] or task["active_turn_id"]
                    or ((restoring or not original.get("queue_launch_failed")) and
                        db.execute("SELECT 1 FROM events WHERE task_id=? AND type='task.attempt' LIMIT 1", (task_id,)).fetchone())):
                raise LedgerConflictError("消息已经派发，不能修改排队内容。")
            db.execute("UPDATE task_metadata SET payload=? WHERE task_id=?", (_json(metadata), task_id))
            status = (statuses or {}).get(task_id)
            if status is not None:
                if status not in {"queued", "interrupted", "cancelled"}:
                    raise ValueError("Invalid queue status")
                db.execute("UPDATE tasks SET status=?,updated_at=? WHERE id=?", (status, _now(), task_id))
            self._event(db, task_id, event_type, {"after_task_id": metadata.get("queued_after_id"),
                "state": metadata.get("queue_state"), "status": status})

    def cancel_questions(self, task_id: str, reason: str = "turn_cancelled", *, include_async: bool = True):
        with self._transaction() as db:
            for row in db.execute("SELECT id,payload FROM questions WHERE task_id=? AND status='pending'", (task_id,)).fetchall():
                if not include_async and json.loads(row["payload"]).get("kind") == "async":
                    continue
                db.execute("UPDATE questions SET status='cancelled',version=version+1 WHERE task_id=? AND id=?", (task_id, row["id"]))
                self._event(db, task_id, "question.cancelled", {"id": row["id"], "reason": reason})

    def resolve_question(self, task_id: str, question_id: str):
        with self._transaction() as db:
            cursor = db.execute("UPDATE questions SET status='cancelled',version=version+1 WHERE task_id=? AND id=? AND status='pending'",
                                (task_id, question_id))
            if cursor.rowcount:
                self._event(db, task_id, "question.cancelled", {"id": question_id, "reason": "server_resolved"})

    def queue_projection(self, task_id: str, projection_id: str, snapshot: dict):
        with self._transaction() as db:
            self._require_task(db, task_id)
            db.execute("""INSERT INTO reply_projections(id,task_id,payload) VALUES(?,?,?)
                ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,
                delivered=CASE WHEN reply_projections.payload=excluded.payload THEN reply_projections.delivered ELSE 0 END""",
                       (projection_id, task_id, _json(snapshot)))

    def pending_projections(self, task_id=None):
        with self._lock:
            self._check_open()
            return [self._decode(row, "payload") for row in self._db.execute(
                "SELECT * FROM reply_projections WHERE delivered=0 AND (? IS NULL OR task_id=?) ORDER BY rowid",
                (task_id, task_id))]

    def deliver_projection(self, projection_id, snapshot):
        with self._transaction() as db:
            db.execute("UPDATE reply_projections SET delivered=1 WHERE id=? AND payload=?", (projection_id, _json(snapshot)))

    def update_task(self, task_id: str, *, status=_UNSET, thread_id=_UNSET,
                    active_turn_id=_UNSET, mode=_UNSET, expected_status=_UNSET) -> dict:
        if status is not _UNSET and status not in TASK_STATUSES:
            raise ValueError("Unsupported task status")
        if mode is not _UNSET and mode not in MODES:
            raise ValueError("Unsupported task mode")
        updates = {key: value for key, value in (("status", status), ("thread_id", thread_id),
                   ("active_turn_id", active_turn_id), ("mode", mode)) if value is not _UNSET}
        if not updates:
            raise ValueError("No task changes supplied")
        if status in {"completed", "failed", "cancelled", "plan_ready"}:
            if active_turn_id is not _UNSET and active_turn_id is not None:
                raise ValueError("An ended task turn cannot remain active")
            updates["active_turn_id"] = None
        with self._transaction() as db:
            row = self._require_task(db, task_id)
            if expected_status is not _UNSET and row["status"] != expected_status:
                raise LedgerConflictError("Task status changed")
            if thread_id is not _UNSET:
                _check_import_thread(db, row['conversation_id'], thread_id)
            if status in {"completed", "plan_ready"}:
                unresolved_tool = db.execute("SELECT 1 FROM tool_calls WHERE task_id=? AND status IN ('running','unknown') LIMIT 1",
                                             (task_id,)).fetchone()
                unanswered = any(json.loads(item["payload"]).get("kind") != "async" for item in db.execute(
                    "SELECT payload FROM questions WHERE task_id=? AND status='pending'", (task_id,)))
                if unresolved_tool or unanswered:
                    raise LedgerConflictError("Task still has unresolved work or questions")
            changed = {key: value for key, value in updates.items() if row[key] != value}
            if changed:
                changed["updated_at"] = _now()
                columns = ",".join(key + "=?" for key in changed)  # Keys are the fixed list above.
                db.execute("UPDATE tasks SET " + columns + " WHERE id=?", (*changed.values(), task_id))
                self._event(db, task_id, "task.updated", {key: value for key, value in changed.items() if key != "updated_at"})
            return dict(self._require_task(db, task_id))

    def append_event(self, task_id: str, event_type: str, payload: Any) -> dict:
        if not isinstance(event_type, str) or not event_type:
            raise ValueError("Event type is required")
        with self._transaction() as db:
            self._require_task(db, task_id)
            return self._event(db, task_id, event_type, payload)

    def list_events(self, task_id: str, *, after_sequence: int = 0, limit: int = 200) -> list[dict]:
        if after_sequence < 0 or not 1 <= limit <= 1000:
            raise ValueError("Invalid event cursor or page size")
        with self._lock:
            self._check_open()
            return [self._decode(row, "payload") for row in self._db.execute(
                "SELECT * FROM events WHERE task_id=? AND sequence>? ORDER BY sequence LIMIT ?",
                (task_id, after_sequence, limit))]

    def request_question(self, task_id: str, question_id: str, payload: Any) -> dict:
        encoded = _json(payload)
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            row = db.execute("SELECT * FROM questions WHERE task_id=? AND id=?", (task_id, question_id)).fetchone()
            if row:
                if row["payload"] != encoded:
                    raise LedgerConflictError("Question ID was reused with different content")
                return self._decode(row, "payload", "answer")
            if task["status"] in {"cancelled", "failed"} or (task["status"] in {"completed", "plan_ready"} and payload.get("kind") != "async"):
                raise LedgerConflictError("Resume the task before adding a new question")
            db.execute("""INSERT INTO questions(task_id,id,payload,status,version,created_at)
                          VALUES(?,?,?,'pending',1,?)""", (task_id, question_id, encoded, _now()))
            self._event(db, task_id, "question.requested", {"id": question_id, "version": 1, "payload": payload})
            return self._decode(db.execute("SELECT * FROM questions WHERE task_id=? AND id=?", (task_id, question_id)).fetchone(), "payload", "answer")

    def get_question(self, task_id: str, question_id: str) -> Optional[dict]:
        with self._lock:
            self._check_open()
            return self._decode(self._db.execute("SELECT * FROM questions WHERE task_id=? AND id=?", (task_id, question_id)).fetchone(), "payload", "answer")

    def list_questions(self, task_id: str, *, pending_only: bool = False) -> list[dict]:
        with self._lock:
            self._check_open()
            return [self._decode(row, "payload", "answer") for row in self._db.execute(
                "SELECT * FROM questions WHERE task_id=? AND (?=0 OR status='pending') ORDER BY created_at,id",
                (task_id, int(pending_only)))]

    def answer_question(self, task_id: str, question_id: str, answer: Any, *, expected_version: int = 1) -> dict:
        encoded = _json(answer)
        with self._transaction() as db:
            row = db.execute("SELECT * FROM questions WHERE task_id=? AND id=?", (task_id, question_id)).fetchone()
            if row is None:
                raise KeyError(question_id)
            if row["status"] == "answered":
                if row["answer"] != encoded:
                    raise LedgerConflictError("Question already has a different answer")
                return self._decode(row, "payload", "answer")
            if row["status"] != "pending":
                raise LedgerConflictError("Question is no longer waiting for an answer")
            if row["version"] != expected_version:
                raise LedgerConflictError("Question version changed")
            db.execute("""UPDATE questions SET answer=?,status='answered',version=version+1,answered_at=?
                          WHERE task_id=? AND id=? AND version=?""",
                       (encoded, _now(), task_id, question_id, expected_version))
            self._event(db, task_id, "question.answered", {"id": question_id, "version": expected_version + 1, "answer": answer})
            return self._decode(db.execute("SELECT * FROM questions WHERE task_id=? AND id=?", (task_id, question_id)).fetchone(), "payload", "answer")

    def prepare_app_call(self, task_id, origin_call_id, call_id, registration_id, source_identity, name, arguments):
        """An app operation is independent of the original task's completed state.

        The host must validate current ownership/permissions before calling this.
        This receipt grants no permission and never dispatches or retries work.
        """
        for value in (call_id, registration_id, name):
            if not isinstance(value, str) or not value or len(value) > 128:
                raise ValueError('Invalid MCP app call identity')
        if (not isinstance(arguments, dict) or not isinstance(source_identity, str)
                or len(source_identity) != 64 or any(c not in '0123456789abcdef' for c in source_identity)):
            raise ValueError('Invalid MCP app call source')
        encoded = _json(arguments)
        fingerprint = hashlib.sha256(_json([registration_id, source_identity, name, arguments]).encode('utf8')).hexdigest()
        with self._transaction() as db:
            self._require_task(db, task_id)
            origin = db.execute('SELECT status,result FROM tool_calls WHERE task_id=? AND id=?',
                                (task_id, origin_call_id)).fetchone()
            result = json.loads(origin['result']) if origin and origin['result'] else {}
            descriptor = result.get('mcp_app') if isinstance(result, dict) else None
            if (not origin or origin['status'] not in {'completed', 'failed'}
                    or not isinstance(descriptor, dict) or descriptor.get('source_identity') != source_identity):
                raise LedgerConflictError('MCP app has no matching genuine tool result')
            row = db.execute('SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id=?',
                             (task_id, origin_call_id, call_id)).fetchone()
            if row:
                if row['input_fingerprint'] != fingerprint or row['arguments'] != encoded:
                    raise LedgerConflictError('MCP app call ID was reused with different input or owner registration')
                return self._decode(row, 'arguments', 'result', 'error'), False
            if db.execute("SELECT 1 FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND status IN ('running','unknown')",
                          (task_id, origin_call_id)).fetchone():
                raise LedgerConflictError('MCP app has an in-flight or unknown action; no action was retried')
            now = _now()
            db.execute('''INSERT INTO mcp_app_calls(task_id,origin_call_id,id,registration_id,source_identity,
                       name,arguments,input_fingerprint,status,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,'prepared',?,?)''',
                       (task_id, origin_call_id, call_id, registration_id, source_identity, name, encoded, fingerprint, now, now))
            self._event(db, task_id, 'mcp_app.prepared', dict(origin_call_id=origin_call_id, id=call_id,
                registration_id=registration_id, input_fingerprint=fingerprint))
            return self._decode(db.execute('SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id=?',
                (task_id, origin_call_id, call_id)).fetchone(), 'arguments', 'result', 'error'), True

    def submit_app_call(self, task_id, origin_call_id, call_id, registration_id, source_identity):
        """Called at the existing MCP before-submit boundary after current approval."""
        with self._transaction() as db:
            row = db.execute('SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id=?',
                             (task_id, origin_call_id, call_id)).fetchone()
            if (not row or row['registration_id'] != registration_id or row['source_identity'] != source_identity
                    or row['status'] != 'prepared'):
                raise LedgerConflictError('MCP app call cannot be submitted again or by another registration')
            if db.execute("SELECT 1 FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id!=? AND status IN ('running','unknown')",
                          (task_id, origin_call_id, call_id)).fetchone():
                raise LedgerConflictError('Another MCP app action is running or unknown; submission is blocked')
            db.execute("UPDATE mcp_app_calls SET status='running',updated_at=? WHERE task_id=? AND origin_call_id=? AND id=?",
                       (_now(), task_id, origin_call_id, call_id))
            self._event(db, task_id, 'mcp_app.submitted', dict(origin_call_id=origin_call_id, id=call_id))

    def finish_app_call(self, task_id, origin_call_id, call_id, registration_id, source_identity, *, status, result=None, error=None):
        if status not in {'completed', 'failed', 'unknown'}:
            raise ValueError('Invalid MCP app outcome')
        final = dict(status=status, result=_json(result), error=_json(error))
        with self._transaction() as db:
            row = db.execute('SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id=?',
                             (task_id, origin_call_id, call_id)).fetchone()
            if not row or row['registration_id'] != registration_id or row['source_identity'] != source_identity:
                raise LedgerConflictError('MCP app outcome belongs to another registration')
            if row['status'] in {'completed', 'failed'}:
                if any(row[key] != value for key, value in final.items()):
                    raise LedgerConflictError('MCP app already has a different final outcome')
            else:
                if row['status'] == 'prepared' and status != 'failed':
                    raise LedgerConflictError('An unsubmitted MCP app action cannot have an execution outcome')
                db.execute('UPDATE mcp_app_calls SET status=?,result=?,error=?,updated_at=? WHERE task_id=? AND origin_call_id=? AND id=?',
                    (*final.values(), _now(), task_id, origin_call_id, call_id))
                self._event(db, task_id, 'mcp_app.finished', dict(origin_call_id=origin_call_id, id=call_id, status=status))
            return self._decode(db.execute('SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? AND id=?',
                (task_id, origin_call_id, call_id)).fetchone(), 'arguments', 'result', 'error')

    def retire_app_calls(self, *, task_id=None, origin_call_id=None, registration_id=None):
        """Revoke one live registration, or recover all app operations after host restart."""
        scoped = (task_id, origin_call_id, registration_id)
        if any(value is not None for value in scoped) and not all(isinstance(value, str) and value for value in scoped):
            raise ValueError('MCP app retirement requires the complete registration identity')
        with self._transaction() as db:
            clause = ' AND task_id=? AND origin_call_id=? AND registration_id=?' if task_id else ''
            rows = db.execute("SELECT * FROM mcp_app_calls WHERE status IN ('prepared','running')" + clause,
                              scoped if task_id else ()).fetchall()
            for row in rows:
                status = 'unknown' if row['status'] == 'running' else 'failed'
                error = _json(dict(code='app_registration_closed', outcome_unknown=status == 'unknown'))
                db.execute('UPDATE mcp_app_calls SET status=?,error=?,updated_at=? WHERE task_id=? AND origin_call_id=? AND id=?',
                    (status, error, _now(), row['task_id'], row['origin_call_id'], row['id']))
                self._event(db, row['task_id'], 'mcp_app.retired', dict(origin_call_id=row['origin_call_id'], id=row['id'], status=status))
            return len(rows)

    def list_app_calls(self, task_id, origin_call_id):
        with self._lock:
            self._check_open()
            return [self._decode(row, 'arguments', 'result', 'error') for row in self._db.execute(
                'SELECT * FROM mcp_app_calls WHERE task_id=? AND origin_call_id=? ORDER BY created_at,id',
                (task_id, origin_call_id))]

    def begin_tool(self, task_id: str, call_id: str, name: str, arguments: Any) -> tuple[dict, bool]:
        """Return (record, created). False means never automatically execute again."""
        encoded = _json(arguments)
        fingerprint = hashlib.sha256(encoded.encode("utf-8")).hexdigest()
        with self._transaction() as db:
            task = self._require_task(db, task_id)
            row = db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone()
            if row:
                if row["name"] != name or row["arguments"] != encoded:
                    raise LedgerConflictError("Tool call ID was reused with different input")
                return self._decode(row, "arguments", "output_paths", "result", "error"), False
            if task["status"] in {"completed", "plan_ready", "cancelling", "cancelled", "interrupted", "failed"}:
                raise LedgerConflictError("Resume the task before starting new tool work")
            now = _now()
            db.execute("""INSERT INTO tool_calls(task_id,id,name,arguments,input_fingerprint,status,output_paths,started_at,updated_at)
                          VALUES(?,?,?,?,?,'running','[]',?,?)""", (task_id, call_id, name, encoded, fingerprint, now, now))
            self._event(db, task_id, "tool.started", {"id": call_id, "name": name, "input_fingerprint": fingerprint})
            return self._decode(db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone(),
                                "arguments", "output_paths", "result", "error"), True

    def set_tool_remote_task_id(self, task_id: str, call_id: str, remote_task_id: str) -> dict:
        """Checkpoint a submitted remote job before polling or downloading it."""
        if not isinstance(remote_task_id, str) or not remote_task_id:
            raise ValueError("Remote task ID is required")
        with self._transaction() as db:
            row = db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone()
            if row is None:
                raise KeyError(call_id)
            if row["remote_task_id"] is not None and row["remote_task_id"] != remote_task_id:
                raise LedgerConflictError("Tool call already references a different remote task")
            if row["remote_task_id"] is None:
                db.execute("UPDATE tool_calls SET remote_task_id=?,updated_at=? WHERE task_id=? AND id=?",
                           (remote_task_id, _now(), task_id, call_id))
                self._event(db, task_id, "tool.remote_task", {"id": call_id, "remote_task_id": remote_task_id})
            return self._decode(db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone(),
                                "arguments", "output_paths", "result", "error")

    def finish_tool(self, task_id: str, call_id: str, *, status: str = "completed", result: Any = None,
                    error: Any = None, output_paths: Sequence[str] = (), mcp_display_blocks=None) -> dict:
        if status not in {"completed", "failed"}:
            raise ValueError("Tool final status must be completed or failed")
        if isinstance(output_paths, (str, bytes)) or any(not isinstance(path, str) for path in output_paths):
            raise ValueError("output_paths must be a list of paths")
        final = {"status": status, "result": _json(result), "error": _json(error), "output_paths": _json(list(output_paths))}
        with self._transaction() as db:
            row = db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone()
            if row is None:
                raise KeyError(call_id)
            if row["status"] in {"completed", "failed"}:
                if any(row[key] != value for key, value in final.items()):
                    raise LedgerConflictError("Tool call already has a different final result")
                if mcp_display_blocks is not None and self.mcp_result_display(task_id, call_id) != mcp_display_blocks:
                    raise LedgerConflictError("Tool call already has different display content")
                return self._decode(row, "arguments", "output_paths", "result", "error")
            now = _now()
            db.execute("""UPDATE tool_calls SET status=?,result=?,error=?,output_paths=?,updated_at=?,finished_at=?
                          WHERE task_id=? AND id=?""", (*final.values(), now, now, task_id, call_id))
            if mcp_display_blocks:
                db.execute('INSERT INTO mcp_result_displays(task_id,call_id,blocks) VALUES(?,?,?)',
                           (task_id, call_id, _json(mcp_display_blocks)))
            self._event(db, task_id, "tool.finished", {"id": call_id, "status": status, "output_paths": list(output_paths)})
            return self._decode(db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone(),
                                "arguments", "output_paths", "result", "error")

    def mcp_result_display(self, task_id, call_id):
        with self._lock:
            row = self._db.execute('SELECT blocks FROM mcp_result_displays WHERE task_id=? AND call_id=?', (task_id, call_id)).fetchone()
            return json.loads(row[0]) if row else []

    def get_tool(self, task_id: str, call_id: str) -> Optional[dict]:
        with self._lock:
            self._check_open()
            return self._decode(self._db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone(),
                                "arguments", "output_paths", "result", "error")

    def resolve_tool(self, task_id: str, call_id: str, status: str, result: Any = None,
                     output_paths: Sequence[str] = (), *, source: str, note: str = "") -> dict:
        """Resolve only an unknown outcome and audit the evidence authority atomically."""
        if status not in {"completed", "failed"} or source not in {"user", "verified_tool"}:
            raise ValueError("Resolution requires a final outcome and a trusted source")
        if isinstance(output_paths, (str, bytes)) or any(not isinstance(path, str) for path in output_paths):
            raise ValueError("output_paths must be a list of paths")
        evidence = {"id": call_id, "status": status, "result": result, "output_paths": list(output_paths), "source": source, "note": note}
        encoded = _json(evidence)
        with self._transaction() as db:
            row = db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone()
            if row is None:
                raise KeyError(call_id)
            if row["status"] != "unknown":
                # Only a replay of this exact resolution is idempotent. Ordinary
                # completed/running calls are never overwritten by this API.
                if row["status"] == status and any(event["payload"] == encoded for event in db.execute(
                        "SELECT payload FROM events WHERE task_id=? AND type='tool.resolved'", (task_id,))):
                    return self._decode(row, "arguments", "output_paths", "result", "error")
                raise LedgerConflictError("Only an unknown tool outcome can be resolved")
            now = _now()
            db.execute("""UPDATE tool_calls SET status=?,result=?,error='null',output_paths=?,updated_at=?,finished_at=?
                          WHERE task_id=? AND id=?""", (status, _json(result), _json(list(output_paths)), now, now, task_id, call_id))
            self._event(db, task_id, "tool.resolved", evidence)
            return self._decode(db.execute("SELECT * FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone(),
                                "arguments", "output_paths", "result", "error")

    def mark_tool_unknown(self, task_id: str, call_id: str, reason: str):
        with self._transaction() as db:
            row = db.execute("SELECT status FROM tool_calls WHERE task_id=? AND id=?", (task_id, call_id)).fetchone()
            if row is None:
                raise KeyError(call_id)
            if row["status"] in {"completed", "failed"}:
                raise LedgerConflictError("A verified tool outcome cannot become unknown")
            if row["status"] != "unknown":
                db.execute("UPDATE tool_calls SET status='unknown',updated_at=? WHERE task_id=? AND id=?", (_now(), task_id, call_id))
                self._event(db, task_id, "tool.unknown", {"id": call_id, "reason": reason})

    def list_tools(self, task_id: str) -> list[dict]:
        with self._lock:
            self._check_open()
            return [self._decode(row, "arguments", "output_paths", "result", "error") for row in self._db.execute(
                "SELECT * FROM tool_calls WHERE task_id=? ORDER BY started_at,id", (task_id,))]

    def reconcile_interrupted(self, task_ids: Optional[Sequence[str]] = None) -> dict:
        """Record lost execution ownership, never resubmit or claim success.

        Waiting questions and ready plans remain available. Call only after the
        previous runtime has stopped; the ledger does not detect live processes.
        """
        with self._transaction() as db:
            selected = set(task_ids) if task_ids is not None else None
            changed_tasks, changed_tools = [], []
            now = _now()
            for row in db.execute("SELECT id,status,active_turn_id FROM tasks").fetchall():
                task_id = row["id"]
                if selected is not None and task_id not in selected:
                    continue
                if row["status"] in {"running", "cancelling"}:
                    db.execute("UPDATE tasks SET status='interrupted',active_turn_id=NULL,updated_at=? WHERE id=?", (now, task_id))
                    self._event(db, task_id, "task.interrupted", {"previous_status": row["status"]})
                    changed_tasks.append(task_id)
                elif row["active_turn_id"] is not None:
                    db.execute("UPDATE tasks SET active_turn_id=NULL,updated_at=? WHERE id=?", (now, task_id))
                    self._event(db, task_id, "task.turn_detached", {})
                for call in db.execute("SELECT id FROM tool_calls WHERE task_id=? AND status='running'", (task_id,)).fetchall():
                    db.execute("UPDATE tool_calls SET status='unknown',updated_at=? WHERE task_id=? AND id=?", (now, task_id, call["id"]))
                    self._event(db, task_id, "tool.unknown", {"id": call["id"], "reason": "runtime_interrupted"})
                    changed_tools.append({"task_id": task_id, "id": call["id"]})
            return {"tasks": changed_tasks, "tools": changed_tools}

    def close(self):
        with self._lock:
            if not self._closed:
                self._db.close()
                self._large_metadata.clear()
                self._queue_metadata.clear()
                self._closed = True

    def __enter__(self) -> LocalAgentLedger:
        self._check_open()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.close()
