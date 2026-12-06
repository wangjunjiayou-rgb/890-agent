"""Observe the native scheduler on a writer the user explicitly requested."""
import re
import threading
import time
import uuid

from ..ledger import LedgerConflictError
from ..manager import _Run
from ..transport import RpcError, TransportTimeoutError
from .wsl_native_queue import _entries


def _task_id(cid, data):
    if (set(data) != {'action', 'revision', 'key'} or not isinstance(data['key'], str)
            or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', data['key'])
            or not isinstance(data['revision'], str) or not re.fullmatch(r'[a-f0-9]{64}', data['revision'])):
        raise ValueError('请使用原 Linux 队列的继续操作。')
    return uuid.uuid5(uuid.NAMESPACE_URL, '890:linux-queue:' + cid + ':' + data['key']).hex


def _result(task):
    return {'action': {'state': 'started', 'task_id': task['id']}, 'queue': {'conversation_id': task['conversation_id']}}


def receipt(manager, cid, data):
    task = manager.ledger.get_task(_task_id(cid, data))
    if task:
        if manager.metadata(task['id']).get('wsl_native_queue') != data:
            raise LedgerConflictError('这个提交标识已用于其他队列操作。')
        return _result(task)


def launch(manager, runtime, original, binding, data):
    cid = original['conversation_id']
    meta = {'wsl_native_queue': data, 'wsl_target': binding, 'access_mode': 'request_approval', 'input': '继续 Linux 消息队列'}
    previous = manager.metadata(original['id'])
    meta.update({k: previous[k] for k in ('runtime_home','history_epoch') if k in previous})
    task = manager.ledger.create_task(cid, task_id=_task_id(cid, data), model=original['model'], provider='wsl',
        workdir=original['workdir'], thread_id=original['thread_id'], metadata=meta)
    run = _Run(task['id'], {'model': task['model']}, broker_cleanup='closed')
    run.runtime = runtime
    run.worker = threading.Thread(target=_execute, args=(manager,run,task), daemon=True, name='890-wsl-native-queue')
    manager._active[task['id']] = run
    run.worker.start()
    return _result(task)


def _settled(runtime, thread, last_completed):
    import_state = runtime.transport.request('thread/read', {'threadId': thread, 'includeTurns': True})['thread']
    if (import_state.get('id') != thread or import_state.get('cwd') != runtime.project_root
            or import_state.get('modelProvider') != 'workbench_guest'):
        raise LedgerConflictError('原 Linux 线程身份已变化。')
    turns = import_state['turns']
    return bool(turns and turns[-1]['id'] == last_completed and turns[-1]['status']=='completed'
                and import_state['status']['type']=='idle' and not _entries(runtime.transport,thread))


def _observe(manager,run,task):
    task_id, thread, runtime = task['id'], task['thread_id'], run.runtime
    runtime.resume_queue(thread)
    last_completed = None
    last_probe = time.monotonic()
    while not run.cancel_event.is_set():
        try:
            event = runtime.next_event(timeout=.2)
        except TransportTimeoutError:
            if not runtime.turn and time.monotonic() - last_probe >= 1:
                last_probe = time.monotonic()
                if last_completed and _settled(runtime,thread,last_completed):
                    with manager._lock:
                        manager._event(run, {'method':'turn/completed','params':{'threadId':thread,
                            'turn':{'id':last_completed,'status':'completed'}}})
                    return
                if not last_completed and not _entries(runtime.transport, thread):
                    raise LedgerConflictError('原生队列尚未确认新回合，请核对其他 Linux 客户端。')
            continue
        method, params = event.get('method'), event.get('params') or {}
        if params.get('threadId') != thread:
            continue
        if method in ('workbench/hooks/mcpCall','item/tool/call'):
            runtime.reject_request(event['id'])
            continue
        if method == 'turn/diff/updated':
            continue
        with manager._lock:
            if method == 'turn/started':
                turn_id = params['turn']['id']
                manager._status(task_id,'running',active_turn_id=turn_id)
                meta = manager.metadata(task_id)
                meta['wsl_last_turn'] = turn_id
                manager.ledger.set_metadata(task_id,meta)
            elif method == 'turn/completed' and (params.get('turn') or {}).get('id') == manager._task(task_id)['active_turn_id']:
                if params['turn']['status'] != 'completed':
                    manager._event(run,event)
                    return
                last_completed = params['turn']['id']
                manager.ledger.cancel_questions(task_id,'turn_ended',include_async=False)
                run.questions.clear()
                continue
            elif method == 'item/completed' and (params.get('item') or {}).get('type')=='userMessage':
                item=params['item']
                text='\n'.join(part.get('text','') for part in item.get('content',[]) if part.get('type')=='text')
                manager.ledger.append_event(task_id,'task.item',{'item_id':str(item['id']),'type':'userMessage',
                    'client_id':item.get('clientId'),'source':'native','thread_id':thread,'turn_id':params.get('turnId'),
                    'text':text or '含附件的消息','status':'completed','replace':True})
            else:
                manager._event(run,event)
    if runtime.turn:
        runtime.interrupt(thread,runtime.turn)


def _execute(manager,run,task):
    task_id=task['id']
    try:
        with manager._lock:
            if run.cancel_event.is_set():
                return
            manager._status(task_id,'running')
            manager.ledger.append_event(task_id,'task.attempt',{'id':run.attempt_id,'mode':'execute'})
            manager.ledger.append_event(task_id,'task.run.started',{'id':run.attempt_id})
        _observe(manager,run,task)
    except Exception as error:
        if not run.cancel_event.is_set():
            reason='Linux 队列执行状态待核实，请检查原线程。'
            if isinstance(error,RpcError) and 'active writer' in str(error):
                reason='另一个 Linux 客户端正在执行这条线程，请在那里查看进度。'
            elif isinstance(error,LedgerConflictError):
                reason=str(error)
            with manager._lock:
                manager.ledger.append_event(task_id,'task.error',{'message':reason})
                manager._status(task_id,'interrupted')
    finally:
        run.stopped.set()
        try:
            run.runtime.close()
        except Exception:
            with manager._lock:
                manager.ledger.append_event(task_id,'task.error',{'message':'Linux 队列进程退出状态待核实。'})
                manager._status(task_id,'interrupted')
        else:
            if run.cancel_event.is_set():
                with manager._lock:
                    manager._status(task_id,'cancelled',active_turn_id=None)
        with manager._lock:
            manager.ledger.cancel_questions(task_id,'turn_ended',include_async=False)
            manager._cancel_approvals(task_id)
            manager.ledger.append_event(task_id,'task.run.finished',{'id':run.attempt_id})
            run.finished=True
            manager._retire(run)
