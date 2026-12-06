"""Read and edit only the Linux queue attached to this owner's persisted 890 thread."""
import hashlib
import json

from ..ledger import LedgerConflictError
from ..transport import RpcError
from . import wsl_chat_tasks as chat
from .wsl_chat_guest import WslGuestRuntime


def _binding(service, owner, manager, cid, *, changing):
    conversation = service.n['load_conversation'](owner, cid)
    target = conversation.get('wsl_target')
    if not target or conversation.get('local_project'):
        raise LedgerConflictError('请打开原来的 WSL 项目聊天。')
    if changing and conversation.get('archived'):
        raise LedgerConflictError('请先恢复聊天再修改 Linux 队列。')
    task = next((t for t in reversed(manager.ledger.list_tasks(cid)) if t.get('thread_id')), None)
    if not task:
        return None
    meta = manager.metadata(task['id'])
    manager._require_local_runtime(task['id'], allow_wsl=True)
    manager._history_checkpoint(task, meta)
    binding = meta.get('wsl_target')
    if (manager._closed or manager.ledger.get_history_operation(cid) or task['provider'] != 'wsl'
            or not binding or not chat.same_target(target, binding) or task['workdir'] != binding['root']):
        raise LedgerConflictError('聊天的 Linux 线程或项目已变化，请重新打开。')
    return task, binding, bool(conversation.get('archived'))


def _entries(transport, thread_id):
    rows, ids, cursors = [], set(), set()
    cursor = None
    while True:
        page = transport.request('thread/queue/list', {'threadId':thread_id, 'cursor':cursor})
        for row in page['data']:
            if not isinstance(row.get('id'), str) or row['id'] in ids or not isinstance(row.get('input'), list):
                raise LedgerConflictError('Linux 队列在读取期间已变化，请刷新。')
            rows.append(row)
            ids.add(row['id'])
        cursor = page.get('nextCursor')
        if cursor is None:
            return rows
        if not isinstance(cursor, str) or cursor in cursors:
            raise LedgerConflictError('Linux 队列在读取期间已变化，请刷新。')
        cursors.add(cursor)


def _public(rows, thread, archived, writer_state):
    encoded = json.dumps([thread,rows],sort_keys=True,separators=(',',':')).encode()
    items = []
    for row in rows:
        inputs = row['input']
        text = '\n'.join(p['text'] for p in inputs if p.get('type')=='text' and isinstance(p.get('text'),str))
        editable = (len(inputs)==1 and set(inputs[0])<={'type','text','text_elements'}
                    and inputs[0].get('type')=='text' and not inputs[0].get('text_elements') and len(text)<=32768)
        items.append({'id':row['id'], 'preview':text[:240] or '含附件的消息',
                      'edit_text':text if editable and not archived else None})
    return {'thread_id':thread,'revision':hashlib.sha256(encoded).hexdigest(),'items':items,
            'writable':not archived,'writer_state':writer_state}


def _change(transport, thread, rows, view, data):
    if data.get('revision') != view['revision']:
        raise LedgerConflictError('Linux 队列已变化，请刷新后再操作。')
    action = data.get('action')
    ids = [row['id'] for row in rows]
    base = {'threadId':thread}
    if action=='reorder' and set(data)=={'action','revision','ids'}:
        order = data['ids']
        if not isinstance(order,list) or not all(isinstance(i,str) for i in order) or sorted(order)!=sorted(ids):
            raise ValueError('请按当前 Linux 队列的消息调整顺序。')
        transport.request('thread/queue/reorder',{**base,'queuedSubmissionIds':order})
        return
    row_id = data.get('id')
    if not isinstance(row_id,str) or row_id not in ids:
        raise LedgerConflictError('这条 Linux 队列消息已更改或发出。')
    if action=='delete' and set(data)=={'action','revision','id'}:
        result=transport.request('thread/queue/delete',{**base,'queuedSubmissionId':row_id})
        if not result.get('deleted'):
            raise LedgerConflictError('这条 Linux 消息已移出队列。')
        return
    if action=='update' and set(data)=={'action','revision','id','text'}:
        index=ids.index(row_id)
        text=data['text']
        if view['items'][index]['edit_text'] is None or not isinstance(text,str) or not text.strip() or len(text)>32768:
            raise ValueError('此入口可修改一条纯文本 Linux 消息。')
        result=transport.request('thread/queue/update',{**base,'queuedSubmissionId':row_id,
                                 'input':[{**rows[index]['input'][0],'text':text}]})
        if result.get('queuedSubmission',{}).get('id')!=row_id:
            raise LedgerConflictError('未能核对这条 Linux 消息，请刷新。')
        return
    raise ValueError('Linux 队列操作无效。')


def inspect_queue(service, owner, cid, data=None):
    if data is not None and not isinstance(data,dict):
        raise ValueError('Linux 队列操作无效。')
    manager=service.manager(owner)
    with manager._lock, service.conversation_lock:
        snapshot=_binding(service,owner,manager,cid,changing=data is not None)
    if snapshot is None:
        if data is not None:
            raise LedgerConflictError('聊天尚未建立 Linux 原生线程。')
        return {'thread_id':None,'revision':None,'items':[],'writable':False,'writer_state':None}
    task,binding,archived=snapshot
    dispatch=isinstance(data,dict) and data.get('action')=='dispatch'
    if dispatch:
        from . import wsl_native_queue_run as runner
        previous=runner.receipt(manager,cid,data)
        if previous:
            return previous
    hosts,descriptor,current=chat.registered_target(service.wsl_hosts,owner,chat.current_selector(service,owner,binding))
    if not chat.same_target(binding,current):
        raise LedgerConflictError('原 Linux 项目或模型配置已变化。')
    guest=WslGuestRuntime(hosts,owner,descriptor,project_root=binding['root'],conversation_id=cid,model=task['model'])
    try:
        guest.start()
        thread=task['thread_id']
        found=guest.read_thread(thread,include_turns=False)['thread']
        status=(found.get('status') or {}).get('type')
        rows=_entries(guest.transport,thread)
        view=_public(rows,thread,archived,status)
        if data is not None:
            with manager._lock,service.conversation_lock:
                current=_binding(service,owner,manager,cid,changing=True)
                if not current or current[0]['thread_id']!=thread or current[1]!=binding:
                    raise LedgerConflictError('原 Linux 聊天已变化。')
                if dispatch:
                    received=runner.receipt(manager,cid,data)
                    if received:
                        return received
                    if view['revision']!=data['revision'] or not rows:
                        raise LedgerConflictError('原生队列已变化，请刷新后再继续。')
                    manager._guard(cid)
                    result=runner.launch(manager,guest,task,binding,data)
                    guest=None  # The worker now owns this exact verified connection.
                    return result
                _change(guest.transport,thread,rows,view,data)
            view=_public(_entries(guest.transport,thread),thread,archived,status)
        return view
    except RpcError as error:
        raise LedgerConflictError('Linux 队列未确认这次操作，请刷新核对。') from error
    finally:
        if guest is not None:
            guest.close()
