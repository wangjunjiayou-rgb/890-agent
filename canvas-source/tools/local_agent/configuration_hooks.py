"""Captured User/Project TOML hooks and owner-scoped User state transactions.

No subprocess or HTTP entrypoint. Native normalization is the only source of
hook keys/hashes; callers must obtain inspections from an owned list-only native
session. The UI and native-session factory are intentionally separate consumers.
"""
from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import json
from pathlib import Path
import re
import threading
import time

from .workspace import WorkspaceConflict

_HASH = re.compile(r'[0-9a-f]{64}\Z')
_TRUST = re.compile(r'sha256:[0-9a-f]{64}\Z')
_FIELDS = {'version', 'purpose', 'owner_scope', 'source_revision', 'base_sha256', 'profile_sha256'}
USER_COMMAND_EVENTS = ('preToolUse', 'permissionRequest', 'postToolUse', 'preCompact', 'postCompact', 'sessionStart', 'sessionEnd', 'userPromptSubmit', 'subagentStart', 'subagentStop', 'stop', 'interrupt')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def managed_requirements(policy):
    """Return only the already captured local KnownFolder requirements source.

    The enclosing policy/capture lease verifies file identity and bytes; native
    admission separately compares the typed value and original requirement source.
    This never reads a caller-selected path or manufactures managed User hooks.
    """
    system = policy.get('_pure_system') if isinstance(policy, dict) else None
    if not isinstance(system, dict):
        return None
    raw = system.get('requirements_raw', {})
    if not isinstance(raw, dict) or not {'hooks', 'allow_managed_hooks_only'} & raw.keys():
        return None
    from .suggestion_metadata import parse_toml
    text, directory = system.get('requirements_text'), system.get('directory')
    stamp = system.get('source_stamp', {}).get('requirements', {})
    if (not isinstance(text, str) or len(text.encode('utf8')) > 1024 * 1024
            or not isinstance(directory, str) or not Path(directory).is_absolute()
            or directory.startswith(('\\\\', '//'))
            or stamp.get('path') != str(Path(directory) / 'requirements.toml')
            or not isinstance(stamp.get('identity'), dict) or parse_toml(text) != raw
            or 'allow_managed_hooks_only' in raw and type(raw['allow_managed_hooks_only']) is not bool):
        raise WorkspaceConflict('托管 Hooks 缺少原安装策略的来源绑定。')
    return dict(source_path=stamp['path'], content=text, content_sha256=_sha(text.encode('utf8')))


def _validate_managed(value):
    if (type(value) is not dict or set(value) != {'source_path', 'content', 'content_sha256'}
            or not isinstance(value['source_path'], str) or '\0' in value['source_path']
            or not Path(value['source_path']).is_absolute() or '..' in Path(value['source_path']).parts
            or Path(value['source_path']).name != 'requirements.toml'
            or not isinstance(value['content'], str) or len(value['content'].encode('utf8')) > 1024 * 1024
            or value['content_sha256'] != _sha(value['content'].encode('utf8'))):
        raise ValueError('托管 Hooks 来源或内容已改变。')


def validate_managed_mcp(value):
    """Validate a separate purpose; User trust and Plugin proofs cannot create it."""
    receipt, source = value.get('managed_mcp'), value.get('managed_requirements')
    _validate_managed(source)
    if (value.get('version') not in (8, 9) or type(receipt) is not dict
            or set(receipt) != {'version', 'kind', 'owner_scope', 'source_revision', 'source_path', 'content_sha256'}
            or type(receipt['version']) is not int or receipt['version'] != 1
            or receipt['kind'] != 'owner_system_requirements_mcp_hooks'
            or receipt['owner_scope'] != value['owner_scope'] or receipt['source_revision'] != value['source_revision']
            or receipt['source_path'] != source['source_path'] or receipt['content_sha256'] != source['content_sha256']
            or 'mcp_tools' not in value):
        raise ValueError('托管 MCP Hooks 准入与原系统策略不一致。')


def managed_mcp_source(value):
    if value.get('managed_mcp') is None:
        return None
    validate_managed_mcp(value)
    from .suggestion_metadata import parse_toml
    import os
    source = value['managed_requirements']
    hooks = parse_toml(source['content']).get('hooks', {})
    if not isinstance(hooks, dict):
        raise ValueError('托管 MCP Hooks 原策略格式无效。')
    return _managed_source_path(hooks.get('windows_managed_dir' if os.name == 'nt' else 'managed_dir'), source['source_path'])


def owner_scope(owner):
    if not isinstance(owner, str) or not owner:
        raise ValueError('Hooks 缺少用户身份。')
    return _sha(json.dumps(['890-user-hooks-v1', owner], ensure_ascii=False, separators=(',', ':')).encode('utf-8'))


def validate_admission(value, base, profile, *, profile_selected=False, project_layers=(), user_source_dir=None):
    managed = value.get('managed_requirements') if isinstance(value, dict) else None
    if not isinstance(value, dict) or set(value) - {'managed_requirements', 'plugin_commands', 'mcp_tools', 'plugin_mcp', 'managed_mcp', 'builtin_mcp'} not in (_FIELDS, _FIELDS | {'project_sources'},
            _FIELDS | {'json_sources'}, _FIELDS | {'project_sources', 'json_sources'}):
        raise ValueError('Hooks 准入字段无效。')
    if 'managed_requirements' in value:
        _validate_managed(managed)
    if 'plugin_commands' in value:
        from .configuration_hook_plugins import validate_receipt
        validate_receipt(value['plugin_commands'], value)
    if 'mcp_tools' in value:
        receipt = value['mcp_tools']
        if (type(receipt) is not dict or set(receipt) != {'version', 'kind', 'owner_scope', 'source_revision'}
                or type(receipt['version']) is not int or receipt['version'] != 1
                or receipt['kind'] != 'owner_ready_mcp_hooks'
                or receipt['owner_scope'] != value['owner_scope'] or receipt['source_revision'] != value['source_revision']):
            raise ValueError('MCP Hooks 准入来源或用户不一致。')
    if 'plugin_mcp' in value:
        from .configuration_hook_plugins import validate_mcp_receipt
        validate_mcp_receipt(value['plugin_mcp'], value)
        if 'mcp_tools' not in value:
            raise ValueError('插件 MCP Hooks 缺少独立准入。')
    if 'managed_mcp' in value:
        validate_managed_mcp(value)
    if 'builtin_mcp' in value:
        from .configuration_hook_builtins import validate_receipt as validate_builtin_receipt
        validate_builtin_receipt(value['builtin_mcp'], value)
    projects = value.get('project_sources', [])
    if (value['version'] != (9 if 'builtin_mcp' in value else 8 if 'managed_mcp' in value else 7 if 'plugin_mcp' in value else 6 if 'mcp_tools' in value else 5 if 'plugin_commands' in value else 4 if managed is not None else 3 if 'json_sources' in value else 2 if 'project_sources' in value else 1) or type(value['version']) is not int or value['purpose'] not in ('list', 'execute')
            or any(not isinstance(value[key], str) or not _HASH.fullmatch(value[key])
                   for key in ('owner_scope', 'source_revision', 'base_sha256'))
            or value['base_sha256'] != _sha(base or b'')
            or type(profile_selected) is not bool
            or value['profile_sha256'] != (_sha(profile or b'') if profile_selected else None)):
        raise ValueError('Hooks 准入来源、用途或版本无效。')
    if not isinstance(projects, list) or len(projects) > 256:
        raise ValueError('Hooks 项目来源与已捕获配置层不一致。')
    # V1 captured User hooks can coexist with ordinary Project scalar layers;
    # those layers do not acquire a Hooks capability. V2 must bind every layer.
    if value['version'] == 1:
        return deepcopy(value)
    if (not projects and value['version'] == 2) or len(projects) != len(project_layers):
        raise ValueError('Hooks 项目来源与已捕获配置层不一致。')
    for item, layer in zip(projects, project_layers):
        fields = {'dot_codex_folder', 'source_path', 'content_sha256', 'enabled'}
        if (not isinstance(item, dict) or set(item) not in (fields, fields | {'source_content', 'source_content_sha256'})
                or type(item['enabled']) is not bool or item['enabled'] != layer['enabled']
                or item['dot_codex_folder'] != layer['dot_codex_folder']
                or item['content_sha256'] != _sha(layer['content'].encode('utf8'))
                or not isinstance(item['source_path'], str) or '\0' in item['source_path']):
            raise ValueError('Hooks 项目来源或内容已改变。')
        if 'source_content' in item and (not isinstance(item['source_content'], str)
                or item['source_content_sha256'] != _sha(item['source_content'].encode('utf8'))):
            raise ValueError('Hooks 原仓库配置内容已改变。')
        path = Path(item['source_path'])
        if not path.is_absolute() or '..' in path.parts or path.name != 'config.toml' or path.parent.name != '.codex':
            raise ValueError('Hooks 项目配置来源路径无效。')
    if 'json_sources' in value:
        sources = value['json_sources']
        if not isinstance(user_source_dir, (str, Path)) or not Path(user_source_dir).is_absolute():
            raise ValueError('Hooks JSON 缺少原始 User 目录绑定。')
        expected = {str(Path(user_source_dir) / 'hooks.json'),
                    *(str(Path(item['source_path']).parent / 'hooks.json') for item in projects)}
        if not isinstance(sources, list) or len(sources) != len(expected) or len(sources) > 257:
            raise ValueError('Hooks JSON 来源集合与已授权配置层不一致。')
        seen = set()
        for source in sources:
            if (type(source) is not dict or set(source) != {'source_path', 'exists', 'content', 'content_sha256'}
                    or not isinstance(source['source_path'], str)
                    or source['source_path'] not in expected or source['source_path'] in seen
                    or type(source['exists']) is not bool or type(source['content']) is not list
                    or len(source['content']) > 256 * 1024
                    or any(type(byte) is not int or not 0 <= byte <= 255 for byte in source['content'])
                    or not source['exists'] and source['content']
                    or source['content_sha256'] != _sha(bytes(source['content']))):
                raise ValueError('Hooks JSON 来源、缺失状态或原始字节已改变。')
            seen.add(source['source_path'])
    return deepcopy(value)


def admission_for_capture(capture, *, purpose, project_layers=None, candidate_sha256=None, allow_mcp_tools=False, allow_plugin_mcp=False, allow_managed_mcp=False, allow_builtin_mcp=False):
    capture.verify()
    profile = capture.captured['profile']
    base = profile['base']['raw']
    selected = profile['profile']['raw'] if profile['profile'] else None
    value = {'version': 1, 'purpose': purpose, 'owner_scope': owner_scope(capture.owner),
             'source_revision': capture.revision, 'base_sha256': _sha(base or b''),
             'profile_sha256': _sha(selected or b'') if profile['profile'] else None}
    documents = [row for row in capture.captured['documents'] if row.get('kind') != 'user']
    stamp = capture.captured.get('stamp', {})
    trace = stamp.get('trace', []) if isinstance(stamp, dict) else []
    linked = stamp.get('hooks_source_context') if isinstance(stamp, dict) else None
    if linked is not None:
        target, primary = Path(linked['target_root']), Path(linked['primary_root'])
        for row in documents:
            folder, source = row['path'].parent, row.get('hooks_source')
            if folder.is_relative_to(target):
                expected = primary / folder.relative_to(target) / 'config.toml'
                if source is None or source['path'] != expected:
                    raise WorkspaceConflict('Hooks 原仓库来源与受理的工作树映射不一致。')
            elif source is not None:
                raise WorkspaceConflict('Hooks 祖先配置不能替换为工作树原仓库来源。')
    elif any(row.get('hooks_source') is not None for row in documents) or documents and any(
            Path(path).name == '.git' and node and node.get('kind') == 'file' for path, node in trace):
        # A foreign/unregistered linked checkout still cannot acquire source
        # authority merely from .git/commondir. Owned worktrees capture it below.
        raise WorkspaceConflict('工作树的原仓库 Hooks 配置尚未受理，请先完成原配置来源捕获。')
    original = [dict(dot_codex_folder=str(row['path'].parent), content=row['current']['content'],
                     enabled=row.get('enabled', True)) for row in documents]
    mapped = original if project_layers is None else project_layers
    if (len(mapped) != len(original) or any(left['content'] != right['content'] or left['enabled'] != right['enabled']
            for left, right in zip(mapped, original))):
        raise WorkspaceConflict('Hooks 工作树映射必须保留原捕获配置的顺序和内容。')
    if documents:
        sources = []
        for row, layer in zip(documents, mapped):
            source = row.get('hooks_source', row)
            item = dict(dot_codex_folder=layer['dot_codex_folder'], source_path=str(source['path']),
                        content_sha256=_sha(layer['content'].encode('utf8')), enabled=layer['enabled'])
            if 'hooks_source' in row:
                raw = source['current']['content']
                item.update(source_content=raw, source_content_sha256=_sha(raw.encode('utf8')))
            sources.append(item)
        value.update(version=2, project_sources=sources)
    if 'hooks_json' in capture.captured:
        expected = {}
        for document in capture.captured['documents']:
            source = document.get('hooks_source', document)
            path = source['path'].parent / 'hooks.json'
            binding = expected.setdefault(path, [source['root'], source['root_identity'], False])
            if binding[:2] != [source['root'], source['root_identity']]:
                raise WorkspaceConflict('Hooks JSON 同目录来源授权不一致。')
            binding[2] |= document.get('enabled', True)
        sources = []
        seen = set()
        for source in capture.captured['hooks_json']:
            path, current = source['path'], source['current']
            if (path not in expected or path in seen
                    or [source['root'], source['root_identity'], source['enabled']] != expected[path]
                    or current['revision'] != _sha(current['raw_bytes'])
                    or current['config_path'] != str(path)
                    or current['exists'] != (current['identity'] is not None)):
                raise WorkspaceConflict('Hooks JSON 没有对应已授权原配置来源。')
            seen.add(path)
            sources.append(dict(source_path=str(path), exists=current['exists'],
                content=list(current['raw_bytes']), content_sha256=current['revision']))
        if seen != set(expected):
            raise WorkspaceConflict('Hooks JSON 原来源缺少显式存在或缺失记录。')
        value.update(version=3, json_sources=sources)
    managed = managed_requirements(getattr(capture, 'policy', None))
    if managed is not None:
        value.update(version=4, managed_requirements=managed)
    if 'plugin_hooks' in capture.captured:
        from .configuration_hook_plugins import receipt
        value.update(version=5, plugin_commands=receipt(capture.captured['plugin_hooks'], owner=capture.owner,
            owner_scope=value['owner_scope'], source_revision=capture.revision, candidate_sha256=candidate_sha256))
    if type(allow_mcp_tools) is not bool:
        raise ValueError('MCP Hooks 准入模式无效。')
    if allow_mcp_tools:
        value.update(version=6, mcp_tools=dict(version=1, kind='owner_ready_mcp_hooks',
            owner_scope=value['owner_scope'], source_revision=value['source_revision']))
    if type(allow_plugin_mcp) is not bool or allow_plugin_mcp and not allow_mcp_tools:
        raise ValueError('插件 MCP Hooks 准入模式无效。')
    if allow_plugin_mcp and 'plugin_hooks' in capture.captured:
        from .configuration_hook_plugins import mcp_receipt
        value.update(version=7, plugin_mcp=mcp_receipt(capture.captured['plugin_hooks'], owner=capture.owner,
            owner_scope=value['owner_scope'], source_revision=capture.revision, candidate_sha256=candidate_sha256))
    if type(allow_managed_mcp) is not bool or allow_managed_mcp and not allow_mcp_tools:
        raise ValueError('托管 MCP Hooks 准入模式无效。')
    if allow_managed_mcp and managed is not None:
        value.update(version=8, managed_mcp=dict(version=1, kind='owner_system_requirements_mcp_hooks',
            owner_scope=value['owner_scope'], source_revision=value['source_revision'],
            source_path=managed['source_path'], content_sha256=managed['content_sha256']))
    if type(allow_builtin_mcp) is not bool or allow_builtin_mcp and not allow_mcp_tools:
        raise ValueError('Builtin MCP Hooks require a separate private channel')
    if allow_builtin_mcp:
        from .configuration_hook_builtins import receipt as builtin_receipt
        value['version'] = 9
        value['builtin_mcp'] = builtin_receipt(value, candidate_sha256)
    return validate_admission(value, base, selected, profile_selected=profile['profile'] is not None,
        project_layers=mapped, user_source_dir=profile.get('user_source_dir'))


@dataclass(frozen=True)
class HookInspection:
    """Backend-only native list result bound to an existing sealed capture."""
    capture: object = field(repr=False)
    hooks: tuple = field(repr=False)
    warnings: tuple = field(default=(), repr=False)
    _seal: str = field(init=False, repr=False)

    def __post_init__(self):
        self.capture.verify()
        object.__setattr__(self, '_seal', self._digest())

    def _digest(self):
        return _sha(json.dumps([self.capture.owner, self.capture.revision, self.hooks, self.warnings],
            sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode('utf-8'))

    def verify(self, owner, revision):
        self.capture.verify()
        if (self.capture.owner != owner or self.capture.revision != revision
                or self._seal != self._digest()):
            raise WorkspaceConflict('Hooks 来源、用户或版本已改变，请重新读取。')


def execution_purpose(capture, *, allow_builtin_mcp=False):
    """Admit declared sources; the product may additionally select owned builtins."""
    from .suggestion_metadata import parse_toml
    capture.verify()
    if type(allow_builtin_mcp) is not bool:
        raise ValueError('Invalid builtin capture selection')
    if allow_builtin_mcp:
        # Read only the shipped exact-source inventory, never original host commands.
        from .builtin_browser_hooks import manifest_inventory
        manifest_inventory()
        return 'execute' 
    if managed_requirements(getattr(capture, 'policy', None)) is not None:
        return 'execute'
    if 'plugin_hooks' in capture.captured:
        from .configuration_hook_plugins import native_packages
        if native_packages(capture.captured['plugin_hooks']):
            return 'execute'
    if any(source['enabled'] and source['current']['exists'] for source in capture.captured.get('hooks_json', [])):
        return 'execute'
    for row in capture.captured['documents']:
        if not row.get('enabled', True):
            continue
        value = parse_toml(row['current']['content'])
        features = value.get('features', {})
        source = row.get('hooks_source')
        root = parse_toml(source['current']['content']) if source is not None else {}
        # Target hooks still require admission so the native root merge can
        # remove them when the captured primary config is missing/has no hooks.
        if 'hooks' in value or 'hooks' in root or any(features.get(key) is True for key in ('hooks', 'codex_hooks')):
            return 'execute'
    return None


def captured_session_flags(flags):
    """Remove only our ordinary host gate; native User/profile semantics decide.

    With admission, absent hooks uses the native stable default; explicit false
    must not be replaced with true. Other permissions and feature gates survive.
    """
    if not isinstance(flags, list) or any(not isinstance(flag, str) for flag in flags):
        raise ValueError('Hooks 启动覆盖无效。')
    hook_flags = [flag for flag in flags if flag.partition('=')[0].strip() in
                  ('features.hooks', 'features.codex_hooks')]
    if hook_flags != ['features.hooks=false']:
        raise ValueError('Hooks 准入必须从原宿主默认覆盖生成。')
    return [flag for flag in flags if flag != 'features.hooks=false']


def _managed_source_path(folder, fallback):
    """Match native AbsolutePathBuf lexical normalization without filesystem I/O."""
    if not isinstance(folder, str) or not Path(folder).is_absolute():
        return fallback
    import os
    if os.name == 'nt':
        if folder.startswith(('\\\\?\\UNC\\', '\\\\.\\UNC\\')):
            folder = '\\\\' + folder[8:]
        elif (folder.startswith(('\\\\?\\', '\\\\.\\')) and len(folder) >= 7
                and folder[4] in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
                and folder[5] == ':' and folder[6] in '\\/'):
            folder = folder[4:]
        return os.path.normpath(folder)
    # Native Path::components has one RootDir even for a POSIX // prefix.
    return '/' + os.path.normpath(folder).lstrip('/')


def inspection_from_native(capture, response, *, admission, cwd=None, candidate_sha256=None):
    """Use only the result of a verified list-purpose native session, never a request body."""
    capture.verify()
    if admission != admission_for_capture(capture, purpose='list', candidate_sha256=candidate_sha256,
            allow_mcp_tools=isinstance(admission, dict) and admission.get('version') in (6, 7, 8, 9),
            allow_plugin_mcp=isinstance(admission, dict) and 'plugin_mcp' in admission,
            allow_managed_mcp=isinstance(admission, dict) and 'managed_mcp' in admission,
            allow_builtin_mcp=isinstance(admission, dict) and 'builtin_mcp' in admission):
        raise WorkspaceConflict('Hooks 列表没有对应用户的只读配置准入。')
    if not isinstance(response, dict) or set(response) != {'data'} or not isinstance(response['data'], list):
        raise ValueError('原生 Hooks 列表无效。')
    permitted = {str(document.get('hooks_source', document)['path']): 'user' if document.get('kind') == 'user' else 'project'
                 for document in capture.captured['documents'] if document.get('enabled', True)}
    for document in capture.captured['documents']:
        if document.get('enabled', True):
            path = document.get('hooks_source', document)['path'].parent / 'hooks.json'
            if any(source['path'] == path and source['enabled'] and source['current']['exists']
                   for source in capture.captured.get('hooks_json', [])):
                permitted[str(path)] = 'user' if document.get('kind') == 'user' else 'project'
    rows, warnings = {}, []
    managed = admission.get('managed_requirements')
    managed_path = None
    if managed is not None:
        from .suggestion_metadata import parse_toml
        raw = parse_toml(managed['content']).get('hooks', {})
        if not isinstance(raw, dict):
            raise ValueError('原生托管 Hooks 配置无效。')
        # Native uses the active platform directory only when it is absolute;
        # otherwise the original requirements file remains the source identity.
        import os
        folder = raw.get('windows_managed_dir' if os.name == 'nt' else 'managed_dir')
        managed_path = _managed_source_path(folder, managed['source_path'])
    if cwd is not None and (len(response['data']) != 1 or response['data'][0].get('cwd') != cwd):
        raise ValueError('原生 Hooks 工作目录与已授权列表不一致。')
    for entry in response['data']:
        if not isinstance(entry, dict) or entry.get('errors') or not isinstance(entry.get('hooks'), list):
            raise ValueError('原生 Hooks 列表无法确认。')
        entry_warnings = entry.get('warnings', [])
        if not isinstance(entry_warnings, list) or any(not isinstance(value, str) for value in entry_warnings):
            raise ValueError('原生 Hooks 列表警告无效。')
        warnings.extend(entry_warnings)
        for hook in entry['hooks']:
            managed_row = (isinstance(hook, dict) and managed_path is not None
                and hook.get('source') == 'system' and hook.get('isManaged') is True
                and hook.get('sourcePath') == managed_path and hook.get('trustStatus') == 'managed')
            ordinary_row = (isinstance(hook, dict) and hook.get('source') in ('user', 'project')
                and hook.get('isManaged') is False and permitted.get(hook.get('sourcePath')) == hook.get('source')
                and hook.get('trustStatus') in ('trusted', 'untrusted', 'modified'))
            from .configuration_hook_plugins import permits, permits_mcp
            plugin_row = (isinstance(hook, dict) and (permits(hook, admission) if hook.get('handlerType') == 'command' else permits_mcp(hook, admission))
                and hook.get('trustStatus') in ('trusted', 'untrusted', 'modified'))
            command = isinstance(hook, dict) and hook.get('handlerType') == 'command' and type(hook.get('async')) is bool
            mcp = ((ordinary_row or plugin_row or managed_row and admission.get('managed_mcp') is not None) and admission.get('version') in (6, 7, 8, 9) and 'mcp_tools' in admission
                and hook.get('handlerType') == 'mcpTool' and hook.get('eventName') != 'sessionEnd'
                and all(isinstance(hook.get(key), str) and hook[key].strip() for key in ('server', 'tool'))
                and type(hook.get('timeoutSec')) is int and hook['timeoutSec'] >= 1
                and (hook.get('eventName') != 'interrupt' or hook['timeoutSec'] <= 3))
            if (not (managed_row or ordinary_row or plugin_row) or hook.get('eventName') not in USER_COMMAND_EVENTS
                    or not (command or mcp) or (not plugin_row and hook.get('pluginId') is not None)
                    or not isinstance(hook.get('key'), str) or not hook['key']
                    or not isinstance(hook.get('currentHash'), str) or not _TRUST.fullmatch(hook['currentHash'])
                    or type(hook.get('enabled')) is not bool):
                raise ValueError('原生 Hooks 来源或信任状态无效。')
            row = deepcopy(hook)
            if hook['key'] in rows and rows[hook['key']] != row:
                raise ValueError('原生 Hooks 列表包含冲突定义。')
            rows[hook['key']] = row
    return HookInspection(capture, tuple(deepcopy(list(rows.values()))), tuple(warnings))


def checked_edits(inspection, owner, revision, edits):
    if type(inspection) is not HookInspection:
        raise ValueError('Hooks 缺少后端原生检查结果。')
    inspection.verify(owner, revision)
    if not isinstance(edits, list) or not 1 <= len(edits) <= 256:
        raise ValueError('Hooks 修改列表无效。')
    known, seen, result = {row['key']: row for row in inspection.hooks}, set(), []
    for edit in edits:
        if (not isinstance(edit, dict) or set(edit) - {'key', 'enabled', 'trustedHash'}
                or 'key' not in edit or len(edit) < 2 or not isinstance(edit['key'], str)
                or edit['key'] not in known or edit['key'] in seen):
            raise ValueError('只能修改当前原生列表里的 Hooks。')
        current = known[edit['key']]
        if current.get('isManaged') or current.get('trustStatus') == 'managed':
            raise ValueError('托管 Hooks 由管理员设置，不能在用户配置中修改。')
        if ('enabled' in edit and type(edit['enabled']) is not bool
                or 'trustedHash' in edit and edit['trustedHash'] != current['currentHash']):
            raise WorkspaceConflict('Hooks 内容已改变，不能信任旧版本。')
        if edit.get('enabled') is True and current['trustStatus'] != 'trusted' and edit.get('trustedHash') != current['currentHash']:
            raise ValueError('请先信任当前 Hooks 定义。')
        seen.add(edit['key'])
        result.append(deepcopy(edit))
    return result


def merge_state(content, edits):
    from .configuration import replace_value
    from .suggestion_metadata import parse_toml
    result = content
    for edit in edits:
        for field, config_field in (('enabled', 'enabled'), ('trustedHash', 'trusted_hash')):
            if field in edit:
                result = replace_value(result, ('hooks', 'state', edit['key'], config_field), edit[field])
    parse_toml(result)
    return result


def write_state(configuration, owner, inspection, *, revision, edits, deadline=None, cancel_event=None):
    """Persist in the owner User document; an active immutable turn is never mutated."""
    from . import configuration_layers as layers
    from . import configuration_native as native
    from .configuration_launcher import _check
    cancel = cancel_event if cancel_event is not None else threading.Event()
    deadline = time.monotonic() + 30 if deadline is None else deadline
    _check(deadline, cancel)
    changes = checked_edits(inspection, owner, revision, edits)
    admission = inspection.capture
    configuration.verify_admission(admission)
    captured, policy = admission.captured, admission.policy
    selected = next(item for item in captured['documents'] if item['id'] == 'user')
    candidate = merge_state(selected['current']['content'], changes)
    documents = deepcopy([item for item in captured['documents'] if item.get('kind') == 'user'])
    next(item for item in documents if item['id'] == 'user')['current']['content'] = candidate
    native.validate_user_write(configuration.service.root, policy, documents, selected['current']['content'],
                               deadline=min(deadline, time.monotonic() + 2), cancel_event=cancel)
    result = None
    try:
        with configuration.document(owner, 'user', admission.project_id, snapshot=captured, policy=policy) as document:
            current = document.read()
            if current['revision'] != selected['current']['revision'] or current['content'] != selected['current']['content']:
                raise WorkspaceConflict('用户配置在保存前已改变，请重新读取。')
            inspection.verify(owner, revision)
            configuration._verify_requirements(policy)
            layers.verify(configuration.service, owner, admission.project_id, captured, policy.get('system_project_root_markers'))
            _check(deadline, cancel)
            saved = document.write(candidate, current['revision'])
            result = {'saved': True, 'status': 'ok', 'source_revision': saved['revision'],
                      'activation': 'next_capture', 'requires_reload': True, 'active_turn_unchanged': True}
    except Exception:
        if result is None:
            raise
        # The durable commit precedes source/grant revalidation on context exit.
        # Never present a post-commit failure as an unsaved mutation to retry.
        result['status'] = 'savedNeedsReload'
    return result
