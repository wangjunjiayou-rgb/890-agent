"""Coordinate a confirmed removal of registered side chats with the native history owner."""
from contextlib import contextmanager
from pathlib import Path
import sqlite3
import threading

from . import attached_delete_journal as records
from .attached_side_actions import read_metadata
from .attached_side_delete import AttachedSideDeleteScopeError, discover_delete, inspect_delete, observe_delete
from .ledger import LedgerConflictError
from .owner_execution import restore_attached_origin
from .side_conversation_capsule import native_id
from .user_side_chat_journal import _identity, _request_id
from .workspace import WorkspaceConflict


def _body(data):
    if (type(data) is not dict or set(data) != {'thread_id','request_id','metadata_revision','confirmed'}
            or data['confirmed'] is not True or not native_id(data['thread_id'])
            or type(data['metadata_revision']) is not int or not 0 <= data['metadata_revision'] < 2**53-1):
        raise ValueError('永久删除需要确认具体的侧聊及其当前版本。')
    _request_id(data['request_id'])


def _idle(sides, owner, identity):
    session = sides.sessions.get(identity)
    if session and session['owner'] != owner:
        raise KeyError(identity)
    if (sides.closed or sides.metadata_changes.get((owner,identity)) or session and (
            session['deleted'] or session['status'] not in ('idle','completed','cancelled','failed')
            or not session['cleanup_done'].is_set() or session['cleanup_resources']
            or session['worker'] is not None and session['worker'].is_alive()
            or (session.get('native_state') or {}).get('projection',{}).get('requests'))):
        raise LedgerConflictError('侧聊有进行中的操作，请稍后再试。')
    return session


def _inspect(sides, owner, journal, binding):
    meta = read_metadata(journal, binding)
    if meta['metadata_pending'] or records.pending(journal,binding['operation_id']):
        raise LedgerConflictError('侧聊的上一项操作尚未确认。')
    with sides.lock:
        session = _idle(sides,owner,binding['operation_id'])
        views = list(session['views']) if session else []
    plan = discover_delete(binding, archived=meta['archived'])
    return dict(binding=binding, plan=plan, archived=meta['archived'],
                metadata_revision=meta['metadata_revision'], views=views)


def _plan(sides, owner, journal, binding):
    retiring = set()
    try:
        nodes = records.tree(journal,binding,inspect=lambda item:_inspect(sides,owner,journal,item))
        for node in nodes:
            plan = inspect_delete(node['binding'], archived=node['archived'], retiring_thread_ids=frozenset(retiring))
            if plan != node['plan']:
                raise LedgerConflictError('侧聊的原生历史已变化，请重新读取。')
            retiring.update(member['thread_id'] for member in plan['members'])
    except AttachedSideDeleteScopeError as error:
        raise LedgerConflictError(str(error)) from error
    return nodes


def can_delete(sides, owner, journal, binding, meta):
    if meta['metadata_pending'] or sides.native_execution_factory is None:
        return False
    try:
        _plan(sides, owner, journal, binding)
    except (AttachedSideDeleteScopeError, LedgerConflictError, KeyError):
        return False
    return True


def _route(sides, owner, cid, identity):
    _identity(identity)
    parent = sides._attached_parent(owner,cid,include_deleted=True)
    if parent is None:
        raise KeyError(identity)
    return parent


def _receipt(journal, route, identity, request, **kwargs):
    return records.lookup(journal,identity,conversation_id=route['conversation_id'],
                          parent_thread_id=route['parent_thread_id'],request_id=request,**kwargs)


@contextmanager
def _owner_delete_lock(sides, owner):
    # Held across the native call as well as its durable receipt. SQLite releases
    # the write lock if the Windows service exits before acknowledging the result.
    path = Path(sides.service.directory(owner)) / 'side-delete-lock.sqlite3'
    db = sqlite3.connect(path,timeout=0)
    try:
        try:
            db.execute('BEGIN IMMEDIATE')
        except sqlite3.OperationalError as error:
            if getattr(error,'sqlite_errorcode',None) in (5,6) or str(error) == 'database is locked':
                raise LedgerConflictError('另一项侧聊删除正在处理，请稍后查询。') from None
            raise
        yield
    finally:
        db.close()


def _reconcile(sides, owner, journal, identity, request):
    for node in records.work(journal,identity,request):
        if node['state'] != 'dispatched':
            continue
        binding = node['binding']
        operation = binding['operation_id']
        row = journal.read(operation)
        restore_attached_origin(sides.service,owner,binding['conversation_id'],row['data']['origin'])
        result = observe_delete(binding,node['plan'])
        if result is None:
            return
        if not row['retired']:
            if row['instance'] == sides.registry_epoch:
                return
            from .user_side_chat_recovery import discard_recovered
            try:
                discard_recovered(sides.service,owner,row,journal)
            except (LedgerConflictError, WorkspaceConflict):
                return
        records.finish(journal,identity,request,operation,result)


def status(sides, owner, cid, identity, request):
    _request_id(request)
    journal, route = _route(sides,owner,cid,identity)
    with sides.lock:
        result = _receipt(journal,route,identity,request)
        if result['status'] in ('deleted','not_applied'):
            return result
        if (owner,identity) in sides.metadata_changes:
            return {**result,'status':'unknown'}
        try:
            with _owner_delete_lock(sides,owner):
                _reconcile(sides,owner,journal,identity,request)
        except LedgerConflictError:
            return {**result,'status':'unknown'}
        return _receipt(journal,route,identity,request)


def _run_member(sides, owner, journal, identity, request, node):
    binding, plan = node['binding'], node['plan']
    operation = binding['operation_id']
    private = None
    sent = False
    def dispatch():
        nonlocal sent
        if not records.mark_dispatch(journal,identity,request,operation):
            raise LedgerConflictError('原删除请求已经提交。')
        sent = True

    try:
        row = journal.read(operation)
        restore_attached_origin(sides.service,owner,binding['conversation_id'],row['data']['origin'])
        with sides.lock:
            session = sides.sessions.get(operation)
        if session is not None:
            sides.discard(owner,operation,shutdown=True,after_metadata=True)
        row = journal.read(operation)
        if not row['retired']:
            from .user_side_chat_recovery import discard_recovered
            row = discard_recovered(sides.service,owner,row,journal)
        private = sides._metadata_execution(owner,operation,journal,row,binding,delete_request=(identity,request))
        private.prepare(metadata_only='delete', delete_plan=plan)
        result = private.delete_attached(on_dispatch=dispatch)
    except AttachedSideDeleteScopeError:
        records.reject_node(journal,identity,request,operation,confirmed_not_applied=True)
        return False
    except Exception:
        if not sent:
            records.reject_node(journal,identity,request,operation)
        return False
    finally:
        if private is not None:
            private.discard()
    if not sent:
        raise LedgerConflictError('没有找到已提交的侧聊删除。')
    records.finish(journal,identity,request,operation,result)
    with sides.lock:
        for key, entry in list(sides.open_requests.items()):
            if key[0] == owner and entry['id'] == operation:
                del sides.open_requests[key]
    return True


def run(sides, owner, cid, identity, data):
    _body(data)
    journal, route = _route(sides,owner,cid,identity)
    request = data['request_id']
    with _owner_delete_lock(sides,owner):
        return _run_reserved(sides,owner,identity,journal,route,request,data)


def _run_reserved(sides, owner, identity, journal, route, request, data):
    keys = []
    with sides.lock:
        try:
            result = _receipt(journal,route,identity,request,body=data)
        except KeyError:
            binding = journal.attachment(identity,**route)
            if binding['child_thread_id'] != data['thread_id']:
                raise LedgerConflictError('选择的侧聊已经改变。')
            nodes = _plan(sides,owner,journal,binding)
            result, fresh = records.reserve(journal,binding,data,nodes)
        else:
            fresh = False
        if result['status'] in ('deleted','not_applied'):
            return result
        if (owner,identity) in sides.metadata_changes:
            return {**result,'status':'unknown'}
        if not fresh:
            _reconcile(sides,owner,journal,identity,request)
        remaining = records.work(journal,identity,request)
        if not remaining or any(n['state']=='dispatched' for n in remaining):
            return _receipt(journal,route,identity,request)
        for node in remaining:
            operation = node['binding']['operation_id']
            _idle(sides,owner,operation)
            keys.append((owner,operation))
        done = threading.Event()
        for key in keys:
            sides.metadata_changes[key] = done
    try:
        for node in remaining:
            if not _run_member(sides,owner,journal,identity,request,node):
                break
        return _receipt(journal,route,identity,request)
    finally:
        with sides.lock:
            for key in keys:
                sides.metadata_changes.pop(key,None)
            done.set()
