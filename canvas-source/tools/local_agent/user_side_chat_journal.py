"""Durable effect reservations for independent temporary user-side operations."""
from contextlib import contextmanager
import json
from pathlib import Path
import re
import sqlite3
import threading

from .ledger import LedgerConflictError


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _identity(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{32}', value):
        raise ValueError('侧边聊天操作身份无效。')
    return value


def _request_id(value):
    if (not isinstance(value, str) or not 1 <= len(value) <= 100
            or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        raise ValueError('侧边聊天提交标识无效。')
    return value


class UserSideChatJournal:
    def __init__(self, directory):
        directory = Path(directory)
        directory.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._db = sqlite3.connect(directory/'user-side-chats.sqlite3', check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript('''
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS operations (
                id TEXT PRIMARY KEY, open_id TEXT NOT NULL UNIQUE, request TEXT NOT NULL,
                instance TEXT NOT NULL, revision INTEGER NOT NULL, retired INTEGER NOT NULL,
                data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS effects (
                operation_id TEXT NOT NULL REFERENCES operations(id), id TEXT NOT NULL,
                request TEXT NOT NULL, state TEXT NOT NULL, result TEXT,
                PRIMARY KEY(operation_id,id)
            );
            CREATE TABLE IF NOT EXISTS attachments (
                operation_id TEXT PRIMARY KEY REFERENCES operations(id),
                host_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
                parent_thread_id TEXT NOT NULL, child_thread_id TEXT NOT NULL,
                binding TEXT NOT NULL, title TEXT, UNIQUE(host_id,child_thread_id)
            );
            CREATE INDEX IF NOT EXISTS attachments_parent
                ON attachments(host_id,conversation_id,parent_thread_id);
            CREATE TABLE IF NOT EXISTS attached_archive_views (
                operation_id TEXT NOT NULL REFERENCES attachments(operation_id), view TEXT NOT NULL,
                revision INTEGER NOT NULL, PRIMARY KEY(operation_id,view)
            );
            CREATE TABLE IF NOT EXISTS attached_metadata_dispatch (
                operation_id TEXT NOT NULL REFERENCES attachments(operation_id), request_id TEXT NOT NULL,
                revision INTEGER NOT NULL, device TEXT NOT NULL, file_number TEXT NOT NULL,
                PRIMARY KEY(operation_id,request_id)
            );
        ''')
        from .attached_delete_journal import schema
        schema(self._db)
        from .conversation_delete_journal import schema as parent_delete_schema
        parent_delete_schema(self._db)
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
            raise KeyError('侧边聊天操作不存在。')
        return dict(id=row['id'], open_id=row['open_id'], instance=row['instance'],
            revision=row['revision'], retired=bool(row['retired']), data=json.loads(row['data']))

    def reserve_open(self, identity, *, open_id, request, instance, initial):
        _identity(identity); _identity(instance); _request_id(open_id)
        signature = _json(request)
        with self._transaction() as db:
            from .attached_delete_journal import forbid_open
            forbid_open(db, identity, open_id)
            from .conversation_delete_journal import guard_open
            guard_open(db,initial)
            old = db.execute('SELECT * FROM operations WHERE open_id=?', (open_id,)).fetchone()
            if old is not None:
                if old['request'] != signature:
                    raise LedgerConflictError('同一打开标识不能用于不同页面、聊天或引用。')
                return self._value(old), False
            db.execute('INSERT INTO operations VALUES (?,?,?,?,0,0,?)',
                (identity, open_id, signature, instance, _json(initial)))
            return self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone()), True

    def read(self, identity):
        _identity(identity)
        with self._lock:
            return self._value(self._db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())

    def find_open(self, open_id, request):
        """Read a retained open without reserving or launching a replacement."""
        _request_id(open_id)
        with self._lock:
            from .attached_delete_journal import forbid_open
            forbid_open(self._db, '', open_id)
            row = self._db.execute('SELECT * FROM operations WHERE open_id=?', (open_id,)).fetchone()
            if row is None:
                return None
            if row['request'] != _json(request):
                raise LedgerConflictError('同一打开标识不能用于不同页面、聊天或引用。')
            return self._value(row)

    def bind_attachment(self, identity, *, host_id, parent_thread_id, fork_response):
        """Store only a confirmed local native child, using the operation's original authority."""
        from .configuration_bundle import BundleReference
        from .side_conversation_capsule import _key, checked_rollout, native_id

        with self._transaction() as db:
            row = self._value(db.execute('SELECT * FROM operations WHERE id=?', (_identity(identity),)).fetchone())
            data = row['data']
            try:
                cid = data['conversation_id']
                owner, proof = data['owner'], data['proof']
                thread = fork_response['thread']
                child = thread['id']
                reference = BundleReference(**data['reference'])
                rollout = checked_rollout(reference, child, thread['path'])
                if (host_id != 'local' or not native_id(parent_thread_id) or not native_id(child)
                        or proof['contract'] != 'attached_side_create_owner_v1'
                        or data['session']['context_kind'] != 'native_fork'
                        or row['retired'] or child == parent_thread_id or thread['ephemeral'] is not False
                        or thread['forkedFromId'] != parent_thread_id or thread['parentThreadId'] is not None
                        or thread['threadSource'] != 'user'
                        or (owner['state'], owner['phase']) != ('starting', 'boundary_submitted')
                        or owner['child_id'] != child or owner['turn_id'] is not None
                        or data['source_scope']['conversation_id'] != cid
                        or data['session']['source']['conversation_id'] != cid or proof['conversation_id'] != cid
                        or parent_thread_id != owner['source_thread_id'] or parent_thread_id != proof['source_thread_id']
                        or proof['operation_id'] != identity or any(owner[k] != proof[k]
                            for k in ('operation_id', 'owner_instance_id', 'lease_id', 'generation'))
                        or proof['configuration_fingerprint'] != reference.fingerprint
                        or proof['configuration_descriptor_sha256'] != reference.descriptor_sha256
                        or _key(thread['cwd']) != _key(proof['accepted_cwd'])
                        or _key(fork_response['cwd']) != _key(proof['accepted_cwd'])):
                    raise ValueError()
                binding = dict(operation_id=identity, host_id=host_id, conversation_id=cid,
                    parent_thread_id=parent_thread_id, child_thread_id=child, rollout_path=str(rollout),
                    reference=reference.as_dict(), accepted_cwd=proof['accepted_cwd'], owner_scope=proof['owner_scope'])
            except (KeyError, TypeError, ValueError, OSError):
                raise LedgerConflictError('侧边聊天的原生历史与原聊天不匹配。') from None
            encoded = _json(binding)
            from .attached_delete_journal import check_bind
            check_bind(db,binding)
            from .conversation_delete_journal import guard
            guard(db,cid)
            old = db.execute('SELECT binding FROM attachments WHERE operation_id=?', (identity,)).fetchone()
            if old is not None:
                if old['binding'] != encoded:
                    raise LedgerConflictError('此侧边聊天已关联其他原生历史。')
                return binding
            try:
                db.execute('INSERT INTO attachments(operation_id,host_id,conversation_id,parent_thread_id,child_thread_id,binding) VALUES (?,?,?,?,?,?)',
                    (identity, host_id, cid, parent_thread_id, child, encoded))
            except sqlite3.IntegrityError:
                raise LedgerConflictError('此原生侧边聊天已经有关联记录。') from None
            return binding

    def has_attachments(self, host_id, conversation_id):
        with self._lock:
            row = self._db.execute('SELECT 1 FROM attachments WHERE host_id=? AND conversation_id=? LIMIT 1',
                                   (host_id, conversation_id)).fetchone()
        return row is not None

    def attachment(self, identity, *, host_id, conversation_id, parent_thread_id):
        with self._lock:
            row = self._db.execute('''SELECT binding FROM attachments WHERE operation_id=?
                AND host_id=? AND conversation_id=? AND parent_thread_id=?''',
                (_identity(identity), host_id, conversation_id, parent_thread_id)).fetchone()
        if row is None:
            raise KeyError(identity)
        return json.loads(row['binding'])

    def remember_archive_views(self, identity, revision, views):
        """A former page may look up only the confirmed archive revision it witnessed."""
        with self._transaction() as db:
            db.execute('DELETE FROM attached_archive_views WHERE operation_id=?', (identity,))
            db.executemany('INSERT INTO attached_archive_views VALUES(?,?,?)',
                           ((identity, _json(list(view)), revision) for view in views))

    def archive_view(self, identity, view):
        with self._lock:
            row = self._db.execute('''SELECT a.conversation_id, v.revision FROM attached_archive_views v
                JOIN attachments a USING(operation_id) WHERE v.operation_id=? AND v.view=?''',
                (identity, _json(list(view)))).fetchone()
            return dict(row) if row else None

    def reserve_resume(self, identity, *, binding, instance, client_scope, request_id, expected_revision, delete_request=None):
        _identity(instance)
        _request_id(request_id)
        with self._transaction() as db:
            from .attached_delete_journal import check_fence
            check_fence(db,identity,delete_request)
            row = self._value(db.execute('SELECT * FROM operations WHERE id=?', (_identity(identity),)).fetchone())
            stored = db.execute('SELECT binding FROM attachments WHERE operation_id=?', (identity,)).fetchone()
            data = row['data']
            if not stored or stored['binding'] != _json(binding) or binding['operation_id'] != identity:
                raise LedgerConflictError('侧聊原生历史绑定已变化。')
            if (not row['retired'] and row['instance'] == instance
                    and data.get('resume_request_id') == request_id and data['session']['client_scope'] == client_scope):
                return row, False
            if (row['revision'] != expected_revision or not row['retired']
                    or data['owner']['phase'] != 'retired' or data['owner']['state'] != 'discarded'
                    or data.get('origin') is None):
                raise LedgerConflictError('此侧聊的上一次连接尚未确认关闭。')
            generation = data['owner'].get('generation')
            if type(generation) is not int or not 1 <= generation < 2**53 - 1:
                raise LedgerConflictError('此侧聊的上一连接代数无效。')
            key = '\0resume:' + request_id
            if db.execute('SELECT 1 FROM effects WHERE operation_id=? AND id=?',(identity,key)).fetchone():
                raise LedgerConflictError('此侧聊打开请求已结束。')
            db.execute("INSERT INTO effects VALUES (?,?,?,'submitted',NULL)",
                       (identity,key,_json({'client_scope':client_scope})))
            from .environment_assistant_projection import initial
            data = {**data, 'purpose':'attached_side_resume', 'resume_request_id':request_id, 'generation':generation+1,
                    'session':{**data['session'], 'client_scope':client_scope}, 'projection':initial(),
                    'proof':None, 'owner':dict(state='prepared',phase='prepared',child_id=None,turn_id=None),
                    'tools':{}, 'message':None}
            data.pop('recovered_discard_request_id', None)
            db.execute('UPDATE operations SET instance=?,revision=revision+1,retired=0,data=? WHERE id=? AND revision=?',
                       (instance,_json(data),identity,expected_revision))
            return self._value(db.execute('SELECT * FROM operations WHERE id=?',(identity,)).fetchone()), True

    def attachments(self, *, host_id, conversation_id, parent_thread_id):
        """Private discovery within this owner's database and an exact local parent route."""
        with self._lock:
            rows = self._db.execute('''SELECT binding FROM attachments
                WHERE host_id=? AND conversation_id=? AND parent_thread_id=? ORDER BY rowid''',
                (host_id, conversation_id, parent_thread_id)).fetchall()
        return [json.loads(row['binding']) for row in rows]

    def summaries(self, *, host_id, conversation_id, parent_thread_id):
        with self._lock:
            rows = self._db.execute('''SELECT operation_id AS id, conversation_id, host_id, child_thread_id AS thread_id, title
                FROM attachments WHERE host_id=? AND conversation_id=? AND parent_thread_id=? ORDER BY rowid''',
                (host_id, conversation_id, parent_thread_id)).fetchall()
        return [{k:row[k] for k in row.keys() if row[k] is not None} for row in rows]

    def acknowledged_messages(self, identity):
        with self._lock:
            rows = self._db.execute("""SELECT id, request, result FROM effects WHERE operation_id=?
                AND state='acknowledged' AND json_extract(request, '$.kind')='message' ORDER BY rowid""",
                (_identity(identity),)).fetchall()
        return [(row['id'],json.loads(row['request']),json.loads(row['result'])) for row in rows]

    def update(self, identity, expected_revision, data, *, retired=False):
        with self._transaction() as db:
            current = self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())
            if current['retired'] and not retired:
                raise LedgerConflictError('已结束的侧边聊天不能重新运行。')
            changed = db.execute('UPDATE operations SET revision=revision+1, data=?, retired=? WHERE id=? AND revision=?',
                (_json(data), int(retired), identity, expected_revision)).rowcount
            if changed != 1:
                raise LedgerConflictError('侧边聊天操作状态已变化。')
            return self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())

    def read_effect(self, identity, request_id):
        with self._lock:
            row = self._db.execute('SELECT request,state,result FROM effects WHERE operation_id=? AND id=?',
                                   (_identity(identity), _request_id(request_id))).fetchone()
        return None if row is None else dict(request=json.loads(row['request']), state=row['state'],
                                             result=json.loads(row['result']) if row['result'] else None)

    def record_unsubmitted(self, identity, request_id, request, message):
        # A proven pre-dispatch rejection must not look like a native send or title an empty attached chat.
        with self._transaction() as db:
            inserted = db.execute('INSERT OR IGNORE INTO effects VALUES (?,?,?,?,?)', (
                _identity(identity),_request_id(request_id),_json(request),'acknowledged',
                _json({'transfer_state':'rejected','message':message})))
            return inserted.rowcount == 1

    def reserve_effect(self, identity, request_id, request):
        return self._reserve_effect(identity, _request_id(request_id), request)

    def reserve_recovered_discard(self, identity, request, *, lease_id=None):
        key = '\x00discard' if lease_id is None else '\x00discard:' + _identity(lease_id)
        return self._reserve_effect(identity, key, request)

    def _reserve_effect(self, identity, request_id, request):
        _identity(identity)
        with self._transaction() as db:
            old = db.execute('SELECT * FROM effects WHERE operation_id=? AND id=?', (identity, request_id)).fetchone()
            if old is not None:
                if old['request'] != _json(request):
                    raise LedgerConflictError('同一提交标识不能用于不同引用、问题或操作。')
                return dict(state=old['state'], result=json.loads(old['result']) if old['result'] else None), False
            current = self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())
            if current['retired']:
                raise LedgerConflictError('已结束的侧边聊天不能提交新操作。')
            if not request_id.startswith('\x00discard'):
                from .attached_delete_journal import check_fence
                check_fence(db,identity)
            db.execute('INSERT INTO effects VALUES (?,?,?,?,NULL)', (identity, request_id, _json(request), 'submitted'))
            if request.get('kind') == 'message' and isinstance(request.get('message'),str):
                first = ' '.join(request['message'].split())[:80]
                if first and current['data'].get('purpose') in ('attached_side_create','attached_side_resume'):
                    db.execute('UPDATE attachments SET title=coalesce(title,?) WHERE operation_id=?',(first,identity))
            return dict(state='submitted', result=None), True

    def finish_effect(self, identity, request_id, result):
        return self._finish_effect(identity, _request_id(request_id), result)

    def finish_recovered_discard(self, identity, result, *, lease_id=None):
        key = '\x00discard' if lease_id is None else '\x00discard:' + _identity(lease_id)
        return self._finish_effect(identity, key, result)

    def _finish_effect(self, identity, request_id, result):
        _identity(identity)
        with self._transaction() as db:
            changed = db.execute("UPDATE effects SET state='acknowledged', result=? WHERE operation_id=? AND id=? AND state='submitted'",
                (_json(result), identity, request_id)).rowcount
            if changed != 1:
                raise LedgerConflictError('原操作结果尚未确认，未重复执行。')

    def reserve_hook_mcp(self, identity, expected_revision, key, value, live_keys=()):
        with self._transaction() as db:
            from .attached_delete_journal import check_fence
            check_fence(db,identity)
            row = self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())
            if row['retired'] or row['revision'] != expected_revision:
                raise LedgerConflictError('侧边聊天 Hook 所有者已变化。')
            data = row['data']
            proof, owner = data['proof'], data['owner']
            if (value['operation_id'] != identity or value['thread_id'] != owner['child_id']
                    or value['owner_turn_id'] != owner['turn_id'] or any(value[name] != proof[name]
                        for name in ('owner_instance_id', 'generation', 'lease_id', 'configuration_descriptor_sha256'))):
                raise LedgerConflictError('Hook 执行不属于此侧边聊天。')
            hooks = data.get('hook_mcp', {})
            if key in hooks:
                raise LedgerConflictError('原 Hook 请求已保留，未重复执行。')
            for old_key, old in hooks.items():
                if old['state'] not in ('submitted', 'unknown'):
                    continue
                same_live = (old_key in live_keys and old['state'] == 'submitted' and all(
                    old.get(name) == value.get(name) for name in ('owner_instance_id','generation','lease_id')))
                if not same_live and all(old.get(name) == value.get(name) for name in ('server','tool','input_sha256')):
                    raise LedgerConflictError('原 Hook 执行结果尚未确认，未重复提交。')
            data['hook_mcp'] = {**hooks, key: {**value, 'state': 'submitted'}}
            db.execute('UPDATE operations SET revision=revision+1, data=? WHERE id=? AND revision=?',
                (_json(data), identity, expected_revision))
            return self._value(db.execute('SELECT * FROM operations WHERE id=?', (identity,)).fetchone())

    def close(self):
        with self._lock:
            self._db.close()
