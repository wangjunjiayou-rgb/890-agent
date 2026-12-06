"""Device-bound schedules reusing the normal conversation/task execution path."""
from __future__ import annotations

import asyncio
import hashlib
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import re
import socket
import sqlite3
import uuid
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .workspace import WorkspaceConflict

UTC = timezone.utc
ACTIVE = {"pending", "starting", "running", "waiting"}
TERMINAL = {"completed", "failed", "cancelled", "interrupted", "plan_ready"}
CONFIG = {"name", "prompt", "mode", "reuse_chat", "custom_rule", "conversation_id", "project_id", "provider", "model",
          "reasoning_effort", "access_mode", "plugin_ids", "skill_id", "rule", "timezone", "enabled", "notification_policy", "permission_source", "auto_archive", "execution_environment", "local_environment"}


def instant(value):
    if isinstance(value, datetime):
        result = value
    else:
        result = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("时间必须包含时区")
    return result.astimezone(UTC)


def stamp(value):
    return instant(value).isoformat(timespec="milliseconds")


def now():
    return datetime.now(UTC)


def fixed_clock(config):
    rule = config.get("rule", {})
    if rule.get("kind") in {"daily", "weekdays", "weekly", "once"}:
        return True
    return any(re.search(r'(?:^|;)BYHOUR=', line) and re.search(r'(?:^|;)BYMINUTE=', line)
               for line in rule.get("text", "").upper().replace("RRULE:", "").splitlines())


def followup_schedules(database, conversation_id):
    """Read exact followup ownership without creating a store or database."""
    path = Path(database)
    if not path.is_file():
        return []
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedules'").fetchone():
            return []
        result = []
        for row in db.execute('SELECT * FROM schedules WHERE deleted=0 ORDER BY created_at,id'):
            config = json.loads(row['config'])
            if config.get('mode') == 'followup' and config.get('conversation_id') == conversation_id:
                result.append({key: row[key] for key in ('id', 'revision', 'device_id')} | {
                    key: config[key] for key in ('name', 'enabled', 'mode', 'conversation_id')})
        return result
    finally:
        db.close()


def sidebar_schedules(database, conversation_ids):
    """Read active schedules for follow-up chats and chats created by a run."""
    path = Path(database)
    identities = set(conversation_ids)
    if not identities or not path.is_file():
        return {}
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='schedules'").fetchone():
            return {}
        columns = {row[1] for row in db.execute("PRAGMA table_info(schedules)")}
        due = 'COALESCE(next_run_nominal_at,next_run_at)' if 'next_run_nominal_at' in columns else 'next_run_at'
        schedules = {}
        result = {}
        for sid, config, when in db.execute(f"SELECT id,config,{due} FROM schedules WHERE deleted=0 AND device_id=? AND {due} IS NOT NULL ORDER BY {due}", (device_identity()['id'],)):
            config = json.loads(config)
            if not config.get('enabled'):
                continue
            schedules[sid] = {'id': sid, 'name': config['name'], 'next_run_at': when, 'timezone': config.get('timezone') or 'UTC'}
            cid = config.get('conversation_id')
            if config.get('mode') == 'followup' and cid in identities:
                result.setdefault(cid, {})[sid] = schedules[sid]
        if schedules:
            tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            receipts = path.parent / 'schedule_proposals'
            ids = list(identities)
            for offset in range(0, len(ids), 500):
                batch = ids[offset:offset+500]
                marks = ','.join('?' for _ in batch)
                if 'schedule_runs' in tables:
                    for cid, sid in db.execute(f"SELECT DISTINCT conversation_id,schedule_id FROM schedule_runs WHERE conversation_id IN ({marks})", batch):
                        if sid in schedules:
                            result.setdefault(cid, {})[sid] = schedules[sid]
                if receipts.is_dir() and {'tasks', 'tool_calls'} <= tables:
                    calls = db.execute(f"""SELECT t.conversation_id,t.id,c.id FROM tasks t JOIN tool_calls c ON c.task_id=t.id
                        WHERE t.conversation_id IN ({marks}) AND c.name='890_schedule' AND c.status='completed'""", batch)
                    for cid, task, call in calls:
                        key = hashlib.sha256((task + '\0' + call).encode()).hexdigest()
                        try:
                            sid = json.loads((receipts / (key + '.json')).read_text(encoding='utf-8'))['schedule_id']
                        except (OSError, ValueError, KeyError):
                            continue
                        if sid in schedules:
                            result.setdefault(cid, {})[sid] = schedules[sid]
        return {cid: sorted(items.values(), key=lambda item: item['next_run_at']) for cid, items in result.items()}
    finally:
        db.close()


def deletion_receipt(database, operation_id, schedule_id, *, expected_revision, expected_device_id):
    """Recover an exact committed deletion without creating or changing a store."""
    if (type(expected_revision) is not int or expected_revision <= 0
            or not isinstance(expected_device_id, str) or not expected_device_id
            or not isinstance(operation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', operation_id)):
        raise ValueError('计划删除确认信息无效。')
    path = Path(database)
    if not path.is_file():
        return None
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_delete_receipts'").fetchone():
            return None
        row = db.execute('SELECT expected_revision,device_id,result FROM schedule_delete_receipts WHERE operation_id=? AND schedule_id=?',
                         (operation_id, schedule_id)).fetchone()
        if not row:
            return None
        if row['expected_revision'] != expected_revision or row['device_id'] != expected_device_id:
            raise WorkspaceConflict('删除标识已被其他计划版本使用。')
        return json.loads(row['result'])
    finally:
        db.close()


def device_identity(directory=None):
    # This intentionally lives outside the synced installation/data directory.
    base = Path(directory) if directory else Path(os.environ.get("LOCALAPPDATA") or Path.home() / ".local/share") / "890Agent"
    base.mkdir(parents=True, exist_ok=True)
    path = base / "device.json"
    if not path.exists():
        record = {"id": uuid.uuid4().hex, "name": socket.gethostname()}
        try:
            with path.open("x", encoding="utf-8") as stream:
                json.dump(record, stream, ensure_ascii=False)
        except FileExistsError:
            pass
    record = json.loads(path.read_text(encoding="utf-8"))
    if not re.fullmatch(r"[a-f0-9]{32}", record.get("id", "")):
        raise ValueError("本机设备标识损坏，请恢复本机设备记录")
    return {"id": record["id"], "name": socket.gethostname()}


def validate_config(value):
    if not isinstance(value, dict) or set(value) - CONFIG:
        raise ValueError("定时任务包含不支持的配置")
    result = dict(value)
    from .automation_execution import policy
    if result.get('notification_policy') is None:
        result.pop('notification_policy', None)
    if result.get('permission_source', 'configuration') not in ('configuration', 'explicit'):
        raise ValueError('无效的自动化权限来源')
    for key, limit in (("name", 80), ("prompt", 50000), ("provider", 100), ("model", 150)):
        text = result.get(key)
        if not isinstance(text, str) or not text.strip() or len(text) > limit:
            raise ValueError("请填写有效的" + {"name": "任务名称", "prompt": "任务要求", "provider": "模型平台", "model": "模型"}[key])
        result[key] = text.strip()
    result.setdefault("mode", "independent")
    if type(result.get("custom_rule", False)) is not bool:
        raise ValueError("无效的规则编辑方式")
    if type(result.get("reuse_chat", False)) is not bool:
        raise ValueError("无效的聊天设置")
    if result["mode"] not in {"independent", "followup"}:
        raise ValueError("请选择独立运行或跟进现有聊天")
    if result["mode"] == "followup" and not result.get("conversation_id"):
        raise ValueError("跟进任务需要选择聊天")
    if result["mode"] == "independent":
        result.pop("conversation_id", None)
    for key in ("conversation_id", "project_id", "skill_id"):
        if key in result and result[key] is not None and (not isinstance(result[key], str) or len(result[key]) > 150):
            raise ValueError("无效的任务关联")
    result.setdefault("access_mode", "auto_review")
    if result["access_mode"] not in {"request_approval", "auto_review", "full_access"}:
        raise ValueError("无效的访问权限")
    result.setdefault("enabled", True)
    if type(result["enabled"]) is not bool:
        raise ValueError("启用状态必须是布尔值")
    result.setdefault("plugin_ids", [])
    if not isinstance(result["plugin_ids"], list) or len(result["plugin_ids"]) > 50 or any(
            not isinstance(item, str) or not re.fullmatch(r"[\w.-]{1,100}", item) for item in result["plugin_ids"]):
        raise ValueError("无效的插件清单")
    result.setdefault("timezone", "Asia/Shanghai")
    try:
        ZoneInfo(result["timezone"])
    except (ZoneInfoNotFoundError, TypeError, ValueError):
        raise ValueError("请选择有效的 IANA 时区") from None
    rule = result.get("rule")
    if not isinstance(rule, dict):
        raise ValueError("请选择运行时间")
    kind = rule.get("kind")
    if kind == "once":
        rule = {"kind": kind, "at": stamp(rule.get("at"))}
    elif kind == 'rrule':
        text = rule.get('text')
        if not isinstance(text, str) or not text.strip() or len(text) > 16000:
            raise ValueError('请填写有效的重复规则。')
        rule = {'kind': 'rrule', 'text': text.strip()}
    elif kind == "interval":
        minutes = rule.get("minutes")
        if type(minutes) is not int or not 1 <= minutes <= 525600:
            raise ValueError("间隔应为 1–525600 分钟")
        rule = {"kind": kind, "minutes": minutes}
    elif kind in {"daily", "weekdays", "weekly"}:
        if not isinstance(rule.get("time"), str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", rule["time"]):
            raise ValueError("请填写 HH:mm 格式的时间")
        days = rule.get("days", []) if kind == "weekly" else list(range(5 if kind == "weekdays" else 7))
        if not isinstance(days, list) or not days or any(type(day) is not int or not 0 <= day <= 6 for day in days):
            raise ValueError("请选择每周运行的日期")
        rule = {"kind": kind, "time": rule["time"], "days": sorted(set(days))}
    else:
        raise ValueError("不支持的时间规则")
    result["rule"] = rule
    policy(result)
    from .automation_workspace import validate_settings
    validate_settings(result)
    return result


def calendar_occurrences(config, center, before=False):
    zone = ZoneInfo(config["timezone"])
    local = instant(center).astimezone(zone)
    hour, minute = map(int, config["rule"]["time"].split(":"))
    for offset in range(15):
        date = (local + timedelta(days=-offset if before else offset)).date()
        if date.weekday() not in config["rule"]["days"]:
            continue
        value = datetime(date.year, date.month, date.day, hour, minute, tzinfo=zone)
        utc = value.astimezone(UTC)
        # Skip a nonexistent wall-clock time; use only the first occurrence at a DST fold.
        if utc.astimezone(zone).replace(tzinfo=None) != value.replace(tzinfo=None):
            continue
        if (before and utc <= instant(center)) or (not before and utc > instant(center)):
            yield utc


def next_time(config, after):
    rule = config["rule"]
    if rule["kind"] == "once":
        return instant(rule["at"]) if instant(rule["at"]) > instant(after) else None
    if rule["kind"] == "interval":
        return instant(after) + timedelta(minutes=rule["minutes"])
    return next(calendar_occurrences(config, after), None)


def due_time(config, scheduled, current):
    """Coalesce missed recurring ticks to the latest due occurrence."""
    rule = config["rule"]
    scheduled, current = instant(scheduled), instant(current)
    if rule["kind"] == "interval":
        seconds = rule["minutes"] * 60
        return scheduled + timedelta(seconds=max(0, math.floor((current - scheduled).total_seconds() / seconds)) * seconds)
    if rule["kind"] == "once":
        return scheduled
    return next(calendar_occurrences(config, current, before=True), scheduled)


class ScheduleStore:
    def __init__(self, database, device, clock=now, *, root=None):
        self.path = Path(database)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.device, self.clock = device, clock
        self.root = Path(root) if root else Path(__file__).resolve().parents[2]
        with self.db() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS schedules (
                    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, config TEXT NOT NULL,
                    device_id TEXT NOT NULL, device_name TEXT NOT NULL, next_run_at TEXT,
                    deleted INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS schedule_runs (
                    id TEXT PRIMARY KEY, schedule_id TEXT NOT NULL, revision INTEGER NOT NULL,
                    scheduled_for TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL,
                    request TEXT NOT NULL, task_id TEXT, conversation_id TEXT, error TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, waited INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(schedule_id, scheduled_for));
                CREATE INDEX IF NOT EXISTS schedule_runs_parent ON schedule_runs(schedule_id, created_at);
                CREATE INDEX IF NOT EXISTS schedule_runs_finished ON schedule_runs(finished_at) WHERE finished_at IS NOT NULL;
                CREATE TABLE IF NOT EXISTS schedule_notice_deliveries (
                    run_id TEXT PRIMARY KEY, ticket TEXT UNIQUE, retry_at REAL);
            """)
            db.execute('BEGIN IMMEDIATE')
            db.execute('CREATE TABLE IF NOT EXISTS schedule_workspaces (run_id TEXT PRIMARY KEY, value TEXT NOT NULL)')
            columns = {row['name'] for row in db.execute('PRAGMA table_info(schedule_runs)')}
            for name, declaration in (('automation', "TEXT NOT NULL DEFAULT '{}'"), ('notification', 'TEXT'),
                                      ('archive', 'TEXT'), ('manual_interacted', 'INTEGER NOT NULL DEFAULT 0')):
                if name not in columns:
                    db.execute('ALTER TABLE schedule_runs ADD COLUMN ' + name + ' ' + declaration)
            columns = {row['name'] for row in db.execute('PRAGMA table_info(schedules)')}
            for name, declaration in (('next_run_nominal_at', 'TEXT'), ('recurrence_once', 'INTEGER NOT NULL DEFAULT 0')):
                if name not in columns:
                    db.execute('ALTER TABLE schedules ADD COLUMN ' + name + ' ' + declaration)
            for row in db.execute('SELECT id,config FROM schedules WHERE device_id=? AND deleted=0 AND next_run_at!=next_run_nominal_at', (device['id'],)).fetchall():
                if fixed_clock(json.loads(row['config'])):
                    db.execute('UPDATE schedules SET next_run_at=next_run_nominal_at WHERE id=?', (row['id'],))

    def recurrence(self, config, identity, current, after_nominal=None):
        from .automation_recurrence import calculate
        return calculate(self.root, config['rule']['text'], config['timezone'],
                         'heartbeat' if config['mode'] == 'followup' else 'cron',
                         identity, self.device['id'], current, after_nominal)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def _schedule(self, row, db):
        record = dict(row)
        config = json.loads(record.pop("config"))
        record.update(config)
        record["is_local"] = record["device_id"] == self.device["id"]
        latest = db.execute("SELECT * FROM schedule_runs WHERE schedule_id=? ORDER BY created_at DESC,id DESC LIMIT 1", (record["id"],)).fetchone()
        record["latest_run"] = self._run(latest) if latest else None
        record["status"] = "deleted" if record["deleted"] else "foreign" if not record["is_local"] else "paused" if not config["enabled"] else "enabled"
        return record

    @staticmethod
    def _run(row):
        value = dict(row)
        value["request"] = json.loads(value["request"])
        value["automation"] = json.loads(value.get("automation") or "{}")
        value["notification"] = json.loads(value["notification"]) if value.get("notification") else None
        value['archive'] = json.loads(value['archive']) if value.get('archive') else None
        return value

    def list(self):
        with self.db() as db:
            return [self._schedule(row, db) for row in db.execute("SELECT * FROM schedules WHERE deleted=0 ORDER BY created_at,id").fetchall()]

    def get(self, identity):
        with self.db() as db:
            row = db.execute("SELECT * FROM schedules WHERE id=?", (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            return self._schedule(row, db)

    def save(self, data, identity=None, *, create_id=None):
        current = self.clock()
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            if not identity and create_id:
                saved = db.execute("SELECT * FROM schedules WHERE id=?", (create_id,)).fetchone()
                if saved:
                    return self._schedule(saved, db)
            old = db.execute("SELECT * FROM schedules WHERE id=?", (identity,)).fetchone() if identity else None
            if identity and (not old or old["deleted"]):
                raise KeyError(identity)
            if old and old["device_id"] != self.device["id"]:
                raise ValueError("请在计划所属电脑修改任务，避免两台电脑重复执行")
            config = validate_config({**(json.loads(old["config"]) if old else {}), **data})
            old_config = json.loads(old["config"]) if old else {}
            changed_time = not old or any(config.get(key) != old_config.get(key) for key in ("rule", "timezone"))
            identity = identity or create_id or uuid.uuid4().hex
            nominal = instant(old['next_run_nominal_at']) if old and old['next_run_nominal_at'] else None
            once = old['recurrence_once'] if old else 0
            if config['rule']['kind'] == 'rrule':
                resuming = old and config['enabled'] and not old_config['enabled']
                if changed_time or resuming:
                    upcoming = self.recurrence(config, identity, current)
                    if upcoming is None:
                        raise ValueError('重复规则无效或没有下一次运行时间。')
                    due, nominal, once = upcoming['at'], upcoming['nominal'], int(upcoming['once'])
                else:
                    due = instant(old['next_run_at']) if old['next_run_at'] else None
                if not config['enabled']:
                    due = nominal = None
            else:
                due = next_time(config, current) if changed_time else (instant(old["next_run_at"]) if old["next_run_at"] else None)
                nominal, once = None, 0
            if changed_time and config["rule"]["kind"] == "once" and not due:
                raise ValueError("一次性任务的运行时间必须在未来；立即执行请使用立即运行")
            if old:
                db.execute("UPDATE schedules SET revision=revision+1,config=?,next_run_at=?,reason='',updated_at=? WHERE id=?",
                           (json.dumps(config, ensure_ascii=False), stamp(due) if due else None, stamp(current), identity))
                if config != old_config:
                    db.execute("UPDATE schedule_runs SET status='cancelled',error='计划配置已变更',finished_at=? WHERE schedule_id=? AND status IN ('pending','waiting')",
                               (stamp(current), identity))
            else:
                db.execute("INSERT INTO schedules(id,revision,config,device_id,device_name,next_run_at,created_at,updated_at) VALUES(?,1,?,?,?,?,?,?)",
                           (identity, json.dumps(config, ensure_ascii=False), self.device["id"], self.device["name"], stamp(due) if due else None, stamp(current), stamp(current)))
            db.execute('UPDATE schedules SET next_run_nominal_at=?,recurrence_once=? WHERE id=?',
                       (stamp(nominal) if nominal else None, once, identity))
        return self.get(identity)

    def delete(self, identity, *, expected_revision=None, expected_device_id=None, operation_id=None):
        modern = any(value is not None for value in (expected_revision, expected_device_id, operation_id))
        if modern and (type(expected_revision) is not int or expected_revision <= 0
                or not isinstance(expected_device_id, str) or not expected_device_id
                or not isinstance(operation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,128}', operation_id)):
            raise ValueError('计划删除确认信息无效。')
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM schedules WHERE id=?', (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            if row['device_id'] != self.device['id']:
                raise ValueError('请在计划所属电脑删除任务')
            if modern:
                if expected_device_id != self.device['id']:
                    raise WorkspaceConflict('计划所属电脑已改变，请重新确认。')
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedule_delete_receipts'").fetchone():
                    saved = db.execute('SELECT expected_revision,device_id,result FROM schedule_delete_receipts WHERE operation_id=? AND schedule_id=?',
                                       (operation_id, identity)).fetchone()
                    if saved:
                        if saved['expected_revision'] != expected_revision or saved['device_id'] != expected_device_id:
                            raise WorkspaceConflict('删除标识已被其他计划版本使用。')
                        return json.loads(saved['result'])
                if row['deleted'] or row['revision'] != expected_revision:
                    raise WorkspaceConflict('计划已改变，请重新确认后删除。')
                if db.execute("SELECT 1 FROM schedule_runs WHERE schedule_id=? AND status='starting' AND task_id IS NULL LIMIT 1", (identity,)).fetchone():
                    raise WorkspaceConflict('计划正在受理任务，请先核对运行结果再归档。')
            cancelled = [item[0] for item in db.execute("SELECT id FROM schedule_runs WHERE schedule_id=? AND status IN ('pending','waiting') ORDER BY id", (identity,))]
            current = stamp(self.clock())
            db.execute('UPDATE schedules SET deleted=1,revision=revision+1,next_run_at=NULL,updated_at=? WHERE id=? AND deleted=0', (current, identity))
            db.execute("UPDATE schedule_runs SET status='cancelled',error='计划已删除',finished_at=? WHERE schedule_id=? AND status IN ('pending','waiting')", (current, identity))
            if modern:
                result = dict(id=identity, deleted=True, revision=row['revision'] + 1,
                              operation_id=operation_id, cancelled_run_ids=cancelled)
                db.execute('CREATE TABLE IF NOT EXISTS schedule_delete_receipts (operation_id TEXT NOT NULL, schedule_id TEXT NOT NULL, expected_revision INTEGER NOT NULL, device_id TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(operation_id,schedule_id))')
                db.execute('INSERT INTO schedule_delete_receipts VALUES(?,?,?,?,?)',
                           (operation_id, identity, expected_revision, expected_device_id, json.dumps(result, ensure_ascii=False)))
                return result

    def begin_dispatch(self, identity, *, request_receipt_exists=False):
        """Compete atomically with schedule edits/deletion before starting work."""
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM schedule_runs WHERE id=?', (identity,)).fetchone()
            if not row or row['task_id'] or row['status'] not in {'pending', 'waiting', 'starting'}:
                return None
            schedule = db.execute('SELECT * FROM schedules WHERE id=?', (row['schedule_id'],)).fetchone()
            if (not schedule or schedule['deleted'] or schedule['device_id'] != self.device['id']
                    or schedule['revision'] != row['revision']):
                return None
            current = self.clock()
            if row['source'] == 'timer':
                config = json.loads(schedule['config'])
                if not config['enabled'] or (fixed_clock(config) and current < instant(row['scheduled_for'])):
                    return None
            started = stamp(current)
            if row['started_at'] is None and not request_receipt_exists and json.loads(row['automation'] or '{}').get('kind') == 'heartbeat':
                request = json.loads(row['request'])
                header = f"<heartbeat>\n<automation_id>{row['schedule_id']}</automation_id>\n"
                if request['message'].startswith(header):
                    check_in = started.removesuffix('+00:00') + 'Z'
                    request['message'] = header + f'<current_time_iso>{check_in}</current_time_iso>\n' + request['message'][len(header):]
                    db.execute('UPDATE schedule_runs SET request=? WHERE id=?', (json.dumps(request, ensure_ascii=False), identity))
            db.execute("UPDATE schedule_runs SET status='starting',started_at=COALESCE(started_at,?),error='' WHERE id=?", (started, identity))
            return self._run(db.execute('SELECT * FROM schedule_runs WHERE id=?', (identity,)).fetchone())

    def runs(self, identity=None, active=False):
        with self.db() as db:
            where, params = ("WHERE schedule_id=?", [identity]) if identity else ("", [])
            if active:
                where += (" AND " if where else " WHERE ") + "status IN ('pending','starting','running','waiting')"
            return [self._run(row) for row in db.execute("SELECT * FROM schedule_runs " + where + " ORDER BY created_at DESC,id DESC", params).fetchall()]

    def update_run(self, identity, *, if_unstarted=False, **values):
        if not values or set(values) - {"status", "task_id", "conversation_id", "error", "started_at", "finished_at", "waited"}:
            raise ValueError("Invalid run update")
        with self.db() as db:
            condition = " AND task_id IS NULL AND status IN ('pending','waiting','starting')" if if_unstarted else ""
            db.execute("UPDATE schedule_runs SET " + ",".join(key + "=?" for key in values) + " WHERE id=?" + condition, [*values.values(), identity])
            if values.get("conversation_id"):
                row = db.execute("SELECT s.id,s.config FROM schedules s JOIN schedule_runs r ON r.schedule_id=s.id AND r.revision=s.revision WHERE r.id=? AND r.conversation_id=? AND s.deleted=0", (identity, values["conversation_id"])).fetchone()
                if row:
                    config = json.loads(row["config"])
                    if config.pop("reuse_chat", False) and config["mode"] == "independent":
                        config.update(mode="followup", conversation_id=values["conversation_id"], auto_archive=False)
                        db.execute("UPDATE schedules SET config=?,revision=revision+1 WHERE id=?", (json.dumps(config, ensure_ascii=False), row["id"]))

    def freeze_request(self, identity, expected, request):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT request,task_id,status FROM schedule_runs WHERE id=?', (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            current = json.loads(row['request'])
            if current != expected or row['task_id'] or row['status'] not in ('pending', 'waiting'):
                raise WorkspaceConflict('自动化提交状态已改变，请查询原运行记录。')
            db.execute('UPDATE schedule_runs SET request=? WHERE id=?',
                       (json.dumps(request, ensure_ascii=False), identity))
            return request

    def workspace(self, identity):
        with self.db() as db:
            row = db.execute('SELECT value FROM schedule_workspaces WHERE run_id=?', (identity,)).fetchone()
            return json.loads(row[0]) if row else None

    def _workspace_run(self, db, identity):
        row = db.execute('SELECT r.*,s.device_id FROM schedule_runs r JOIN schedules s ON s.id=r.schedule_id WHERE r.id=?', (identity,)).fetchone()
        if row is None or row['device_id'] != self.device['id'] or row['task_id'] or row['status'] != 'starting':
            raise WorkspaceConflict('自动化工作区已结束或不属于本机。')
        return row

    def freeze_workspace(self, identity, expected, value):
        # Separate private table: captures must never leak through public run DTOs.
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            self._workspace_run(db, identity)
            row = db.execute('SELECT value FROM schedule_workspaces WHERE run_id=?', (identity,)).fetchone()
            current = json.loads(row[0]) if row else None
            if current != expected:
                raise WorkspaceConflict('自动化工作区准备记录已改变，请查询原操作。')
            db.execute('INSERT OR REPLACE INTO schedule_workspaces VALUES(?,?)', (identity, json.dumps(value, ensure_ascii=False, allow_nan=False)))

    def workspace_request(self, identity, expected, value):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = self._workspace_run(db, identity)
            current = json.loads(row['request'])
            saved = db.execute('SELECT value FROM schedule_workspaces WHERE run_id=?', (identity,)).fetchone()
            workspace = json.loads(saved[0]) if saved else {}
            if current not in (expected, value) or workspace.get('request') != value:
                raise WorkspaceConflict('自动化首发请求已改变，请查询原回执。')
            db.execute('UPDATE schedule_runs SET request=?,conversation_id=? WHERE id=?',
                       (json.dumps(value, ensure_ascii=False), value['conversation_id'], identity))
            return value

    def record_notification(self, identity, value):
        with self.db() as db:
            db.execute('UPDATE schedule_runs SET notification=? WHERE id=?',
                       (json.dumps(value, ensure_ascii=False), identity))

    def archive_run(self, identity):
        with self.db() as db:
            row = db.execute('SELECT * FROM schedule_runs WHERE id=?', (identity,)).fetchone()
            if row is None:
                raise KeyError(identity)
            return self._run(row)

    def record_archive(self, identity, value):
        with self.db() as db:
            db.execute('UPDATE schedule_runs SET archive=? WHERE id=?',
                       (json.dumps(value, ensure_ascii=False), identity))

    def manual_interaction(self, conversation_id):
        with self.db() as db:
            db.execute('UPDATE schedule_runs SET manual_interacted=1 WHERE conversation_id=? '
                       'AND schedule_id IN (SELECT id FROM schedules WHERE device_id=?)', (conversation_id, self.device['id']))

    def freeze_workdir(self, identity, workdir):
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT request FROM schedule_runs WHERE id=?", (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            request = json.loads(row["request"])
            if "workdir" not in request:
                request["workdir"] = workdir
                db.execute("UPDATE schedule_runs SET request=? WHERE id=?", (json.dumps(request, ensure_ascii=False), identity))
            return request

    def pause(self, identity, reason, *, expected_revision=None):
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM schedules WHERE id=?', (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            if row['deleted'] or expected_revision is not None and row['revision'] != expected_revision:
                return
            if row['device_id'] != self.device['id']:
                raise ValueError('请在计划所属电脑修改任务')
            config = json.loads(row['config'])
            config['enabled'] = False
            db.execute('UPDATE schedules SET revision=revision+1,config=?,reason=?,updated_at=? WHERE id=?', (json.dumps(config, ensure_ascii=False), reason, stamp(self.clock()), identity))

    def claim(self, identity, *, manual_key=None):
        current = self.clock()
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM schedules WHERE id=? AND deleted=0", (identity,)).fetchone()
            if not row:
                raise KeyError(identity)
            if row["device_id"] != self.device["id"]:
                raise ValueError("这个计划由“" + row["device_name"] + "”执行，请在那台电脑运行")
            config = json.loads(row["config"])
            if manual_key is not None:
                if not isinstance(manual_key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", manual_key):
                    raise ValueError("缺少有效的立即运行标识")
                due = "manual:" + manual_key
            else:
                if not config["enabled"] or not row["next_run_at"] or instant(row["next_run_at"]) > current:
                    return None
                due = row['next_run_nominal_at'] or row['next_run_at'] if config['rule']['kind'] == 'rrule' else stamp(due_time(config, row["next_run_at"], current))
                if fixed_clock(config) and instant(due) > current:
                    return None
            existing = db.execute("SELECT * FROM schedule_runs WHERE schedule_id=? AND scheduled_for=?", (identity, due)).fetchone()
            if existing:
                return self._run(existing)
            active = db.execute("SELECT * FROM schedule_runs WHERE schedule_id=? AND status IN ('pending','starting','running','waiting') LIMIT 1", (identity,)).fetchone()
            if active:
                if manual_key:
                    return self._run(active)
                # Do not accumulate another paid turn while the previous run is unresolved.
                return None
            run_id = uuid.uuid4().hex
            request = {key: config[key] for key in ("provider", "model", "reasoning_effort", "access_mode", "project_id", "skill_id", "plugin_ids", "permission_source") if config.get(key) is not None}
            request.update(message=config["prompt"], idempotency_key="schedule-" + run_id, execution_mode="execute")
            from .automation_execution import policy, IMPORTANT_UPDATE_INSTRUCTIONS
            automation = policy(config)
            request['custom_instructions'] = '本轮是已保存定时任务的一次执行。直接完成任务并返回本次结果。重复频率描述的是现有安排，本轮无需创建、修改或保存定时任务。'
            if config["mode"] == "followup":
                request["conversation_id"] = config["conversation_id"]
                request['message'] = '<heartbeat>\n<automation_id>' + identity + '</automation_id>\n<instructions>\n' + config['prompt'] + '\n</instructions>\n</heartbeat>'
                request['custom_instructions'] += '\n此轮由系统的定时跟进触发。使用已有聊天上下文与工具完成任务。'
            if config["mode"] == "followup" or automation.get("important_updates"):
                request['custom_instructions'] += '\n' + IMPORTANT_UPDATE_INSTRUCTIONS
            kind = config["rule"]["kind"]
            one_time = kind == "once" or (kind == "rrule" and config["mode"] == "independent" and row["recurrence_once"])
            missed = not manual_key and one_time and (current - instant(row["next_run_at"])).total_seconds() > 60
            db.execute("INSERT INTO schedule_runs(id,schedule_id,revision,scheduled_for,source,status,request,created_at,error,automation) VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (run_id, identity, row["revision"], due, "manual" if manual_key else "timer", "missed" if missed else "pending", json.dumps(request, ensure_ascii=False), stamp(current), "运行时间已错过，请选择立即运行" if missed else "", json.dumps(automation, ensure_ascii=False)))
            if not manual_key:
                if config['rule']['kind'] == 'rrule':
                    upcoming = None if config['mode'] == 'independent' and row['recurrence_once'] else self.recurrence(config, identity, current, instant(due))
                    db.execute('UPDATE schedules SET next_run_at=?,next_run_nominal_at=?,updated_at=? WHERE id=?',
                               (stamp(upcoming['at']) if upcoming else None, stamp(upcoming['nominal']) if upcoming else None, stamp(current), identity))
                else:
                    upcoming = next_time(config, instant(due))
                    db.execute("UPDATE schedules SET next_run_at=?,updated_at=? WHERE id=?", (stamp(upcoming) if upcoming else None, stamp(current), identity))
            return self._run(db.execute("SELECT * FROM schedule_runs WHERE id=?", (run_id,)).fetchone())


class ScheduleRunner:
    def __init__(self, service, device=None, clock=now):
        self.service, self.device, self.clock = service, device or device_identity(), clock
        self.stores = {}
        self._stop = asyncio.Event()
        self._task = None
        self._tick_lock = asyncio.Lock()

    def store(self, owner):
        if owner not in self.stores:
            self.stores[owner] = ScheduleStore(self.service.directory(owner) / "tasks.sqlite", self.device, self.clock, root=getattr(self.service, 'root', None))
        return self.stores[owner]

    def owners(self):
        if self.service.state.exists():
            for directory in self.service.state.iterdir():
                database = directory / "tasks.sqlite"
                if directory.is_dir() and database.is_file():
                    db = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
                    try:
                        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schedules'").fetchone():
                            yield directory.name
                    finally:
                        db.close()

    async def start(self):
        self._task = asyncio.create_task(self._loop(), name="890-schedules")

    async def close(self):
        self._stop.set()
        if self._task:
            await self._task

    async def _loop(self):
        while not self._stop.is_set():
            try:
                await self.tick()
            except Exception:
                # Individual run failures are recorded below; a transient locked database retries next tick.
                import logging
                logging.getLogger(__name__).exception("Schedule tick failed")
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=2)
            except asyncio.TimeoutError:
                pass

    async def tick(self):
        async with self._tick_lock:
            # Directory and SQLite probes can take seconds on a busy Windows volume.
            owners = await asyncio.to_thread(lambda: set(self.owners()))
            for owner in owners | set(self.stores):
                store = self.store(owner)
                for schedule in store.list():
                    if schedule["is_local"] and schedule["enabled"]:
                        store.claim(schedule["id"])
                for run in reversed(store.runs(active=True)):
                    await self.dispatch(owner, store, run)
                from .automation_archives import advance
                for run in store.runs():
                    archive = run.get('archive') or {}
                    if run['status'] == 'completed' and run['automation'].get('auto_archive') and archive.get('state') not in {'done', 'cancelled', 'failed', 'recovery_required'}:
                        await asyncio.to_thread(advance, self.service, owner, store, run['id'])

    async def dispatch(self, owner, store, run):
        schedule = store.get(run["schedule_id"])
        if not schedule["is_local"]:
            return
        manager = self.service.manager(owner)
        if run["task_id"]:
            snapshot = manager.snapshot(run["task_id"])
            status = snapshot["task"]["status"]
            if status in TERMINAL:
                from .automation_execution import completion
                store.record_notification(run['id'], completion(run['automation'], status, snapshot.get('text', '')))
                store.update_run(run["id"], status=status, finished_at=stamp(self.clock()), error="")
            else:
                waiting = any(item.get("status") == "pending" for item in [*snapshot.get("questions", []), *snapshot.get("approvals", [])])
                store.update_run(run["id"], error="需要在聊天中回答或批准" if waiting else "")
            return
        if run["source"] == "timer" and (schedule["deleted"] or not schedule["enabled"]):
            return
        # A durable start request may already have succeeded before the scheduler received the reply.
        request = run["request"]
        if self.relink(manager, store, run):
            return
        request_path = self.service.directory(owner) / "requests" / (request["idempotency_key"] + ".json")
        previous = None
        if request_path.exists():
            previous = json.loads(request_path.read_text(encoding="utf-8"))
            if previous.get("task_id"):
                store.update_run(run["id"], status="running", task_id=previous["task_id"], conversation_id=previous["conversation_id"])
                return
        conversation_id = request.get("conversation_id")
        try:
            if conversation_id:
                conversation = self.service.n["load_conversation"](owner, conversation_id)
                if conversation.get("archived"):
                    store.pause(schedule["id"], "目标聊天已归档，请恢复后再启用计划", expected_revision=run['revision'])
                    raise ValueError("目标聊天已归档，请恢复后再启用计划")
                tasks = manager.list_tasks(conversation_id)
                if any(task["status"] in {"queued", "running", "waiting_input", "cancelling"} for task in tasks):
                    store.update_run(run["id"], if_unstarted=True, status="waiting", waited=1, error="等待当前聊天完成")
                    return
                latest = max(tasks, key=lambda task: task["created_at"], default=None)
                if run["waited"] and latest and latest["status"] in {"failed", "cancelled", "interrupted", "plan_ready"}:
                    store.update_run(run["id"], if_unstarted=True, status="needs_attention", error="上轮任务未正常完成，请核对后手动运行", finished_at=stamp(self.clock()))
                    return
                if not request.get("project_id") and not conversation.get("local_project"):
                    if not request.get("workdir"):
                        if previous is not None:
                            raise ValueError("旧的跟进请求未保存工作目录，请核对已有任务后重新运行")
                        workdir = latest.get("workdir") if latest else None
                        if not workdir:
                            raise ValueError("目标聊天没有可继承的工作目录，请先绑定本机项目")
                        # Freeze before start: retrying the same run must use the same request body.
                        request = store.freeze_workdir(run["id"], workdir)
                    path = Path(request["workdir"])
                    if not path.is_absolute() or not path.is_dir():
                        raise ValueError("当前电脑找不到原工作目录，请恢复该目录或为聊天绑定本机项目")
            # Existing request receipts must retain their exact body, including legacy starts.
            if previous is None and 'model_source' not in request:
                from .automation_execution import modern_request
                prepared = await asyncio.to_thread(modern_request, self.service, owner, request, run['automation'])
                request = store.freeze_request(run['id'], request, prepared)
            state = self.service.n.get("WORKSPACE_STATE")
            token = None
            if state:
                with state.lock:
                    gate = getattr(state, "admission", None)
                    reason = gate("/api/local-agent/tasks", "POST") if gate else ""
                    if reason:
                        store.update_run(run["id"], if_unstarted=True, status="waiting", error=reason)
                        return
                    token = state.begin_request("/api/local-agent/schedules/dispatch")
            try:
                admitted = store.begin_dispatch(run['id'], request_receipt_exists=previous is not None)
                if admitted is None:
                    return
                run, request = admitted, admitted['request']
                from .automation_workspace import prepare
                request = await asyncio.to_thread(prepare, self.service, owner, store, run)
                result = await self.service.start(owner, request)
                store.update_run(run["id"], status="running", task_id=result["task"]["id"], conversation_id=result["conversation"]["id"])
            finally:
                if state and token:
                    state.end_request(token)
        except (KeyError, FileNotFoundError) as error:
            reason = "目标聊天或项目已不存在，请修改计划"
            store.pause(schedule["id"], reason, expected_revision=run['revision'])
            store.update_run(run["id"], if_unstarted=True, status="needs_attention", error=reason, finished_at=stamp(self.clock()))
        except Exception as error:
            # No retry of an uncertain model start. A request record is checked before any later dispatch.
            if self.relink(manager, store, run):
                return
            if getattr(error, "status_code", None) == 404:
                reason = "目标聊天或项目已不存在，请修改计划"
                store.pause(schedule["id"], reason, expected_revision=run['revision'])
                store.update_run(run["id"], if_unstarted=True, status="needs_attention", error=reason, finished_at=stamp(self.clock()))
            elif isinstance(error, OSError) and (request_path.exists() or store.workspace(run['id']) is not None):
                store.update_run(run["id"], if_unstarted=True, status="starting", error="正在核对启动结果")
            elif type(error).__name__ == "WorkspacePending":
                store.update_run(run["id"], if_unstarted=True, status="starting", error=str(error))
            elif type(error).__name__ == "ManagerBusyError":
                store.update_run(run["id"], if_unstarted=True, status="waiting", waited=1, error="等待当前聊天完成")
            else:
                reason = str(error)[:500] or "任务未启动，请检查配置后重试"
                store.update_run(run["id"], if_unstarted=True, status="needs_attention", error=reason, finished_at=stamp(self.clock()))

    @staticmethod
    def relink(manager, store, run):
        key = run["request"]["idempotency_key"]
        tasks = manager.ledger.list_tasks() if hasattr(manager, "ledger") else manager.list_tasks()
        for task in tasks:
            task_key = manager.metadata(task["id"]).get("idempotency_key") if hasattr(manager, "metadata") else task.get("idempotency_key")
            if task_key == key:
                store.update_run(run["id"], status="running", task_id=task["id"], conversation_id=task["conversation_id"], error="")
                return True
        return False

    async def run_now(self, owner, identity, key):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("缺少有效的立即运行标识")
        async with self._tick_lock:
            store = self.store(owner)
            run = store.claim(identity, manual_key=key)
            if run["status"] in ACTIVE:
                await self.dispatch(owner, store, run)
            return next(item for item in store.runs(identity) if item["id"] == run["id"])
