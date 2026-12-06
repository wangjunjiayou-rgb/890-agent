"""Dispatch a durable queued message into its original WSL conversation."""
import json
import threading

from ..ledger import LedgerConflictError
from ..manager import _Run
from . import wsl_chat_tasks as chat
from .wsl_chat_attachments import load


def launch(service, owner, manager, task_id):
    # The caller owns manager._lock. Reserve the single executor before resolving
    # the live guest. The queued row remains recoverable until validation passes.
    task = manager._task(task_id)
    meta = manager.metadata(task_id)
    cid = task['conversation_id']
    if (meta.get('queue_state') != 'waiting' or not meta.get('queued_after_id') or task['thread_id']
            or any(manager._task(other)['conversation_id'] == cid for other in manager._active)):
        raise LedgerConflictError('WSL 队列已变化，请刷新后再试。')
    manager._guard_queue_action(cid)
    run = _Run(task_id, {'model': task['model']}, broker_cleanup='closed')
    run.worker = threading.Thread(target=_prepare, args=(service, owner, manager, run, task, meta),
                                  name='890-wsl-queue', daemon=True)
    manager._active[task_id] = run
    try:
        run.worker.start()
    except BaseException:
        manager._active.pop(task_id, None)
        raise


def _prepare(service, owner, manager, run, task, admitted):
    cid, task_id, binding = task['conversation_id'], task['id'], admitted['wsl_target']
    try:
        receipt = json.loads((service.directory(owner) / 'requests' / (admitted['idempotency_key'] + '.json')).read_bytes())
        if (receipt.get('wsl_task') != task_id or receipt.get('conversation_id') != cid
                or not chat.same_target(receipt.get('binding'), binding) or receipt.get('model') != task['model']
                or receipt['request']['message'] != admitted['input']):
            raise LedgerConflictError('WSL 排队消息的提交记录已变化。')
        selector = chat.current_selector(service, owner, binding)
        guest, descriptor, current, profile = chat.resolve(service.wsl_hosts, owner, selector)
        if current != binding or task['model'] not in profile['models']:
            raise LedgerConflictError('WSL 目录身份或模型已变化。')
        effort=admitted.get('reasoning_effort')
        if effort and effort not in profile.get('reasoning_models',{}).get(task['model'],{}).get('options',[]):
            raise LedgerConflictError('WSL 模型已不支持此排队消息的思考强度。')
        attachments = load(service, owner, receipt['request'].get('attachments', []))
        with manager._lock, service.conversation_lock:
            conversation = service.n['load_conversation'](owner, cid)
            if (run.cancel_event.is_set() or manager._closed or conversation.get('archived')
                    or not chat.same_target(conversation.get('wsl_target'), binding)):
                raise LedgerConflictError('WSL 聊天已停止、归档或绑定目录已变化。')
            thread = chat._previous_thread(manager, cid, binding, before=task_id)
            if not thread:
                raise LedgerConflictError('原 WSL 任务尚无可恢复的线程。')
            manager.ledger.dispatch_wsl_queue(task_id, thread)
            task = manager._task(task_id)
    except Exception:
        with manager._lock:
            latest = manager.metadata(task_id)
            latest['queue_state'] = 'paused'
            for key, action in admitted.get('queue_actions', {}).items():
                if action['state'] == 'starting':
                    latest['queue_actions'][key].update(state='rejected', message='WSL 排队消息未发送，已保留供重试。')
            manager.ledger.set_metadata(task_id, latest)
            manager._status(task_id, 'interrupted')
            manager.ledger.append_event(task_id, 'task.queue', {'state': 'paused', 'reason':'wsl_dispatch_unavailable'})
            manager.ledger.append_event(task_id, 'task.error', {'message':'WSL 排队消息已暂停。请确认原连接、目录、模型和附件后重试。'})
            run.stopped.set()
            run.finished = True
            manager._retire(run)
        return
    chat.execute(manager, run, guest, owner, descriptor, task, admitted['input'], attachments)
