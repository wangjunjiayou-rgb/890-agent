"""Reserve the original queue entry until the independent side turn acknowledges it."""
from copy import deepcopy
import re

from .ledger import LedgerConflictError
from .side_chat import _client_scope


def has_parent_thread(manager, conversation_id):
    return (any(task['thread_id'] for task in manager.ledger.list_tasks(conversation_id))
            or bool(manager.ledger.get_conversation_fork(conversation_id)))


def dismiss_opening(service, owner, conversation_id, task_id, data):
    key = data.get('idempotency_key')
    if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', key):
        raise ValueError('缺少有效的队列移交标识。')
    scope = _client_scope(data.get('client_scope'))
    manager = service.manager(owner)
    with manager._lock, service.conversation_lock:
        if not service.n['load_conversation'](owner,conversation_id) or manager._task(task_id)['conversation_id'] != conversation_id:
            raise KeyError(task_id)
        manager._require_local_runtime(task_id)
        manager._queue_action_owner(task_id,key)
        expected = manager._queue_expected([task_id])
        meta = deepcopy(expected[task_id][1])
        actions = meta.setdefault('queue_actions',{})
        action = actions.get(key)
        if action:
            if action.get('kind') != 'side_chat' or action.get('client_scope') != scope:
                raise LedgerConflictError('原移交属于另一个侧聊页面。')
            if action['state'] not in {'sending','unknown'} or action.get('opening_closed'):
                return {'action':deepcopy(action)}
        else:
            # A quick close can arrive before the original POST. Only the current real queue entry is eligible.
            queue = manager._queue_version(conversation_id,data.get('revision'))
            if task_id not in queue['task_ids'] or meta.get('queue_state') not in {'waiting','paused'}:
                raise LedgerConflictError('排队消息状态已变化。')
            action = actions[key] = dict(id=key,kind='side_chat',task_id=task_id,target_task_id=task_id,
                client_scope=scope,state='rejected',message='待打开的侧聊已关闭，消息仍在队列中。')
        action['opening_closed'] = True
        manager.ledger.update_queued_tasks(expected,{task_id:meta},'task.queue.action',{})
        return {'action':deepcopy(action)}


def _settle(manager, conversation_id, task_id, key, result):
    meta = manager.metadata(task_id)
    action = meta['queue_actions'][key]
    if action['state'] not in {'sending', 'unknown'}:
        return deepcopy(action), None
    expected = manager._queue_expected([task_id])
    changes = {task_id: meta}
    status = 'interrupted'
    anchor = None
    ids = ('side_id', 'thread_id', 'turn_id')
    if result.get('state') == 'accepted' and all(isinstance(result.get(k), str) and result[k] for k in ids):
        action.update(state='side_chat', message='已在侧边聊天中发送。', **{k: result[k] for k in ids})
        meta.pop('queue_transfer_id')
        meta.pop('queue_transfer_host', None)
        meta['queue_state'] = 'consumed'
        meta['queue_transferred_message_id'] = 'local-user-' + meta['idempotency_key']
        status = 'cancelled'
    elif result.get('state') == 'rejected':
        try:
            queue, previous, following, state, idle = manager._queue_insertion(conversation_id, action, undo=True)
        except LedgerConflictError:
            action.update(state='unknown', restore_pending=True, message='侧聊未发送。当前队列正在变化，请重新核对以恢复原消息。')
            meta['queue_state'] = 'unknown'
        else:
            expected.update(manager._queue_expected(queue['task_ids']))
            if following:
                changes[following] = {**expected[following][1], 'queued_after_id': task_id}
            meta.pop('queue_transfer_id')
            meta.pop('queue_transfer_host', None)
            meta.update(queue_state=state, queued_after_id=previous)
            action.pop('restore_pending', None)
            reason = result.get('message') or '未能移交到侧边聊天。'
            action.update(state='rejected', message=reason + ' 原消息已恢复到队列。')
            status = 'queued' if state == 'waiting' else 'interrupted'
            if idle and state == 'waiting':
                anchor = previous
    else:
        action.update(state='unknown', message='这条消息的侧聊提交结果待核实。')
        meta['queue_state'] = 'unknown'
    manager.ledger.update_queued_tasks(expected, changes, 'task.queue.action', {task_id: status})
    return deepcopy(action), anchor


def transfer(service, owner, conversation_id, task_id, data, *, check_only=False):
    key = data.get('idempotency_key')
    if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', key):
        raise ValueError('缺少有效的队列移交标识。')
    manager = service.manager(owner)
    sides = service.side_chats
    with manager._lock, service.conversation_lock:
        conversation = service.n['load_conversation'](owner, conversation_id)
        task, meta = manager._task(task_id), manager.metadata(task_id)
        if not conversation or task['conversation_id'] != conversation_id:
            raise KeyError(task_id)
        manager._require_local_runtime(task_id)
        manager._queue_action_owner(task_id, key)
        prior = meta.get('queue_actions', {}).get(key)
        if prior:
            if prior.get('kind') != 'side_chat':
                raise LedgerConflictError('原请求属于其他队列操作。')
            if not check_only and prior['client_scope'] != _client_scope(data.get('client_scope')):
                raise LedgerConflictError('原移交属于另一个侧聊页面。')
            if prior['state'] not in {'sending', 'unknown'} or task_id in manager._queue_action_inflight:
                return deepcopy(prior)
            check_only = True
        else:
            if check_only:
                raise KeyError(key)
            scope = _client_scope(data.get('client_scope'))
            if conversation.get('archived'):
                raise LedgerConflictError('此会话已归档，请先恢复后再发送。')
            manager._history_checkpoint(task, meta)
            queue = manager._queue_version(conversation_id, data.get('revision'))
            if task_id not in queue['task_ids'] or meta.get('queue_state') not in {'waiting', 'paused'} or queue['editing']:
                raise LedgerConflictError('排队消息状态已变化，请刷新后重试。')
            if len(queue['task_ids']) > 1 and not queue['can_reorder']:
                raise LedgerConflictError('存在独立的暂停队列，请先处理前面的消息。')
            seed = service._queue_draft(owner, manager, task_id)
            if not has_parent_thread(manager, conversation_id) or not sides.queued_transfer_available(owner, task, meta, seed):
                raise LedgerConflictError('当前侧边聊天无法保留这条消息的完整输入。')
            expected = manager._queue_expected(queue['task_ids'])
            index = queue['task_ids'].index(task_id)
            following = next((identity for identity, (_, row) in expected.items()
                              if row.get('queued_after_id') == task_id), None)
            prior = {'kind': 'side_chat', 'id': key, 'task_id': task_id, 'state': 'sending',
                     'target_task_id': task_id, 'client_scope': scope, 'queue_state': meta['queue_state'],
                     'position': {'previous_task_id': meta['queued_after_id'], 'next_task_id': following, 'index': index},
                     'message': '正在移交到侧边聊天。'}
            meta.setdefault('queue_actions', {})[key] = prior
            changes = {task_id: meta}
            if following:
                changes[following] = {**expected[following][1], 'queued_after_id': meta['queued_after_id']}
            from .queued_side_chat import dispatch_host
            meta.update(queue_transfer_id=key, queue_transfer_host=dispatch_host(), queue_state='sending', queued_after_id=None)
            manager.ledger.update_queued_tasks(expected, changes, 'task.queue.action', {task_id: 'interrupted'})
        manager._queue_action_inflight.add(task_id)
    anchor = None
    try:
        # Only the destination's durable receipt can distinguish rejection from a lost reply.
        try:
            if prior.get('restore_pending'):
                result = {'state': 'rejected'}
            else:
                result = sides.transfer_queued(owner, conversation_id=conversation_id, task_id=task_id,
                                              request_id=key, client_scope=prior['client_scope'], check_only=check_only)
        except Exception:
            result = {'state': 'unknown'}
        with manager._lock:
            action, anchor = _settle(manager, conversation_id, task_id, key, result)
            return action
    finally:
        manager._release_queue_action(task_id, anchor)
