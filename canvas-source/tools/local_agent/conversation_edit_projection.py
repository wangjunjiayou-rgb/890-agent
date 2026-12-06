"""Read-only guards against restoring projections removed by a history cut.

False means a proven removed projection and permits a no-op acknowledgement.
An unproven old projection raises LedgerConflictError so its outbox remains.
Call under the conversation lock shared with the edit publisher, before saving.
"""
from .ledger import LedgerConflictError


def _context(ledger, task_id, *, history_operation_id=None):
    task = ledger.get_task(task_id)
    if task is None:
        raise LedgerConflictError('历史回复的原任务不存在。')
    pending = ledger.get_history_operation(task['conversation_id'])
    if pending and pending != {'operation_id': history_operation_id}:
        raise LedgerConflictError('聊天历史正在编辑，稍后再同步原消息。')
    checkpoint = ledger.get_history_checkpoint(task['conversation_id'])
    meta = ledger.get_metadata(task_id)
    if checkpoint is None:
        return meta, None
    epoch = meta.get('history_epoch', 0)
    if (type(epoch) is not int or epoch < 0 or epoch > checkpoint['epoch']
            or meta.get('runtime_home') != checkpoint['runtime_home']
            or task.get('thread_id') not in (None, checkpoint['thread_id'])):
        raise LedgerConflictError('历史消息的执行身份与当前检查点不一致，未恢复旧消息。')
    return meta, None if epoch == checkpoint['epoch'] else checkpoint


def _events(ledger, task_id):
    events, cursor = [], 0
    while True:
        rows = ledger.list_events(task_id, after_sequence=cursor, limit=1000)
        if not rows:
            return events
        events.extend(rows)
        cursor = rows[-1]['sequence']


def _unique(bindings):
    if (not bindings or any(not isinstance(value, str) or not value for pair in bindings for value in pair)
            or len(set(bindings)) != 1):
        raise LedgerConflictError('缺少唯一的历史回合凭据，原消息保持待同步。')
    return bindings[0]


def _binding(events, attempt):
    return _unique([(row['payload'].get('thread_id'), row['payload'].get('turn_id'))
        for row in events if row['type'] == 'task.run.bound' and row['payload'].get('id') == attempt])


def reply_turn_binding(ledger, task_id, reply_id):
    """Resolve a projected reply ID against private native run receipts."""
    return _reply_binding(_events(ledger, task_id), task_id, reply_id)


def _reply_binding(events, task_id, reply_id):
    attempts = {row['payload'].get('id') for row in events if row['type'] == 'task.run.started'
                and isinstance(row['payload'].get('id'), str)}
    # A task and an attempt can both contain dashes.
    return _unique([_binding(events, attempt) for attempt in attempts
        if reply_id in ('local-' + task_id + '-' + attempt, 'local-' + task_id + '-' + attempt + '-plan')])


def _first(events):
    attempt = next((row['payload'].get('id') for row in events if row['type'] == 'task.run.started'), None)
    if not isinstance(attempt, str) or not attempt:
        raise LedgerConflictError('原任务没有可证明的首轮受理记录。')
    return _binding(events, attempt)


def _retained(checkpoint, binding):
    thread_id, turn_id = binding
    if thread_id != checkpoint['thread_id']:
        raise LedgerConflictError('历史回合不属于当前原生线程，未恢复旧消息。')
    return turn_id in checkpoint['retained_turn_ids']


def user_allowed(ledger, task_id):
    """Guard restoring the ordinary user message for this task."""
    with ledger._lock:
        _meta, checkpoint = _context(ledger, task_id)
        return checkpoint is None or _retained(checkpoint, _first(_events(ledger, task_id)))


def reply_allowed(ledger, task_id, reply_id, *, history_operation_id=None):
    """Guard one reply, including later attempts of a retained original task."""
    with ledger._lock:
        _meta, checkpoint = _context(ledger, task_id, history_operation_id=history_operation_id)
        if checkpoint is None:
            return True
        events = _events(ledger, task_id)
        if not _retained(checkpoint, _first(events)):
            return False
        return _retained(checkpoint, _reply_binding(events, task_id, reply_id))


def steer_allowed(ledger, task_id, key):
    """Guard a steer's saved projection using its private target-turn receipt."""
    with ledger._lock:
        meta, checkpoint = _context(ledger, task_id)
        if checkpoint is None:
            return True
        events = _events(ledger, task_id)
        if not _retained(checkpoint, _first(events)):
            return False
        requests = meta.get('steer_requests', {})
        receipt = requests.get(key) if isinstance(requests, dict) else None
        if not isinstance(receipt, dict) or not isinstance(receipt.get('turn_id'), str) or not receipt['turn_id']:
            raise LedgerConflictError('补充消息缺少私有回合凭据，保持待同步。')
        bindings = [(row['payload'].get('thread_id'), row['payload'].get('turn_id')) for row in events
            if row['type'] == 'task.run.bound' and row['payload'].get('turn_id') == receipt['turn_id']]
        return _retained(checkpoint, _unique(bindings))
