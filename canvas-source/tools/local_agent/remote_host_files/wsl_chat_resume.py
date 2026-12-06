"""Continue an existing guest task on its registered Linux host."""
import re
import threading

from ..ledger import LedgerConflictError
from ..manager import _Run
from . import wsl_chat_tasks as guest


def last_turn(ledger, task, metadata):
    turn_id = task.get('active_turn_id') or metadata.get('wsl_last_turn') or metadata.get('interrupted_turn_id')
    if turn_id:
        return turn_id
    # Earlier workbench versions kept accepted WSL turn IDs in ledger events only.
    cursor = 0
    while True:
        events = ledger.list_events(task['id'], after_sequence=cursor, limit=500)
        for event in events:
            if event['type'] == 'task.updated' and event['payload'].get('active_turn_id'):
                turn_id = event['payload']['active_turn_id']
        if len(events) < 500:
            return turn_id
        cursor = events[-1]['sequence']


def resume(service, owner, manager, task_id, key, *, execute_plan=False):
    if not isinstance(key,str) or not re.fullmatch('[A-Za-z0-9_-]{8,100}',key):
        raise ValueError('请选择继续任务并提供有效的提交标识。')
    with manager._lock:
        manager._require_local_runtime(task_id, allow_wsl=True)
        task = manager._task(task_id)
        metadata = manager.metadata(task_id)
        binding = metadata.get('wsl_target')
        if metadata.get('wsl_native_queue'):
            raise LedgerConflictError('请展开 Linux 消息队列，查看余下消息并继续。')
        if not binding or metadata.get('queue_state') not in (None,'dispatched'):
            raise LedgerConflictError('此任务不是独立的 WSL 回合。')
        if task.get('provider') != 'wsl' or task['workdir'] != binding.get('root'):
            raise LedgerConflictError('原任务的 WSL 工作目录不匹配。')
        def replay(meta):
            plan_key = (meta.get('wsl_plan_execution') or {}).get('key')
            resume_keys = meta.get('wsl_resume_keys', [])
            if (execute_plan and key in resume_keys) or (not execute_plan and key == plan_key):
                raise LedgerConflictError('该提交标识已用于其他操作。')
            return key == plan_key if execute_plan else key in resume_keys

        if replay(metadata):
            return task
        if execute_plan and (task['status']!='plan_ready' or task['mode']!='plan' or not task['thread_id']):
            raise LedgerConflictError('请等待原 WSL 计划完成后再执行。')
        if (not execute_plan and task['status'] not in {'interrupted','cancelled','failed'}) or task_id in manager._active:
            raise LedgerConflictError('请等待当前 WSL 任务结束。')
        if metadata.get('wsl_pending')=='cleanup' or metadata.get('wsl_pending') and not task['thread_id']:
            raise LedgerConflictError('上次 WSL 线程或进程退出的结果仍待核实，请查看原任务。')
    target = guest.current_selector(service,owner,binding)
    hosts, descriptor, current, profile = guest.resolve(service.wsl_hosts,owner,target)
    if not guest.same_target(binding,current) or task['model'] not in profile['models']:
        raise LedgerConflictError('原 WSL 工作目录或模型已变化，请检查项目配置。')
    with service.lock, manager._lock, service.conversation_lock:
        now = manager.metadata(task_id)
        if replay(now):
            return manager._task(task_id)
        if now != metadata or task_id in manager._active:
            raise LedgerConflictError('任务状态已变化，请重新查看原任务。')
        cid = task['conversation_id']
        conversation = service.n['load_conversation'](owner,cid)
        if (conversation.get('archived') or conversation.get('local_project')
                or not guest.same_target(conversation.get('wsl_target'),current)):
            raise LedgerConflictError('请在原 WSL 聊天中继续任务。')
        manager._guard(cid,except_task=task_id,allow_followups=True,wsl_queue=True)
        history = [row for row in manager.ledger.list_tasks(cid) if row['thread_id']
                   or not manager.metadata(row['id']).get('queued_after_id')]
        if not history or history[-1]['id'] != task_id:
            raise LedgerConflictError('此聊天已有后续回合，请在最新回合继续。')
        evidence = dict(previous=last_turn(manager.ledger,task,metadata),pending=metadata.get('wsl_pending'))
        confirmation=None
        if execute_plan:
            plan=manager.snapshot(task_id).get('plan')
            if not evidence['previous'] or evidence['pending'] or not isinstance(plan,str) or not plan.strip():
                raise LedgerConflictError('请等待原 WSL 回合提供可执行的计划。')
            confirmation={'key':key,'turn':evidence['previous'],'plan':plan}
        if 'wsl_before_turn' in metadata:
            evidence['before'] = metadata['wsl_before_turn']
        attachments = []
        if not evidence['previous']:
            original_id = 'local-user-'+metadata['idempotency_key']
            message = next((m for m in conversation['messages'] if m.get('id')==original_id),{})
            refs = [ref['attachment_id'] for ref in message.get('attachments',[])]
            if refs:
                from .wsl_chat_attachments import load
                attachments = load(service,owner,refs)
        run = _Run(task_id,{'model':task['model']},broker_cleanup='closed')
        manager.ledger.begin_wsl_resume(task_id,task['status'],metadata,key,plan_confirmation=confirmation)
        task=manager._task(task_id)
        run.worker = threading.Thread(target=guest.execute,daemon=True,name='890-wsl-continue',
            args=(manager,run,hosts,owner,descriptor,task,metadata['input'],attachments,evidence))
        manager._active[task_id] = run
        try:
            run.worker.start()
        except RuntimeError:
            manager._active.pop(task_id,None)
            manager._status(task_id,'interrupted')
            raise
        return manager._task(task_id)


def confirmed_turn(thread, evidence):
    turns = thread.get('turns')
    if not isinstance(turns,list):
        raise LedgerConflictError('未能读取原 WSL 线程的回合记录。')
    if evidence['pending']=='turn':
        if 'before' not in evidence:
            raise LedgerConflictError('上次提交缺少用于核对的 WSL 回合记录。')
        ids = [turn['id'] for turn in turns]
        before = evidence['before']
        if not turns or (before is None and len(ids)!=1 or before is not None and ids[-2:-1]!=[before]):
            raise LedgerConflictError('尚未确认原 WSL 回合，请稍后查看。')
        turn = turns[-1]
    elif evidence['previous']:
        if not turns or turns[-1].get('id')!=evidence['previous']:
            raise LedgerConflictError('原 WSL 回合记录发生变化，请重新查看。')
        turn = turns[-1]
    else:
        turn = None
    if turns and turns[-1].get('status') not in {'completed','interrupted','failed'}:
        raise LedgerConflictError('原 WSL 回合仍在进行，请稍后查看。')
    return turn
