"""Owner-local receipts for a batch of external chat imports and its native operations."""
import hashlib
import json
import ntpath
import re
import time
import uuid

from .configuration_execution import validate_record
from .ledger import LedgerConflictError, _json


def _hex(value, length):
    return isinstance(value, str) and len(value) == length and re.fullmatch('[0-9a-f]+', value)


def _uuid(value):
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def _path_key(path):
    if not isinstance(path, str) or not ntpath.isabs(path):
        raise ValueError('导入回执缺少绝对路径。')
    if path.startswith('\\\\?\\UNC\\'):
        path = '\\\\' + path[8:]
    elif path.startswith('\\\\?\\'):
        path = path[4:]
    return ntpath.normcase(ntpath.normpath(path))


class SessionImportJournal:
    def __init__(self, ledger, device_id):
        if not _hex(device_id, 32):
            raise ValueError('无效的导入设备。')
        self.ledger = ledger
        self.device = device_id
        with ledger._transaction() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS external_chat_destinations(
                device TEXT, provider TEXT, source_key TEXT, cid TEXT NOT NULL UNIQUE,
                PRIMARY KEY(device,provider,source_key))''')
            db.execute('''CREATE TABLE IF NOT EXISTS external_chat_batches(
                device TEXT, request_id TEXT, signature TEXT NOT NULL, provider TEXT NOT NULL,
                grant_id TEXT NOT NULL, started_at INTEGER NOT NULL, completed_at INTEGER, project_id TEXT,
                PRIMARY KEY(device,request_id))''')
            columns = {r['name'] for r in db.execute('PRAGMA table_info(external_chat_batches)')}
            if 'completed_at' not in columns:
                db.execute('ALTER TABLE external_chat_batches ADD COLUMN completed_at INTEGER')
            if 'project_id' not in columns:
                db.execute('ALTER TABLE external_chat_batches ADD COLUMN project_id TEXT')
            if 'source_routes_accepted' not in columns:
                db.execute('ALTER TABLE external_chat_batches ADD COLUMN source_routes_accepted INTEGER NOT NULL DEFAULT 0')
            db.execute('''CREATE TABLE IF NOT EXISTS external_chat_operations(
                id TEXT PRIMARY KEY, device TEXT NOT NULL, request_id TEXT NOT NULL, ordinal INTEGER NOT NULL,
                cid TEXT NOT NULL, source_key TEXT NOT NULL, revision TEXT NOT NULL, state TEXT NOT NULL,
                preparation TEXT, native_id TEXT, receipt TEXT, outcome TEXT, generation INTEGER NOT NULL DEFAULT 0,
                UNIQUE(device,request_id,ordinal), UNIQUE(cid,native_id))''')
            if 'generation' not in {r['name'] for r in db.execute('PRAGMA table_info(external_chat_operations)')}:
                db.execute('ALTER TABLE external_chat_operations ADD COLUMN generation INTEGER NOT NULL DEFAULT 0')
            if 'source_route' not in {r['name'] for r in db.execute('PRAGMA table_info(external_chat_operations)')}:
                db.execute('ALTER TABLE external_chat_operations ADD COLUMN source_route TEXT')
            db.execute('''CREATE TRIGGER IF NOT EXISTS external_chat_batch_end AFTER UPDATE OF state ON external_chat_operations
                WHEN OLD.state != NEW.state BEGIN
                UPDATE external_chat_batches SET completed_at=CASE WHEN EXISTS(
                    SELECT 1 FROM external_chat_operations WHERE device=NEW.device AND request_id=NEW.request_id
                    AND state IN ('ready','submitted','accepted','received')) THEN NULL
                    ELSE COALESCE(completed_at, MAX(started_at, CAST((julianday('now')-2440587.5)*86400000 AS INTEGER))) END
                WHERE device=NEW.device AND request_id=NEW.request_id; END''')

    def start(self, request_id, provider, grant_id, selected, *, project_id=None, routes=None, _admission=None):
        if (not _hex(request_id,32) or not _hex(grant_id,32) or provider not in ('claude-code','claude-cowork','cursor')
                or not isinstance(selected, list) or not selected or project_id is not None and not _hex(project_id,32)):
            raise ValueError('导入请求或来源无效。')
        for item in selected:
            if not isinstance(item, dict) or set(item) != {'source_id','revision'} or not all(
                    _hex(v,64) for v in item.values()):
                raise ValueError('请选择当前发现的聊天来源。')
        keys = [item['source_id'] for item in selected]
        if len(set(keys)) != len(keys):
            raise ValueError('选择的聊天来源重复。')
        if routes is not None and (provider != 'claude-cowork' or set(routes) != set(keys)):
            raise ValueError('每个 Cowork 来源都需要已确认的归属。')
        signature = hashlib.sha256(_json([provider,grant_id,sorted(
            (item['source_id'],item['revision']) for item in selected)]).encode()).hexdigest()
        with self.ledger._transaction() as db:
            existing = db.execute('SELECT signature,project_id FROM external_chat_batches WHERE device=? AND request_id=?',
                                  (self.device,request_id)).fetchone()
            if existing:
                if existing[0] != signature or existing['project_id'] != project_id:
                    raise LedgerConflictError('该提交标识已用于其他导入选择。')
                batch = self._batch(db, request_id)
                if routes is not None and any(routes[op['source_key']] != op['source_route'] for op in batch['operations']):
                    raise LedgerConflictError('该提交标识已用于其他目标项目。')
                return batch
            if _admission is not None:
                _admission(db)
            self._require_idle(db)
            db.execute('INSERT INTO external_chat_batches(device,request_id,signature,provider,grant_id,started_at,project_id,source_routes_accepted) VALUES(?,?,?,?,?,?,?,?)',
                       (self.device,request_id,signature,provider,grant_id,time.time_ns()//1_000_000,project_id,
                        int(routes is not None and _admission is None)))
            for index, item in enumerate(selected):
                scope = (self.device,provider,item['source_id'])
                cid = self._destination(db, *scope)
                pending = db.execute("SELECT id FROM external_chat_operations WHERE cid=? AND state IN ('unknown','unpublished')",
                                     (cid,)).fetchone()
                # Other selected sources can still run while this source awaits reconciliation.
                state = 'deferred' if pending else 'ready'
                why = _json({'pending_operation':pending[0]}) if pending else None
                if provider == 'claude-cowork' and not pending:
                    imported = db.execute("SELECT 1 FROM external_chat_operations WHERE cid=? AND state='published' LIMIT 1",
                                          (cid,)).fetchone()
                    if imported:
                        state, why = 'deferred', _json({'reason':'nothing_to_import'})
                source_route = routes[item['source_id']] if routes is not None else None
                if state == 'ready' and source_route and source_route.get('unavailable'):
                    state, why = 'deferred', _json({'reason':'destination_changed'})
                route = _json(source_route) if source_route is not None else None
                db.execute('INSERT INTO external_chat_operations(id,device,request_id,ordinal,cid,source_key,revision,state,outcome,source_route) '
                           'VALUES(?,?,?,?,?,?,?,?,?,?)',(uuid.uuid4().hex,self.device,request_id,index,cid,
                           item['source_id'],item['revision'],state,why,route))
            db.execute("""UPDATE external_chat_batches SET completed_at=started_at WHERE device=? AND request_id=?
                AND NOT EXISTS(SELECT 1 FROM external_chat_operations WHERE device=? AND request_id=? AND state='ready')""",
                (self.device,request_id,self.device,request_id))
            return self._batch(db,request_id)

    def _destination(self, db, device, provider, source_key):
        scope = (device, provider, source_key)
        row = db.execute('SELECT cid FROM external_chat_destinations WHERE device=? AND provider=? AND source_key=?',
                         scope).fetchone()
        if row:
            return row[0]
        cid = self.ledger.imported_conversation_for_source(provider, source_key) or uuid.uuid4().hex
        db.execute('INSERT INTO external_chat_destinations VALUES(?,?,?,?)', (*scope,cid))
        return cid

    def source_routes_accepted(self, grant_id):
        with self.ledger._transaction() as db:
            return db.execute("""SELECT 1 FROM external_chat_batches WHERE device=? AND grant_id=?
                AND provider='claude-cowork' AND source_routes_accepted=1 LIMIT 1""",
                (self.device, grant_id)).fetchone() is not None

    def require_idle(self):
        with self.ledger._transaction() as db:
            self._require_idle(db)

    def _require_idle(self, db):
        if db.execute("SELECT 1 FROM external_chat_operations WHERE device=? AND state IN "
                      "('ready','submitted','accepted','received') LIMIT 1", (self.device,)).fetchone():
            raise LedgerConflictError('本机正在导入，请等待当前批次完成。')

    def _batch(self, db, request_id):
        batch = db.execute('SELECT * FROM external_chat_batches WHERE device=? AND request_id=?',
                           (self.device,request_id)).fetchone()
        if batch is None:
            raise KeyError(request_id)
        rows = db.execute('SELECT id FROM external_chat_operations WHERE device=? AND request_id=? ORDER BY ordinal',
                          (self.device,request_id))
        return dict(request_id=request_id,provider=batch['provider'],grant_id=batch['grant_id'],project_id=batch['project_id'],
                    started_at=batch['started_at'],completed_at=batch['completed_at'],
                    operations=[self._read(db,r[0]) for r in rows])

    def _read(self, db, op):
        row = db.execute('SELECT * FROM external_chat_operations WHERE device=? AND id=?',(self.device,op)).fetchone()
        if row is None:
            raise KeyError(op)
        item = dict(row)
        for key in ('preparation','receipt','outcome','source_route'):
            if item[key] is not None:
                item[key] = json.loads(item[key])
        return item

    def history(self):
        with self.ledger._transaction() as db:
            ids = db.execute('SELECT request_id FROM external_chat_batches WHERE device=? ORDER BY started_at DESC,rowid DESC',
                             (self.device,)).fetchall()
            return [self._batch(db,row[0]) for row in ids]

    def operation(self, op):
        with self.ledger._lock:
            self.ledger._check_open()
            return self._read(self.ledger._db, op)

    def batch_running(self, request_id):
        """Read only this device's batch completion marker, without loading history."""
        with self.ledger._lock:
            self.ledger._check_open()
            row = self.ledger._db.execute(
                'SELECT completed_at FROM external_chat_batches WHERE device=? AND request_id=?',
                (self.device, request_id)).fetchone()
            if row is None:
                raise KeyError(request_id)
            return row['completed_at'] is None

    def batch_scope(self, request_id):
        with self.ledger._lock:
            self.ledger._check_open()
            row = self.ledger._db.execute(
                'SELECT request_id,provider,grant_id,project_id FROM external_chat_batches WHERE device=? AND request_id=?',
                (self.device, request_id)).fetchone()
            if row is None:
                raise KeyError(request_id)
            return dict(row)

    def next_generation(self, op):
        with self.ledger._transaction() as db:
            row = self._read(db, op)
            if row['state'] not in ('ready','submitted','accepted','unknown'):
                raise LedgerConflictError('该聊天导入已无需启动原生进程。')
            generation = row['generation'] + 1
            db.execute('UPDATE external_chat_operations SET generation=? WHERE id=?',(generation,op))
            return generation

    def last_publication(self, cid):
        with self.ledger._lock:
            self.ledger._check_open()
            row = self.ledger._db.execute("SELECT outcome FROM external_chat_operations "
                "WHERE device=? AND cid=? AND state='published' ORDER BY rowid DESC LIMIT 1",
                (self.device, cid)).fetchone()
            return json.loads(row[0]) if row else None

    def publication_intent(self, op, detail):
        with self.ledger._transaction() as db:
            item = self._read(db, op)
            if item['state'] not in ('received', 'unpublished') or not item['receipt']['successes']:
                raise LedgerConflictError('此导入没有待保存的成功回执。')
            prior = (item['outcome'] or {}).get('writing')
            if prior is not None and prior != detail:
                raise LedgerConflictError('待保存的原生历史已变化。')
            db.execute("UPDATE external_chat_operations SET state='received',outcome=? WHERE id=?",
                       (_json({'writing':detail}), op))

    def hold_publication(self, op, reason):
        with self.ledger._transaction() as db:
            item = self._read(db, op)
            if item['state'] not in ('received','unpublished') or not item['receipt']['successes']:
                raise LedgerConflictError('此操作没有待核对的原生成功回执。')
            db.execute("UPDATE external_chat_operations SET state='unpublished',outcome=? WHERE id=?",
                       (_json({**(item['outcome'] or {}), 'reason':reason}), op))

    def write_not_applied(self, op, detail):
        with self.ledger._transaction() as db:
            item = self._read(db, op)
            if item['state'] != 'received' or item['outcome'] != {'writing':detail}:
                raise LedgerConflictError('聊天保存记录已变化。')
            db.execute('UPDATE external_chat_operations SET outcome=NULL WHERE id=?', (op,))

    def check_selection(self, op, *, owner, record, snapshot):
        captured = validate_record(record)
        if not _hex(snapshot.get('sha256'),64) or captured['source_context']['owner'] != owner:
            raise ValueError('导入来源或配置身份无效。')
        with self.ledger._lock:
            self.ledger._check_open()
            db = self.ledger._db
            current = self._read(db, op)
            batch = db.execute('SELECT grant_id,provider,project_id FROM external_chat_batches WHERE device=? AND request_id=?',
                               (self.device,current['request_id'])).fetchone()
            route = current['source_route']
            project_id = route['project_id'] if route is not None else batch['project_id']
            if (current['cid'] != captured['source_context']['conversation_id']
                    or current['revision'] != snapshot['revision'] or current['source_key'] != snapshot['source_id']
                    or captured['source_context'].get('project_id') != project_id
                    or route and route.get('path') and _path_key(captured['runtime_base']) != _path_key(route['path'])
                    or batch['grant_id'] != snapshot['grant_id'] or batch['provider'] != snapshot['provider']):
                raise LedgerConflictError('导入的来源授权、目标聊天或快照已变化。')
        return captured

    def claim(self, op, *, owner, record, snapshot, history_ids):
        """Commit before submitting the single native mutation. Only the successful claimant may submit."""
        if (not isinstance(history_ids,list) or not all(_uuid(k) for k in history_ids)
                or len(set(history_ids)) != len(history_ids)):
            raise ValueError('导入历史基线无效。')
        snapshot_path = _path_key(snapshot['path'])
        with self.ledger._transaction() as db:
            captured = self.check_selection(op, owner=owner, record=record, snapshot=snapshot)
            current = self._read(db,op)
            if current['state'] != 'ready':
                return False
            prep = dict(record=captured, source_path=snapshot_path, source_sha256=snapshot['sha256'],
                        provider=snapshot['provider'], history_ids=sorted(history_ids))
            db.execute("UPDATE external_chat_operations SET state='submitted',preparation=? WHERE id=?",(_json(prep),op))
            return True

    def accepted(self, op, native_id):
        if not _uuid(native_id):
            raise ValueError('原生导入受理标识无效。')
        with self.ledger._transaction() as db:
            item = self._read(db,op)
            if item['native_id'] == native_id:
                return
            if (item['state'] not in ('submitted','unknown') or item['native_id'] is not None
                    or native_id in item['preparation']['history_ids']):
                raise LedgerConflictError('原生导入受理记录与当前操作不符。')
            db.execute("UPDATE external_chat_operations SET state='accepted',native_id=? WHERE id=?",(native_id,op))

    def rpc_rejected(self, op, code):
        if code not in (-32600, -32602):
            raise ValueError('原生拒绝类型无法确认。')
        with self.ledger._transaction() as db:
            item = self._read(db, op)
            if item['state'] != 'submitted' or item['native_id'] is not None:
                raise LedgerConflictError('此导入操作已进入其他阶段。')
            db.execute("UPDATE external_chat_operations SET state='failed',outcome=? WHERE id=?",
                       (_json({'reason':'native_request_rejected','code':code}), op))

    def recover_receipt(self, op, histories, *, submission_ended=False):
        """Match native completion history from the prepared home. An ambiguous history stays unknown."""
        with self.ledger._transaction() as db:
            item = self._read(db,op)
            if item['receipt'] is not None:
                return item['receipt']
            if item['state'] not in ('submitted','accepted','unknown'):
                raise LedgerConflictError('此操作尚未提交给原生导入。')
            prep = item['preparation']
            rows = [r for r in histories if r['providerId'] == prep['provider']
                    and _uuid(r['importId']) and r['importId'] not in prep['history_ids']
                    and (not item['native_id'] or r['importId'] == item['native_id'])]
            if len(rows) == 1:
                r = rows[0]
                success, failure = r.get('successes'), r.get('failures')
                if isinstance(success,list) and isinstance(failure,list) and len(success)+len(failure) <= 1:
                    result = (success or failure or [None])[0]
                    exact = False
                    if isinstance(result, dict) and result.get('itemType') == 'SESSIONS':
                        try:
                            same_source = _path_key(result.get('source')) == prep['source_path']
                            # A native session_missing failure can precede destination discovery.
                            if failure and result.get('cwd') is None:
                                exact = same_source and item['native_id'] == r['importId']
                            else:
                                exact = same_source and _path_key(result.get('cwd')) == _path_key(prep['record']['runtime_base'])
                        except ValueError:
                            exact = False
                    # An empty completion alone cannot identify a request whose acceptance was lost.
                    if exact or result is None and item['native_id'] == r['importId']:
                        if success and not _uuid(result.get('target')):
                            raise LedgerConflictError('原生成功记录缺少真实线程标识。')
                        db.execute("UPDATE external_chat_operations SET state='received',native_id=?,receipt=? WHERE id=?",
                                   (r['importId'],_json(r),op))
                        return json.loads(_json(r))
            if submission_ended:
                db.execute("UPDATE external_chat_operations SET state='unknown' WHERE id=?",(op,))
            return None

    def finish(self, op, state, detail):
        if state not in ('published','deferred','failed') or not isinstance(detail,dict):
            raise ValueError('聊天导入结果无效。')
        with self.ledger._transaction() as db:
            item = self._read(db,op)
            if item['state'] == state and item['outcome'] == detail:
                return
            receipt = item['receipt']
            if item['state'] == 'ready' and state in ('deferred','failed'):
                pass  # Provider/source could be unavailable before a native mutation.
            elif item['state'] == 'received':
                expected = 'published' if receipt['successes'] else 'failed' if receipt['failures'] else 'deferred'
                if expected != state:
                    raise LedgerConflictError('导入结果与原生完成回执不符。')
                if state == 'published':
                    binding = self.ledger.get_conversation_import(item['cid'])
                    if ((item['outcome'] or {}).get('writing') != detail
                            or binding is None or binding['source_key'] != item['source_key']
                            or binding['provider'] != item['preparation']['provider']
                            or binding['thread_id'] != receipt['successes'][0]['target']
                            or detail.get('conversation_id') != item['cid']):
                        raise LedgerConflictError('导入的原生线程尚未绑定到目标聊天。')
            else:
                raise LedgerConflictError('该导入操作尚未获得可结算的结果。')
            db.execute('UPDATE external_chat_operations SET state=?,outcome=? WHERE id=?',(state,_json(detail),op))
