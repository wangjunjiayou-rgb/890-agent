"""Owned title/pin transfer and final source-only archive with exact receipts."""
from copy import deepcopy
import hashlib
import json

from tools.workspace_state import atomic_json
from tools.local_agent.ledger import LedgerConflictError
from tools.local_agent.sidebar_actions import _metadata, _tasks
from tools.local_agent.sidebar_order import read_order, sidebar_order


def capture(service, owner, source, draft):
    pinned = source.get('pinned', False)
    if type(pinned) is not bool:
        raise LedgerConflictError('源聊天固定状态无法确认。')
    return {'source_before': _metadata(source), 'child_before': _metadata(draft),
            'order_before': sidebar_order(service, owner) if pinned else None,
            'writes': {}, 'result': None}


def _chat_write(service, owner, path, record, phase, cid, expected, changes):
    metadata = record['handoff_metadata']
    mark = hashlib.sha256((record['operation_id'] + '\0' + phase).encode()).hexdigest()
    intent = metadata['writes'].get(phase)
    current = service.n['load_conversation'](owner, cid)
    if intent is None:
        if _metadata(current) != expected:
            raise LedgerConflictError('聊天信息已改变，未覆盖新的选择。')
        after = deepcopy(current)
        after.update(changes, metadata_revision=expected['metadata_revision'] + 1)
        after['handoff_metadata_operation'] = {'id': mark, 'revision': after['metadata_revision']}
        intent = metadata['writes'][phase] = {'before': expected, 'after': _metadata(after),
            'marker': after['handoff_metadata_operation'], 'state': 'submitted'}
        atomic_json(path, record)
    if current.get('handoff_metadata_operation') == intent['marker']:
        if _metadata(current) != intent['after']:
            raise LedgerConflictError('聊天迁移后的信息已改变，未重放旧操作。')
    elif intent['state'] == 'completed' or _metadata(current) != intent['before']:
        raise LedgerConflictError('聊天迁移写入结果未知，保留原操作。')
    else:
        current.update(changes, metadata_revision=intent['after']['metadata_revision'],
                       handoff_metadata_operation=intent['marker'])
        atomic_json(service.n['conversation_path'](owner, cid), current)
    intent['state'] = 'completed'
    atomic_json(path, record)
    return deepcopy(intent['after'])


def transfer(service, owner, path, record):
    """Caller holds the same service -> manager -> conversation locks."""
    metadata = record['handoff_metadata']
    if metadata['result'] is not None:
        return deepcopy(metadata['result'])
    source, child = record['source_conversation_id'], record['conversation']['id']
    current = service.n['load_conversation'](owner, child)
    title = 'completed' if current.get('title') == metadata['source_before']['title'] else 'warning'
    pin = 'not_present'
    if metadata['source_before']['pinned']:
        try:
            _chat_write(service, owner, path, record, 'pin_child', child, metadata['child_before'], {'pinned': True})
            # Hec transfers the source pin's slot. Preserve unrelated mixed
            # project/chat entries and every preference, not just chat order.
            before = metadata['order_before']
            order = read_order(service.directory(owner))
            marker = 'conversation:' + child
            identity = record['operation_id']
            intent = metadata['writes'].get('pin_order')
            if intent is None:
                if order['revision'] != before['revision']:
                    raise LedgerConflictError('侧栏排序已改变，未覆盖新的顺序。')
                after = deepcopy(order)
                old = {'kind': 'conversation', 'id': source}
                new = {'kind': 'conversation', 'id': child}
                rows = before['container_order']['pinned']
                if old not in rows:
                    raise LedgerConflictError('原固定位置尚未核实。')
                after.setdefault('container_order', {})['pinned'] = [new if row == old else row for row in rows if row != new]
                after['revision'] += 1
                after.setdefault('placement_operations', {})[marker] = identity
                intent = metadata['writes']['pin_order'] = {'before': order, 'after': after, 'state': 'submitted'}
                atomic_json(path, record)
            if order.get('placement_operations', {}).get(marker) == identity:
                if order != intent['after']:
                    raise LedgerConflictError('侧栏迁移后已改变，未重放旧顺序。')
            elif intent['state'] == 'completed' or order != intent['before']:
                raise LedgerConflictError('侧栏迁移结果尚未确认。')
            else:
                atomic_json(service.directory(owner) / 'sidebar-order.json', intent['after'])
            intent['state'] = 'completed'
            atomic_json(path, record)
            _chat_write(service, owner, path, record, 'unpin_source', source, metadata['source_before'], {'pinned': False})
            pin = 'completed'
        except LedgerConflictError:
            pin = 'warning'
    # Unsent diff comments are a client-owned draft; its explicit client ACK
    # covers that migration. Historical message comments are already forked.
    metadata['result'] = {'title': title, 'pin': pin, 'comments': 'not_present'}
    atomic_json(path, record)
    return deepcopy(metadata['result'])


def source_expected(record):
    metadata = record['handoff_metadata']
    written = metadata['writes'].get('unpin_source')
    return deepcopy(written['after'] if written and written['state'] == 'completed' else metadata['source_before'])


def archive(service, owner, path, record):
    from tools.local_agent.scheduler import followup_schedules
    source = record['source_conversation_id']
    tasks = _tasks(service, owner, source)
    if tasks['running'] or tasks['blocked'] or followup_schedules(service.directory(owner) / 'tasks.sqlite', source):
        raise LedgerConflictError('源聊天出现任务或后续计划，保留原聊天待核对。')
    _chat_write(service, owner, path, record, 'archive_source', source, source_expected(record), {'archived': True})
    return {'conversation_id': source, 'archived': True, 'cleanup_worktree': False}
