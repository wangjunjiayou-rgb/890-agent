"""Host-owned session flags for the explicit native resource candidate.

This does not resolve model, effort, permissions or ordinary user settings.
The caller appends separately admitted execution choices, and the native gate
validates original layers before these overlays can hide unsupported requests.
"""
from __future__ import annotations

import json
from pathlib import Path

from .configuration_bundle import BundleError, host_provider_identity, model_catalog_resource
from .runtime import _KEY_ENV, _NETWORK_ENV


RESOURCE_FEATURES = (
    'hooks', 'plugins', 'plugin_hooks', 'apps', 'memories', 'external_agent_memory_import',
    'multi_agent', 'multi_agent_v2', 'js_repl', 'code_mode', 'code_mode_host', 'code_mode_prewarm',
    'shell_snapshot', 'shell_snapshot_v2', 'api_key_model_discovery', 'network_proxy',
    'browser_use', 'computer_use', 'realtime_conversation', 'image_generation', 'goals', 'codex_git_commit',
)


def scalar_model_catalog(model):
    """Capture one complete model from the fixed host catalog, never a client path."""
    try:
        if not isinstance(model, str) or not model:
            raise ValueError()
        source = Path(__file__).with_name('model_catalog_0_157_1.json')
        models = json.loads(source.read_text(encoding='utf-8'))['models']
        if not isinstance(models, list) or any(not isinstance(row, dict) for row in models):
            raise ValueError()
        matches = [row for row in models if row.get('slug') == model]
        if len(matches) != 1:
            raise ValueError()
        selected = dict(matches[0], auto_review_model_override=model)
        raw = json.dumps({'models': [selected]}, ensure_ascii=False, allow_nan=False).encode('utf-8')
        model_catalog_resource(raw)
        return raw
    except (OSError, ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        raise BundleError('无法生成此模型的固定宿主目录。') from None


def scalar_model_catalog_set():
    """Capture the complete fixed host model set for one immutable conversation."""
    try:
        source = Path(__file__).with_name('model_catalog_0_157_1.json')
        models = json.loads(source.read_text(encoding='utf-8'))['models']
        if not isinstance(models, list) or not 1 <= len(models) <= 256:
            raise ValueError()
        selected = [dict(row, auto_review_model_override=row['slug']) for row in models]
        raw = json.dumps({'models': selected}, ensure_ascii=False, allow_nan=False).encode('utf-8')
        model_catalog_resource(raw, resource_mode='scalar_catalog_v2')
        return raw
    except (OSError, ValueError, TypeError, KeyError, UnicodeError, RecursionError):
        raise BundleError('无法生成固定宿主模型集合。') from None


def scalar_session_flags(host_provider, *, native_tools=True, local_thread_store_compression=False,
                         code_mode_host=False):
    """Return deterministic TOML CLI overrides, with no IO or credential value."""
    provider = host_provider_identity(host_provider)
    if any(type(value) is not bool for value in (native_tools, local_thread_store_compression, code_mode_host)):
        raise ValueError('原生执行能力设置无效。')
    quote = lambda value: json.dumps(value, ensure_ascii=False)
    values = {
        'model_provider': provider['provider_id'],
        'cli_auth_credentials_store': 'ephemeral',
        'allow_login_shell': False,
        'analytics.enabled': False,
        'feedback.enabled': False,
        'model_providers.workbench.name': '890 configured provider',
        'model_providers.workbench.base_url': provider['base_url'],
        'model_providers.workbench.wire_api': 'responses',
        'model_providers.workbench.requires_openai_auth': False,
        'model_providers.workbench.supports_websockets': False,
        'model_providers.workbench.request_max_retries': 0,
        'model_providers.workbench.stream_max_retries': 0,
        'model_providers.workbench.stream_idle_timeout_ms': 90000,
        'shell_environment_policy.inherit': 'core',
        'shell_environment_policy.ignore_default_excludes': False,
        'shell_environment_policy.experimental_use_profile': False,
        'shell_environment_policy.set.PYTHONUTF8': '1',
        'shell_environment_policy.set.PYTHONIOENCODING': 'utf-8',
        'windows.sandbox': 'unelevated',
        **{'features.' + feature: False for feature in RESOURCE_FEATURES},
        'features.code_mode_host': code_mode_host,
        'features.code_mode_only': False,
        'features.tool_suggest': False,
        # Model metadata can select a collaboration backend even when both
        # feature flags are false. No agent resources are admitted in this mode.
        'agents.enabled': False,
        'features.skip_host_skill_discovery': True,
        'features.shell_tool': native_tools,
        'features.view_image': native_tools,
        'features.default_mode_request_user_input': True,
        'features.local_thread_store_compression': local_thread_store_compression,
        'tools.experimental_request_user_input.enabled': True,
    }
    if provider['env_key'] is not None:
        values['model_providers.workbench.env_key'] = provider['env_key']
    for name in sorted(_NETWORK_ENV | {_KEY_ENV}):
        values['shell_environment_policy.filters.' + name] = 'exclude'
    return [key + '=' + quote(value) for key, value in values.items()]
