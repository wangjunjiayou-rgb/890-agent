"""Private durable captured-execution records shared by service and manager.

Validation here is pure. It never captures defaults, starts a native process or
authorizes a directory. The service must verify ownership/grants, pinned bundle
and native resource policy before any discovery or execution.
"""
from __future__ import annotations

import json
from pathlib import Path
import re

from . import configuration_admission as admission
from .configuration import validate_snapshot
from .configuration_bundle import BundleReference, host_provider_identity


_FIELDS = {'version', 'reference', 'runtime_base', 'selection', 'configuration_revision',
           'profile', 'provider', 'base_url', 'execution_policy', 'source_context', 'resolved_configuration',
           'explicit_access_mode'}
_SELECTION = {'model', 'reasoning_effort', 'model_source', 'reasoning_effort_source', 'chat_defaults_revision'}
_REFERENCE = {'code_home', 'fingerprint', 'descriptor_sha256', 'manifest_sha256'}


def validate_record(value):
    """Check durable shape and return a detached private record, with safe errors."""
    try:
        if (not isinstance(value, dict) or set(value) != _FIELDS
                or type(value['version']) is not int or value['version'] != 1):
            raise ValueError()
        record = json.loads(json.dumps(value, allow_nan=False))
        if record['explicit_access_mode'] not in (None, 'workspace_write', 'request_approval', 'auto_review', 'full_access'):
            raise ValueError()
        reference = record['reference']
        if (not isinstance(reference, dict) or set(reference) != _REFERENCE
                or not isinstance(reference['code_home'], str)
                or not Path(reference['code_home']).is_absolute()
                or any(not isinstance(reference[key], str) or not re.fullmatch(r'[0-9a-f]{64}', reference[key])
                       for key in _REFERENCE - {'code_home'})):
            raise ValueError()
        selection = record['selection']
        if not isinstance(selection, dict) or set(selection) != _SELECTION:
            raise ValueError()
        admission.parse_intent(selection)
        admission.prepared_settings(selection, configuration_revision=record['configuration_revision'],
            bundle_fingerprint=reference['fingerprint'], profile=record['profile'])
        if (not isinstance(record['provider'], str) or not record['provider'].strip()
                or any(ord(char) < 32 or ord(char) == 127 for char in record['provider'])
                or not isinstance(record['runtime_base'], str) or not Path(record['runtime_base']).is_absolute()):
            raise ValueError()
        host_provider_identity({'provider_id': 'workbench', 'base_url': record['base_url'],
                                'env_key': 'WB_LOCAL_AGENT_API_KEY'})
        policy = record['execution_policy']
        if (not isinstance(policy, dict) or set(policy) != {
                'approvalPolicy', 'approvalsReviewer', 'sandbox', 'activePermissionProfile'}
                or not isinstance(policy['approvalPolicy'], (str, dict)) or not policy['approvalPolicy']
                or policy['approvalsReviewer'] not in ('user', 'auto_review')
                or not isinstance(policy['sandbox'], dict) or not isinstance(policy['sandbox'].get('type'), str)
                or not policy['sandbox']['type']):
            raise ValueError()
        profile = policy['activePermissionProfile']
        if profile is not None and (not isinstance(profile, dict)
                or not isinstance(profile.get('id'), str) or not profile['id'].strip()):
            raise ValueError()
        source = record['source_context']
        if (not isinstance(source, dict) or type(source.get('version')) is not int or source['version'] != 1
                or source.get('workdir') != record['runtime_base']
                or not isinstance(source.get('owner'), str) or not source['owner']
                or not isinstance(source.get('conversation_id'), str) or not source['conversation_id']):
            raise ValueError()
        if validate_snapshot(record['resolved_configuration']) is None:
            raise ValueError()
        return record
    except (ValueError, TypeError, KeyError, OSError, UnicodeError, RecursionError):
        raise ValueError('完整配置执行记录无效，请重新准备消息。') from None


def reference(record):
    """Return identity only; the caller still must pin and verify its contents."""
    return BundleReference(**validate_record(record)['reference'])


def prepared_settings(record):
    saved = validate_record(record)
    return admission.prepared_settings(saved['selection'], configuration_revision=saved['configuration_revision'],
        bundle_fingerprint=saved['reference']['fingerprint'], profile=saved['profile'])


def accepted_settings(record, sequence):
    saved = validate_record(record)
    return admission.accepted_settings(saved['selection'], configuration_revision=saved['configuration_revision'],
        bundle_fingerprint=saved['reference']['fingerprint'], profile=saved['profile'], accepted_order=sequence)
