"""Apply a fork's captured placement once, merging current owner sidebar state."""
import hashlib

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError
from .management_http import sidebar
from .sidebar_order import read_order, sidebar_order


def capture(service, owner, source):
    side = sidebar(service, owner, internal=True)
    section = side.get('conversation_sections', {}).get(source['id'])
    if section not in {row['id'] for row in side['sections']}:
        section = None
    project = (source.get('local_project') or {}).get('id')
    manual = read_order(service.directory(owner))['sorting'].get('chats') == 'manual'
    return {'custom_section': section, 'manual_project': project if manual else None,
            'state': 'pending', 'phases': {}}


def prepare(service, owner, path, record):
    placement = record.get('sidebar_inheritance')
    if not placement or placement['phases'] or placement['state'] != 'pending':
        return
    if placement['custom_section'] is None and placement['manual_project'] is None:
        return
    # Capture both revisions before publishing a visible child, so even a crash
    # before apply cannot later override a user move or reorder of that child.
    placement['phases']['order'] = {'revision': read_order(service.directory(owner))['revision'], 'state': 'prepared'}
    if placement['custom_section'] is not None:
        placement['phases']['section'] = {'revision': sidebar(service, owner, internal=True)['revision'], 'state': 'prepared'}
    atomic_json(path, record)


def apply(service, owner, path, record):
    """Caller holds service -> manager -> conversation locks, as sidebar writers do."""
    placement = record.get('sidebar_inheritance')
    if not placement or placement['state'] == 'completed':
        return
    section, project = placement['custom_section'], placement['manual_project']
    if section is None and project is None:
        placement['state'] = 'completed'
        return
    if placement['state'] == 'conflict':
        raise LedgerConflictError(placement['message'])
    child = record['conversation']['id']
    marker = 'conversation:' + child
    operation = hashlib.sha256(('fork\0' + owner + '\0' + record['operation_id']).encode()).hexdigest()

    def conflict(message):
        placement.update(state='conflict', message=message)
        atomic_json(path, record)
        raise LedgerConflictError(message)

    with service.project_store(owner)._lock:
        current_child = service.n['load_conversation'](owner, child)
        side, order = sidebar(service, owner, internal=True), sidebar_order(service, owner)
        if (current_child.get('local_project') != record['conversation'].get('local_project')
                or current_child.get('pinned') or current_child.get('archived')):
            conflict('分支的项目、置顶或归档状态已改变，未覆盖新的侧栏位置。')
        if section is not None and section not in {row['id'] for row in side['sections']}:
            conflict('源自定义分组已被删除，分支已创建但未重新建立该分组。')
        target = side.get('conversation_sections', {}).get(child)
        if target is not None and target != section:
            conflict('分支已移至其他侧栏分组，未覆盖新的位置。')
        placed_by = side.get('placement_operations', {}).get(marker)
        if ((target is not None or placed_by is not None) and placed_by != operation
                or child in side.get('action_operations', {})):
            conflict('分支已有新的侧栏放置操作，未覆盖用户选择的位置。')
        if project is not None and project not in {row['id'] for row in service.project_store(owner).list()}:
            conflict('源项目已被移除，分支已创建但未重新建立该项目。')

        phases = placement['phases']

        for name, state in (('section', side), ('order', order)):
            phase = phases.get(name)
            if phase is None:
                continue
            proven = state.get('placement_operations', {}).get(marker) == operation
            if phase['state'] == 'done' or proven:
                # A marker proves the write happened, not that the user has kept
                # its original slot. Never reorder an acknowledged phase again.
                phase['state'] = 'done'
            elif state['revision'] != phase['revision']:
                conflict('侧栏在分支同步期间已改变，未重放未确认的放置操作。')

        if section is not None:
            phase = phases['section']
            if phase['state'] == 'done':
                if target != section:
                    conflict('分支的自定义分组已改变，未恢复旧的侧栏位置。')
            else:
                side.setdefault('conversation_sections', {})[child] = section
                side['revision'] += 1
                side.setdefault('placement_operations', {})[marker] = operation
                side['sidebar_operation'] = {'id': operation, 'revision': side['revision']}
                atomic_json(service.directory(owner) / 'sidebar.json', side)
                phase['state'] = 'done'
                atomic_json(path, record)

        if phases['order']['state'] != 'done':
            # Re-read the normalized members after adding the child to its custom
            # section; preserve all unrelated order and preference fields.
            order = sidebar_order(service, owner)
            if order['revision'] != phases['order']['revision']:
                conflict('侧栏顺序已改变，未重放分支的旧排序。')
            if project is not None:
                members = {row['id'] for row in service.n['list_conversations'](owner)
                           if (row.get('local_project') or {}).get('id') == project and row['id'] != child}
                ordered = [cid for cid in order['conversation_order'] if cid != child]
                index = min((index for index, cid in enumerate(ordered) if cid in members),
                            default=min(order['conversation_order'].index(child), len(ordered)))
                ordered.insert(index, child)
                order['conversation_order'] = ordered
            if section is not None:
                item = {'kind': 'conversation', 'id': child}
                key = 'custom:' + section
                order['container_order'][key] = [item, *[row for row in order['container_order'][key] if row != item]]
            order.pop('conversation_scope', None)
            order['revision'] += 1
            order.setdefault('placement_operations', {})[marker] = operation
            atomic_json(service.directory(owner) / 'sidebar-order.json', order)
            phases['order']['state'] = 'done'
        placement['state'] = 'completed'
        atomic_json(path, record)
