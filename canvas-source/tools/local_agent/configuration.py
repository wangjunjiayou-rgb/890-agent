"""Native validation of owned configuration and immutable execution projections.

Verified installation defaults, the owner desktop document and the registered
project's own .codex file form a bounded projection, not native discovery.
"""
from __future__ import annotations

from contextlib import contextmanager, ExitStack
from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import json
import os
import re
from pathlib import Path
import sys
import threading
import time
from functools import lru_cache

from .custom_file_handlers import CustomFileHandlers, _locks, _locks_guard
from .suggestion_metadata import parse_toml, _parser
from .workspace import ProjectWorkspace, WorkspaceConflict
from . import configuration_requirements as requirements
from . import configuration_layers as layers
from . import configuration_native as native
from . import configuration_profile as profiles

_SUMMARY_READ_SECONDS = .5
_FULL_READ_SECONDS = 2
_summary_slots = {}
_summary_slots_lock = threading.Lock()


@dataclass(frozen=True)
class AdmissionCapture:
    """Backend-only raw source capture; never include this object in a response."""
    owner: str
    project_id: str | None
    revision: str
    defaults: dict = field(repr=False)
    captured: dict = field(repr=False)
    policy: dict = field(repr=False)
    explicit_access_mode: str | None = None
    _seal: str = field(init=False, repr=False)

    def __post_init__(self):
        object.__setattr__(self, '_seal', self._digest())

    def _digest(self):
        def encode(value):
            if isinstance(value, bytes):
                return {'raw_bytes': value.hex()}
            if isinstance(value, Path):
                return {'path': str(value)}
            raise TypeError('Invalid admission capture value')
        raw = json.dumps([self.owner, self.project_id, self.revision, self.defaults, self.explicit_access_mode,
                          self.captured, self.policy], sort_keys=True, ensure_ascii=False,
                         separators=(',', ':'), default=encode).encode('utf-8')
        return hashlib.sha256(raw).hexdigest()

    def verify(self):
        try:
            if self._seal == self._digest():
                return
        except (TypeError, ValueError, UnicodeError):
            pass
        raise WorkspaceConflict('配置受理记录已改变，请重新准备消息。')

OPTIONS = {
    'approval_policy': ['on-request', 'never'],
    'sandbox_mode': ['read-only', 'workspace-write', 'danger-full-access'],
    'sandbox_workspace_write.network_access': [False, True],
    'web_search': ['disabled', 'cached', 'indexed', 'live'],
    'model_verbosity': [None, 'low', 'medium', 'high'],
    'model_reasoning_summary': ['auto', 'concise', 'detailed', 'none'],
}
DEFAULTS = {'approval_policy': 'on-request', 'sandbox_mode': 'read-only',
            'sandbox_workspace_write.network_access': False, 'web_search': 'cached',
            'model_verbosity': None, 'model_reasoning_summary': 'auto'}


@lru_cache(maxsize=1)
def model_catalog():
    return {value['slug']: value for value in json.loads(Path(__file__).with_name(
        'model_catalog_0_157_1.json').read_text(encoding='utf-8'))['models']}


def supported(model):
    result = {key: list(values) for key, values in OPTIONS.items()}
    reasons = {}
    # The pinned Responses Lite executor has no hosted web-search executor.
    # The non-lite 5.5/5.4 path is source-backed and verified on the wire.
    record = model_catalog().get(model, {})
    if model and (record.get('use_responses_lite', True) or record.get('supports_hosted_web_search') is False):
        result['web_search'] = ['disabled']
        reasons['web_search'] = '当前模型没有已验证的联网搜索执行器；可选择关闭，或切换到支持的模型。'
    if model and record.get('support_verbosity') is not True:
        result['model_verbosity'] = [None]
        reasons['model_verbosity'] = '当前模型未声明支持回复详细程度，只能使用模型默认值。'
    if model and record.get('supports_reasoning_summary_parameter') is not True:
        result['model_reasoning_summary'] = ['none']
        reasons['model_reasoning_summary'] = '当前模型未声明支持思考摘要，可选择不请求摘要。'
    return result, reasons


def valid(key, value, *, existing=False):
    if not isinstance(key, str) or key not in OPTIONS:
        return False
    if key == 'sandbox_workspace_write.network_access':
        return type(value) is bool
    return value in OPTIONS[key] or (existing and key == 'approval_policy' and value in ('untrusted', 'on-failure'))


def _values(content):
    return _extract(parse_toml(content))


def _extract(document):
    result, warnings = {}, []
    for key in OPTIONS:
        value = document
        for part in key.split('.'):
            if not isinstance(value, dict):
                warnings.append('配置项 ' + key + ' 的上层格式无效，请修改配置文件。')
                break
            if part not in value:
                break
            value = value[part]
        else:
            if valid(key, value, existing=True):
                result[key] = value
            else:
                warnings.append('配置项 ' + key + ' 的值无效，请修改配置文件。')
    if 'approvals_reviewer' in document:
        try:
            result['approvals_reviewer'] = requirements.canonical_reviewer(document['approvals_reviewer'])
        except ValueError:
            result['approvals_reviewer'] = None
            warnings.append('配置项 approvals_reviewer 的值无效，请修改配置文件。')
    return result, warnings


def replace_value(content, key, value):
    """Use pinned TOML token positions, preserving all unrelated source bytes."""
    parse_toml(content)
    module = _parser('tomli', '2.2.1', 'tomli')
    parser = sys.modules[module.__name__ + '._parser']
    # tomli normalizes CRLF. Map positions back so unrelated text stays exact.
    src, offsets = [], []
    for index, char in enumerate(content):
        if char == '\r' and content[index:index + 2] == '\r\n':
            continue
        src.append(char)
        offsets.append(index)
    offsets.append(len(content))
    src = ''.join(src)
    target = key if isinstance(key, tuple) else tuple(key.split('.'))
    rendered_key = '.'.join(json.dumps(part, ensure_ascii=False) for part in target) if isinstance(key, tuple) else key
    pos, header, section, found, parent_end = int(src.startswith('\ufeff')), (), None, None, None
    parent_parts = 0
    while pos < len(src):
        pos = parser.skip_chars(src, pos, parser.TOML_WS_AND_NEWLINE)
        if pos >= len(src):
            break
        start = pos
        if src[pos] == '#':
            pos = parser.skip_comment(src, pos)
        elif src[pos] == '[':
            array = src[pos:pos + 2] == '[['
            pos, header = parser.parse_key(src, pos + (2 if array else 1))
            pos += 2 if array else 1
            if not array and (header == target[:-1] or isinstance(key, tuple) and header
                    and len(header) < len(target) and target[:len(header)] == header):
                if len(header) >= parent_parts:
                    parent_parts = len(header)
                    parent_end = src.find('\n', pos)
                    parent_end = len(src) if parent_end < 0 else parent_end + 1
            if section is None:
                section = start
            if header == target or (array and target[:len(header)] == header):
                raise ValueError('此配置项使用表或数组格式，请直接编辑配置文件。')
        else:
            equal, local_key = parser.parse_key(src, pos)
            end, _, _ = parser.parse_key_value_pair(src, pos, float, 0)
            full = header + local_key
            if full == target:
                found = (start, parser.skip_chars(src, equal + 1, parser.TOML_WS), end)
            elif len(full) < len(target) and target[:len(full)] == full:
                raise ValueError('此配置使用内联表，请直接编辑配置文件中的对应字段。')
            pos = end
        pos = parser.skip_chars(src, pos, parser.TOML_WS)
        pos = parser.skip_comment(src, pos)
    if found:
        start, begin, end = found
        end_offset = offsets[end]
        if content[max(0, end_offset - 1):end_offset + 1] == '\r\n':
            end_offset -= 1
        if value is None:
            return content[:offsets[start]] + content[end_offset:]
        return content[:offsets[begin]] + json.dumps(value, ensure_ascii=False) + content[end_offset:]
    if value is None:
        return content
    newline = '\r\n' if '\r\n' in content else '\n'
    if parent_end is not None:
        at = offsets[parent_end]
        prefix = content[:at]
        if prefix and not prefix.endswith('\n'):
            prefix += newline
        relative_key = '.'.join(json.dumps(part, ensure_ascii=False) for part in target[parent_parts:]) if isinstance(key, tuple) else target[-1]
        result = prefix + relative_key + ' = ' + json.dumps(value, ensure_ascii=False) + newline + content[at:]
        parse_toml(result)
        return result
    # Dotted keys before all tables do not depend on the last table namespace.
    at = offsets[section] if section is not None else len(content)
    prefix = content[:at]
    if prefix and prefix != '\ufeff' and not prefix.endswith('\n'):
        prefix += newline
    result = prefix + rendered_key + ' = ' + json.dumps(value, ensure_ascii=False) + newline + content[at:]
    parse_toml(result)
    return result


def freeze(values, *, source='configuration', origins=None, reviewer='user', restricted_project=False):
    values = dict(values)
    if set(values) != set(OPTIONS) or any(not valid(k, v, existing=True) for k, v in values.items()):
        raise ValueError('任务配置不完整或包含无效值。')
    if reviewer not in ('user', 'auto_review') or source not in ('configuration', 'explicit', 'legacy'):
        raise ValueError('任务配置来源无效。')
    if type(restricted_project) is not bool:
        raise ValueError('项目配置限制无效。')
    fingerprint = hashlib.sha256(json.dumps([values, reviewer] + (['untrusted'] if restricted_project else []),
                                          sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'version': 1, 'values': values, 'approvals_reviewer': reviewer, 'source': source,
            'origins': origins or {}, 'fingerprint': fingerprint, **({'restricted_project':True} if restricted_project else {})}


def validate_snapshot(value):
    if value is None:
        return None
    if not isinstance(value, dict) or value.get('version') != 1:
        raise ValueError('任务配置快照无效。')
    result = freeze(value.get('values', {}), source=value.get('source'), origins=value.get('origins'),
                    reviewer=value.get('approvals_reviewer'), restricted_project=value.get('restricted_project', False))
    if result != value:
        raise ValueError('任务配置快照已改变。')
    return result


def _preset_values(values, mode):
    values = dict(values)
    values.update(approval_policy='on-request' if mode in ('request_approval', 'auto_review') else 'never',
                  sandbox_mode='danger-full-access' if mode == 'full_access' else 'workspace-write')
    values['sandbox_workspace_write.network_access'] = mode == 'full_access'
    return values


def preset(snapshot, mode):
    value = validate_snapshot(snapshot)
    values = _preset_values(value['values'], mode)
    origins = deepcopy(value['origins'])
    for key in ('approval_policy', 'sandbox_mode', 'sandbox_workspace_write.network_access', 'approvals_reviewer'):
        if key in origins:
            origins[key] = {'scope_id': 'explicit', 'version': None}
    return freeze(values, source='explicit', origins=origins,
                  reviewer='auto_review' if mode == 'auto_review' else 'user', restricted_project=value.get('restricted_project', False))


def validate_model(snapshot, model):
    if snapshot is not None:
        options, reasons = supported(model)
        for key, value in snapshot['values'].items():
            if key in reasons and value not in options[key]:
                raise ValueError(reasons[key] + ' 已保存的 ' + key + '=' + str(value) + ' 未被静默改写。')


def access_mode(snapshot):
    """Compatibility label only; consumers must use the complete frozen tuple."""
    if snapshot['approvals_reviewer'] == 'auto_review':
        return 'auto_review'
    if snapshot['values']['approval_policy'] != 'never':
        return 'request_approval'
    return 'full_access' if snapshot['values']['sandbox_mode'] == 'danger-full-access' else 'workspace_write'


def approval_allowed(task):
    value = task.get('resolved_configuration')
    return (value['values']['approval_policy'] != 'never' if value else
            task.get('access_mode') in ('request_approval', 'auto_review'))


def task_access_mode(task):
    """Resolve host-tool permissions from this turn, including legacy tasks."""
    snapshot = task.get('resolved_configuration')
    return access_mode(snapshot) if snapshot else task.get('access_mode')


class Configuration:
    def __init__(self, service):
        self.service = service
        self.workspace = ProjectWorkspace(service)

    def summary(self, owner, project_id, inherited, model, *, cancel_event=None, pinned_profile=profiles.UNSET, execution=None):
        """All layer discovery/reads share one worker and a 500 ms deadline."""
        deadline = time.monotonic() + _SUMMARY_READ_SECONDS
        from .file_open_with import _directory_identity
        if not valid('model_reasoning_summary', inherited):
            raise ValueError('继承的摘要设置无效。')
        self._context(project_id, model)
        user_root = Path(self.service.directory(owner)).absolute()
        user_identity = _directory_identity(user_root) if user_root.exists() else None
        if execution is not None:
            layers.verify_execution_context(self.service, owner, execution)
        initial = {'grants': [layers._grant(self.service.project_store(owner).get(project_id), self.service)]
                   if project_id and execution is None else []}
        with _summary_slots_lock:
            slot = _summary_slots.setdefault(os.path.normcase(str(user_root)), threading.BoundedSemaphore(1))
        stopped, done, result = threading.Event(), threading.Event(), {}

        def cancelled():
            return stopped.is_set() or (cancel_event is not None and cancel_event.is_set())

        def read():
            try:
                from types import SimpleNamespace
                cancel = SimpleNamespace(is_set=cancelled, wait=stopped.wait)
                value, origin = inherited, None
                with native.helper.prepare_summary(self.service.root, deadline=deadline, cancel_event=cancel) as prepared, \
                        native.capture(self.service.root, deadline=deadline, cancel_event=cancel) as source:
                    system = source['_pure_system']
                    captured = layers.capture(self.service, owner, project_id, system.get('project_root_markers'),
                        cancel_event=cancel, on_discovered=lambda context: result.update(authorization=context),
                        pinned_profile=pinned_profile, execution=execution)
                    layers.bind_hook_project_trust(captured, system.get('config_raw', {}))
                    if captured['marker_error']:
                        raise ValueError('项目标记配置无效。')
                    evaluated = native.evaluate_captured(self.service.root, source, captured['documents'],
                        deadline=deadline, cancel_event=cancel, prepared=prepared)
                    if cancelled():
                        return
                    key = 'model_reasoning_summary'
                    if evaluated['present'][key]:
                        value = evaluated['projection'][key]
                        index = evaluated['origins'][key]
                        if index == 0:
                            origin = {'scope_id': 'system', 'scope_version': evaluated['policy']['system_config_revision']}
                        elif index is not None:
                            item = captured['documents'][index - 1]
                            origin = {'scope_id': item['id'], 'scope_version': item['current']['revision']}
                        else:
                            origin = {'scope_id': 'effective', 'scope_version': layers.digest(captured['stamp'])}
                    if not valid(key, value):
                        raise ValueError('摘要设置无效。')
                    layers.verify(self.service, owner, project_id, captured, system.get('project_root_markers'),
                                  cancel_event=cancel, execution=execution)
                    if time.monotonic() >= deadline:
                        raise TimeoutError()
                    result['decision'] = {'version': 1, 'value': value, 'source': 'configured' if origin else 'inherited', **(origin or {})}
            except TimeoutError:
                result['decision'] = {'version': 1, 'value': None, 'source': 'read_timeout'}
            except WorkspaceConflict as error:
                result['scope_error'] = error
            except Exception:
                result['decision'] = {'version': 1, 'value': None, 'source': 'read_failed'}
            finally:
                slot.release()
                done.set()

        if cancel_event is not None and cancel_event.is_set():
            raise InterruptedError('任务已停止。')
        if slot.acquire(blocking=False):
            try:
                threading.Thread(target=read, name='890-summary-read', daemon=True).start()
            except BaseException:
                slot.release()
                raise
            completed = done.wait(max(0, deadline - time.monotonic()))
        else:
            completed = False
        stopped.set()
        # No document lock/read is needed for a timed-out worker's authorization.
        if execution is not None:
            layers.verify_execution_context(self.service, owner, execution)
        else:
            layers.verify_grants(self.service, owner, initial)
            if result.get('authorization'):
                layers.verify_grants(self.service, owner, result['authorization'])
        if (_directory_identity(user_root) if user_root.exists() else None) != user_identity:
            raise WorkspaceConflict('摘要读取期间用户目录身份已改变。')
        if cancel_event is not None and cancel_event.is_set():
            raise InterruptedError('任务已停止。')
        if completed and result.get('scope_error'):
            raise result['scope_error']
        decision = result.get('decision') if completed else {'version': 1, 'value': None, 'source': 'read_timeout'}
        if not decision:
            raise InterruptedError('任务已停止。')
        if decision['value'] is not None:
            options, reasons = supported(model)
            if decision['value'] not in options['model_reasoning_summary']:
                raise ValueError(reasons['model_reasoning_summary'])
        return decision

    def _version(self, owner, scope_id, document, current, project_id, policy_revision=None):
        return layers.digest([owner, project_id, scope_id, document.configuration_stamp, policy_revision])

    def _capture(self, owner, project_id, policy, *, pinned_profile=profiles.UNSET):
        system_markers = policy.get('system_project_root_markers') if policy else []
        snapshot = layers.capture(self.service, owner, project_id, system_markers, pinned_profile=pinned_profile)
        layers.verify(self.service, owner, project_id, snapshot, system_markers)
        layers.bind_hook_project_trust(snapshot, (policy or {}).get('_pure_system', {}).get('config_raw', {}))
        return snapshot

    def _requirements(self, owner):
        reader = getattr(self.service, 'configuration_requirements', None)
        if not callable(reader):
            raise requirements.RequirementsUnavailable('安装策略读取器不可用，请稍后重新读取。')
        return reader(owner)

    def _verify_requirements(self, snapshot):
        verifier = getattr(self.service, 'verify_configuration_requirements', None)
        if not callable(verifier):
            raise requirements.RequirementsUnavailable('安装策略复核器不可用，请重新读取。')
        verifier(snapshot)

    def _read_policy(self, owner, policy=None):
        """GET and fixed-file repair use the same unavailable-policy identity."""
        try:
            policy = self._requirements(owner) if policy is None else policy
            return policy, None
        except TimeoutError:
            return None, '安装策略读取超时，请重新读取。'
        except requirements.RequirementsUnavailable as error:
            return None, str(error)

    @staticmethod
    def _context(project_id=None, model=None):
        for label, value in (('项目', project_id), ('模型', model)):
            if value is not None and (not isinstance(value, str) or not value or len(value) > 200 or '\0' in value):
                raise ValueError(label + '标识无效。')

    @classmethod
    def _request(cls, data):
        cls._context(data.get('project_id'), data.get('model'))
        if (not isinstance(data.get('scope_id'), str) or not data['scope_id'] or len(data['scope_id']) > 220
                or not isinstance(data.get('version'), str) or not re.fullmatch('[0-9a-f]{64}', data['version'])):
            raise ValueError('配置范围或版本无效。')

    @contextmanager
    def document(self, owner, scope_id, project_id=None, *, snapshot=None, policy=None):
        from .file_open_with import _directory_grant
        from .artifact_access import open_registered_file
        snapshot = snapshot or self._capture(owner, project_id, policy)
        selected = next((item for item in snapshot['documents'] if item['id'] == scope_id), None)
        if scope_id == 'user-base':
            raise ValueError('User 操作必须指向当前选中的配置文件。')
        if selected is None:
            if re.fullmatch(r'project-layer:[0-9a-f]{64}', scope_id):
                raise WorkspaceConflict('项目配置层已不在当前授权范围，请重新读取。')
            raise ValueError('配置范围不属于当前项目。')
        document = CustomFileHandlers(selected['root'])
        document.path = selected['path']
        with _locks_guard:
            locks = [_locks.setdefault(path, threading.RLock()) for path in sorted(
                {os.path.normcase(str(item['path'])) for item in snapshot['documents']})]
            document.lock = _locks[os.path.normcase(str(document.path))]
        with ExitStack() as stack:
            for lock in locks:
                stack.enter_context(lock)
            profile = snapshot['profile']
            stack.enter_context(profiles._lock(Path(profile['directory'])))
            if profile['selection'] is not None and profile['selection']['exists']:
                stack.enter_context(open_registered_file(Path(profile['selection']['path']), profile['selection']['identity']))
            for item in snapshot['documents']:
                if item['root'].exists():
                    stack.enter_context(_directory_grant(item['root']))
                if item['id'] != scope_id and item['current']['identity'] is not None:
                    stack.enter_context(open_registered_file(item['path'], item['current']['identity']['identity']))
            layers.verify(self.service, owner, project_id, snapshot,
                          policy.get('system_project_root_markers') if policy else [])
            document.configuration_stamp = snapshot['stamp']
            yield document
            layers.verify_grants(self.service, owner, snapshot)

    def read(self, owner, project_id=None, model=None, *, policy=None, explicit_access_mode=None,
             pinned_profile=profiles.UNSET, _captured=None):
        self._context(project_id, model)
        scopes, warnings = [], []
        policy, policy_error = self._read_policy(owner, policy)
        configured_reviewer = None
        reviewer_invalid = False
        reviewer_origin = {'scope_id': 'default', 'version': None}
        if policy is not None:
            policy_status = {'state': 'ready', 'revision': policy['revision'],
                'source': 'native-installation-policy', 'unsupported_fields': policy.get('unsupported_fields', [])}
        else:
            policy_status = {'state': 'unavailable', 'revision': None, 'source': 'native-installation-policy',
                             'message': policy_error, 'unsupported_fields': []}
            warnings.append(policy_error)
        captured = (_captured if _captured is not None else
                    self._capture(owner, project_id, policy, pinned_profile=pinned_profile))
        configuration_revision = layers.digest([captured['stamp'], policy_status['revision']])
        versions = {item['id']: layers.digest([owner, project_id, item['id'], captured['stamp'], policy_status['revision']])
                    for item in captured['documents']}
        if captured['marker_error']:
            warnings.append('项目标记配置无效，请直接编辑 User 配置文件。')
        for item in reversed(captured['documents']):
            scope_id, current = item['id'], item['current']
            try:
                values, _ = _extract(parse_toml(current['content']))
                errors = []
            except ValueError:
                values, errors = {}, ['配置 TOML 语法无效，请直接编辑配置文件。']
                reviewer_invalid = True
            scope_reviewer = values.pop('approvals_reviewer', None)
            warnings.extend(errors)
            if scope_id == 'user-base':
                continue
            scopes.append({'id': scope_id, 'kind': 'user' if scope_id == 'user' else 'project',
                'label': 'User' if scope_id == 'user' else item['root'].name, 'file_path': current['config_path'],
                'version': versions[scope_id],
                'values': values, 'approvals_reviewer': scope_reviewer, 'writable': policy is not None, 'openable': True,
                'disabled_reason': None if policy is not None else policy_status['message']})
        values = dict(DEFAULTS)
        origins = {key: {'scope_id': 'default', 'version': None} for key in OPTIONS}
        explicit = self._explicit_permissions(explicit_access_mode)
        native_validated = False
        chat_defaults = {'values': {'model': None, 'model_reasoning_effort': None},
                         'present': {'model': False, 'model_reasoning_effort': False}, 'origins': {}}
        if policy is not None and not warnings:
            try:
                evaluated = native.evaluate(self.service.root, policy, captured['documents'],
                    explicit=explicit, deadline=time.monotonic() + _FULL_READ_SECONDS)
                layers.verify(self.service, owner, project_id, captured, policy.get('system_project_root_markers'))
                source_origins = [{'scope_id': 'system', 'version': policy['system_config_revision']},
                    *[{'scope_id': item['id'], 'version': versions[item['id']]} for item in captured['documents']]]
                if explicit is not None:
                    source_origins.append({'scope_id': 'explicit', 'version': None})
                chat_defaults = deepcopy(evaluated['chat_defaults'])
                chat_defaults['origins'] = {key: dict(source_origins[index]) if index is not None else None
                                           for key, index in chat_defaults['origins'].items()}
                for key in (*OPTIONS, 'approvals_reviewer'):
                    if not evaluated['present'][key]:
                        continue
                    index = evaluated['origins'][key]
                    origin = (dict(source_origins[index]) if index is not None else
                              {'scope_id': 'effective', 'version': configuration_revision})
                    value = evaluated['projection'][key]
                    if key == 'approvals_reviewer':
                        configured_reviewer = requirements.canonical_reviewer(value)
                        reviewer_origin = origin
                    elif valid(key, value, existing=True):
                        values[key], origins[key] = value, origin
                    else:
                        raise ValueError('完整配置有效，但当前控件尚不支持其中的配置值。')
                native_validated = True
            except WorkspaceConflict:
                raise
            except TimeoutError:
                warnings.append('完整配置读取超时，请重新读取。')
            except (requirements.RequirementsUnavailable, ValueError) as error:
                warnings.append(str(error))
        options, reasons = supported(model)
        if origins['web_search']['scope_id'] == 'default':
            values['web_search'] = 'disabled' if reasons.get('web_search') else 'cached'
        if reasons.get('model_reasoning_summary') and origins['model_reasoning_summary']['scope_id'] == 'default':
            values['model_reasoning_summary'] = 'none'
        reviewer, adjustments = None, []
        if policy is not None and not warnings:
            try:
                resolved = requirements.default_values(policy, values, explicit_permissions=explicit_access_mode is not None)
                if not reviewer_invalid:
                    effective_reviewer = (configured_reviewer if explicit_access_mode is not None else
                                          requirements.default_reviewer(policy, configured_reviewer))
                    adjustment = None
                    if configured_reviewer is not None and configured_reviewer != effective_reviewer:
                        adjustment = {'requested': configured_reviewer, 'effective': effective_reviewer,
                            'reason': 'installation_requirement', 'requirements_revision': policy['revision'],
                            'message': '配置的审批审核者已按安装策略调整；配置文件未被改写。'}
                    reviewer = {'value': effective_reviewer, 'configured_value': configured_reviewer,
                                'origin': reviewer_origin, 'adjustment': adjustment}
                labels = {'approval_policy': '审批方式', 'sandbox_mode': '隔离模式', 'web_search': '联网搜索方式'}
                for key, label in labels.items():
                    if resolved[key] != values[key] and origins[key]['scope_id'] != 'default':
                        adjustments.append({'key': key, 'requested': values[key], 'effective': resolved[key],
                            'origin': dict(origins[key]), 'reason': 'installation_requirement',
                            'requirements_revision': policy['revision'],
                            'message': '配置的' + label + '已按安装策略调整；配置文件未被改写。'})
                if reviewer and reviewer['adjustment'] is not None:
                    adjustments.insert(1 if adjustments and adjustments[0]['key'] == 'approval_policy' else 0,
                        {'key': 'approvals_reviewer', 'origin': dict(reviewer_origin), **reviewer['adjustment']})
                values = resolved
            except ValueError as error:
                warnings.append(str(error))
        from .ultra_execution import source_allows, new_permissions
        return {'permission_context': new_permissions(policy, captured['documents'], values, reviewer['value'], explicit_access_mode) if native_validated and not warnings else None,
                'collaboration_source_allowed': bool(native_validated and not warnings and source_allows(policy, captured['documents'])),
                'project_id': project_id, 'model': model, 'selected_scope_id': scopes[0]['id'],
                **({'restricted_project':True} if captured.get('restricted_project') else {}),
                'configuration_revision': configuration_revision,
                'chat_defaults': {**chat_defaults, 'revision': configuration_revision,
                    'profile': captured['profile']['name'],
                    'selection_revision': captured['profile']['selection']['revision']
                                          if captured['profile']['selection'] else None,
                    'user_scope': {'id': 'user', 'version': versions['user'],
                        'file_path': next(item['current']['config_path'] for item in captured['documents'] if item['id'] == 'user')},
                    'usable': native_validated and not warnings,
                    'message': '；'.join(warnings) if warnings else None},
                'scopes': scopes, 'effective': values, 'origins': origins, 'reviewer': reviewer, 'adjustments': adjustments,
                'requirements': requirements.public(policy) if policy is not None else None,
                'requirements_status': policy_status,
                'supported': options, 'unsupported_reasons': reasons, 'warnings': warnings,
                'coverage': {'source': '890-owned-projection', 'personal_codex': False,
                             'native_full_validation': native_validated,
                             'machine_layers': False, 'system_defaults': policy is not None,
                             'project_ancestors': True, 'project_boundary': 'authorized-registration',
                             'project_layers_complete': captured['marker_error'] is None,
                             'user_profile': captured['profile']['name'],
                             'native_project_discovery_isolated': False}}

    @staticmethod
    def _resolved(result, model, policy, explicit_access_mode):
        if result['requirements_status']['state'] != 'ready':
            raise requirements.RequirementsUnavailable(result['requirements_status']['message'])
        if result['warnings']:
            raise ValueError('；'.join(result['warnings']))
        reviewer = result['reviewer']
        origins = deepcopy(result['origins'])
        origins['approvals_reviewer'] = {**reviewer['origin'], **(
            {'adjustment': deepcopy(reviewer['adjustment'])} if reviewer['adjustment'] is not None else {})}
        for adjustment in result['adjustments']:
            if adjustment['key'] != 'approvals_reviewer':
                origins[adjustment['key']]['adjustment'] = deepcopy(adjustment)
        value = freeze(result['effective'], origins=origins, reviewer=reviewer['value'],
                       restricted_project=result.get('restricted_project', False))
        if explicit_access_mode is not None:
            value = preset(value, explicit_access_mode)
        validate_model(value, model)
        requirements.validate_execution(policy, value, 'workspace_write', 'execute')
        return value

    @staticmethod
    def _explicit_permissions(mode):
        if mode is None:
            return None
        explicit = _preset_values({}, mode)
        explicit['approvals_reviewer'] = 'auto_review' if mode == 'auto_review' else 'user'
        return '\n'.join(key + '=' + json.dumps(value, ensure_ascii=False) for key, value in explicit.items()) + '\n'

    def capture_admission(self, owner, project_id, expected_revision, *, policy=None, explicit_access_mode=None):
        """Bind defaults and later bundle inputs to one verified raw capture."""
        if not isinstance(expected_revision, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_revision):
            raise ValueError('默认配置版本无效。')
        self._context(project_id, None)
        policy = self._requirements(owner) if policy is None else policy
        captured = self._capture(owner, project_id, policy)
        revision = layers.digest([captured['stamp'], policy['revision']])
        if revision != expected_revision:
            raise WorkspaceConflict('默认配置已改变，请重新读取后发送。')
        if captured['marker_error']:
            raise ValueError('项目标记配置无效，请直接编辑 User 配置文件。')
        # Model intent is independent of the six UI controls. Their execution
        # checks run with the chosen model and explicit permissions below.
        evaluated = native.evaluate(self.service.root, policy, captured['documents'],
            explicit=self._explicit_permissions(explicit_access_mode), deadline=time.monotonic() + 2)
        layers.verify(self.service, owner, project_id, captured, policy.get('system_project_root_markers'))
        defaults = {**deepcopy(evaluated['chat_defaults']), 'revision': revision,
                    'profile': captured['profile']['name']}
        return AdmissionCapture(owner, project_id, revision, defaults,
                                deepcopy(captured), deepcopy(policy), explicit_access_mode)

    def resolve_admission(self, admission, model, *, explicit_access_mode=None):
        """Validate the chosen model without recapturing different source bytes."""
        if not isinstance(admission, AdmissionCapture):
            raise ValueError('配置受理记录无效。')
        admission.verify()
        if admission.explicit_access_mode is not None:
            if explicit_access_mode not in (None, admission.explicit_access_mode):
                raise WorkspaceConflict('配置受理时的权限选择已改变。')
            explicit_access_mode = admission.explicit_access_mode
        result = self.read(admission.owner, admission.project_id, model, policy=admission.policy,
            explicit_access_mode=explicit_access_mode, _captured=admission.captured)
        admission.verify()
        if result['configuration_revision'] != admission.revision:
            raise WorkspaceConflict('配置受理记录已改变，请重新准备消息。')
        return self._resolved(result, model, admission.policy, explicit_access_mode)

    def verify_admission(self, admission):
        if not isinstance(admission, AdmissionCapture):
            raise ValueError('配置受理记录无效。')
        admission.verify()
        native.verify_policy(self.service.root, admission.policy)
        layers.verify(self.service, admission.owner, admission.project_id, admission.captured,
                      admission.policy.get('system_project_root_markers'))
        admission.verify()

    def admission_bundle_spec(self, admission, *, cwd, session_flags, launcher_identity,
                              resource_mode=None, host_provider=None, host_resources=None, model_catalog_bytes=None,
                              runtime_root=None, workspace_target=None, hooks_purpose=None):
        """Build immutable inputs from this capture; no files or processes created."""
        from . import configuration_bundle as bundle
        self.verify_admission(admission)
        captured = admission.captured
        project_layers = [{'dot_codex_folder': str(item['path'].parent),
            'content': item['current']['content'], 'enabled': item.get('enabled', True)}
            for item in captured['documents'] if item['id'] not in {'user', 'user-base'}]
        if workspace_target is not None:
            from .automation_workspace import AutomationTarget
            if not isinstance(workspace_target, AutomationTarget):
                raise WorkspaceConflict('工作区配置映射缺少原操作证明。')
            project_layers = workspace_target.project_layers(admission, cwd)
        elif captured['cwd'] is not None and Path(cwd) != Path(captured['cwd']):
            raise WorkspaceConflict('配置受理工作目录已改变。')
        profile = captured['profile']
        if admission.explicit_access_mode is not None:
            try:
                actual, _ = _extract(parse_toml('\n'.join(session_flags)))
                expected, _ = _extract(parse_toml(self._explicit_permissions(admission.explicit_access_mode)))
                if any(actual.get(key) != value for key, value in expected.items()):
                    raise ValueError()
            except (TypeError, ValueError):
                raise ValueError('原生启动覆盖与已受理的权限选择不一致。') from None
        hooks = None
        if hooks_purpose is not None:
            from .configuration_hooks import admission_for_capture, captured_session_flags
            from .configuration_launcher import _release_for
            selected = _release_for(launcher_identity, compatible_successor=True)
            hooks = admission_for_capture(admission, purpose=hooks_purpose, project_layers=project_layers,
                candidate_sha256=selected['sha256'], allow_mcp_tools=True, allow_plugin_mcp=True,
                allow_managed_mcp=True)
            session_flags = captured_session_flags(session_flags)
        spec = bundle.make_spec(cwd=cwd, user_source_dir=Path(profile['base']['path']).parent,
            base_bytes=profile['base']['raw'], profile=profile['name'],
            profile_bytes=profile['profile']['raw'] if profile['profile'] else None,
            project_layers=project_layers,
            session_flags=session_flags, launcher_identity=launcher_identity,
            selection_identity=admission.revision, resource_mode=resource_mode,
            host_provider=host_provider, host_resources=host_resources, model_catalog_bytes=model_catalog_bytes,
            runtime_root=runtime_root, hooks_user_toml=hooks)
        admission.verify()
        return spec

    def resolve(self, owner, project_id, model, *, policy=None, explicit_access_mode=None, grant_context=None):
        policy = self._requirements(owner) if policy is None else policy
        result = self.read(owner, project_id, model, policy=policy, explicit_access_mode=explicit_access_mode)
        value = self._resolved(result, model, policy, explicit_access_mode)
        if grant_context is not None:
            captured = self._capture(owner, project_id, policy)
            if layers.digest([captured['stamp'], policy['revision']]) != result['configuration_revision']:
                raise WorkspaceConflict('配置来源在准备期间已改变，请重新提交。')
            grant_context.update(version=1, grants=deepcopy(captured['grants']), profile=captured['profile']['name'])
        return value

    def write(self, owner, data):
        if not isinstance(data, dict) or set(data) - {'project_id', 'scope_id', 'version', 'key', 'value', 'model'} or not {'scope_id', 'version', 'key', 'value'} <= set(data):
            raise ValueError('配置保存字段无效。')
        self._request(data)
        key, value = data['key'], data['value']
        if not isinstance(key, str) or key not in OPTIONS or (value is not None and not valid(key, value)):
            raise ValueError('配置值无效。')
        project_id = data.get('project_id') or None
        policy = self._requirements(owner)
        if value is not None:
            requirements.validate_value(policy, key, value)
        captured = self._capture(owner, project_id, policy)
        candidate = None
        if data['scope_id'] == 'user':
            selected = next(item for item in captured['documents'] if item['id'] == 'user')
            expected_version = layers.digest([owner, project_id, 'user', captured['stamp'], policy['revision']])
            if expected_version != data['version']:
                raise WorkspaceConflict('配置已改变，请重新读取后保存。')
            candidate = replace_value(selected['current']['content'], key, value)
            if selected.get('profile') is None:
                validator = getattr(self.service, 'validate_user_configuration', None)
                if not callable(validator):
                    raise requirements.RequirementsUnavailable('用户配置校验器不可用，原文件未修改。')
                validator(owner, candidate, policy)
            else:
                documents = deepcopy([item for item in captured['documents'] if item.get('kind') == 'user'])
                next(item for item in documents if item['id'] == 'user')['current']['content'] = candidate
                native.validate_user_write(self.service.root, policy, documents, selected['current']['content'],
                                           deadline=time.monotonic() + 2)
        with self.document(owner, data['scope_id'], project_id, snapshot=captured, policy=policy) as document:
            current = document.read()
            if self._version(owner, data['scope_id'], document, current, project_id, policy['revision']) != data['version']:
                raise WorkspaceConflict('配置已改变，请重新读取后保存。')
            content = replace_value(current['content'], key, value)
            if candidate is not None and content != candidate:
                raise WorkspaceConflict('用户配置在校验期间已改变，请重新读取后保存。')
            self._verify_requirements(policy)
            layers.verify(self.service, owner, project_id, captured, policy.get('system_project_root_markers'))
            saved = document.write(content, current['revision'])
            document.configuration_stamp = self._capture(owner, project_id, policy)['stamp']
            version = self._version(owner, data['scope_id'], document, saved, project_id, policy['revision'])
        response = {'saved': True, 'status': 'ok', 'scope_id': data['scope_id'], 'version': version}
        try:
            response['configuration'] = self.read(owner, project_id, data.get('model'))
            scope_ids = [scope['id'] for scope in response['configuration']['scopes']]
            origin = response['configuration']['origins'][key]['scope_id']
            if origin in scope_ids[:scope_ids.index(data['scope_id'])]:
                response['status'] = 'okOverridden'
        except Exception:
            response['refresh_error'] = '配置已保存；重新读取失败，请刷新设置。'
        return response

    def write_chat_defaults(self, owner, data):
        """Atomically save the two existing composer defaults to active User."""
        if (not isinstance(data, dict) or set(data) - {'project_id', 'scope_id', 'version', 'model', 'model_reasoning_effort'}
                or not {'scope_id', 'version', 'model', 'model_reasoning_effort'} <= set(data)
                or data['scope_id'] != 'user'):
            raise ValueError('默认模型保存字段无效。')
        self._request(data)
        if not isinstance(data['model'], str) or not data['model'].strip():
            raise ValueError('默认模型无效。')
        effort = data['model_reasoning_effort']
        if effort is not None and (not isinstance(effort, str) or not effort or len(effort) > 200 or '\0' in effort):
            raise ValueError('默认思考强度无效。')
        project_id = data.get('project_id') or None
        policy = self._requirements(owner)
        captured = self._capture(owner, project_id, policy)
        selected = next(item for item in captured['documents'] if item['id'] == 'user')
        expected = layers.digest([owner, project_id, 'user', captured['stamp'], policy['revision']])
        if data['version'] != expected:
            raise WorkspaceConflict('默认配置已改变，请重新读取后保存。')
        candidate = replace_value(selected['current']['content'], 'model', data['model'])
        candidate = replace_value(candidate, 'model_reasoning_effort', effort)
        documents = deepcopy([item for item in captured['documents'] if item.get('kind') == 'user'])
        next(item for item in documents if item['id'] == 'user')['current']['content'] = candidate
        native.validate_user_write(self.service.root, policy, documents, selected['current']['content'],
                                   deadline=time.monotonic() + 2)
        with self.document(owner, 'user', project_id, snapshot=captured, policy=policy) as document:
            current = document.read()
            self._verify_requirements(policy)
            layers.verify(self.service, owner, project_id, captured, policy.get('system_project_root_markers'))
            saved = document.write(candidate, current['revision'])
            document.configuration_stamp = self._capture(owner, project_id, policy)['stamp']
            version = self._version(owner, 'user', document, saved, project_id, policy['revision'])
        response = {'saved': True, 'status': 'ok', 'scope_id': 'user', 'version': version}
        try:
            response['configuration'] = self.read(owner, project_id, data['model'])
            state = response['configuration']
            higher = {scope['id'] for scope in state['scopes'][:next(
                index for index, scope in enumerate(state['scopes']) if scope['id'] == 'user')]}
            if any((origin or {}).get('scope_id') in higher for origin in state['chat_defaults']['origins'].values()):
                response['status'] = 'okOverridden'
        except Exception:
            response['refresh_error'] = '默认配置已保存；重新读取失败，请刷新设置。'
        return response

    def open(self, owner, data):
        from .file_open_with import FileOpenWith, available, dispatch, spawn_custom
        from .artifact_access import open_registered_file, file_identity
        if not isinstance(data, dict) or set(data) - {'project_id', 'scope_id', 'version', 'target_id', 'target_revision'} or not {'scope_id', 'version', 'target_id'} <= set(data):
            raise ValueError('打开配置字段无效。')
        self._request(data)
        if not isinstance(data.get('target_id'), str) or not data['target_id']:
            raise ValueError('应用标识无效。')
        if not available():
            raise ValueError('当前系统不支持本机应用操作。')
        policy, _ = self._read_policy(owner)
        opener, operation = FileOpenWith(self.workspace), None
        project_id = data.get('project_id') or None
        captured = self._capture(owner, project_id, policy)
        system_markers = policy.get('system_project_root_markers') if policy else []
        with self.document(owner, data['scope_id'], project_id, snapshot=captured, policy=policy) as document:
            current = document.read()
            if self._version(owner, data['scope_id'], document, current, data.get('project_id'),
                             policy['revision'] if policy else None) != data['version']:
                raise WorkspaceConflict('配置已改变，请重新读取后打开。')
            with opener._selection(owner, data) as (target, _):
                if policy is not None:
                    self._verify_requirements(policy)
                layers.verify(self.service, owner, project_id, captured, system_markers)
                ensured = document.ensure()
                identity = file_identity(document.path.stat())
                with open_registered_file(document.path, identity) as stream:
                    # An editor or a replaced file between ensure and the pin
                    # must not be accepted as our authorized creation.
                    ensured_bytes = ensured['content'].encode('utf-8')
                    if stream.read(len(ensured_bytes) + 1) != ensured_bytes:
                        raise WorkspaceConflict('打开前配置文件已改变，请重新读取。')
                    if policy is not None:
                        self._verify_requirements(policy)
                    layers.verify_grants(self.service, owner, captured)
                    after = self._capture(owner, project_id, policy)
                    expected = deepcopy(captured['stamp'])
                    # Creating only the selected fixed file is an explicit Open
                    # side effect; it must not hide a concurrent ancestor edit.
                    if not current['exists']:
                        selected = next(item for item in after['documents'] if item['id'] == data['scope_id'])
                        if (selected['current']['revision'] != ensured['revision']
                                or selected['current']['identity'] != {'kind': 'file', 'identity': identity}):
                            raise WorkspaceConflict('打开前配置文件已改变，请重新读取。')
                        expected['documents'] = [next(value for value in after['stamp']['documents'] if value[0] == item[0])
                            if item[0] == data['scope_id'] else item for item in expected['documents']]
                    expected['trace'] = [next((value for value in after['stamp']['trace'] if value[0] == item[0]), item)
                        if item[0] == str(document.path.parent) else item for item in expected['trace']]
                    expected['profile']['directories'] = [
                        next(value for value in after['stamp']['profile']['directories'] if value[0] == item[0])
                        if item[1] is None and item[0] in (os.path.normcase(str(document.path.parent)),
                                                        os.path.normcase(str(document.path.parent.parent))) else item
                        for item in expected['profile']['directories']]
                    if expected != after['stamp']:
                        raise WorkspaceConflict('打开前配置层已改变，请重新读取。')
                    if target['id'].startswith('custom:'):
                        operation = spawn_custom(target, document.path)
                    else:
                        dispatch(target, document.path)
                path = str(document.path)
        opener._finish_custom(operation)
        return {'state': 'completed' if operation else 'requested', 'target_id': target['id'],
                'config_path': path, 'message': '已提交配置文件打开请求。'}
