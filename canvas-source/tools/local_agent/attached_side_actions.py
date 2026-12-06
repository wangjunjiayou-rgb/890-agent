"""Metadata for a saved side chat in the local workbench catalog."""
import json
from pathlib import Path

from .ledger import LedgerConflictError
from .user_side_chat_journal import _json, _request_id


def _schema(db):
    db.execute('''CREATE TABLE IF NOT EXISTS attached_metadata (
        operation_id TEXT PRIMARY KEY REFERENCES attachments(operation_id),
        revision INTEGER NOT NULL, archived INTEGER NOT NULL)''')
    db.execute('''CREATE TABLE IF NOT EXISTS attached_metadata_receipts (
        operation_id TEXT NOT NULL REFERENCES attachments(operation_id), id TEXT NOT NULL,
        request TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(operation_id,id))''')
    db.execute('''CREATE TABLE IF NOT EXISTS attached_metadata_reservations (
        operation_id TEXT PRIMARY KEY REFERENCES attachments(operation_id),
        id TEXT NOT NULL, request TEXT NOT NULL)''')


def _current(db, binding):
    row = db.execute('''SELECT a.operation_id AS id, a.conversation_id, a.host_id, a.child_thread_id AS thread_id,
        a.title, COALESCE(m.revision,0) AS metadata_revision, COALESCE(m.archived,0) AS archived
        FROM attachments a LEFT JOIN attached_metadata m USING(operation_id)
        WHERE a.operation_id=? AND a.binding=? AND a.host_id=? AND a.conversation_id=?
        AND a.parent_thread_id=? AND a.child_thread_id=?''', (binding['operation_id'], _json(binding),
        binding['host_id'], binding['conversation_id'], binding['parent_thread_id'], binding['child_thread_id'])).fetchone()
    if row is None or row['host_id'] != 'local':
        raise KeyError('没有找到此聊天关联的本地侧边聊天。')
    result = dict(row)
    result['archived'] = bool(result['archived'])
    pending = db.execute('SELECT request FROM attached_metadata_reservations WHERE operation_id=?',
                         (binding['operation_id'],)).fetchone()
    result['metadata_pending'] = bool(pending)
    result['archive_pending'] = bool(pending and json.loads(pending['request']).get('archived') is True)
    deleting = db.execute("SELECT 1 FROM side_delete_nodes WHERE id=? AND state!='deleted'",(binding['operation_id'],)).fetchone()
    if deleting:
        result['metadata_pending'] = True
        result['delete_pending'] = True
    result['actions'] = dict(rename=not result['metadata_pending'] and not result['archived'], archive=not result['metadata_pending'] and not result['archived'],
                             restore=False, delete=False)
    return result


def read_metadata(journal, binding):
    with journal._transaction() as db:
        _schema(db)
        return _current(db, binding)


def _normalize(data):
    if type(data) is not dict or set(data) not in (
            {'request_id','metadata_revision','title'}, {'request_id','metadata_revision','archived'}):
        raise ValueError('请选择一项侧边聊天操作。')
    _request_id(data['request_id'])
    revision = data['metadata_revision']
    if type(revision) is not int or revision < 0:
        raise ValueError('侧边聊天版本无效。')
    if 'title' in data:
        title = data['title'].strip() if isinstance(data['title'], str) else ''
        if not title or len(title.encode('utf-16-le')) > 120 or any(ord(c)<32 for c in title):
            raise ValueError('侧边聊天名称应为 1–60 个字符。')
        data = {**data, 'title':title}
    elif type(data['archived']) is not bool:
        raise ValueError('侧边聊天归档状态无效。')
    return data


def _receipt(db, operation, data):
    row = db.execute('SELECT request,result FROM attached_metadata_receipts WHERE operation_id=? AND id=?',
                     (operation, data['request_id'])).fetchone()
    if row is not None and row['request'] != _json(data):
        raise LedgerConflictError('相同的操作标识不能用于不同的修改。')
    return json.loads(row['result']) if row is not None else None


def _outcome(receipt):
    return dict(state='not_applied', result=None) if receipt.get('state') == 'not_applied' else dict(state='applied',result=receipt)


def _check(current, data, busy):
    if current['metadata_pending']:
        raise LedgerConflictError('侧边聊天上一项修改尚未确认。')
    if current['metadata_revision'] != data['metadata_revision']:
        raise LedgerConflictError('侧边聊天信息已改变，请重新读取。')
    if 'title' in data and current['archived']:
        raise LedgerConflictError('请恢复侧边聊天后再重命名。')
    if 'archived' in data and data['archived'] != current['archived'] and busy:
        raise LedgerConflictError('侧边聊天仍有进行中的操作，请结束后再修改归档状态。')


def _apply(db, binding, current, data):
    operation = binding['operation_id']
    archived = data.get('archived', current['archived'])
    if ('title' in data and data['title'] != current['title']) or archived != current['archived']:
        if 'title' in data:
            db.execute('UPDATE attachments SET title=? WHERE operation_id=?', (data['title'], operation))
        db.execute('''INSERT INTO attached_metadata(operation_id,revision,archived) VALUES (?,?,?)
                    ON CONFLICT(operation_id) DO UPDATE SET revision=excluded.revision,archived=excluded.archived''',
                   (operation, current['metadata_revision']+1, int(archived)))
    result = _current(db, binding)
    db.execute('INSERT INTO attached_metadata_receipts(operation_id,id,request,result) VALUES(?,?,?,?)',
               (operation, data['request_id'], _json(data), _json(result)))
    return result


def change_metadata(journal, binding, data, *, busy=False):
    """Single transaction for workbench-only metadata; does not dispatch any native operation."""
    data = _normalize(data)
    with journal._transaction() as db:
        _schema(db)
        current = _current(db, binding)
        previous = _receipt(db, binding['operation_id'], data)
        if previous is not None:
            if previous.get('state') == 'not_applied':
                raise LedgerConflictError('此修改已被拒绝。')
            return previous
        _check(current, data, busy)
        return _apply(db, binding, current, data)


def reserve_metadata(journal, binding, data, *, busy=False):
    """Only a fresh reservation may dispatch. An unresolved reservation survives restarts."""
    data = _normalize(data)
    operation = binding['operation_id']
    with journal._transaction() as db:
        _schema(db)
        current = _current(db, binding)
        result = _receipt(db, operation, data)
        if result is not None:
            return _outcome(result), False
        pending = db.execute('SELECT request FROM attached_metadata_reservations WHERE operation_id=?',
                             (operation,)).fetchone()
        if pending and pending['request'] == _json(data):
            return dict(state='unknown', result=None), False
        _check(current, data, busy)
        db.execute('INSERT INTO attached_metadata_reservations(operation_id,id,request) VALUES (?,?,?)',
                   (operation, data['request_id'], _json(data)))
        return dict(state='reserved', result=None), True


def metadata_outcome(journal, binding, data):
    """Read-only lookup for an exact prior request, with no reservation or redispatch."""
    data = _normalize(data)
    with journal._transaction() as db:
        _schema(db)
        _current(db, binding)
        operation = binding['operation_id']
        result = _receipt(db, operation, data)
        if result is not None:
            return _outcome(result)
        row = db.execute('SELECT request FROM attached_metadata_reservations WHERE operation_id=? AND id=?',
                         (operation, data['request_id'])).fetchone()
        if row is None:
            raise KeyError('没有此修改的操作记录。')
        if row['request'] != _json(data):
            raise LedgerConflictError('相同的操作标识不能用于不同的修改。')
        return dict(state='unknown', result=None)


def reject_metadata(journal, binding, data):
    """Call only for a definite pre-effect rejection. A lost reply must remain unresolved."""
    data = _normalize(data)
    operation = binding['operation_id']
    with journal._transaction() as db:
        _schema(db)
        _current(db, binding)
        previous = _receipt(db, operation, data)
        if previous is not None:
            if previous.get('state') == 'not_applied':
                return _outcome(previous)
            raise LedgerConflictError('原生修改已经完成。')
        removed = db.execute('DELETE FROM attached_metadata_reservations WHERE operation_id=? AND id=? AND request=?',
                             (operation, data['request_id'], _json(data))).rowcount
        if removed != 1:
            raise LedgerConflictError('没有此修改的对应预留。')
        rejection = dict(state='not_applied')
        db.execute('INSERT INTO attached_metadata_receipts(operation_id,id,request,result) VALUES(?,?,?,?)',
                   (operation, data['request_id'], _json(data), _json(rejection)))
        return _outcome(rejection)


def finish_metadata(journal, binding, data, native_receipt):
    """Commit only from a trusted exact-child native receipt (or exact readback)."""
    data = _normalize(data)
    expected = {'thread_id':binding['child_thread_id']}
    if 'title' in data:
        expected['name'] = data['title']
    else:
        expected['archived'] = data['archived']
        if type(native_receipt) is not dict or type(native_receipt.get('rollout_path')) is not str:
            raise LedgerConflictError('原生聊天的历史位置尚未确认。')
        expected['rollout_path'] = native_receipt['rollout_path']
    if type(native_receipt) is not dict or _json(native_receipt) != _json(expected):
        raise LedgerConflictError('原生聊天的修改结果尚未确认。')
    operation = binding['operation_id']
    with journal._transaction() as db:
        _schema(db)
        stored = db.execute('SELECT binding FROM attachments WHERE operation_id=?', (operation,)).fetchone()
        if stored is None:
            raise KeyError(operation)
        actual = json.loads(stored['binding'])
        # A repeated finish may still hold the pre-archive binding after the atomic path change.
        if {**actual, 'rollout_path':binding['rollout_path']} != binding:
            raise LedgerConflictError('侧边聊天的归属已改变。')
        current = _current(db, actual)
        previous = _receipt(db, operation, data)
        if previous is not None:
            if previous.get('state') == 'not_applied':
                raise LedgerConflictError('此修改已有明确未执行回执。')
            return previous
        if actual != binding or current['metadata_revision'] != data['metadata_revision']:
            raise LedgerConflictError('侧边聊天版本已改变。')
        removed = db.execute('DELETE FROM attached_metadata_reservations WHERE operation_id=? AND id=? AND request=?',
                             (operation, data['request_id'], _json(data))).rowcount
        if removed != 1:
            raise LedgerConflictError('没有此修改的对应预留。')
        if 'archived' in data:
            from .configuration_bundle import BundleReference
            from .side_conversation_capsule import checked_rollout
            path = checked_rollout(BundleReference(**binding['reference']), binding['child_thread_id'],
                                   native_receipt['rollout_path'], archived=data['archived'])
            if path.name != Path(binding['rollout_path']).name:
                raise LedgerConflictError('移动后的原生历史文件名不匹配。')
            binding = {**binding, 'rollout_path':str(path)}
            db.execute('UPDATE attachments SET binding=? WHERE operation_id=?', (_json(binding), operation))
        result = _apply(db, binding, current, data)
        return result
