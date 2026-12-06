"""One durable observation stream per authenticated collaboration root."""
from contextlib import contextmanager
from copy import deepcopy
import json
from pathlib import Path
import sqlite3
import threading

from .plugins import _plain
from .workspace import WorkspaceConflict


class CollaborationJournal:
    def __init__(self, directory):
        path = _plain(Path(directory) / 'collaboration-owners.sqlite3')
        for suffix in ('-wal', '-shm', '-journal'):
            _plain(Path(str(path) + suffix))
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, timeout=5, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS roots(
                cid TEXT PRIMARY KEY, revision INTEGER NOT NULL, instance TEXT NOT NULL,
                state TEXT NOT NULL, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS effects(
                cid TEXT NOT NULL, id TEXT NOT NULL, request TEXT NOT NULL,
                state TEXT NOT NULL, result TEXT, PRIMARY KEY(cid,id));
        """)
        self.db.commit()

    @contextmanager
    def transaction(self):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                yield
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def read(self, cid):
        with self.lock:
            row = self.db.execute('SELECT * FROM roots WHERE cid=?', (cid,)).fetchone()
            return ({**dict(row), 'data': json.loads(row['data'])} if row else None)

    def retained(self):
        with self.lock:
            cids = self.db.execute('SELECT cid FROM roots WHERE state != ?', ('closed',)).fetchall()
            return [self.read(row['cid']) for row in cids]

    def open(self, cid, instance, data):
        with self.transaction():
            old = self.read(cid)
            if old and old['state'] != 'closed':
                raise WorkspaceConflict('原协作连接仍待核实，未重新创建或发送任务。')
            revision = old['revision'] + 1 if old else 1
            self.db.execute('INSERT OR REPLACE INTO roots VALUES(?,?,?,?,?)',
                (cid, revision, instance, 'prepared', json.dumps(data, ensure_ascii=False)))
            return self.read(cid)

    def save(self, row, state, data):
        with self.transaction():
            changed = self.db.execute('UPDATE roots SET revision=revision+1,state=?,data=? '
                'WHERE cid=? AND revision=? AND instance=?',
                (state, json.dumps(data, ensure_ascii=False), row['cid'], row['revision'], row['instance']))
            if changed.rowcount != 1:
                raise WorkspaceConflict('协作观察记录已改变。')
            return self.read(row['cid'])

    def submit(self, cid, identity, request):
        raw = json.dumps(request, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
        with self.transaction():
            row = self.db.execute('SELECT * FROM effects WHERE cid=? AND id=?', (cid, identity)).fetchone()
            if row:
                if row['request'] != raw:
                    raise WorkspaceConflict('此协作操作标识已经用于另一项操作。')
                return False, dict(state=row['state'], result=json.loads(row['result']) if row['result'] else None)
            self.db.execute('INSERT INTO effects VALUES(?,?,?,?,?)', (cid, identity, raw, 'submitted', None))
            return True, None

    def effect(self, cid, identity):
        with self.lock:
            row = self.db.execute('SELECT state,result FROM effects WHERE cid=? AND id=?',
                                  (cid, identity)).fetchone()
            return dict(operation_id=identity, state=row['state'] if row else 'not_submitted',
                        result=json.loads(row['result']) if row and row['result'] else None)

    def settle(self, cid, identity, result):
        with self.transaction():
            changed = self.db.execute('UPDATE effects SET state=?,result=? WHERE cid=? AND id=? AND state=?',
                ('acknowledged', json.dumps(result, ensure_ascii=False), cid, identity, 'submitted'))
            if changed.rowcount != 1:
                raise WorkspaceConflict('原协作操作尚未核实，不能替换结果。')
        return deepcopy(result)

    def close(self):
        with self.lock:
            self.db.close()
