"""Serial sidebar placement producers; uncertain writes are never replayed."""
from __future__ import annotations

import asyncio
import copy
import json
import re
import time

from fastapi import Request
from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError
from .sidebar_actions import HISTORY_MS, PREPARE_MS, RECEIPT_MS, SidebarActions, _hash, _key, _locked, _metadata
from .sidebar_order import _typed_key, read_order, sidebar_order, sort_conversations, sort_projects


def _comparable(value):
    return {key: item for key, item in value.items() if key not in {'metadata_revision', 'read_state_revision', 'unread'}}


def _side_content(side):
    return {key: copy.deepcopy(side.get(key, [] if key == 'sections' else {}))
            for key in ('sections', 'project_sections', 'conversation_sections')}


def _slots(containers, item):
    return [{'container': key, 'index': index} for key, values in containers.items()
            for index, value in enumerate(values) if value == item]


def _merge_slot(containers, item, slot):
    result = {key: [value for value in values if value != item] for key, values in containers.items()}
    if slot is not None:
        values = result.setdefault(slot['container'], [])
        values.insert(min(slot['index'], len(values)), item)
    return result


def causal_edges(service, owner, cid, now):
    edges = {}
    for path in (service.directory(owner) / 'sidebar-placements').glob('*.json'):
        record = json.loads(path.read_text(encoding='utf-8'))
        if record.get('owner') != owner or record.get('type') != 'phase' or now > record['created_at'] + RECEIPT_MS:
            continue
        if cid is not None and record['item'] != {'kind': 'conversation', 'id': cid}:
            continue
        for transition in record.get('transitions', {}).values():
            result, plan = transition.get('result', {}), transition.get('plan', {})
            if result.get('state') != 'committed' or result.get('items', [{}])[0].get('state') != 'succeeded':
                continue
            edge = plan.get('causal', {}).get('metadata' if cid is not None else 'section')
            if edge and all(type(edge.get(key)) is int for key in ('input', 'restored', 'result')):
                if 0 <= edge['restored'] < edge['result'] and edge['result'] == edge['input'] + 1:
                    value = {'restored': edge['restored'], 'operation': plan['operation']}
                    if edge['result'] in edges and edges[edge['result']] != value:
                        raise LedgerConflictError('放置撤销历史证明不一致。')
                    edges[edge['result']] = value
    return edges


def invalidate_redo(service, owner, current=None):
    for path in (service.directory(owner) / 'sidebar-placements').glob('*.json'):
        record = json.loads(path.read_text(encoding='utf-8'))
        if (record.get('owner') == owner and record.get('type') == 'phase'
                and record.get('action_id') != current and record.get('direction') == 'redo'):
            record.update(redo_invalidated=True, direction=None, history_expires_at=0, revision=record['revision'] + 1)
            atomic_json(path, record)


class SidebarPlacements:
    def __init__(self, service, clock=None):
        self.service = service
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.active = set()

    def _path(self, owner, identity):
        if not isinstance(identity, str) or not re.fullmatch(r'[a-f0-9]{64}', identity):
            raise ValueError('放置操作标识无效')
        return self.service.directory(owner) / 'sidebar-placements' / (identity + '.json')

    def _load(self, owner, identity):
        path = self._path(owner, identity)
        if not path.is_file():
            raise KeyError(identity)
        record = json.loads(path.read_text(encoding='utf-8'))
        if record.get('owner') != owner or record.get('action_id') != identity or self.clock() > record['created_at'] + RECEIPT_MS:
            raise LedgerConflictError('放置记录归属已变化或到期。')
        return record

    def _save(self, record):
        atomic_json(self._path(record['owner'], record['action_id']), record)

    def _view(self, owner):
        from .management_http import sidebar
        order = sidebar_order(self.service, owner)
        side = sidebar(self.service, owner, internal=True)
        chats = self.service.n['list_conversations'](owner)
        projects = self.service.project_store(owner).list()
        containers = copy.deepcopy(order['container_order'])
        containers.update(chats=[], projects=[])
        for project in sort_projects(projects, order):
            containers.setdefault('project:' + project['id'], [])
        for kind, records in (('project', sort_projects(projects, order)), ('conversation', sort_conversations(chats, order))):
            for item in records:
                typed = {'kind': kind, 'id': item['id']}
                container, _ = self._location(side, kind, item)
                if container not in order['container_order']:
                    containers.setdefault(container, []).append(typed)
        return side, order, containers

    def _location(self, side, kind, item):
        sections = {row['id'] for row in side['sections']}
        mapping = side.get(kind + '_sections', {}).get(item['id'])
        home = ('project:' + item['local_project']['id'] if item.get('local_project') else 'chats') if kind == 'conversation' else 'projects'
        if kind == 'conversation' and item.get('pinned') or kind == 'project' and mapping == 'pinned':
            return 'pinned', home
        if mapping in sections:
            return 'custom:' + mapping, home
        return home, home

    def _snapshot(self, owner, item, view=None):
        side, order, containers = view or self._view(owner)
        kind, identity = item['kind'], item['id']
        if kind == 'conversation':
            row = self.service.n['load_conversation'](owner, identity)
            value = _metadata(row)
        else:
            value = self.service.project_store(owner).snapshot(identity)
            row = value['record']
            if row is None:
                raise KeyError(identity)
        slots = _slots(order['container_order'], item)
        if len(slots) > 1:
            raise LedgerConflictError('侧栏位置不一致。')
        location, home = self._location(side, kind, row)
        return dict(value=value, section=side.get(kind + '_sections', {}).get(identity),
            location=location, home=home, slot=slots[0] if slots else None,
            placement_operation=side.get('placement_operations', {}).get(kind + ':' + identity),
            side_revision=side['revision'], side_content=_side_content(side), order_revision=order['revision'])

    def _same_placement(self, owner, item, expected, current):
        if expected == current:
            return True
        edges = {}
        for path in (self.service.directory(owner) / 'sidebar-placements').glob('*.json'):
            record = json.loads(path.read_text(encoding='utf-8'))
            if (record.get('owner') != owner or record.get('type') != 'phase' or record['item'] != item
                    or self.clock() > record['created_at'] + RECEIPT_MS):
                continue
            for change in record.get('transitions', {}).values():
                result, plan = change.get('result', {}), change.get('plan', {})
                if (result.get('state') == 'committed' and result.get('items', [{}])[0].get('state') == 'succeeded'
                        and 'restored_placement_operation' in plan):
                    edges[plan['operation']] = plan['restored_placement_operation']
        if current not in edges:
            return False
        def origin(marker):
            seen = set()
            while marker in edges:
                if marker in seen:
                    raise LedgerConflictError('放置撤销证明循环。')
                seen.add(marker)
                marker = edges[marker]
            return marker
        return origin(expected) == origin(current)

    def _same(self, owner, item, expected, current, inverse=False):
        if current['section'] != expected['section'] or current['location'] != expected['location']:
            return False
        if current['placement_operation'] != expected['placement_operation'] and (not inverse or not self._same_placement(
                owner, item, expected['placement_operation'], current['placement_operation'])):
            return False
        if current['value'] == expected['value']:
            return True
        if not inverse:
            # Independent unread changes do not invalidate a placement.
            if item['kind'] != 'conversation':
                return False
            return (_comparable(current['value']) == _comparable(expected['value'])
                    and current['value']['metadata_revision'] == expected['value']['metadata_revision'])
        if item['kind'] == 'project':
            from .project_actions import ProjectActions
            return ProjectActions(self.service, None, self.clock)._registry_same(
                {'owner': owner, 'project_id': item['id']}, expected['value'], current['value'])
        row = self.service.n['load_conversation'](owner, item['id'])
        return (_comparable(current['value']) == _comparable(expected['value'])
            and SidebarActions(self.service, self.clock)._same_causal_revision(owner,
                expected['value']['metadata_revision'], current['value']['metadata_revision'], row.get('sidebar_operation'), item['id']))

    def _public(self, record):
        result = {key: copy.deepcopy(record[key]) for key in ('owner', 'action_id', 'request_id', 'state', 'revision', 'expires_at')}
        result.update(domain='placement', action='placement')
        if record['type'] == 'parent':
            result['items'] = [{key: copy.deepcopy(row[key]) for key in ('kind', 'id', 'state', 'message', 'effects') if key in row}
                               for row in record['items']]
            result['history_actions'] = []
            for identity in record['phases']:
                phase = self._load(record['owner'], identity)
                if phase.get('outcome', {}).get('state') == 'succeeded':
                    result['history_actions'].append(self._public(phase))
        else:
            result.update(producer=record['producer'], items=[copy.deepcopy(record['outcome'])])
            parent = self._load(record['owner'], record['parent_id'])
            uncertain = (any(row['state'] == 'unknown' for row in parent['items'])
                or any(self._load(record['owner'], identity).get('uncertain') for identity in parent['phases']))
            direction, expiry = record.get('direction'), record.get('history_expires_at')
            result['undo'] = dict(available=bool(direction and expiry and self.clock() <= expiry and not uncertain
                and parent['state'] == 'committed' and record['state'] == 'committed'
                and record.get('transition', {}).get('state') != 'pending'),
                direction=direction, count=1 if direction else 0, expires_at=expiry)
            if record.get('transition'):
                result['transition'] = copy.deepcopy(record['transition'])
        return result

    def prepare(self, owner, data):
        fields = {'request_id', 'items', 'source_container', 'target_container', 'order_revision', 'target_visible_items', 'position'}
        if not isinstance(data, dict) or set(data) != fields:
            raise ValueError('放置请求包含不支持的字段')
        key = _key(data['request_id'])
        items, visible, position = data['items'], data['target_visible_items'], data['position']
        for values, allow_empty in ((items, False), (visible, True)):
            if (not isinstance(values, list) or len(values) > 1000 or not values and not allow_empty
                    or any(_typed_key(item) is None for item in values) or len({_typed_key(item) for item in values}) != len(values)):
                raise ValueError('请选择有效且不重复的项目或聊天')
        if len(items) > 1 and any(item['kind'] != 'conversation' for item in items):
            raise ValueError('项目拖放只接受单个项目')
        mode = position.get('mode') if isinstance(position, dict) else None
        if (mode not in ('default', 'before', 'end')
                or set(position) != ({'mode', 'item', 'before_thread_id'} if mode == 'before' else {'mode', 'before_thread_id'})
                or mode != 'before' and position['before_thread_id'] is not None
                or mode == 'before' and (_typed_key(position['item']) is None or position['before_thread_id'] is not None
                    and _typed_key({'kind': 'conversation', 'id': position['before_thread_id']}) is None)):
            raise ValueError('放置位置无效')
        if type(data['order_revision']) is not int or data['order_revision'] < 0:
            raise ValueError('放置需要当前排序版本')
        source, target = data['source_container'], data['target_container']
        if not isinstance(source, str) or not isinstance(target, str):
            raise ValueError('侧栏分组无效')
        identity = _hash([owner, 'placement', key])
        with _locked(self.service, owner), self.service.project_store(owner)._lock:
            if self._path(owner, identity).exists():
                record = self._load(owner, identity)
                if record['request'] != data:
                    raise LedgerConflictError('此操作标识已用于其他内容。')
                return self._public(record)
            view = self._view(owner)
            side, order, containers = view
            if source not in containers or target not in containers or target.startswith('project:'):
                raise ValueError('此目标需要独立的项目成员迁移，尚未准入。')
            if target == source:
                raise ValueError('同分组排序请使用现有排序接口')
            if order['revision'] != data['order_revision']:
                raise LedgerConflictError('侧栏排序已变化。')
            if any(item not in containers[target] for item in visible) or [item for item in containers[target] if item in visible] != visible:
                raise LedgerConflictError('目标可见成员已变化。')
            if any(item not in containers[source] for item in items) or [item for item in containers[source] if item in items] != items:
                raise LedgerConflictError('来源成员或可见顺序已变化。')
            if mode == 'before':
                anchor = position['item']
                thread = {'kind': 'conversation', 'id': position['before_thread_id']}
                if anchor not in visible or anchor in items or position['before_thread_id'] is not None and thread not in containers[target]:
                    raise LedgerConflictError('放置锚点已变化。')
            rows = []
            for item in items:
                before = self._snapshot(owner, item, view)
                if (item['kind'] == 'project' and target == 'chats' or item['kind'] == 'conversation' and target == 'projects'
                        or target == 'chats' and not (source.startswith('custom:') or source == 'pinned' and before['home'] == 'chats')):
                    raise ValueError('此放置需要独立的项目成员迁移，尚未准入。')
                rows.append({**item, 'state': 'prepared', 'before': before, 'effects': {'phases': []}})
            record = dict(type='parent', owner=owner, action_id=identity, request_id=key, request=copy.deepcopy(data),
                state='prepared', revision=1, created_at=self.clock(), expires_at=self.clock()+PREPARE_MS,
                items=rows, phases=[], side_revision=side['revision'], order_revision=order['revision'],
                target_members=containers[target])
            self._save(record)
            return self._public(record)

    def _producers(self, item, target):
        pin = 'thread-pin' if item['kind'] == 'conversation' else 'project-pin'
        if target == 'pinned':
            return [(pin, True)]
        if target == 'chats' and item['before']['location'] == 'pinned':
            return [(pin, False)]
        phases = [(pin, False)] if item['before']['location'] == 'pinned' else []
        return phases + [('section-placement', target.removeprefix('custom:') if target.startswith('custom:') else None)]

    def _plan(self, phase, current, operation, inverse=None):
        owner, item = phase['owner'], phase['item']
        side, order, containers = self._view(owner)
        mapping = side.setdefault(item['kind'] + '_sections', {})
        if inverse:
            desired = phase['before'] if inverse == 'undo' else phase['after']
            section = desired['section']
            pinned = desired['value']['pinned'] if item['kind'] == 'conversation' else False
            slot = desired['slot']
        else:
            pinned = current['value']['pinned'] if item['kind'] == 'conversation' else False
            section = current['section']
            if phase['producer'] == 'thread-pin':
                pinned = phase['value']
                if pinned or section == 'pinned':
                    section = None
            elif phase['producer'] == 'project-pin':
                section = 'pinned' if phase['value'] else None
            else:
                section = phase['value']
            location = 'pinned' if pinned or section == 'pinned' else 'custom:' + section if section is not None else None
            slot = None
            if location:
                values = [row for row in containers.get(location, []) if row != item]
                position = phase['position']
                if position['mode'] == 'before' and location == phase['target']:
                    if position['item'] not in values:
                        raise LedgerConflictError('目标锚点已变化。')
                    index = values.index(position['item'])
                else:
                    index = len(values) if location == 'pinned' or position['mode'] == 'end' and location == phase['target'] else 0
                slot = {'container': location, 'index': index}
        if section is not None and section not in {'pinned', *(row['id'] for row in side['sections'])}:
            raise LedgerConflictError('原侧栏分组已不存在。')
        merged = _merge_slot(order['container_order'], item, slot)
        if not inverse and phase['target'] == 'pinned' and phase['position']['mode'] != 'default':
            # kI keeps saved members outside the captured visible list first.
            # Each serial producer uses the same captured list, not its predecessor's new list.
            previous = phase['visible']
            visible = [row for row in previous if row != item]
            index = visible.index(phase['position']['item']) if phase['position']['mode'] == 'before' else len(visible)
            visible.insert(index, item)
            merged['pinned'] = [row for row in order['container_order']['pinned'] if row not in previous and row not in visible] + visible
            if ([row for row in previous if row['kind'] == 'conversation']
                    != [row for row in visible if row['kind'] == 'conversation']):
                order['sorting'] = {**order['sorting'], 'pinned': 'manual'}
        slots = _slots(merged, item)
        slot = slots[0] if slots else None
        if (section == current['section'] and slot == current['slot']
                and (item['kind'] != 'conversation' or pinned == current['value']['pinned'])):
            return None
        if section is None:
            mapping.pop(item['id'], None)
        else:
            mapping[item['id']] = section
        side['revision'] += 1
        side['sidebar_operation'] = {'id': operation, 'revision': side['revision']}
        side.setdefault('placement_operations', {})[item['kind'] + ':' + item['id']] = operation
        order.update(container_order=merged, revision=order['revision']+1)
        order.setdefault('placement_operations', {})[item['kind'] + ':' + item['id']] = operation
        metadata = None
        causal = {}
        if item['kind'] == 'conversation':
            metadata = {**current['value'], 'pinned': pinned, 'metadata_revision': current['value']['metadata_revision']+1}
            if inverse:
                causal['metadata'] = dict(input=current['value']['metadata_revision'],
                    restored=desired['value']['metadata_revision'], result=metadata['metadata_revision'])
        if inverse and _side_content(side) == desired['side_content']:
            causal['section'] = dict(input=side['revision']-1, restored=desired['side_revision'], result=side['revision'])
        return dict(operation=operation, metadata=metadata, side=side, order=order, slot=slot, section=section, causal=causal,
                    **({'restored_placement_operation': desired['placement_operation']} if inverse else {}))

    def _apply(self, phase, plan):
        owner, item, operation = phase['owner'], phase['item'], plan['operation']
        if plan['metadata'] is not None:
            conversation = self.service.n['load_conversation'](owner, item['id'])
            conversation.update(pinned=plan['metadata']['pinned'], metadata_revision=plan['metadata']['metadata_revision'],
                sidebar_operation={'id': operation, 'revision': plan['metadata']['metadata_revision']}, updated_at=self.clock())
            atomic_json(self.service.n['conversation_path'](owner, item['id']), conversation)
        atomic_json(self.service.directory(owner) / 'sidebar.json', plan['side'])
        atomic_json(self.service.directory(owner) / 'sidebar-order.json', plan['order'])

    def _proof(self, phase, plan):
        if plan is None:
            return False, {}
        from .management_http import sidebar
        owner, item, operation = phase['owner'], phase['item'], plan['operation']
        side, order = sidebar(self.service, owner, internal=True), read_order(self.service.directory(owner))
        marker = item['kind'] + ':' + item['id']
        effects = dict(section_changed=side.get('placement_operations', {}).get(marker) == operation
            and side.get(item['kind']+'_sections', {}).get(item['id']) == plan['section'],
            order_changed=order.get('placement_operations', {}).get(marker) == operation
            and _slots(order.get('container_order', {}), item) == ([plan['slot']] if plan['slot'] else []))
        if plan['metadata'] is not None:
            current = self.service.n['load_conversation'](owner, item['id'])
            effects['metadata_changed'] = (current.get('sidebar_operation') == {'id': operation, 'revision': plan['metadata']['metadata_revision']}
                and _comparable(_metadata(current)) == _comparable(plan['metadata'])
                and current.get('metadata_revision', 0) == plan['metadata']['metadata_revision'])
        return all(effects.values()), effects

    def _finish(self, phase, state, message=None, inverse=None):
        saved = phase['transitions'][phase['transition']['request_id']] if inverse else phase
        plan = saved.get('plan')
        try:
            proven, effects = self._proof(phase, plan)
        except (OSError, KeyError, ValueError):
            proven, effects = False, {}
        if proven:
            state = 'succeeded'
        elif state == 'succeeded':
            state = 'unknown'
        outcome = {**phase['item'], 'state': state, 'effects': effects}
        if message and state != 'succeeded':
            outcome['message'] = message
        if state == 'succeeded':
            phase['expected'] = self._snapshot(phase['owner'], phase['item'])
            if not inverse:
                phase['after'] = copy.deepcopy(phase['expected'])
            outcome['update'] = {'id': phase['item']['id'], **phase['expected']['value']} if phase['item']['kind'] == 'conversation' else copy.deepcopy(phase['expected']['value']['record'])
            phase['direction'] = 'redo' if inverse == 'undo' else 'undo'
            if phase['direction'] == 'redo' and phase.get('redo_invalidated'):
                phase['direction'] = None
        phase['uncertain'] = state == 'unknown'
        if inverse:
            phase['transition'].update(state='committed', items=[outcome])
            saved['result'] = copy.deepcopy(phase['transition'])
        else:
            phase.update(state='committed', outcome=outcome)
        phase['revision'] += 1
        self._save(phase)
        return state

    def _execute(self, phase, inverse=None):
        owner, item = phase['owner'], phase['item']
        operation = _hash([phase['action_id'], phase['transition']['request_id'] if inverse else 'perform'])
        plan = None
        try:
            current = self._snapshot(owner, item)
            if not self._same(owner, item, phase['expected'], current, inverse is not None):
                raise LedgerConflictError('项目或聊天信息已改变。')
            plan = self._plan(phase, current, operation, inverse)
            if plan is None:
                return self._finish(phase, 'no_op', inverse=inverse)
            saved = phase['transitions'][phase['transition']['request_id']] if inverse else phase
            saved['plan'] = plan
            self._save(phase)
            self._apply(phase, plan)
            return self._finish(phase, 'succeeded', inverse=inverse)
        except Exception as error:
            known = plan is None and isinstance(error, (OSError, ValueError, KeyError, LedgerConflictError))
            return self._finish(phase, 'conflict' if known else 'unknown',
                '来源、目标或版本已变化。' if known else '操作可能部分完成；不会自动重放。', inverse)

    def _parent_results(self, parent):
        for row in parent['items']:
            phases = [self._load(parent['owner'], identity) for identity in row.get('phase_ids', [])]
            row['effects']['phases'] = [dict(action_id=phase['action_id'], producer=phase['producer'], state=phase['outcome']['state']) for phase in phases]
            states = [phase['outcome']['state'] for phase in phases]
            if 'unknown' in states:
                row['state'] = 'unknown'
            elif any(state in ('conflict', 'failed') for state in states):
                row['state'] = next(state for state in states if state in ('conflict', 'failed'))
            elif (phases and all(state in ('succeeded', 'no_op') for state in states)
                    and len(phases) == len(self._producers(row, parent['request']['target_container']))):
                row['state'] = 'succeeded' if 'succeeded' in states else 'no_op'
            elif 'succeeded' in states:
                row['state'] = 'failed'
                row['message'] = '部分放置已完成；后续步骤未执行。'
            else:
                row['state'] = 'not_started'

    def receipt(self, owner, identity):
        with _locked(self.service, owner), self.service.project_store(owner)._lock:
            record = self._load(owner, identity)
            parent_id = identity if record['type'] == 'parent' else record['parent_id']
            if (owner, parent_id) not in self.active:
                parent = record if record['type'] == 'parent' else self._load(owner, parent_id)
                before = copy.deepcopy(parent)
                for phase_id in parent['phases']:
                    phase = self._load(owner, phase_id)
                    if phase['state'] == 'pending':
                        self._finish(phase, 'unknown' if phase.get('plan') else 'not_started')
                    elif phase.get('outcome', {}).get('state') == 'unknown':
                        try:
                            proven, _ = self._proof(phase, phase.get('plan'))
                        except (OSError, KeyError, ValueError):
                            proven = False
                        if proven:
                            self._finish(phase, 'succeeded')
                    if phase.get('transition', {}).get('state') == 'pending':
                        self._finish(phase, 'unknown', inverse=phase['transition']['direction'])
                    elif phase.get('uncertain') and phase.get('transition'):
                        change = phase['transitions'][phase['transition']['request_id']]
                        try:
                            proven, _ = self._proof(phase, change.get('plan'))
                        except (OSError, KeyError, ValueError):
                            proven = False
                        if proven:
                            self._finish(phase, 'succeeded', inverse=phase['transition']['direction'])
                    if phase.get('outcome', {}).get('state') == 'succeeded' and not parent.get('invalidated_redo'):
                        SidebarActions(self.service, self.clock)._invalidate_redo(owner, phase_id)
                        parent['invalidated_redo'] = True
                if parent['state'] != 'prepared':
                    self._parent_results(parent)
                    parent['state'] = 'committed'
                if parent != before:
                    parent['revision'] += 1
                    self._save(parent)
                record = self._load(owner, identity)
            return self._public(record)

    def perform(self, owner, identity, data):
        if not isinstance(data, dict) or set(data) != {'request_id', 'revision', 'mode'} or data['mode'] != 'apply' or type(data['revision']) is not int:
            raise ValueError('放置执行请求无效')
        with _locked(self.service, owner):
            parent = self._load(owner, identity)
            if parent['type'] != 'parent' or data['request_id'] != parent['request_id']:
                raise ValueError('只能执行原放置请求')
            if parent.get('perform_request'):
                if parent['perform_request'] != data:
                    raise LedgerConflictError('此放置标识已用于其他内容。')
                return self.receipt(owner, identity)
            if parent['state'] != 'prepared' or data['revision'] != parent['revision'] or self.clock() > parent['expires_at']:
                raise LedgerConflictError('放置请求已变化或到期。')
            parent.update(state='pending', revision=parent['revision']+1, perform_request=copy.deepcopy(data))
            self._save(parent)
            self.active.add((owner, identity))
        try:
            sequence = list(range(len(parent['items'])))
            position, target = parent['request']['position'], parent['request']['target_container']
            if (target == 'pinned' or target.startswith('custom:')) and position['before_thread_id'] is None and position['mode'] != 'end':
                sequence.reverse()
            stopped = False
            for index in sequence:
                if stopped:
                    break
                with _locked(self.service, owner), self.service.project_store(owner)._lock:
                    parent = self._load(owner, identity)
                    row = parent['items'][index]
                    expected = row['before']
                    for producer, value in self._producers(row, target):
                        side, order, containers = self._view(owner)
                        phase_id = _hash([identity, index, producer])
                        phase = dict(type='phase', owner=owner, action_id=phase_id, parent_id=identity,
                            request_id=_hash([phase_id, 'request']), state='pending', revision=1,
                            created_at=self.clock(), expires_at=parent['expires_at'], history_expires_at=self.clock()+HISTORY_MS,
                            producer=producer, value=value, item={'kind': row['kind'], 'id': row['id']},
                            target=target, position=position, visible=parent['request']['target_visible_items'],
                            before=copy.deepcopy(expected), expected=copy.deepcopy(expected),
                            outcome={'kind': row['kind'], 'id': row['id'], 'state': 'pending'})
                        parent['phases'].append(phase_id)
                        row.setdefault('phase_ids', []).append(phase_id)
                        self._save(phase)
                        self._save(parent)
                        if (side['revision'] != parent['side_revision'] or order['revision'] != parent['order_revision']
                                or containers[target] != parent['target_members']):
                            state = self._finish(phase, 'conflict', '侧栏成员或顺序已变化。')
                        else:
                            state = self._execute(phase)
                        if state == 'succeeded' and not parent.get('invalidated_redo'):
                            SidebarActions(self.service, self.clock)._invalidate_redo(owner, phase_id)
                            parent['invalidated_redo'] = True
                        if state not in ('succeeded', 'no_op'):
                            stopped = True
                            break
                        side, order, containers = self._view(owner)
                        parent.update(side_revision=side['revision'], order_revision=order['revision'], target_members=containers[target])
                        expected = self._snapshot(owner, phase['item'])
                        self._save(parent)
                    row['completed'] = not stopped
                    self._parent_results(parent)
                    parent['revision'] += 1
                    self._save(parent)
        finally:
            with _locked(self.service, owner):
                self.active.discard((owner, identity))
                self.receipt(owner, identity)
        return self.receipt(owner, identity)

    def transition(self, owner, identity, data):
        if (not isinstance(data, dict) or set(data) != {'request_id', 'revision', 'direction'}
                or type(data['revision']) is not int or data['direction'] not in ('undo', 'redo')):
            raise ValueError('放置撤销请求无效')
        key = _key(data['request_id'])
        with _locked(self.service, owner), self.service.project_store(owner)._lock:
            phase = self._load(owner, identity)
            if phase['type'] != 'phase':
                raise ValueError('放置父操作没有聚合撤销')
            previous = phase.get('transitions', {}).get(key)
            if previous:
                if previous['request'] != data:
                    raise LedgerConflictError('撤销标识已用于其他内容。')
                return self.receipt(owner, identity)
            undo = self._public(phase)['undo']
            if not undo['available'] or data['revision'] != phase['revision'] or data['direction'] != undo['direction']:
                raise LedgerConflictError('放置撤销记录已变化或到期。')
            phase['transition'] = dict(request_id=key, direction=data['direction'], state='pending',
                                       items=[{**phase['item'], 'state': 'pending'}])
            phase.setdefault('transitions', {})[key] = {'request': copy.deepcopy(data)}
            phase.update(revision=phase['revision']+1, history_expires_at=self.clock()+HISTORY_MS)
            self._save(phase)
            self._execute(phase, data['direction'])
            return self.receipt(owner, identity)


def install_routes(router, service, user, body, converted):
    actions = SidebarPlacements(service)

    @router.post('/sidebar/placements/prepare')
    async def prepare(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.prepare, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/sidebar/placements/{identity}/perform')
    async def perform(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.perform, owner, identity, data)
        except Exception as error:
            raise converted(error) from None

    @router.get('/sidebar/placements/{identity}')
    async def receipt(request: Request, identity: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(actions.receipt, owner, identity)
        except Exception as error:
            raise converted(error) from None

    @router.post('/sidebar/placements/{identity}/transition')
    async def transition(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.transition, owner, identity, data)
        except Exception as error:
            raise converted(error) from None
