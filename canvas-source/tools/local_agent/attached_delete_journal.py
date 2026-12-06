"""Durable, owner-local receipts for deleting a verified tree of attached chats."""
from contextlib import nullcontext
import hashlib
import json
from .ledger import LedgerConflictError
from .user_side_chat_journal import _json, _request_id, _identity


def schema(db):
    db.execute('''CREATE TABLE IF NOT EXISTS side_delete_requests (
        root TEXT NOT NULL, request_id TEXT NOT NULL, cid TEXT NOT NULL, parent TEXT NOT NULL,
        thread TEXT NOT NULL, revision INTEGER NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL,
        PRIMARY KEY(root,request_id))''')
    db.execute('''CREATE TABLE IF NOT EXISTS side_delete_nodes (
        root TEXT NOT NULL, request_id TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL,
        cid TEXT NOT NULL, parent TEXT NOT NULL, thread TEXT NOT NULL, revision INTEGER NOT NULL,
        state TEXT NOT NULL, members INTEGER NOT NULL, binding TEXT, plan TEXT, archived INTEGER,
        PRIMARY KEY(root,request_id,id))''')
    db.execute('CREATE UNIQUE INDEX IF NOT EXISTS side_delete_node_owner ON side_delete_nodes(id)')
    db.execute('''CREATE TABLE IF NOT EXISTS side_delete_threads (
        thread TEXT PRIMARY KEY, node TEXT NOT NULL)''')
    db.execute('''CREATE TABLE IF NOT EXISTS side_delete_views (
        id TEXT NOT NULL, view TEXT NOT NULL, PRIMARY KEY(id,view))''')
    db.execute('CREATE TABLE IF NOT EXISTS side_delete_open_keys (id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE)')


def _hash(value):
    return hashlib.sha256(value.encode('utf-8')).hexdigest()


def forbid_open(db,identity,open_id):
    if db.execute('SELECT 1 FROM side_delete_open_keys WHERE id=? OR digest=?',(identity,_hash(open_id))).fetchone():
        raise LedgerConflictError('此侧边聊天已永久删除。')


def check_fence(db,identity,token=None):
    row=db.execute('SELECT root,request_id,state FROM side_delete_nodes WHERE id=?',(identity,)).fetchone()
    if row and (row['state']!='reserved' or token!=(row['root'],row['request_id'])):
        raise LedgerConflictError('此侧边聊天正在删除或已删除。')
    if token is not None and row is None:
        raise LedgerConflictError('删除凭据与此侧边聊天不匹配。')
    if token is not None:
        _next(db,*token,identity)


def pending(journal,identity):
    with journal._lock:
        return bool(journal._db.execute("SELECT 1 FROM side_delete_nodes WHERE id=? AND state!='deleted'",(identity,)).fetchone())


def check_bind(db,binding):
    check_fence(db,binding['operation_id'])
    if db.execute('SELECT 1 FROM side_delete_threads WHERE thread IN (?,?)',
                  (_hash(binding['parent_thread_id']),_hash(binding['child_thread_id']))).fetchone():
        raise LedgerConflictError('已保留删除的聊天不能再关联新侧聊。')


def _binding(db,binding):
    if binding['host_id']!='local' or not db.execute(
            'SELECT 1 FROM attachments WHERE operation_id=? AND binding=?',(binding['operation_id'],_json(binding))).fetchone():
        raise KeyError('侧边聊天的本地绑定已变化。')


def _children(db,binding,native_thread_ids):
    _binding(db,binding)
    if not native_thread_ids or native_thread_ids[0]!=binding['child_thread_id'] or len(set(native_thread_ids))!=len(native_thread_ids):
        raise LedgerConflictError('原生删除计划与侧边聊天不匹配。')
    rows=db.execute('''SELECT binding FROM attachments WHERE host_id='local'
        AND parent_thread_id IN (SELECT value FROM json_each(?)) ORDER BY child_thread_id''',(_json(native_thread_ids),))
    return [json.loads(row['binding']) for row in rows]


def children(journal,binding,native_thread_ids):
    with journal._lock:
        return _children(journal._db,binding,native_thread_ids)


def _walk(binding,inspect,get_children):
    from .side_conversation_capsule import _key
    ordered=[];seen=set();member_ids=set();stack=[(binding,None)]
    source_home=_key(binding['reference']['code_home'])
    database_identity=None
    while stack:
        current,visited=stack.pop()
        if visited is not None:
            ordered.append(visited)
            continue
        identity=current['operation_id']
        if identity in seen:
            raise LedgerConflictError('侧边聊天关联重复。')
        seen.add(identity)
        if _key(current['reference']['code_home'])!=source_home:
            raise LedgerConflictError('挂接侧聊属于另一个原生历史目录。')
        node=inspect(current)
        if node['binding']!=current:
            raise LedgerConflictError('侧边聊天绑定已变化。')
        if database_identity is None:
            database_identity=node['plan']['database_identity']
        elif node['plan']['database_identity']!=database_identity:
            raise LedgerConflictError('挂接侧聊的原生数据库与父聊天不一致。')
        ids=[member['thread_id'] for member in node['plan']['members']]
        if member_ids.intersection(ids):
            raise LedgerConflictError('多个聊天的原生删除范围重叠。')
        member_ids.update(ids)
        stack.append((current,node))
        stack.extend((child,None) for child in reversed(get_children(current,ids)))
    return ordered


def tree(journal,binding,*,inspect):
    return _walk(binding,inspect,lambda current,ids:children(journal,current,ids))


def _request(db,identity,request_id):
    row=db.execute('SELECT * FROM side_delete_requests WHERE root=? AND request_id=?',(identity,request_id)).fetchone()
    if not row:
        raise KeyError('没有找到此删除请求。')
    return row


def _body(body):
    if (type(body) is not dict or set(body)!={'thread_id','metadata_revision','request_id','confirmed'}
            or body['confirmed'] is not True or type(body['thread_id']) is not str or not body['thread_id']
            or type(body['metadata_revision']) is not int or body['metadata_revision']<0):
        raise ValueError('请先确认当前侧边聊天的永久删除操作。')
    _request_id(body['request_id'])


def _matches(row,body):
    _body(body)
    if (row['request_id'],row['revision'],row['thread'])!=(body['request_id'],body['metadata_revision'],body['thread_id']):
        raise LedgerConflictError('同一删除请求不能用于不同的聊天或版本。')


def _public(db,row):
    stats=db.execute('''SELECT COALESCE(SUM(CASE WHEN state='deleted' THEN members ELSE 0 END),0) AS done,
        MAX(state='dispatched') AS unknown FROM side_delete_nodes WHERE root=? AND request_id=?''',
        (row['root'],row['request_id'])).fetchone()
    done=stats['done']
    state=row['status']
    if state=='pending':
        state='unknown' if stats['unknown'] else 'partial'
    return dict(id=row['root'],thread_id=row['thread'],host_id='local',conversation_id=row['cid'],
        metadata_revision=row['revision']+int(state=='deleted'),request_id=row['request_id'],status=state,
        deleted=state=='deleted',deleted_count=done,remaining_count=row['total']-done)


def lookup(journal,identity,*,conversation_id,parent_thread_id,request_id,body=None):
    _identity(identity);_request_id(request_id)
    with journal._lock:
        row=_request(journal._db,identity,request_id)
        if row['cid']!=conversation_id or row['parent']!=parent_thread_id:
            raise KeyError(identity)
        if body is not None:
            _matches(row,body)
        return _public(journal._db,row)


def _view_hash(view):
    if not isinstance(view,(list,tuple)) or len(view)!=3 or not all(isinstance(s,str) and s for s in view):
        raise ValueError('侧边聊天页面身份无效。')
    return _hash(_json(list(view)))


def reserve(journal,binding,body,nodes,*,db=None):
    from .attached_side_actions import _schema,_current
    from .attached_side_delete import expected_delete_receipt
    _body(body)
    root=binding['operation_id'];key=body['request_id']
    with journal._transaction() if db is None else nullcontext(db) as db:
        old=db.execute('SELECT * FROM side_delete_requests WHERE root=? AND request_id=?',(root,key)).fetchone()
        if old:
            if (old['cid'],old['parent'],old['thread'])!=(binding['conversation_id'],binding['parent_thread_id'],binding['child_thread_id']):
                raise KeyError(root)
            _matches(old,body)
            return _public(db,old),False
        _schema(db)
        _binding(db,binding)
        node_map={node['binding']['operation_id']:node for node in nodes}
        def captured(current):
            if current['operation_id'] not in node_map:
                raise LedgerConflictError('侧边聊天目录已变化，请重新确认。')
            return node_map[current['operation_id']]
        if (body['thread_id']!=binding['child_thread_id'] or
            _walk(binding,captured,lambda current,ids:_children(db,current,ids))!=nodes):
            raise LedgerConflictError('侧边聊天删除范围已变化。')
        if body['metadata_revision']!=nodes[-1]['metadata_revision']:
            raise LedgerConflictError('侧边聊天信息已改变，请重新读取。')
        total=0
        for index,node in enumerate(nodes):
            bound=node['binding'];identity=bound['operation_id'];meta=_current(db,bound)
            if (meta['metadata_pending'] or meta['archived'] is not node['archived']
                    or meta['metadata_revision']!=node['metadata_revision']):
                raise LedgerConflictError('侧边聊天状态已变化，请重新读取。')
            check_fence(db,identity)
            members=node['plan']['members'];total+=len(members)
            ids=expected_delete_receipt(bound,node['plan'])['deleted_thread_ids']
            if members[0]['archived'] is not meta['archived']:
                raise LedgerConflictError('侧边聊天原生归档状态已变化。')
            hashed=[_hash(thread) for thread in ids]
            if db.execute('SELECT 1 FROM side_delete_threads WHERE thread IN (SELECT value FROM json_each(?))',(_json(hashed),)).fetchone():
                raise LedgerConflictError('原生侧聊已有删除操作。')
            db.execute("INSERT INTO side_delete_nodes VALUES (?,?,?,?,?,?,?,?,'reserved',?,?,?,?)",
                (root,key,identity,index,bound['conversation_id'],bound['parent_thread_id'],bound['child_thread_id'],
                 meta['metadata_revision'],len(members),_json(bound),_json(node['plan']),int(meta['archived'])))
            db.executemany('INSERT INTO side_delete_threads VALUES (?,?)',[(thread,identity) for thread in hashed])
            views={_view_hash(view) for view in node['views']}
            if meta['archived']:
                views.update(_view_hash(json.loads(row['view'])) for row in db.execute(
                    'SELECT view FROM attached_archive_views WHERE operation_id=? AND revision=?',(identity,meta['metadata_revision'])))
            db.executemany('INSERT INTO side_delete_views VALUES (?,?)',[(identity,view) for view in views])
        db.execute("INSERT INTO side_delete_requests VALUES (?,?,?,?,?,?,'pending',?)",
            (root,key,binding['conversation_id'],binding['parent_thread_id'],body['thread_id'],body['metadata_revision'],total))
        return _public(db,_request(db,root,key)),True


def work(journal,identity,request_id):
    with journal._lock:
        _request(journal._db,identity,request_id)
        rows=journal._db.execute("""SELECT * FROM side_delete_nodes WHERE root=? AND request_id=? AND state!='deleted'
            ORDER BY seq""",(identity,request_id))
        return [dict(operation_id=r['id'],state=r['state'],binding=json.loads(r['binding']),plan=json.loads(r['plan']),
                     archived=bool(r['archived']),metadata_revision=r['revision']) for r in rows]


def _next(db,root,key,identity):
    row=db.execute("""SELECT * FROM side_delete_nodes WHERE root=? AND request_id=? AND state!='deleted'
        ORDER BY seq LIMIT 1""",(root,key)).fetchone()
    if not row or row['id']!=identity:
        raise LedgerConflictError('请先确认原删除计划中的上一项。')
    return row


def mark_dispatch(journal,identity,request_id,node_id):
    with journal._transaction() as db:
        row=_next(db,identity,request_id,node_id)
        if row['state']!='reserved':
            raise LedgerConflictError('删除已经提交，请查询原结果。')
        db.execute("UPDATE side_delete_nodes SET state='dispatched' WHERE id=?",(node_id,))
        return True


def finish(journal,identity,request_id,node_id,receipt):
    from .attached_side_delete import expected_delete_receipt
    with journal._transaction() as db:
        node=_next(db,identity,request_id,node_id)
        if node['state']!='dispatched' or _json(receipt)!=_json(expected_delete_receipt(json.loads(node['binding']),json.loads(node['plan']))):
            raise LedgerConflictError('原生删除回执与聊天范围不匹配。')
        source=db.execute('SELECT open_id,retired FROM operations WHERE id=?',(node_id,)).fetchone()
        if not source or not source['retired']:
            raise LedgerConflictError('须先关闭此侧边聊天的原生连接。')
        db.execute('INSERT INTO side_delete_open_keys VALUES (?,?)',(node_id,_hash(source['open_id'])))
        for table in ('attached_archive_views','attached_metadata_dispatch','attached_metadata_receipts',
                      'attached_metadata_reservations','attached_metadata','effects','attachments'):
            db.execute('DELETE FROM '+table+' WHERE operation_id=?',(node_id,))
        db.execute('DELETE FROM operations WHERE id=?',(node_id,))
        db.execute("UPDATE side_delete_nodes SET state='deleted',binding=NULL,plan=NULL,archived=NULL WHERE id=?",(node_id,))
        if node_id==identity:
            db.execute("UPDATE side_delete_requests SET status='deleted' WHERE root=? AND request_id=?",(identity,request_id))
        return _public(db,_request(db,identity,request_id))


def reject_node(journal,identity,request_id,node_id,*,confirmed_not_applied=False):
    with journal._transaction() as db:
        node=_next(db,identity,request_id,node_id)
        if node['state']=='dispatched' and confirmed_not_applied is not True:
            raise LedgerConflictError('已提交删除的结果尚未确认。')
        parent=db.execute("SELECT 1 FROM conversation_delete_roots WHERE root=? AND 'parent-'||request_id=?",(identity,request_id)).fetchone()
        if node['seq']>0 or parent:
            db.execute("UPDATE side_delete_nodes SET state='reserved' WHERE id=?",(node_id,))
        else:
            release_untouched(db,identity,request_id)
        return _public(db,_request(db,identity,request_id))


def release_untouched(db,identity,request_id):
    nodes="(SELECT id FROM side_delete_nodes WHERE root=? AND request_id=?)"
    db.execute('DELETE FROM side_delete_views WHERE id IN '+nodes,(identity,request_id))
    db.execute('DELETE FROM side_delete_threads WHERE node IN '+nodes,(identity,request_id))
    db.execute('DELETE FROM side_delete_nodes WHERE root=? AND request_id=?',(identity,request_id))
    db.execute("UPDATE side_delete_requests SET status='not_applied' WHERE root=? AND request_id=?",(identity,request_id))


def deleted_view(journal,node_id,view):
    with journal._lock:
        row=journal._db.execute("""SELECT n.* FROM side_delete_nodes n JOIN side_delete_views v USING(id)
            WHERE n.id=? AND n.state='deleted' AND v.view=?""",(node_id,_view_hash(view))).fetchone()
        if row:
            return dict(id=node_id,conversation_id=row['cid'],parent_thread_id=row['parent'],host_id='local',
                        thread_id=row['thread'],metadata_revision=row['revision']+1)
        return None

