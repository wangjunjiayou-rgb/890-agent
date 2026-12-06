"""Durable reservations for retained environment assistants; never executes work."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import sqlite3
import threading

from .ledger import LedgerConflictError


def operation_id(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{32}', value):
        raise ValueError('项目配置助手操作标识无效。')
    return value


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


class EnvironmentAssistantJournal:
    def __init__(self, directory):
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(directory / 'environment-assistants.sqlite3', check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS assistants (
                id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, instance TEXT NOT NULL,
                revision INTEGER NOT NULL, retired INTEGER NOT NULL, data TEXT NOT NULL
            );
            CREATE UNIQUE INDEX IF NOT EXISTS live_assistant_scope ON assistants(scope_key) WHERE retired=0;
            CREATE TABLE IF NOT EXISTS opens (
                id TEXT PRIMARY KEY, assistant_id TEXT NOT NULL REFERENCES assistants(id), request TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS effects (
                assistant_id TEXT NOT NULL REFERENCES assistants(id), id TEXT NOT NULL,
                request TEXT NOT NULL, state TEXT NOT NULL, result TEXT,
                PRIMARY KEY(assistant_id,id)
            );
        """)
        self._db.commit()

    @contextmanager
    def _transaction(self):
        with self._lock:
            self._db.execute('BEGIN IMMEDIATE')
            try:
                yield self._db
                self._db.commit()
            except BaseException:
                self._db.rollback()
                raise

    @staticmethod
    def _value(row):
        if row is None:
            raise KeyError('项目配置助手不存在。')
        return dict(id=row['id'], scope_key=row['scope_key'], instance=row['instance'],
                    revision=row['revision'], retired=bool(row['retired']), data=json.loads(row['data']))

    def reserve(self, identity, *, scope_key, instance, request, initial):
        operation_id(identity)
        operation_id(instance)
        signature = _json(dict(scope_key=scope_key, request=request))
        with self._transaction() as db:
            old = db.execute('SELECT * FROM opens WHERE id=?', (identity,)).fetchone()
            if old:
                if old['request'] != signature:
                    raise LedgerConflictError('同一助手操作标识不能用于不同请求。')
                row = db.execute('SELECT * FROM assistants WHERE id=?', (old['assistant_id'],)).fetchone()
                return self._value(row), False
            row = db.execute('SELECT * FROM assistants WHERE scope_key=? AND retired=0', (scope_key,)).fetchone()
            created = row is None
            if created:
                db.execute('INSERT INTO assistants VALUES (?,?,?,?,?,?)',
                           (identity, scope_key, instance, 0, 0, _json(initial)))
                row = db.execute('SELECT * FROM assistants WHERE id=?', (identity,)).fetchone()
            db.execute('INSERT INTO opens VALUES (?,?,?)', (identity, row['id'], signature))
            return self._value(row), created

    def read(self, identity):
        operation_id(identity)
        with self._lock:
            return self._value(self._db.execute('SELECT * FROM assistants WHERE id=?', (identity,)).fetchone())

    def current(self, scope_key):
        with self._lock:
            row = self._db.execute('SELECT * FROM assistants WHERE scope_key=? AND retired=0', (scope_key,)).fetchone()
            return self._value(row) if row else None

    def update(self, identity, expected_revision, data, *, retired=False):
        """The caller must prove cleanup before asking to retire a scope."""
        with self._transaction() as db:
            changed = db.execute('UPDATE assistants SET revision=revision+1, data=?, retired=? WHERE id=? AND revision=?',
                (_json(data), int(retired), identity, expected_revision)).rowcount
            if changed != 1:
                raise LedgerConflictError('助手状态已变化，请重新读取。')
            return self._value(db.execute('SELECT * FROM assistants WHERE id=?', (identity,)).fetchone())

    def reserve_hook_mcp(self, identity, expected_revision, key, value, live_keys=()):
        """Atomic same-owner/conversation fence; active keys are trusted in-memory workers."""
        operation_id(identity)
        with self._transaction() as db:
            row = self._value(db.execute('SELECT * FROM assistants WHERE id=?', (identity,)).fetchone())
            if row['retired'] or row['revision'] != expected_revision:
                raise LedgerConflictError('助手 Hook 所有者已改变。')
            data = row['data']
            if key in data.get('hook_mcp', {}):
                raise LedgerConflictError('原 Hook 请求已处理，未重复提交。')
            for other in db.execute('SELECT * FROM assistants').fetchall():
                other = self._value(other)
                if other['data']['conversation_id'] != data['conversation_id']:
                    continue
                for old_key, old in other['data'].get('hook_mcp', {}).items():
                    if old['state'] not in ('submitted', 'unknown'):
                        continue
                    same_live_owner = (other['id'] == identity and old_key in live_keys and old['state'] == 'submitted'
                        and all(old.get(k) == value.get(k) for k in ('owner_instance_id','generation','lease_id')))
                    if same_live_owner:
                        continue
                    if all(old.get(k) == value.get(k) for k in ('server','tool','input_sha256')):
                        raise LedgerConflictError('原 Hook 执行结果尚未确认，未重复提交。')
            data['hook_mcp'] = {**data.get('hook_mcp', {}), key: {**value, 'state': 'submitted'}}
            db.execute('UPDATE assistants SET revision=revision+1, data=? WHERE id=? AND revision=?',
                       (_json(data), identity, expected_revision))
            return self._value(db.execute('SELECT * FROM assistants WHERE id=?', (identity,)).fetchone())

    def reserve_effect(self, identity, effect_id, request):
        operation_id(effect_id)
        with self._transaction() as db:
            row = db.execute('SELECT * FROM effects WHERE assistant_id=? AND id=?', (identity, effect_id)).fetchone()
            if row:
                if row['request'] != _json(request):
                    raise LedgerConflictError('同一提交标识不能用于不同内容。')
                return dict(state=row['state'], result=json.loads(row['result']) if row['result'] else None), False
            db.execute('INSERT INTO effects VALUES (?,?,?,?,NULL)', (identity, effect_id, _json(request), 'submitted'))
            return dict(state='submitted', result=None), True

    def finish_effect(self, identity, effect_id, result):
        with self._transaction() as db:
            if db.execute("UPDATE effects SET state='acknowledged', result=? WHERE assistant_id=? AND id=? AND state='submitted'",
                    (_json(result), identity, effect_id)).rowcount != 1:
                raise LedgerConflictError('助手提交状态无法确认，不会重复发送。')

    def unfinished(self, instance):
        with self._lock:
            return [self._value(row) for row in self._db.execute(
                'SELECT * FROM assistants WHERE retired=0 AND instance!=?', (instance,)).fetchall()]

    def close(self):
        with self._lock:
            self._db.close()
