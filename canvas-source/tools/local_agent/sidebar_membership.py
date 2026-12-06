"""Confirmed local project membership and independently journaled placement."""
from __future__ import annotations

import asyncio
import copy
import json
import re
import time
from pathlib import Path

from fastapi import Request
from tools.workspace_state import atomic_json
from . import conversation_workspaces as workspaces
from .ledger import LedgerConflictError
from .sidebar_actions import PREPARE_MS, RECEIPT_MS, _hash, _key, _locked
from .sidebar_order import _typed_key, sidebar_order
from .sidebar_placements import SidebarPlacements


class SidebarMemberships:
    def __init__(self, service, clock=None):
        self.service = service
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.placements = SidebarPlacements(service, self.clock)
        self.active = set()

    def _path(self, owner, identity):
        if not isinstance(identity, str) or not re.fullmatch(r'[a-f0-9]{64}', identity):
            raise ValueError('成员迁移标识无效')
        return self.service.directory(owner) / 'sidebar-memberships' / (identity + '.json')

    def _load(self, owner, identity):
        record = json.loads(self._path(owner, identity).read_text(encoding='utf8'))
        if record['owner'] != owner or record['action_id'] != identity or self.clock() > record['created_at'] + RECEIPT_MS:
            raise LedgerConflictError('成员迁移记录归属已变化或到期。')
        return record

    def _save(self, record):
        atomic_json(self._path(record['owner'], record['action_id']), record)

    def _public(self, record):
        result = {key: copy.deepcopy(record[key]) for key in ('owner', 'action_id', 'request_id', 'state', 'revision', 'expires_at', 'confirmation')}
        result.update(domain='membership', action='membership', items=[], history_actions=[])
        for row in record['items']:
            result['items'].append({key: copy.deepcopy(row[key]) for key in ('kind', 'id', 'state', 'effects', 'update', 'message') if key in row})
            if row['effects'].get('placement'):
                result['history_actions'].extend(row['effects']['placement']['history_actions'])
        return result

    def prepare(self, owner, data):
        fields = {'request_id', 'conversation_ids', 'target_project_id', 'source', 'source_container', 'order_revision', 'position', 'target_visible_items'}
        if not isinstance(data, dict) or set(data) != fields:
            raise ValueError('成员迁移请求包含不支持的字段')
        key = _key(data['request_id'])
        ids = data['conversation_ids']
        if (not isinstance(ids, list) or not 1 <= len(ids) <= 1000 or len(set(ids)) != len(ids)
                or any(_typed_key({'kind': 'conversation', 'id': cid}) is None for cid in ids)):
            raise ValueError('请选择有效且不重复的聊天')
        if data['source'] not in ('menu', 'drag') or data['source'] == 'menu' and data['source_container'] is not None:
            raise ValueError('成员迁移来源无效')
        position = data['position']
        mode = position.get('mode') if isinstance(position, dict) else None
        if (mode not in ('default', 'before', 'end')
                or data['source'] == 'menu' and mode != 'default'
                or set(position) != ({'mode', 'item', 'before_thread_id'} if mode == 'before' else {'mode', 'before_thread_id'})
                or mode != 'before' and position['before_thread_id'] is not None
                or mode == 'before' and _typed_key(position['item']) is None):
            raise ValueError('成员迁移位置无效')
        visible = data['target_visible_items']
        if (not isinstance(visible, list) or any(_typed_key(item) is None for item in visible)
                or len({_typed_key(item) for item in visible}) != len(visible)):
            raise ValueError('目标可见成员无效')
        identity = _hash([owner, 'membership', key])
        store = self.service.project_store(owner)
        with _locked(self.service, owner), store._lock:
            if self._path(owner, identity).exists():
                record = self._load(owner, identity)
                if record['request'] != data:
                    raise LedgerConflictError('操作标识已用于其他内容。')
                return self._public(record)
            target = store.snapshot(data['target_project_id']) if data['target_project_id'] is not None else None
            if target and target['record'] is None:
                raise LedgerConflictError('目标项目已移除。')
            target_workspace = workspaces.project_workspace(self.service, owner, target['record']) if target else None
            view = self.placements._view(owner)
            side, order, containers = view
            destination = 'project:' + data['target_project_id'] if target else 'chats'
            if data['source'] == 'drag':
                selected = [{'kind': 'conversation', 'id': cid} for cid in ids]
                source = containers.get(data['source_container'], [])
                if [item for item in source if item in selected] != selected:
                    raise LedgerConflictError('拖放来源或可见顺序已变化。')
            if type(data['order_revision']) is not int or data['order_revision'] != order['revision']:
                raise LedgerConflictError('侧栏排序已变化。')
            if (any(item not in containers[destination] for item in visible)
                    or [item for item in containers[destination] if item in visible] != visible):
                raise LedgerConflictError('目标成员已变化。')
            if mode == 'before' and (position['item'] not in visible or position['item']['id'] in ids
                    or position['before_thread_id'] is not None and {'kind': 'conversation', 'id': position['before_thread_id']} not in containers[destination]):
                raise LedgerConflictError('目标顺序锚点已变化。')
            rows, missing = [], []
            for cid in ids:
                conversation = self.service.n['load_conversation'](owner, cid)
                workspaces.local_record(conversation)
                item = {'kind': 'conversation', 'id': cid}
                before = self.placements._snapshot(owner, item, view)
                if data['source'] == 'drag' and before['location'] != data['source_container']:
                    raise LedgerConflictError('拖放来源已变化。')
                current = workspaces.state(self.service, owner, conversation)
                source = current['pending'] or current['applied']
                workspaces.verify_workspace(self.service, source)
                if target_workspace:
                    for entry in source['roots']:
                        if not any(Path(entry['path']).is_relative_to(Path(target['path'])) for target in target_workspace['roots']) and entry not in missing:
                            missing.append(entry)
                rows.append({**item, 'state': 'prepared', 'before': before, 'workspace_before': current,
                    'effects': {'sources_added': [], 'membership_saved': False, 'workspace_pending_revision': None, 'phases': []}})
            record = dict(owner=owner, action_id=identity, request_id=key, request=copy.deepcopy(data),
                state='prepared', revision=1, created_at=self.clock(), expires_at=self.clock()+PREPARE_MS,
                target=target, target_workspace=target_workspace, missing=missing, items=rows,
                confirmation={'mode': 'add_missing_sources' if missing else 'none',
                    'project_name': target['record']['name'] if target else None,
                    'missing_sources': [{'display_name': entry['path'].replace('\\', '/').rstrip('/').split('/')[-1],
                                         'display_path': entry['path']} for entry in missing]})
            self._save(record)
            return self._public(record)

    def _placement(self, record, row):
        """Create normal producer receipts only after membership was accepted."""
        owner = record['owner']
        item = {'kind': 'conversation', 'id': row['id']}
        view = self.placements._view(owner)
        side, order, containers = view
        target = 'project:' + record['request']['target_project_id'] if record['target'] else 'chats'
        key = _hash([record['action_id'], row['id'], 'placement-request'])
        identity = _hash([owner, 'placement', key])
        before = self.placements._snapshot(owner, item, view)
        request = {'request_id': key, 'items': [item], 'source_container': before['location'],
            'target_container': target, 'order_revision': order['revision'], 'position': record['request']['position'],
            'target_visible_items': record['request']['target_visible_items']}
        parent = dict(type='parent', owner=owner, action_id=identity, request_id=key, request=request,
            state='prepared', revision=1, created_at=self.clock(), expires_at=record['expires_at'],
            items=[{**item, 'state': 'prepared', 'before': before, 'effects': {'phases': []}}], phases=[],
            side_revision=side['revision'], order_revision=order['revision'], target_members=containers[target])
        row['placement_id'] = identity
        self._save(record)
        self.placements._save(parent)
        return self.placements.perform(owner, identity, {'request_id': key, 'revision': 1, 'mode': 'apply'})

    def _reconcile(self, record, row):
        conversation = self.service.n['load_conversation'](record['owner'], row['id'])
        operation = conversation.get('membership_operation')
        if operation and operation['id'] == record['action_id']:
            row['effects'].update(membership_saved=True, workspace_pending_revision=operation['workspace_revision'])
            row['update'] = {'conversation': conversation, 'project': conversation.get('local_project')}
        if row.get('placement_id'):
            placement = self.placements.receipt(record['owner'], row['placement_id'])
            row['effects']['placement'] = placement
            row['effects']['phases'] = placement['items'][0].get('effects', {}).get('phases', [])
            if row['effects']['membership_saved'] or row.get('membership_unchanged'):
                state = placement['items'][0]['state']
                row['state'] = 'succeeded' if state in ('succeeded', 'no_op') else state
        elif row['effects']['membership_saved']:
            row['state'] = 'failed'
            row['message'] = '项目成员已保存，后续侧栏放置未完成。'

    def _order(self, record, row):
        if record['target'] is None:
            # pJo only removes project-scoped rank; it does not reorder Chats.
            row['order_done'] = True
            return
        owner, position = record['owner'], record['request']['position']
        current = sidebar_order(self.service, owner)
        menu_project = record['request']['source'] == 'menu' and record['target'] is not None
        if (position['mode'] == 'default' and not menu_project
                and (row.get('membership_unchanged') or current['sorting']['chats'] != 'manual')):
            row['order_done'] = True
            return
        _, _, containers = self.placements._view(owner)
        target = 'project:' + record['request']['target_project_id'] if record['target'] else 'chats'
        members = [item['id'] for item in containers[target] if item['kind'] == 'conversation' and item['id'] != row['id']]
        ordered = [cid for cid in current['conversation_order'] if cid != row['id']]
        before = position['before_thread_id']
        if before is not None:
            if before not in members:
                raise LedgerConflictError('项目聊天排序锚点已变化。')
            index = ordered.index(before)
        elif position['mode'] == 'end':
            index = max((ordered.index(cid) for cid in members), default=len(ordered)-1) + 1
        else:
            index = min((ordered.index(cid) for cid in members), default=0)
        ordered.insert(index, row['id'])
        if ordered != current['conversation_order'] or current['sorting']['chats'] != 'manual':
            row['order_plan'] = {'revision': current['revision'], 'conversation_order': ordered, 'sorting': {'chats': 'manual'}}
            self._save(record)
            sidebar_order(self.service, owner, row['order_plan'])
        row['order_done'] = True

    def receipt(self, owner, identity):
        with _locked(self.service, owner):
            record = self._load(owner, identity)
            if record['state'] != 'prepared' and (owner, identity) not in self.active:
                if record['missing'] and record['target']:
                    try:
                        target = self.service.project_store(owner).snapshot(record['target']['record']['id'])
                    except KeyError:
                        target = {}
                    if target.get('operation') == identity:
                        for row in record['items']:
                            row['effects']['sources_added'] = copy.deepcopy(record['missing'])
                for row in record['items']:
                    if row['state'] in ('prepared', 'pending', 'unknown'):
                        try:
                            original = row['state']
                            self._reconcile(record, row)
                            if row['state'] == original and original == 'prepared':
                                row['state'] = 'not_started'
                            if row.get('order_plan') and not row.get('order_done'):
                                order = sidebar_order(self.service, owner)
                                plan = row['order_plan']
                                if order['revision'] == plan['revision'] + 1 and order['conversation_order'] == plan['conversation_order'] and order['sorting']['chats'] == 'manual':
                                    row['order_done'] = True
                                else:
                                    row['state'] = 'unknown'
                            elif row.get('ordering') and not row.get('order_done'):
                                row['state'] = 'failed'
                        except (OSError, KeyError, ValueError, LedgerConflictError):
                            row['state'] = 'unknown'
                record['state'] = 'committed'
                self._save(record)
            return self._public(record)

    def perform(self, owner, identity, data):
        if not isinstance(data, dict) or set(data) != {'request_id', 'revision', 'confirmation'} or type(data['revision']) is not int:
            raise ValueError('成员迁移执行请求无效')
        store = self.service.project_store(owner)
        with _locked(self.service, owner), store._lock:
            record = self._load(owner, identity)
            if record.get('perform_request'):
                if record['perform_request'] != data:
                    raise LedgerConflictError('执行内容已变化。')
                return self.receipt(owner, identity)
            if (data['request_id'] != record['request_id'] or data['revision'] != record['revision']
                    or data['confirmation'] != record['confirmation']['mode'] or self.clock() > record['expires_at']):
                raise LedgerConflictError('成员迁移确认或版本无效。')
            record.update(state='pending', revision=record['revision']+1, perform_request=copy.deepcopy(data))
            self._save(record)
            self.active.add((owner, identity))
            try:
                if record['target']:
                    project = store.get(record['target']['record']['id'])
                    if store.snapshot(project['id']) != record['target'] or workspaces.project_workspace(self.service, owner, project) != record['target_workspace']:
                        raise LedgerConflictError('目标项目已变化。')
                else:
                    project = None
                # Preflight every selected source before granting missing roots.
                for row in record['items']:
                    conversation = self.service.n['load_conversation'](owner, row['id'])
                    if (self.placements._snapshot(owner, {'kind': 'conversation', 'id': row['id']}) != row['before']
                            or workspaces.state(self.service, owner, conversation) != row['workspace_before']):
                        raise LedgerConflictError('来源聊天或工作区已变化。')
                    workspaces.verify_workspace(self.service, row['workspace_before']['pending'] or row['workspace_before']['applied'])
                if record['missing']:
                    updated = store.add_workspace_roots(project['id'], record['target'], record['missing'], identity,
                        expected_root_identities=record['target_workspace']['roots'])
                    project = updated['record']
                    for row in record['items']:
                        row['effects']['sources_added'] = copy.deepcopy(record['missing'])
                    self._save(record)
                target_workspace = workspaces.project_workspace(self.service, owner, project) if project else None
                if target_workspace:
                    authorized = record['target_workspace']['roots'] + record['missing']
                    if any(entry not in authorized for entry in target_workspace['roots']):
                        raise LedgerConflictError('确认扩充后项目目录身份已变化，未保存聊天成员。')
                rows = reversed(record['items']) if project and record['request']['source'] == 'menu' else record['items']
                for row in rows:
                    row['state'] = 'pending'
                    self._save(record)
                    conversation = self.service.n['load_conversation'](owner, row['id'])
                    if (conversation.get('local_project') or {}).get('id') == (project or {}).get('id'):
                        row['membership_unchanged'] = True
                    else:
                        workspace = workspaces.moved(self.service, owner, conversation, project, target_workspace)
                        conversation.update(local_project=project, local_workspace=workspace,
                            metadata_revision=conversation.get('metadata_revision', 0)+1, updated_at=self.service.n['now_ms'](),
                            membership_operation={'id': identity, 'workspace_revision': workspace['revision']})
                        atomic_json(self.service.n['conversation_path'](owner, row['id']), conversation)
                        row['effects'].update(membership_saved=True, workspace_pending_revision=workspace['revision'])
                    row['update'] = {'conversation': conversation, 'project': project}
                    self._save(record)
                    row['effects']['placement'] = self._placement(record, row)
                    self._reconcile(record, row)
                    if row['state'] == 'succeeded':
                        row.update(state='pending', ordering=True)
                        self._save(record)
                        self._order(record, row)
                        row['state'] = 'succeeded'
                    self._save(record)
                    if row['state'] != 'succeeded':
                        break
            except Exception as error:
                for row in record['items']:
                    if row['state'] == 'pending':
                        row['state'] = 'unknown'
                    elif row['state'] == 'prepared':
                        row['state'] = 'conflict' if isinstance(error, (ValueError, KeyError, LedgerConflictError)) else 'not_started'
                    if row['state'] != 'succeeded':
                        row['message'] = '成员迁移未完整完成，请核对已保存的结果。'
                self._save(record)
            finally:
                self.active.discard((owner, identity))
                from .conversation_terminals import reconcile_terminals
                reconcile_terminals(self.service, owner, [row['id'] for row in record['items']])
            return self.receipt(owner, identity)


def install_routes(router, service, user, body, converted):
    actions = SidebarMemberships(service)

    @router.post('/sidebar/memberships/prepare')
    async def prepare(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.prepare, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/sidebar/memberships/{identity}/perform')
    async def perform(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(actions.perform, owner, identity, data)
        except Exception as error:
            raise converted(error) from None

    @router.get('/sidebar/memberships/{identity}')
    async def receipt(request: Request, identity: str):
        try:
            return await asyncio.to_thread(actions.receipt, user(request), identity)
        except Exception as error:
            raise converted(error) from None
