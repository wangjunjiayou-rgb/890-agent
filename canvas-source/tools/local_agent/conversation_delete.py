"""Delete a workbench conversation after receipt-confirmed retirement of its registered local attachments."""
import asyncio
import hashlib
import threading
from pathlib import Path
import re

from . import attached_delete_journal as trees, conversation_delete_journal as store, side_chat_permanent_delete as leaves
from .conversation_terminals import reconcile_terminals
from .ledger import LedgerConflictError
from .manager import ManagerBusyError
from .user_side_chat_journal import _json
from tools.chat_search import archive_snapshot


def _cid(value):
    if not isinstance(value,str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,200}',value):
        raise ValueError('聊天标识无效。')
    return value


def _key(value):
    if not isinstance(value,str) or not re.fullmatch(r'[0-9a-f]{32}',value):
        raise ValueError('请使用本次删除确认的请求标识。')
    return value


def _version(parent):
    # Sidebar metadata or a read acknowledgment may change between native receipts.
    return hashlib.sha256(_json([parent['id'],parent.get('created_at')]).encode()).hexdigest()


def _parent(service,owner,cid):
    with service.conversation_lock:
        saved=service.n['load_conversation'](owner,cid)
        if not saved or saved.get('id')!=cid:
            raise KeyError(cid)
        return saved


def _guard(manager,cid,allowed):
    manager._guard(cid)
    acquired=manager._owner_executions.get(cid,frozenset())
    if (not isinstance(acquired,frozenset) or acquired.difference(allowed) or
            cid in manager._parent_sessions or cid in manager._session_transitions):
        raise ManagerBusyError('原聊天仍被其他助手或会话占用，请稍后再试。')


def _inspect(sides,owner,cid,journal):
    service=sides.service
    parent_version=_version(_parent(service,owner,cid))
    bindings=store.bindings(journal,cid) if journal else []
    trees_for_parent=[]
    accepted=set()
    members=set()
    if bindings:
        from .owner_execution import restore_attached_origin
        current=sides._attached_parent(owner,cid)
        if current is None:
            raise LedgerConflictError('原聊天的关联侧聊已变化，请重新读取。')
        _,route=current
        direct=[b for b in bindings if b['host_id']=='local' and b['parent_thread_id']==route['parent_thread_id']]
        for root in direct:
            nodes=leaves._plan(sides,owner,journal,root)
            for node in nodes:
                b=node['binding']; op=b['operation_id']
                ids={m['thread_id'] for m in node['plan']['members']}
                if op in accepted or members.intersection(ids):
                    raise LedgerConflictError('关联侧聊的删除范围重叠，请重新核对。')
                row=journal.read(op)
                state=row['data'].get('owner',{})
                if not row['retired'] and (state.get('phase') not in ('boundary_confirmed','turn_terminal')
                        or state.get('state') not in ('ready','completed','failed','interrupted')
                        or row['data'].get('projection',{}).get('requests')):
                    raise LedgerConflictError('关联侧聊仍在执行或结果未核对，请稍后再试。')
                restore_attached_origin(service,owner,b['conversation_id'],row['data']['origin'])
                accepted.add(op)
                members.update(ids)
            trees_for_parent.append((root,nodes))
        if any(b['operation_id'] not in accepted for b in bindings):
            raise LedgerConflictError('部分侧聊的原生来源与当前聊天不一致，请先核对关联。')
        with journal._lock:
            store.check_openings(journal._db,cid,trees_for_parent)
        manager=service.manager(owner)
        with manager._lock:
            _guard(manager,cid,accepted)
    signature=[[b['operation_id'],n['binding'],n['metadata_revision'],n['archived'],n['plan']]
               for b,nodes in trees_for_parent for n in nodes]
    revision=hashlib.sha256(_json([owner,cid,parent_version,signature]).encode()).hexdigest()
    info=dict(mode='attachments' if bindings else 'conversation_only',attachment_count=len(accepted),
              native_count=len(members),revision=revision,pending=None)
    return info,trees_for_parent,bindings,parent_version,accepted


def _journal(sides,owner):
    return sides._journal(owner) if (Path(sides.service.directory(owner))/'user-side-chats.sqlite3').is_file() else None


def preview(sides,owner,cid):
    _cid(cid)
    journal=_journal(sides,owner)
    active=store.active(journal,cid) if journal else None
    if active:
        receipt=store.public(journal,cid,active['request_id'])
        return dict(mode='attachments',revision=receipt['revision'],attachment_count=receipt['attachment_count'],
                    native_count=receipt['native_count'],pending=receipt)
    return _inspect(sides,owner,cid,journal)[0]


def _finish(sides,owner,cid,key,journal,*,observe_only=False):
    service=sides.service
    with service.conversation_lock:
        row=store.lookup(journal,cid,key)
        path=Path(service.n['conversation_path'](owner,cid))
        if path.is_file():
            if observe_only:
                return
            parent=_parent(service,owner,cid)
            version=row['parent_version']
            if version.startswith('archived:'):
                if archive_snapshot(owner,parent)!=version[9:]:
                    raise LedgerConflictError('聊天已恢复或信息已变化，已保留。')
            elif _version(parent)!=version:
                raise LedgerConflictError('父聊天身份已改变，请保留当前聊天并核对删除请求。')
            store.begin_finalization(journal,cid,key)
            path.unlink()
        elif row['state']!='finishing':
            raise LedgerConflictError('父聊天在最终删除之前已变化，请核对原请求。')
    # Terminal reconciliation takes service -> manager -> conversation locks internally.
    reconcile_terminals(service,owner,[cid])
    from .browser_region_image import purge
    purge(service,owner,cid)
    store.finish(journal,cid,key)


def _reconcile(sides,owner,cid,key,journal):
    row=store.lookup(journal,cid,key)
    if row['state']=='finishing':
        _finish(sides,owner,cid,key,journal,observe_only=True)
    elif row['state']=='pending':
        for root in store.roots(journal,key):
            if any(node['state']=='dispatched' for node in trees.work(journal,root,'parent-'+key)):
                leaves._reconcile(sides,owner,journal,root,'parent-'+key)
    return store.public(journal,cid,key)


def status(sides,owner,cid,key):
    _cid(cid);_key(key)
    journal=_journal(sides,owner)
    if journal is None:
        raise KeyError(key)
    initial=store.public(journal,cid,key)
    if initial['status'] in ('deleted','not_applied'):
        return initial
    try:
        with leaves._owner_delete_lock(sides,owner):
            return _reconcile(sides,owner,cid,key,journal)
    except LedgerConflictError:
        # A concurrent native owner will update its own durable receipts.
        return store.public(journal,cid,key)


def _continue(sides,owner,cid,key,journal):
    current=_reconcile(sides,owner,cid,key,journal)
    if current['status'] in ('unknown','deleted','not_applied'):
        return current
    snapshot=current.get('archive_snapshot')
    if snapshot is not None and archive_snapshot(owner,_parent(sides.service,owner,cid))!=snapshot:
        store.reject_if_untouched(journal,key)
        raise LedgerConflictError('聊天已恢复或信息已变化，已保留。')
    child_key='parent-'+key
    for root in store.roots(journal,key):
        for node in trees.work(journal,root,child_key):
            op=node['operation_id']
            with sides.lock:
                leaves._idle(sides,owner,op)
                done=threading.Event()
                sides.metadata_changes[(owner,op)]=done
            try:
                applied=leaves._run_member(sides,owner,journal,root,child_key,node)
            finally:
                with sides.lock:
                    sides.metadata_changes.pop((owner,op),None)
                    done.set()
            if not applied:
                store.reject_if_untouched(journal,key)
                return store.public(journal,cid,key)
    _finish(sides,owner,cid,key,journal)
    return store.public(journal,cid,key)


def submit(sides,owner,cid,data):
    _cid(cid)
    if (type(data) is not dict or set(data)-{'archive_snapshot'}!={'confirmed','request_id','revision'} or data['confirmed'] is not True
            or not isinstance(data['revision'],str) or not re.fullmatch(r'[0-9a-f]{64}',data['revision'])):
        raise ValueError('删除关联侧聊需要确认当前的删除范围。')
    key=_key(data['request_id'])
    snapshot=data.get('archive_snapshot')
    if 'archive_snapshot' in data and (not isinstance(snapshot,str) or not re.fullmatch(r'[0-9a-f]{64}',snapshot)):
        raise ValueError('请重新核对已归档聊天。')
    journal=_journal(sides,owner)
    if journal is None:
        raise KeyError(cid)
    with leaves._owner_delete_lock(sides,owner):
        try:
            row=store.lookup(journal,cid,key)
        except KeyError:
            info,forest,bindings,version,allowed=_inspect(sides,owner,cid,journal)
            if not forest or info['revision']!=data['revision']:
                raise LedgerConflictError('聊天或关联侧聊已变化，请重新确认删除范围。')
            manager=sides.service.manager(owner)
            with sides.lock, manager._lock, sides.service.conversation_lock:
                _guard(manager,cid,allowed)
                for operation in allowed:
                    leaves._idle(sides,owner,operation)
                parent=_parent(sides.service,owner,cid)
                if _version(parent)!=version:
                    raise LedgerConflictError('父聊天已变化，请重新确认。')
                if snapshot is not None:
                    if archive_snapshot(owner,parent)!=snapshot:
                        raise LedgerConflictError('聊天已恢复或信息已变化，已保留。')
                    version='archived:'+snapshot
                store.reserve(journal,cid,key,forest,info,version,bindings)
        else:
            if row['revision']!=data['revision'] or (snapshot is not None and row['parent_version']!='archived:'+snapshot):
                raise LedgerConflictError('同一个请求标识不能用于不同的删除范围。')
        return _continue(sides,owner,cid,key,journal)


def install(router,sides,user,body,converted):
    from fastapi import Request
    base='/conversations/{conversation_id}/deletion'

    @router.get(base)
    async def preview_route(request:Request,conversation_id:str):
        owner=user(request)
        try:
            return await asyncio.to_thread(preview,sides,owner,conversation_id)
        except Exception as exc:
            raise converted(exc) from None

    @router.get(base+'/{request_id}')
    async def status_route(request:Request,conversation_id:str,request_id:str):
        owner=user(request)
        try:
            return await asyncio.to_thread(status,sides,owner,conversation_id,request_id)
        except Exception as exc:
            raise converted(exc) from None

    @router.post(base)
    async def submit_route(request:Request,conversation_id:str):
        owner,data=user(request),await body(request)
        try:
            return await asyncio.to_thread(submit,sides,owner,conversation_id,data)
        except Exception as exc:
            raise converted(exc) from None

