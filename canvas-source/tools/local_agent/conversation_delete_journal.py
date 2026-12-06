"""Owner-local durable coordination for a confirmed forest of registered attachments."""
import json
import sqlite3
from contextlib import closing
from pathlib import Path

from . import attached_delete_journal as trees
from .ledger import LedgerConflictError


def schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS conversation_deletions (
        request_id TEXT PRIMARY KEY, cid TEXT NOT NULL, revision TEXT NOT NULL, parent_version TEXT NOT NULL,
        state TEXT NOT NULL, attachment_count INTEGER NOT NULL, native_count INTEGER NOT NULL)""")
    db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS conversation_delete_active ON conversation_deletions(cid)
        WHERE state!='not_applied'""")
    db.execute("""CREATE TABLE IF NOT EXISTS conversation_delete_roots (
        request_id TEXT NOT NULL, root TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(request_id,root))""")


def _pending_open(db, cid, *, conversations=(), threads=()):
    cids={cid,*conversations}
    targets=set(threads)
    rows=db.execute("""SELECT json_extract(o.data,'$.conversation_id'),
        COALESCE(json_extract(o.data,'$.source_scope.source_thread_id'),json_extract(o.data,'$.proof.source_thread_id'),
                 json_extract(o.data,'$.owner.source_thread_id')) FROM operations o
        LEFT JOIN attachments a ON a.operation_id=o.id WHERE a.operation_id IS NULL AND o.retired=0
        AND json_extract(o.data,'$.purpose')='attached_side_create'""")
    # Previously prepared rows may predate a source-thread hint. Their native target cannot yet be excluded.
    return any(scope in cids or source in targets or targets and source is None for scope,source in rows)


def check_openings(db,cid,forest):
    nodes=[node for _,tree in forest for node in tree]
    cids={node['binding']['conversation_id'] for node in nodes}
    threads={m['thread_id'] for node in nodes for m in node['plan']['members']}
    if _pending_open(db,cid,conversations=cids,threads=threads):
        raise LedgerConflictError('侧聊正在创建，尚未确认原生归属。请稍后再试。')


def guard_open(db,initial):
    cid=initial.get('conversation_id')
    if cid:
        guard(db,cid)
    source=(initial.get('source_scope') or {}).get('source_thread_id')
    if source and db.execute('SELECT 1 FROM side_delete_threads WHERE thread=?',(trees._hash(source),)).fetchone():
        raise LedgerConflictError('侧聊所属的原生历史正在删除或已删除。')


def _bound(db, cid):
    return [json.loads(r[0]) for r in db.execute(
        "SELECT binding FROM attachments WHERE conversation_id=? ORDER BY operation_id",(cid,))]


def bindings(journal, cid):
    with journal._lock:
        if _pending_open(journal._db,cid):
            raise LedgerConflictError('侧聊正在创建，尚未确认原生归属。请稍后再试。')
        return _bound(journal._db,cid)


def guard(db, cid, *, member=None):
    row=db.execute("""SELECT p.request_id,p.state FROM conversation_deletions p
        WHERE (p.cid=? AND p.state!='not_applied') OR (p.state IN ('pending','finishing') AND EXISTS (
            SELECT 1 FROM conversation_delete_roots r JOIN side_delete_nodes n
            ON n.root=r.root AND n.request_id='parent-'||r.request_id WHERE r.request_id=p.request_id AND n.cid=?))
        LIMIT 1""",(cid,cid)).fetchone()
    if row is None:
        return
    if member is not None and row[1]=='pending' and db.execute("""SELECT 1 FROM side_delete_nodes n
            JOIN conversation_delete_roots r ON r.root=n.root AND n.request_id='parent-'||r.request_id
            WHERE r.request_id=? AND n.id=? AND n.state='reserved'""",(row[0],member)).fetchone():
        return
    raise LedgerConflictError('此聊天正在永久删除或已删除，请查询原删除请求。')


def check_disk(directory, cid, *, legacy=False, member=None):
    path=Path(directory)/'user-side-chats.sqlite3'
    if not path.is_file():
        return
    with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='conversation_deletions'").fetchone():
            guard(db,cid,member=member)
        if legacy and db.execute("SELECT 1 FROM sqlite_master WHERE name='attachments'").fetchone():
            if db.execute('SELECT 1 FROM attachments WHERE conversation_id=? LIMIT 1',(cid,)).fetchone() or _pending_open(db,cid):
                raise LedgerConflictError('此聊天有关联侧聊或侧聊正在创建，请在本机工作台确认删除范围。')


def active(journal,cid):
    with journal._lock:
        return journal._db.execute("SELECT * FROM conversation_deletions WHERE cid=? AND state IN ('pending','finishing')",(cid,)).fetchone()


def lookup(journal,cid,key):
    with journal._lock:
        row=journal._db.execute('SELECT * FROM conversation_deletions WHERE cid=? AND request_id=?',(cid,key)).fetchone()
        if row is None:
            raise KeyError(key)
        return row


def _stats(db,key):
    return db.execute("""SELECT COALESCE(SUM(CASE WHEN n.state='deleted' THEN n.members ELSE 0 END),0),
        COALESCE(MAX(n.state='dispatched'),0) FROM conversation_delete_roots r JOIN side_delete_nodes n
        ON n.root=r.root AND n.request_id='parent-'||r.request_id WHERE r.request_id=?""",(key,)).fetchone()


def public(journal,cid,key):
    with journal._lock:
        row=lookup(journal,cid,key)
        done,unknown=_stats(journal._db,key)
        state=row['state']
        if state in ('pending','finishing'):
            state='unknown' if unknown else 'partial' if done else 'reserved'
        return dict(request_id=key,status=state,revision=row['revision'],attachment_count=row['attachment_count'],
            **({'archive_snapshot':row['parent_version'][9:]} if row['parent_version'].startswith('archived:') else {}),
            native_count=row['native_count'],completed_count=done,remaining_count=row['native_count']-done)


def reserve(journal,cid,key,forest,preview,parent_version,expected_bindings):
    with journal._transaction() as db:
        guard(db,cid)
        check_openings(db,cid,forest)
        if _bound(db,cid)!=expected_bindings:
            raise LedgerConflictError('侧聊目录已变化，请重新确认。')
        if db.execute('SELECT 1 FROM conversation_deletions WHERE request_id=?',(key,)).fetchone():
            raise LedgerConflictError('此删除请求标识已使用，请重新确认。')
        db.execute("INSERT INTO conversation_deletions VALUES (?,?,?,?,'pending',?,?)",
            (key,cid,preview['revision'],parent_version,preview['attachment_count'],preview['native_count']))
        for i,(root,nodes) in enumerate(forest):
            body=dict(request_id='parent-'+key,confirmed=True,thread_id=root['child_thread_id'],
                      metadata_revision=nodes[-1]['metadata_revision'])
            _,fresh=trees.reserve(journal,root,body,nodes,db=db)
            if not fresh:
                raise LedgerConflictError('侧聊已有删除保留。')
            db.execute('INSERT INTO conversation_delete_roots VALUES (?,?,?)',(key,root['operation_id'],i))


def roots(journal,key):
    with journal._lock:
        return [r[0] for r in journal._db.execute(
            'SELECT root FROM conversation_delete_roots WHERE request_id=? ORDER BY seq',(key,))]


def reject_if_untouched(journal,key):
    with journal._transaction() as db:
        if tuple(_stats(db,key))!=(0,0):
            return
        for root in roots(journal,key):
            trees.release_untouched(db,root,'parent-'+key)
        db.execute("UPDATE conversation_deletions SET state='not_applied' WHERE request_id=? AND state='pending'",(key,))


def begin_finalization(journal,cid,key):
    with journal._transaction() as db:
        row=lookup(journal,cid,key)
        if (_bound(db,cid) or _pending_open(db,cid) or tuple(_stats(db,key))!=(row['native_count'],0)
                or row['state'] not in ('pending','finishing')):
            raise LedgerConflictError('关联侧聊的原生删除尚未全部确认。')
        db.execute("UPDATE conversation_deletions SET state='finishing' WHERE request_id=?",(key,))


def finish(journal,cid,key):
    with journal._transaction() as db:
        if db.execute("UPDATE conversation_deletions SET state='deleted' WHERE cid=? AND request_id=? AND state='finishing'",
                      (cid,key)).rowcount!=1:
            raise LedgerConflictError('父聊天的删除尚未确认。')

