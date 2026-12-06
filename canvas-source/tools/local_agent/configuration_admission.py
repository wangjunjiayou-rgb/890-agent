"""Pure chat-setting intent and identity helpers; no capture or persistence.

The host supplies defaults from one authorized configuration capture or the
chat's latest accepted settings. Provider/catalog checks, owner authorization,
and monotonic accepted-order CAS remain the host's responsibility.
"""
from __future__ import annotations

import hashlib
import json
import re

from .runtime import CHAT_MENU_MODELS, DEFAULT_CHAT_MODEL
from .workspace import WorkspaceConflict


_INTENT = ('model_source', 'reasoning_effort_source', 'chat_defaults_revision')
_HASH = re.compile(r'[0-9a-f]{64}\Z')
_PROFILE = re.compile(r'[A-Za-z0-9_-]+\Z')
_SETTINGS = ('version', 'model', 'reasoning_effort', 'model_source',
             'reasoning_effort_source', 'configuration_revision',
             'bundle_fingerprint', 'profile', 'accepted_order')


class AdmissionError(ValueError):
    """Fixed safe errors for the local route's existing HTTP 400 mapping."""


def _hash(value):
    if not isinstance(value, str) or not _HASH.fullmatch(value):
        raise AdmissionError('聊天配置版本无效。')
    return value


def _source(value):
    if not isinstance(value, str) or value not in ('configuration', 'explicit'):
        raise AdmissionError('聊天设置来源无效。')
    return value


def _text(value, *, nullable=False):
    if value is None and nullable:
        return None
    if (not isinstance(value, str) or not value.strip()
            or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        raise AdmissionError('模型或思考强度值无效。')
    try:
        value.encode('utf-8')
    except UnicodeEncodeError:
        raise AdmissionError('模型或思考强度值无效。') from None
    return value


def parse_intent(request):
    """Return None for legacy, or only validated intent/explicit input fields.

    Configuration-sourced client echoes are deliberately ignored. This accepts
    the complete chat request; unrelated existing request keys are not parsed.
    """
    if not isinstance(request, dict):
        raise AdmissionError('聊天请求无效。')
    present = [key in request for key in _INTENT]
    if not any(present):
        return None
    if not all(present):
        raise AdmissionError('聊天设置来源和版本必须同时提供。')
    result = {key: _source(request[key]) for key in _INTENT[:2]}
    result['chat_defaults_revision'] = _hash(request['chat_defaults_revision'])
    for key, source in (('model', 'model_source'), ('reasoning_effort', 'reasoning_effort_source')):
        if result[source] == 'explicit':
            if key not in request:
                raise AdmissionError('显式聊天设置缺少对应值。')
            result[key] = _text(request[key], nullable=key == 'reasoning_effort')
    return result


def new_chat_defaults(provider, values, explicit_model=None):
    model, effort = values['model'], values['model_reasoning_effort']
    if provider == 'promo890':
        if model is not None and model not in CHAT_MENU_MODELS:
            model, effort = DEFAULT_CHAT_MODEL, None
        model = model or DEFAULT_CHAT_MODEL
        if (explicit_model or model) == DEFAULT_CHAT_MODEL and effort is None:
            effort = 'high'
    return model, effort


def resolve(intent, *, configuration_model, configuration_effort,
            fallback_model, expected_revision):
    """Resolve fields independently, without provider/catalog or file access.

    Only an absent (None) configured model permits the host-provided fallback.
    The caller may instead supply an existing chat's latest accepted pair.
    """
    selected = parse_intent(intent)
    if selected is None:
        raise AdmissionError('现代聊天设置缺少来源。')
    expected_revision = _hash(expected_revision)
    if selected['chat_defaults_revision'] != expected_revision:
        raise WorkspaceConflict('聊天配置已改变，请重新读取后提交。')
    model = (selected['model'] if selected['model_source'] == 'explicit' else
             fallback_model if configuration_model is None else configuration_model)
    effort = (selected['reasoning_effort'] if selected['reasoning_effort_source'] == 'explicit'
              else configuration_effort)
    return {'model': _text(model), 'reasoning_effort': _text(effort, nullable=True),
            'model_source': selected['model_source'],
            'reasoning_effort_source': selected['reasoning_effort_source'],
            'chat_defaults_revision': selected['chat_defaults_revision']}


def _revision(settings, *, kind='890-chat-settings-v1'):
    encoded = json.dumps({'kind': kind, **settings},
                         sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def accepted_settings(resolved, *, configuration_revision, bundle_fingerprint,
                      profile, accepted_order):
    """Create safe accepted settings; the host owns ordering and persistence.

    This function cannot decide whether an old receipt may update a chat. The
    host must compare its accepted-order predecessor before storing this value.
    """
    if not isinstance(resolved, dict) or not all(key in resolved for key in (
            'model', 'reasoning_effort', 'model_source', 'reasoning_effort_source')):
        raise AdmissionError('已受理的聊天设置无效。')
    if profile is not None and (not isinstance(profile, str) or not _PROFILE.fullmatch(profile)):
        raise AdmissionError('聊天配置档案名称无效。')
    if type(accepted_order) is not int or accepted_order <= 0:
        raise AdmissionError('聊天设置受理顺序无效。')
    settings = {'version': 1, 'model': _text(resolved['model']),
        'reasoning_effort': _text(resolved['reasoning_effort'], nullable=True),
        'model_source': _source(resolved['model_source']),
        'reasoning_effort_source': _source(resolved['reasoning_effort_source']),
        'configuration_revision': _hash(configuration_revision),
        'bundle_fingerprint': _hash(bundle_fingerprint), 'profile': profile,
        'accepted_order': accepted_order}
    return {**settings, 'revision': _revision(settings)}


def public_settings(settings):
    """Validate stored identity and return only detached safe scalar fields."""
    if (not isinstance(settings, dict) or not all(key in settings for key in (*_SETTINGS, 'revision'))
            or type(settings['version']) is not int or settings['version'] != 1):
        raise AdmissionError('已受理的聊天设置无效。')
    safe = accepted_settings(settings, configuration_revision=settings['configuration_revision'],
        bundle_fingerprint=settings['bundle_fingerprint'], profile=settings['profile'],
        accepted_order=settings['accepted_order'])
    if safe['revision'] != _hash(settings['revision']):
        raise AdmissionError('已受理的聊天设置身份不匹配。')
    return safe


def prepared_settings(resolved, *, configuration_revision, bundle_fingerprint, profile):
    """Safe first-chat seed while no native turn has accepted any settings.

    This is not an accepted receipt. The host may use it only for an already
    durable modern preparation, and replaces it with latest accepted settings
    once available. The helper neither chooses that record nor persists it.
    """
    checked = accepted_settings(resolved, configuration_revision=configuration_revision,
        bundle_fingerprint=bundle_fingerprint, profile=profile, accepted_order=1)
    seed = {key: value for key, value in checked.items() if key not in ('accepted_order', 'revision')}
    seed['state'] = 'prepared'
    return {**seed, 'revision': _revision(seed, kind='890-prepared-chat-settings-v1')}


def public_prepared_settings(settings):
    if (not isinstance(settings, dict) or settings.get('state') != 'prepared'
            or type(settings.get('version')) is not int or settings['version'] != 1
            or not all(key in settings for key in (*_SETTINGS[:-1], 'revision'))):
        raise AdmissionError('待执行的聊天设置无效。')
    safe = prepared_settings(settings, configuration_revision=settings['configuration_revision'],
        bundle_fingerprint=settings['bundle_fingerprint'], profile=settings['profile'])
    if safe['revision'] != _hash(settings['revision']):
        raise AdmissionError('待执行的聊天设置身份不匹配。')
    return safe
