"""Select captured ordinary User/Project MCP handlers from TOML and hooks.json."""
import json

from .configuration_hooks import managed_requirements
from .custom_file_handlers import CONFIG_LIMIT
from .hook_mcp import HookMcpAuthority
from .suggestion_metadata import parse_toml
from .workspace import WorkspaceConflict


def _mcp_handlers(declarations):
    if not isinstance(declarations, dict):
        return None
    found = False
    for groups in declarations.values():
        if not isinstance(groups, list):
            return None
        for group in groups:
            handlers = group.get('hooks') if isinstance(group, dict) else None
            if not isinstance(handlers, list) or any(not isinstance(handler, dict)
                    or handler.get('type') != 'mcp_tool' for handler in handlers):
                return None
            found |= bool(handlers)
    return found


def _unique_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError('Duplicate Hook JSON key')
    return value


def _json_handlers(content):
    if not isinstance(content, (bytes, list)) or len(content) > CONFIG_LIMIT:
        return None
    try:
        data = json.loads(bytes(content).decode('utf-8'), object_pairs_hook=_unique_object)
    except (TypeError, ValueError, RecursionError):
        return None
    if (not isinstance(data, dict) or set(data) - {'description', 'hooks'}
            or data.get('description') is not None and not isinstance(data['description'], str)):
        return None
    return _mcp_handlers(data.get('hooks', {}))


def execute_purpose(admission):
    admission.verify()
    captured = admission.captured
    if managed_requirements(admission.policy) is not None or captured.get('plugin_hooks'):
        return None
    found = False
    saved_state = False
    for layer in captured['documents']:
        if not layer.get('enabled', True):
            continue
        if layer.get('hooks_source') is not None:
            return None
        declarations = parse_toml(layer['current']['content']).get('hooks', {})
        if isinstance(declarations, dict):
            state = declarations.pop('state', None)
            saved_state |= layer.get('kind') == 'user' and isinstance(state, dict) and bool(state)
        result = _mcp_handlers(declarations)
        if result is None:
            return None
        found |= result
    for source in captured.get('hooks_json', []):
        current = source['current']
        if current['exists'] and source.get('enabled', True):
            result = _json_handlers(current.get('raw_bytes'))
            if result is None:
                return None
            found |= result
    return 'execute' if found or saved_state and captured.get('hooks_json') else None


def verified_authority(descriptor, enabled):
    receipt = descriptor.get('hooks_user_toml')
    if receipt is None:
        return None
    from pathlib import Path
    disabled = {str(Path(item['source_path']).with_name('hooks.json')) for item in receipt.get('project_sources', [])
                if item.get('enabled') is False and 'source_path' in item}
    if (not enabled or receipt.get('version') != 6 or receipt.get('purpose') != 'execute'
            or set(receipt) - {'version','purpose','owner_scope','source_revision','base_sha256',
                'profile_sha256','project_sources','json_sources','mcp_tools'}
            or any('source_content' in source for source in receipt.get('project_sources', []))
            or any(source['exists'] and (not source.get('source_path') or (source['source_path'] not in disabled
                   and _json_handlers(source.get('content')) is None)) for source in receipt.get('json_sources', []))):
        raise WorkspaceConflict('当前执行组件未受理此聊天的 Hook 配置。')
    authority = HookMcpAuthority.from_verified_descriptor(descriptor)
    if authority is None:
        raise WorkspaceConflict('当前执行组件未受理此聊天的 Hook 配置。')
    return authority
