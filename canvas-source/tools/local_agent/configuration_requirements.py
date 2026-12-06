"""Typed, non-sensitive configuration-requirement projection and validation.

This module does not discover policy files or launch a runtime. The complete
native response remains internal: its four public lists are not the complete
set of constraints enforced by Codex.
"""
from __future__ import annotations

import hashlib
import json
from copy import deepcopy


FIELDS = {
    'approval_policy': 'allowedApprovalPolicies',
    'sandbox_mode': 'allowedSandboxModes',
    'web_search': 'allowedWebSearchModes',
    'approvals_reviewer': 'allowedApprovalsReviewers',
}
_ENUMS = {
    'allowedApprovalPolicies': {'untrusted', 'on-request', 'never'},
    'allowedSandboxModes': {'read-only', 'workspace-write', 'danger-full-access'},
    'allowedWebSearchModes': {'disabled', 'cached', 'indexed', 'live'},
    'allowedApprovalsReviewers': {'user', 'auto_review'},
}
_GRANULAR_REQUIRED = {'sandbox_approval', 'rules', 'mcp_elicitations'}
_GRANULAR_OPTIONAL = {'skill_approval', 'request_permissions'}


class RequirementsUnavailable(RuntimeError):
    """Installation policy could not be established; never means absent."""


def normalize(response):
    """Detach the exact response and digest all fields, including private ones."""
    if not isinstance(response, dict) or set(response) != {'requirements'}:
        raise ValueError('原生安装策略响应格式无效。')
    raw = response['requirements']
    if raw is not None and not isinstance(raw, dict):
        raise ValueError('原生安装策略内容格式无效。')
    encoded = json.dumps(raw, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    if len(encoded) > 1024 * 1024:
        raise ValueError('原生安装策略响应超过读取限制。')
    value = json.loads(encoded)
    for field, enum in _ENUMS.items():
        options = (value or {}).get(field)
        if options is None:
            continue
        if not isinstance(options, list):
            raise ValueError('原生安装策略选项格式无效。')
        for item in options:
            if isinstance(item, str) and item in enum:
                continue
            if (field == 'allowedApprovalPolicies' and isinstance(item, dict) and set(item) == {'granular'}
                    and isinstance(item['granular'], dict)
                    and _GRANULAR_REQUIRED <= set(item['granular']) <= _GRANULAR_REQUIRED | _GRANULAR_OPTIONAL
                    and all(type(flag) is bool for flag in item['granular'].values())):
                continue
            raise ValueError('原生安装策略包含不支持的选项格式。')
        if field in ('allowedApprovalPolicies', 'allowedApprovalsReviewers') and not options:
            raise ValueError('原生安装策略的审批或审核者列表不能为空。')
        if field == 'allowedSandboxModes' and 'read-only' not in options:
            raise ValueError('原生安装策略必须允许默认的只读隔离模式。')
    return {'requirements': value, 'revision': hashlib.sha256(encoded).hexdigest()}


def public(snapshot):
    raw = snapshot['requirements']
    if raw is None:
        return None
    return {field: deepcopy(raw.get(field)) for field in FIELDS.values()}


def allowed(snapshot, key):
    options = (snapshot['requirements'] or {}).get(FIELDS[key])
    if options is None:
        return None
    # The pinned native API mapper and the desktop selector always permit off.
    return options + ['disabled'] if key == 'web_search' and 'disabled' not in options else options


def validate_value(snapshot, key, value):
    if key not in FIELDS:
        return
    options = allowed(snapshot, key)
    if options is not None and value not in options:
        raise ValueError('安装策略不允许 ' + key + ' 的当前值；请重新读取配置并选择允许的设置。')


def default_values(snapshot, values, *, explicit_permissions=False):
    """Resolve new ordinary defaults, never mutate files or admitted snapshots."""
    values = dict(values)
    requested_sandbox = values['sandbox_mode']
    for key in ('approval_policy', 'sandbox_mode', 'web_search'):
        options = allowed(snapshot, key)
        requested = 'on-request' if key == 'approval_policy' and values[key] == 'on-failure' else values[key]
        if options is None or (explicit_permissions and key in ('approval_policy', 'sandbox_mode')) or requested in options:
            continue
        if key == 'approval_policy':
            if not options or not isinstance(options[0], str):
                raise ValueError('安装策略没有当前配置控件支持的默认审批方式。')
            values[key] = options[0]
        elif key == 'sandbox_mode':
            if 'read-only' not in options:
                raise ValueError('安装策略没有允许原生默认的只读隔离模式。')
            values[key] = 'read-only'
        else:
            values[key] = next(mode for mode in ('cached', 'indexed', 'live', 'disabled') if mode in options)
    if (requested_sandbox == 'danger-full-access' and values['sandbox_mode'] == 'read-only'
            and values['approval_policy'] == 'never'):
        raise ValueError('安装策略将完整访问回退为只读时，审批方式不能为 never；请选择允许的隔离模式或审批方式。')
    return values


def canonical_reviewer(value):
    if not isinstance(value, str) or value not in ('user', 'auto_review', 'guardian_subagent'):
        raise ValueError('审批审核者配置无效。')
    return 'auto_review' if value == 'guardian_subagent' else value


def default_reviewer(snapshot, configured=None):
    requested = canonical_reviewer(configured) if configured is not None else 'user'
    options = allowed(snapshot, 'approvals_reviewer')
    if options is None or requested in options:
        return requested
    if not options:
        raise ValueError('安装策略没有允许的审批审核者。')
    return options[0]


def effective_web_search(snapshot, preferred, sandbox):
    # Pinned engine resolve_web_search_mode_for_turn: full access prefers live,
    # subject to installation constraints, but off/indexed remain explicit.
    if sandbox != 'danger-full-access' or preferred in ('disabled', 'indexed'):
        return preferred
    options = allowed(snapshot, 'web_search')
    return next(mode for mode in ('live', 'cached', 'disabled') if options is None or mode in options)


def validate_execution(snapshot, configuration, access_mode, mode):
    if snapshot.get('unsupported_fields'):
        raise ValueError('当前安装策略包含尚未适配的执行限制；请查看配置页中的安装策略说明。')
    if configuration is not None:
        values = configuration['values']
        thread = {'approval_policy': values['approval_policy'], 'sandbox_mode': values['sandbox_mode'],
                  'approvals_reviewer': configuration['approvals_reviewer'], 'web_search': values['web_search']}
        turn = dict(thread)
    else:
        # Match the unchanged legacy RuntimeSettings path; do not migrate it.
        thread = {'approval_policy': 'on-request' if access_mode in ('request_approval', 'auto_review') else 'never',
                  'sandbox_mode': 'read-only', 'approvals_reviewer': 'auto_review' if access_mode == 'auto_review' else 'user',
                  'web_search': 'disabled'}
        turn = {**thread, 'sandbox_mode': 'danger-full-access' if access_mode == 'full_access' else 'workspace-write'}
    if mode == 'plan':
        turn.update(approval_policy='never', sandbox_mode='read-only', approvals_reviewer='user')
    for request in (thread, turn):
        for key, value in request.items():
            if key == 'approval_policy' and value == 'on-failure':
                value = 'on-request'  # Fixed native deserialization alias; frozen bytes stay unchanged.
            validate_value(snapshot, key, value)
    actual_web = effective_web_search(snapshot, turn['web_search'], turn['sandbox_mode'])
    validate_value(snapshot, 'web_search', actual_web)
