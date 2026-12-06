"""Private handoff bookkeeping; no Git/native authority or HTTP installation.

Callers must hold the owner's existing mutation lock and validate actual stage
receipts before completing them. A persisted claim is never permission to repeat
an effect after a crash. Only the original verified outcome can settle it.
"""
from copy import deepcopy
import json
from pathlib import Path
import re
import threading
import uuid

from tools.workspace_state import atomic_json


PHASES = ('source_stop', 'git', 'fork', 'publish', 'server_migration',
          'client_migration', 'source_archive')
SERVER_ITEMS = ('title', 'pin', 'browser', 'comments')
CLIENT_WARNINGS = {'composer_changed', 'workspace_changed', 'attachment_unavailable', 'annotation_unavailable'}


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', value):
        raise ValueError('交接操作标识无效。')
    return value


def _revision(value):
    if type(value) is not int or value < 0:
        raise ValueError('交接版本无效。')
    return value


def _text(value):
    if not isinstance(value, str) or not value or '\0' in value:
        raise ValueError('交接身份无效。')
    return value


class HandoffJournal:
    def __init__(self, directory, owner, *, lock=None):
        self.directory, self.owner = Path(directory), _text(owner)
        self.lock = lock or threading.RLock()

    def _path(self, operation):
        return self.directory / (_key(operation) + '.json')

    def _read(self, operation):
        value = json.loads(self._path(operation).read_text(encoding='utf-8'))
        if (value.get('version') != 1 or value.get('owner') != self.owner
                or value.get('id') != operation or tuple(value.get('stages', {})) != PHASES
                or type(value.get('revision')) is not int
                or any(stage.get('state') not in ('pending', 'submitted', 'completed', 'failed', 'unknown')
                       for stage in value['stages'].values())):
            raise ValueError('交接持久记录不完整或归属不符。')
        return value

    def _save(self, record):
        atomic_json(self._path(record['id']), record)

    @staticmethod
    def _next(record):
        return next((phase for phase in PHASES if record['stages'][phase]['state'] != 'completed'), None)

    def fenced(self, conversation_id):
        with self.lock:
            for path in self.directory.glob('*.json'):
                record = self._read(path.stem)
                child = record['stages']['fork']['receipt']
                if (conversation_id == record['source_conversation_id']
                        or child and conversation_id == child['conversation_id']):
                    if self._next(record) is not None and not (
                            self._rolled_back(record) and record.get('rollback_fence_released') is True):
                        return True
            return False

    @staticmethod
    def _rolled_back(record):
        stage = record['stages']['git']
        receipt = stage.get('receipt')
        return (stage['state'] == 'failed' and stage['error'] == 'git_failed_rolled_back'
            and isinstance(receipt, dict) and set(receipt) == {'rolled_back', 'operation_id', 'sha256'}
            and receipt['rolled_back'] is True
            and isinstance(receipt['operation_id'], str) and re.fullmatch('[a-f0-9]{32}', receipt['operation_id']) is not None
            and isinstance(receipt['sha256'], str) and re.fullmatch('[a-f0-9]{64}', receipt['sha256']) is not None
            and record['stages']['source_stop']['state'] == 'completed'
            and all(record['stages'][phase]['state'] == 'pending' and record['stages'][phase]['ticket'] is None
                    and record['stages'][phase]['receipt'] is None for phase in PHASES[2:]))

    def confirm_rollback(self, operation, ticket, verified_receipt):
        """Private caller has checked the original Git outcome and live trees."""
        with self.lock:
            record = self._read(operation)
            phase, stage = self._claimed(record, ticket)
            if self._rolled_back(record):
                if stage['receipt'] != verified_receipt:
                    raise ValueError('已确认恢复的 Git 回执不可替换。')
                return self._public(record)
            if phase != 'git' or self._next(record) != 'git' or stage['state'] not in ('submitted', 'unknown'):
                raise ValueError('此交接不能确认为 Git 已恢复。')
            stage.update(state='failed', receipt=deepcopy(verified_receipt), error='git_failed_rolled_back')
            if not self._rolled_back(record):
                raise ValueError('Git 恢复回执无效。')
            record['revision'] += 1
            self._save(record)
            return self._public(record)

    def release_rollback(self, operation, verified_receipt):
        """Called only after the matching SQLite history operation is finished."""
        with self.lock:
            record = self._read(operation)
            if not self._rolled_back(record) or record['stages']['git']['receipt'] != verified_receipt:
                raise ValueError('Git 恢复回执与解除预约不匹配。')
            if record.get('rollback_fence_released') is not True:
                record['rollback_fence_released'] = True
                record['revision'] += 1
                self._save(record)
            return self._public(record)

    def begin(self, conversation_id, request, private_plan):
        """Accept only a server-loaded plan; this is never the public DTO parser."""
        _text(conversation_id)
        if not isinstance(request, dict):
            raise ValueError('交接请求无效。')
        required = {'revision', 'operation_id', 'plan_id'}
        if not required <= set(request) or set(request) - required - {'worktree_branch', 'local_branch'}:
            raise ValueError('交接请求包含未知字段。')
        operation = _key(request['operation_id'])
        _key(request['plan_id'])
        _revision(request['revision'])
        with self.lock:
            if self._path(operation).exists():
                prior = self._read(operation)
                if prior['request'] != request or prior['source_conversation_id'] != conversation_id:
                    raise ValueError('交接标识已用于其他请求。')
                return self._public(prior)
            if (private_plan['id'] != request['plan_id'] or private_plan['revision'] != request['revision']
                    or private_plan['source_conversation_id'] != conversation_id
                    or private_plan['direction'] not in ('to-local', 'to-worktree')):
                raise ValueError('交接计划已改变，请重新读取。')
            if private_plan['direction'] == 'to-local' and set(request) != required:
                raise ValueError('移回本地不接受分支覆盖。')
            if private_plan['direction'] == 'to-worktree':
                _text(request.get('worktree_branch'))
                if 'local_branch' in request:
                    _text(request['local_branch'])
                # Branch syntax and its source/default/occupancy semantics are
                # checked by the owner plan adapter, never inferred here.
            if self.fenced(conversation_id):
                raise ValueError('此聊天已有尚未确认结束的交接。')
            record = {'version': 1, 'owner': self.owner, 'id': operation, 'revision': 0,
                      'source_conversation_id': conversation_id, 'request': deepcopy(request),
                      'plan': deepcopy(private_plan), 'client_revision': None, 'client_ack': None,
                      'stages': {phase: {'state': 'pending', 'ticket': None, 'receipt': None, 'error': None}
                                 for phase in PHASES}}
            self._save(record)
            return self._public(record)

    def read(self, operation):
        with self.lock:
            return self._public(self._read(operation))

    def claim(self, operation, phase):
        """Write intent before returning an effect ticket. Replays get no ticket."""
        with self.lock:
            record = self._read(operation)
            if phase != self._next(record) or phase == 'client_migration':
                raise ValueError('不能跳过交接阶段或代替客户端确认。')
            stage = record['stages'][phase]
            if stage['state'] != 'pending':
                return self._public(record), None
            stage.update(state='submitted', ticket=uuid.uuid4().hex)
            record['revision'] += 1
            self._save(record)
            return self._public(record), stage['ticket']

    @staticmethod
    def _claimed(record, ticket):
        for phase, stage in record['stages'].items():
            if ticket is not None and stage['ticket'] == ticket:
                return phase, stage
        raise ValueError('交接回执与原阶段不符。')

    @staticmethod
    def _receipt(record, phase, receipt):
        if not isinstance(receipt, dict):
            raise ValueError('交接阶段回执无效。')
        if phase == 'source_stop':
            valid = receipt == {'stopped': True} and type(receipt['stopped']) is bool
        elif phase == 'git':
            valid = set(receipt) == {'completed', 'operation_id'} and receipt['completed'] is True
            if valid:
                _key(receipt['operation_id'])
        elif phase == 'fork':
            valid = set(receipt) == {'conversation_id', 'native_thread_id'}
            if valid:
                _text(receipt['conversation_id'])
                _text(receipt['native_thread_id'])
                valid = receipt['conversation_id'] != record['source_conversation_id']
        elif phase == 'publish':
            valid = (set(receipt) == {'source_project_id', 'source_execution_project',
                                     'target_execution_project', 'target_conversation_id'}
                     and receipt['source_project_id'] == record['plan']['source_project_id']
                     and receipt['target_conversation_id'] == record['stages']['fork']['receipt']['conversation_id'])
            if valid:
                for key in ('source_execution_project', 'target_execution_project'):
                    project = receipt[key]
                    if not isinstance(project, dict) or set(project) != {'id', 'name', 'path'}:
                        raise ValueError('交接工作区显示身份无效。')
                    for value in project.values():
                        _text(value)
        elif phase == 'server_migration':
            valid = set(receipt) == set(SERVER_ITEMS) and all(
                value in ('completed', 'not_present', 'warning') for value in receipt.values())
        elif phase == 'source_archive':
            valid = (set(receipt) == {'conversation_id', 'archived', 'cleanup_worktree'}
                     and receipt['conversation_id'] == record['source_conversation_id']
                     and receipt['archived'] is True and receipt['cleanup_worktree'] is False)
        else:
            valid = False
        if not valid:
            raise ValueError('交接阶段回执与预期不符。')

    def complete(self, operation, ticket, verified_receipt):
        with self.lock:
            record = self._read(operation)
            phase, stage = self._claimed(record, ticket)
            self._receipt(record, phase, verified_receipt)
            if stage['state'] == 'completed':
                if stage['receipt'] != verified_receipt:
                    raise ValueError('已确认的交接结果不可改写。')
                return self._public(record)
            if phase != self._next(record) or stage['state'] not in ('submitted', 'unknown'):
                raise ValueError('此阶段未等待实际结果。')
            stage.update(state='completed', receipt=deepcopy(verified_receipt), error=None)
            record['revision'] += 1
            if phase == 'server_migration':
                record['client_revision'] = record['revision']
            self._save(record)
            return self._public(record)

    def fail(self, operation, ticket, code, *, uncertain):
        _text(code)
        if type(uncertain) is not bool:
            raise ValueError('交接结果类型无效。')
        with self.lock:
            record = self._read(operation)
            phase, stage = self._claimed(record, ticket)
            if phase != self._next(record) or stage['state'] not in ('submitted', 'unknown'):
                raise ValueError('此阶段不能被迟到错误覆盖。')
            stage.update(state='unknown' if uncertain else 'failed', error=code)
            record['revision'] += 1
            self._save(record)
            return self._public(record)

    def ack_client(self, operation, body):
        if not isinstance(body, dict) or set(body) != {'revision', 'client_id', 'state', 'warnings'}:
            raise ValueError('客户端迁移确认无效。')
        _revision(body['revision'])
        _key(body['client_id'])
        warnings = body['warnings']
        if (body['state'] not in ('completed', 'partial') or not isinstance(warnings, list)
                or any(not isinstance(item, str) or item not in CLIENT_WARNINGS for item in warnings)
                or len(warnings) != len(set(warnings))
                or (body['state'] == 'completed' and warnings)):
            raise ValueError('客户端迁移确认包含未知状态。')
        with self.lock:
            record = self._read(operation)
            prior = record['client_ack']
            if prior is not None:
                if prior['request'] != body:
                    raise ValueError('此客户端确认已由另一版本或页面完成。')
                return deepcopy(prior['response'])
            if (self._next(record) != 'client_migration'
                    or record['client_revision'] != body['revision']):
                raise ValueError('目标聊天尚未发布或确认已过期。')
            record['stages']['client_migration'].update(state='completed', receipt=deepcopy(body))
            record['revision'] += 1
            response = self._public(record)
            record['client_ack'] = {'request': deepcopy(body), 'response': deepcopy(response)}
            self._save(record)
            return response

    @classmethod
    def _public(cls, record):
        stages, phase = record['stages'], cls._next(record)
        current = stages[phase] if phase else None
        if phase is None:
            state, retry = 'completed', None
        elif current['state'] in ('unknown', 'failed'):
            state = current['state']
            retry = 'check_operation' if state == 'unknown' else None
            if cls._rolled_back(record) and record.get('rollback_fence_released') is not True:
                retry = 'check_operation'
        elif phase == 'client_migration':
            state, retry = phase, 'submit_client_state'
        elif current['state'] == 'submitted':
            state, retry = phase, 'check_operation'
        else:
            state = 'prepared' if phase == 'source_stop' else phase
            retry = 'continue_operation'
        fork = stages['fork']['receipt']
        client = stages['client_migration']['receipt']
        return {'id': record['id'], 'revision': record['revision'],
                'source_conversation_id': record['source_conversation_id'],
                'direction': record['plan']['direction'], 'state': state, 'phase': phase,
                'retry_action': retry, 'git': {'state': stages['git']['state'],
                    **({'rollback': 'completed'} if cls._rolled_back(record) else {})},
                'child': {'conversation_id': fork['conversation_id'] if fork else None,
                          'published': stages['publish']['state'] == 'completed'},
                'migration': {'server': deepcopy(stages['server_migration']['receipt'] or
                                                dict.fromkeys(SERVER_ITEMS, 'pending')),
                              'client': {'state': client['state'] if client else 'pending',
                                         'revision': record['client_revision'],
                                         'warnings': deepcopy(client['warnings']) if client else []}},
                'source_archive': {'state': stages['source_archive']['state']},
                'binding': deepcopy(stages['publish']['receipt']),
                'error': {'phase': phase, 'code': current['error']} if current and current['error'] else None}
