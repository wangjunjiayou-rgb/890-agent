"""Read pinned Windows installation policy without a user or project profile.

Only the system KnownFolder namespace is inspected. Existing files stay locked
against replacement during native reads; missing files are checked again. This
does not promise a transaction against an administrator creating a missing file.
Raw policy and source stamps are internal and must never be serialized to clients.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import ctypes
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import threading
import time
import uuid

from .artifact_access import file_identity, open_registered_file
from .configuration_requirements import RequirementsUnavailable, canonical_reviewer, normalize
from .native_startup_clock import StartupBudget, expiry, local_preparation
from .package import runtime_executable
from .runtime import RUNTIME_VERSION
from .suggestion_metadata import parse_toml
from .transport import StdioJsonRpcTransport
from .workspace import WorkspaceConflict

SOURCE_LIMIT = 1024 * 1024
READ_SECONDS = 20.0
WINDOWS_WRITER_START_SECONDS = 30.0
_slots = threading.BoundedSemaphore(2)
_FOUR = {
    'allowed_approval_policies': 'allowedApprovalPolicies',
    'allowed_approvals_reviewers': 'allowedApprovalsReviewers',
    'allowed_sandbox_modes': 'allowedSandboxModes',
    'allowed_web_search_modes': 'allowedWebSearchModes',
}
_KNOWN = frozenset(_FOUR) | frozenset({
    'allowed_login_methods', 'allowed_chatgpt_workspaces', 'cli_auth_credentials_store',
    'chatgpt_base_url', 'sqlite_home', 'log_dir', 'model_catalog_json', 'model_provider',
    'model_providers', 'check_for_update_on_startup', 'allow_login_shell', 'feedback',
    'allowed_permission_profiles', 'default_permissions', 'remote_sandbox_config',
    'allow_managed_hooks_only', 'allow_browser_and_computer_use', 'allow_appshots',
    'allow_remote_control', 'computer_use', 'browser_use', 'in_app_browser', 'windows',
    'features', 'feature_requirements', 'hooks', 'mcp_servers', 'plugins', 'marketplaces',
    'apps', 'rules', 'enforce_residency', 'experimental_network', 'application',
    'permissions', 'auto_review', 'models', 'additional_developer_instructions',
    'guardian_policy_config', 'guardian_extra_policy',
})
_STARTUP_UNSUPPORTED = frozenset({
    'allowed_chatgpt_workspaces', 'chatgpt_base_url', 'sqlite_home', 'log_dir',
    'model_catalog_json', 'model_providers', 'features', 'feature_requirements', 'hooks',
})
_SYSTEM_SCALARS = frozenset({
    'approval_policy', 'approvals_reviewer', 'sandbox_mode', 'web_search',
    'model_verbosity', 'model_reasoning_summary', 'sandbox_workspace_write',
    'project_root_markers',
})
_API_SOURCE = {
    **{value: key for key, value in _FOUR.items()},
    'modelProvider': 'model_provider', 'modelProviders': 'model_providers',
    'cliAuthCredentialsStore': 'cli_auth_credentials_store', 'chatgptBaseUrl': 'chatgpt_base_url',
    'application': 'application', 'additionalDeveloperInstructions': 'additional_developer_instructions',
    'allowedWindowsSandboxImplementations': 'windows', 'allowedPermissionProfiles': 'allowed_permission_profiles',
    'defaultPermissions': 'default_permissions', 'allowManagedHooksOnly': 'allow_managed_hooks_only',
    'allowBrowserAndComputerUse': 'allow_browser_and_computer_use', 'allowAppshots': 'allow_appshots',
    'allowRemoteControl': 'allow_remote_control', 'computerUse': 'computer_use',
    'browserUse': 'browser_use', 'inAppBrowser': 'in_app_browser', 'featureRequirements': 'features',
    'hooks': 'hooks', 'enforceResidency': 'enforce_residency', 'network': 'experimental_network',
    'autoReview': 'auto_review', 'models': 'models', 'sqliteHome': 'sqlite_home', 'logDir': 'log_dir',
    'modelCatalogJson': 'model_catalog_json', 'checkForUpdateOnStartup': 'check_for_update_on_startup',
    'allowLoginShell': 'allow_login_shell', 'feedback': 'feedback',
}


def _cancel(cancelled):
    if cancelled.is_set():
        raise RequirementsUnavailable('安装策略读取已取消。')


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def _system_directory():
    if os.name != 'nt':
        raise RequirementsUnavailable('安装策略读取当前仅支持 Windows。')
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [('a', wintypes.DWORD), ('b', wintypes.WORD),
                    ('c', wintypes.WORD), ('d', ctypes.c_ubyte * 8)]

    folder = GUID.from_buffer_copy(uuid.UUID('62AB5D82-FDC1-4DC3-A9DD-070D1D495D97').bytes_le)
    shell = ctypes.WinDLL('shell32', winmode=0x800)
    ole = ctypes.WinDLL('ole32', winmode=0x800)
    shell.SHGetKnownFolderPath.argtypes = [ctypes.POINTER(GUID), wintypes.DWORD,
                                          wintypes.HANDLE, ctypes.POINTER(ctypes.c_void_p)]
    shell.SHGetKnownFolderPath.restype = ctypes.c_long
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    pointer = ctypes.c_void_p()
    try:
        status = shell.SHGetKnownFolderPath(ctypes.byref(folder), 0, None, ctypes.byref(pointer))
        # Match the pinned loader's fallback, never the mutable ProgramData env.
        base = ctypes.wstring_at(pointer) if status == 0 and pointer.value else r'C:\ProgramData'
    finally:
        if pointer.value:
            ole.CoTaskMemFree(pointer)
    return Path(base) / 'OpenAI' / 'Codex'


def _source_text(path, stack):
    ancestors = []
    for component in (*reversed(path.parents), path):
        try:
            details = component.lstat()
        except FileNotFoundError:
            return None, {'path': str(path), 'absent_at': str(component), 'ancestors': ancestors}
        if stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400:
            raise RequirementsUnavailable('安装策略路径不能包含链接或重解析点。')
        if component != path:
            if not stat.S_ISDIR(details.st_mode):
                raise RequirementsUnavailable('安装策略目录无效。')
            ancestors.append({'path': str(component), 'device': details.st_dev, 'inode': details.st_ino})
    if not stat.S_ISREG(details.st_mode) or details.st_nlink != 1 or details.st_size > SOURCE_LIMIT:
        raise RequirementsUnavailable('安装策略必须是读取限制内的独立普通文件。')
    identity = file_identity(details)
    handle = stack.enter_context(open_registered_file(path, identity))
    data = handle.read(SOURCE_LIMIT + 1)
    if len(data) != identity['st_size'] or file_identity(os.fstat(handle.fileno())) != identity:
        raise RequirementsUnavailable('安装策略在读取期间已变化。')
    return data.decode('utf-8-sig'), {'path': str(path), 'identity': identity,
        'sha256': hashlib.sha256(data).hexdigest(), 'ancestors': ancestors}


def _source(path, stack):
    text, stamp = _source_text(path, stack)
    return parse_toml(text) if text is not None else {}, stamp


def _sources(stack):
    directory = _system_directory()
    if not directory.is_absolute() or str(directory).startswith(('\\\\', '//')):
        raise RequirementsUnavailable('安装策略目录必须位于本机。')
    requirements, policy_stamp = _source(directory / 'requirements.toml', stack)
    config, config_stamp = _source(directory / 'config.toml', stack)
    return requirements, config, {'runtime': RUNTIME_VERSION, 'namespace': str(directory),
                                'requirements': policy_stamp, 'config': config_stamp}


def _pure_sources(stack, cancelled):
    _cancel(cancelled)
    directory = _system_directory()
    if not directory.is_absolute() or str(directory).startswith(('\\\\', '//')):
        raise RequirementsUnavailable('安装策略目录必须位于本机。')
    requirements_text, policy_stamp = _source_text(directory / 'requirements.toml', stack)
    _cancel(cancelled)
    config_text, config_stamp = _source_text(directory / 'config.toml', stack)
    _cancel(cancelled)
    return {'version': 1, 'directory': str(directory), 'config_text': config_text,
        'requirements_text': requirements_text,
        'source_stamp': {'runtime': RUNTIME_VERSION, 'namespace': str(directory),
                         'requirements': policy_stamp, 'config': config_stamp}}


@contextmanager
def capture_pure_system(*, cancel_event=None):
    """Hold fixed-namespace raw sources for the pure helper, without native RPC.

    Text is UTF-8-sig decoded, never TOML reserialized. None means absent, while
    an empty file is ''. Raw syntax is parsed but ordinary types and unknown
    requirements are left intact for their respective authoritative consumers.
    Call verify_pure_system before accepting work performed inside this lease.
    """
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    with ExitStack() as sources:
        try:
            snapshot = _pure_sources(sources, cancelled)
            for name in ('config', 'requirements'):
                text = snapshot[name + '_text']
                snapshot[name + '_raw'] = parse_toml(text) if text is not None else {}
                _cancel(cancelled)
            if 'project_root_markers' in snapshot['config_raw']:
                snapshot['project_root_markers'] = snapshot['config_raw']['project_root_markers']
            verify_pure_system(snapshot, cancel_event=cancelled)
        except (RequirementsUnavailable, WorkspaceConflict):
            raise
        except Exception:
            raise RequirementsUnavailable('无法安全捕获系统配置原文。') from None
        # Consumer exceptions are not reclassified as a source-read failure.
        yield snapshot


def verify_pure_system(snapshot, *, cancel_event=None):
    """Re-read KnownFolder sources, never paths supplied by the snapshot."""
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    try:
        if type(snapshot) is not dict or type(snapshot.get('version')) is not int or snapshot['version'] != 1:
            raise RequirementsUnavailable('系统配置捕获记录无效。')
        with ExitStack() as sources:
            current = _pure_sources(sources, cancelled)
            if any(current[key] != snapshot[key] for key in (
                    'directory', 'source_stamp', 'config_text', 'requirements_text')):
                raise WorkspaceConflict('系统配置来源已变化，请重新读取配置。')
            _cancel(cancelled)
    except (RequirementsUnavailable, WorkspaceConflict):
        raise
    except Exception:
        raise RequirementsUnavailable('无法重新核对系统配置原文。') from None


def _preflight(raw, config):
    if set(config) - _SYSTEM_SCALARS:
        raise RequirementsUnavailable('系统配置含尚未接入隔离读取的设置，未启动策略读取进程。')
    if (set(raw) - _KNOWN or set(raw) & _STARTUP_UNSUPPORTED
            or raw.get('cli_auth_credentials_store', 'ephemeral') != 'ephemeral'
            or raw.get('model_provider', 'workbench') != 'workbench'
            or raw.get('check_for_update_on_startup', False) is not False
            or raw.get('allow_login_shell', False) is not False
            or raw.get('feedback', {'enabled': False}) != {'enabled': False}):
        raise RequirementsUnavailable('安装策略包含尚不能安全隔离读取的认证、启动或未知约束。')
    login = raw.get('allowed_login_methods', ['api', 'chatgpt'])
    if (not isinstance(login, list) or 'api' not in login
            or any(value not in ('api', 'chatgpt') for value in login)):
        raise RequirementsUnavailable('安装策略要求当前隔离读取器未使用的登录方式。')
    # Exact requirements compatible with our private reader are not tool policy.
    compatible = {'allowed_login_methods', 'cli_auth_credentials_store', 'model_provider',
                  'check_for_update_on_startup', 'allow_login_shell', 'feedback'}
    return sorted(set(raw) - set(_FOUR) - compatible)


def _system_config(config):
    """Project only the six supported controls; reviewer is a separate consumer."""
    from .configuration import OPTIONS, valid
    result = {}
    for key in OPTIONS:
        value = config
        for part in key.split('.'):
            if not isinstance(value, dict):
                raise RequirementsUnavailable('系统配置项的上层格式无效。')
            if part not in value:
                break
            value = value[part]
        else:
            if not valid(key, value, existing=True):
                raise RequirementsUnavailable('系统配置包含无效或尚未支持的配置值。')
            result[key] = value
    return result


def read_system_summary(*, cancel_event=None):
    """Fresh one-key read inside the caller's bounded worker; no native RPC.

    Absence is explicit. Cancellation, malformed data or a changed source are
    read failures, not an authorization conflict on an owned project directory.
    """
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    try:
        _cancel(cancelled)
        directory = _system_directory()
        if not directory.is_absolute() or str(directory).startswith(('\\\\', '//')):
            raise RequirementsUnavailable('系统配置目录必须位于本机。')
        with ExitStack() as sources:
            config, stamp = _source(directory / 'config.toml', sources)
            _cancel(cancelled)
            present = 'model_reasoning_summary' in config
            value = config.get('model_reasoning_summary')
            # Keep the first verified handle held through the second read.
            current_directory = _system_directory()
            if current_directory != directory:
                raise RequirementsUnavailable('系统配置来源在读取期间已变化。')
            _, current = _source(directory / 'config.toml', sources)
            _cancel(cancelled)
            if current != stamp:
                raise RequirementsUnavailable('系统配置来源在读取期间已变化。')
            result = {'present': present, 'value': value, 'revision': _digest(stamp)}
            if 'project_root_markers' in config:
                from .configuration_layers import markers
                result['project_root_markers'] = markers(config['project_root_markers'])
            return result
    except RequirementsUnavailable:
        raise
    except Exception:
        raise RequirementsUnavailable('无法安全读取系统摘要设置。') from None


def _four_projection(raw):
    result = {}
    for key, field in _FOUR.items():
        value = raw.get(key)
        if value is not None:
            if not isinstance(value, list):
                raise RequirementsUnavailable('安装策略选项格式无效。')
            value = json.loads(json.dumps(value))
            if key == 'allowed_approvals_reviewers':
                value = [canonical_reviewer(item) for item in value]
            elif key == 'allowed_web_search_modes' and 'disabled' not in value:
                value.append('disabled')
            elif key == 'allowed_approval_policies':
                value = ['on-request' if item == 'on-failure' else item for item in value]
                for item in value:
                    if isinstance(item, dict) and isinstance(item.get('granular'), dict):
                        item['granular'].setdefault('skill_approval', False)
                        item['granular'].setdefault('request_permissions', False)
            elif key == 'allowed_sandbox_modes':
                value = [item for item in value if item != 'external-sandbox']
        result[field] = value
    return result


def _consistent(raw, response):
    result = normalize(response)
    required = result['requirements'] or {}
    for field, value in required.items():
        if value is None:
            continue
        if field == 'allowedLoginMethods':
            if (not isinstance(value, list) or any(item not in ('api', 'chatgpt') for item in value)
                    or set(value) != set(raw.get('allowed_login_methods', ['api', 'chatgpt']))):
                raise RequirementsUnavailable('原生安装策略出现未确认的登录限制。')
        elif _API_SOURCE.get(field) not in raw:
            raise RequirementsUnavailable('原生安装策略出现未确认的额外约束。')
    for field in ('modelProvider', 'cliAuthCredentialsStore', 'checkForUpdateOnStartup', 'allowLoginShell', 'feedback'):
        key = _API_SOURCE[field]
        if key in raw and required.get(field) != raw[key]:
            raise RequirementsUnavailable('原生安装策略与已验证的启动约束不一致。')
    # Remote sandbox conditional overrides are preserved but not admitted for
    # execution; the full source cannot be reduced to these four public lists.
    if 'remote_sandbox_config' not in raw:
        expected = _four_projection(raw)
        if any(required.get(field) != value for field, value in expected.items()):
            raise RequirementsUnavailable('原生安装策略与已验证的系统文件不一致。')
    if not raw and result['requirements'] is not None:
        raise RequirementsUnavailable('原生安装策略出现未确认的额外来源。')
    return result


@contextmanager
def _native_session(root, cancelled, deadline, *, strict=True):
    with tempfile.TemporaryDirectory(prefix='890-policy-reader-') as temporary:
        private = Path(temporary)
        home, work, profile = private / 'home', private / 'work', private / 'profile'
        for directory in (home, work, profile):
            directory.mkdir()
        # A private marker bounds bootstrap project discovery too. The RPC itself
        # omits cwd. No approval/sandbox/reviewer/web preference masks native defaults.
        marker = '.890-policy-root-' + uuid.uuid4().hex
        (work / marker).touch()
        config = '\n'.join([
            'model_provider = "workbench"', 'model = "gpt-5.5"',
            'cli_auth_credentials_store = "ephemeral"', 'check_for_update_on_startup = false',
            'allow_login_shell = false', 'project_root_markers = [' + json.dumps(marker) + ']',
            '[model_providers.workbench]', 'name = "890 policy reader"',
            'base_url = "http://127.0.0.1:9/v1"', 'wire_api = "responses"',
            'requires_openai_auth = false', 'request_max_retries = 0',
            '[features]', 'apps = false', 'plugins = false', 'hooks = false',
            'plugin_hooks = false', 'shell_tool = false', 'shell_snapshot = false',
            'shell_snapshot_v2 = false', 'skip_host_skill_discovery = true',
            'memories = false', 'multi_agent = false', 'multi_agent_v2 = false',
            'js_repl = false', 'code_mode = false', '[feedback]', 'enabled = false', '',
        ])
        (home / 'config.toml').write_text(config, encoding='utf-8')
        env = {key: value for key, value in os.environ.items()
               if key.upper() in {'SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'COMSPEC', 'PATHEXT'}}
        env.update(CODEX_HOME=str(home), USERPROFILE=str(profile), HOME=str(profile),
                   LOCALAPPDATA=str(profile / 'Local'), APPDATA=str(profile / 'Roaming'))
        _cancel(cancelled)
        arguments = ['--strict-config'] if strict else ['--config', 'cli_auth_credentials_store="ephemeral"']
        executable = runtime_executable(root)
        if time.monotonic() >= expiry(deadline):
            raise RequirementsUnavailable('安装策略读取超时。')
        _cancel(cancelled)
        started = time.monotonic()
        with local_preparation(deadline):
            process = StdioJsonRpcTransport([str(executable), *arguments, '--listen', 'stdio://'],
                                            cwd=str(work), env=env, stderr_limit=0)
        start_seconds = time.monotonic() - started
        done = threading.Event()

        def close_on_cancel():
            while not done.wait(0.05):
                if cancelled.is_set():
                    process.close()
                    return

        watcher = threading.Thread(target=close_on_cancel, name='policy-reader-cancel', daemon=True)
        try:
            # The Windows constructor can block inside CreateProcess. Reap the
            # returned transport before any RPC when its own startup limit expired.
            if isinstance(deadline, StartupBudget) and start_seconds > WINDOWS_WRITER_START_SECONDS:
                raise RequirementsUnavailable('安装策略组件启动超时。')
            _cancel(cancelled)
            watcher.start()
            def request(method, params):
                _cancel(cancelled)
                remaining = expiry(deadline) - time.monotonic()
                if remaining <= 0:
                    raise RequirementsUnavailable('安装策略读取超时。')
                return process.request(method, params, timeout=min(10, remaining))

            initialized = request('initialize', {'clientInfo': {'name': '890_policy_reader', 'version': '1'},
                                                  'capabilities': {'experimentalApi': True}})
            if (f'/{RUNTIME_VERSION} ' not in initialized.get('userAgent', '')
                    or Path(initialized.get('codexHome', '')).resolve() != home.resolve()):
                raise RequirementsUnavailable('安装策略读取组件身份不匹配。')
            process.notify('initialized', {})
            yield request, home
        finally:
            done.set()
            process.close()
            if watcher.ident is not None:
                watcher.join(timeout=1)


def _native_read(root, cancelled, deadline):
    with _native_session(root, cancelled, deadline) as (request, _):
        return request('configRequirements/read', {})


def read(root, *, cancel_event=None):
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    deadline = time.monotonic() + READ_SECONDS
    acquired = False
    try:
        _cancel(cancelled)
        while not acquired:
            acquired = _slots.acquire(timeout=0.05)
            _cancel(cancelled)
            if time.monotonic() >= deadline:
                raise RequirementsUnavailable('安装策略读取繁忙，请稍后重试。')
        with ExitStack() as sources:
            raw, config, stamp = _sources(sources)
            unsupported = _preflight(raw, config)
            system_config = _system_config(config)
            reviewer = canonical_reviewer(config['approvals_reviewer']) if 'approvals_reviewer' in config else None
            from .configuration_layers import markers
            root_markers = markers(config['project_root_markers']) if 'project_root_markers' in config else None
            response = _native_read(root, cancelled, deadline)
            _cancel(cancelled)
            verify({'source_stamp': stamp})
            result = _consistent(raw, response)
            result.update(installation=raw, source_stamp=stamp, unsupported_fields=unsupported,
                          system_config=system_config, system_config_revision=_digest(stamp['config']))
            if reviewer is not None:
                result['system_approvals_reviewer'] = reviewer
            if root_markers is not None:
                result['system_project_root_markers'] = root_markers
            result['revision'] = _digest({'source': stamp, 'requirements': result['requirements']})
            verify(result)
            return result
    except (RequirementsUnavailable, WorkspaceConflict):
        raise
    except Exception:
        raise RequirementsUnavailable('无法安全读取安装策略；请重试或检查本机安装策略。') from None
    finally:
        if acquired:
            _slots.release()


def verify(snapshot, *, cancel_event=None, deadline=None):
    """Re-read the fixed namespace, not caller-controlled paths in the snapshot."""
    if isinstance(snapshot, dict) and snapshot.get('native_helper_version') in (2, 3):
        from .configuration_native import verify_policy
        return verify_policy(snapshot['_native_context']['root'], snapshot,
                             cancel_event=cancel_event, deadline=deadline)
    try:
        if cancel_event is not None:
            _cancel(cancel_event)
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError('安装策略复核超时。')
        with ExitStack() as sources:
            _, _, current = _sources(sources)
            if current != snapshot['source_stamp']:
                raise WorkspaceConflict('安装策略来源已变化，请重新读取配置。')
        if cancel_event is not None:
            _cancel(cancel_event)
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError('安装策略复核超时。')
    except (RequirementsUnavailable, WorkspaceConflict, TimeoutError):
        raise
    except Exception:
        raise RequirementsUnavailable('无法重新核对安装策略来源。') from None


def verify_runtime(snapshot, response, *, cancel_event=None, deadline=None):
    if isinstance(snapshot, dict) and snapshot.get('native_helper_version') in (2, 3):
        from .configuration_native import verify_runtime as verify_pure_runtime
        return verify_pure_runtime(snapshot['_native_context']['root'], snapshot, response,
                                   cancel_event=cancel_event, deadline=deadline)
    verify(snapshot, cancel_event=cancel_event, deadline=deadline)
    try:
        result = _consistent(snapshot['installation'], response)
        if result['requirements'] != snapshot['requirements']:
            raise RequirementsUnavailable('执行组件安装策略已变化，请重新提交。')
    except (ValueError, TypeError):
        raise RequirementsUnavailable('执行组件安装策略格式无效。') from None
