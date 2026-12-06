"""Pure native configuration orchestration; all raw sources remain internal.

The caller owns authorization and revalidation of User/Project documents. This
module owns the fixed System namespace, OS path/hostname context and helper call.
"""
from contextlib import contextmanager
from copy import deepcopy
import ctypes
import os
from pathlib import Path
import threading
import time
import uuid

from . import configuration_native_helper as helper
from . import configuration_requirements_reader as reader
from .configuration_requirements import RequirementsUnavailable, normalize
from .native_startup_clock import expiry
from .workspace import WorkspaceConflict


def _check(deadline, cancelled):
    if cancelled.is_set():
        raise RequirementsUnavailable('配置读取已取消。')
    if time.monotonic() >= deadline:
        raise TimeoutError('配置读取超时，请重新读取。')


def _limits(deadline, cancel_event):
    deadline = expiry(deadline)
    if deadline is None:
        deadline = time.monotonic() + reader.READ_SECONDS
    if type(deadline) not in (int, float) or not float('-inf') < deadline < float('inf'):
        raise ValueError('配置读取需要有效的截止时间。')
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    _check(deadline, cancelled)
    return deadline, cancelled


def _profile_directory():
    """Resolve ~ from the trusted OS Profile folder, not CODEX_HOME or env."""
    if os.name != 'nt':
        raise RequirementsUnavailable('配置路径上下文当前仅支持 Windows。')
    from ctypes import wintypes

    class GUID(ctypes.Structure):
        _fields_ = [('a', wintypes.DWORD), ('b', wintypes.WORD),
                    ('c', wintypes.WORD), ('d', ctypes.c_ubyte * 8)]

    folder = GUID.from_buffer_copy(uuid.UUID('5e6c858f-0e22-4760-9afe-ea3317b67173').bytes_le)
    shell = ctypes.WinDLL('shell32', winmode=0x800)
    ole = ctypes.WinDLL('ole32', winmode=0x800)
    shell.SHGetKnownFolderPath.argtypes = [ctypes.POINTER(GUID), wintypes.DWORD,
        wintypes.HANDLE, ctypes.POINTER(ctypes.c_void_p)]
    shell.SHGetKnownFolderPath.restype = ctypes.c_long
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    pointer = ctypes.c_void_p()
    try:
        status = shell.SHGetKnownFolderPath(ctypes.byref(folder), 0, None, ctypes.byref(pointer))
        if status != 0 or not pointer.value:
            raise RequirementsUnavailable('无法确认配置路径上下文。')
        path = Path(ctypes.wstring_at(pointer))
        if not path.is_absolute():
            raise RequirementsUnavailable('无法确认配置路径上下文。')
        return str(path)
    finally:
        if pointer.value:
            ole.CoTaskMemFree(pointer)


def _computer_name(kind):
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
    kernel.GetComputerNameExW.argtypes = [ctypes.c_int, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
    kernel.GetComputerNameExW.restype = wintypes.BOOL
    size = wintypes.DWORD()
    kernel.GetComputerNameExW(kind, None, ctypes.byref(size))
    if not 0 < size.value <= 32768:
        return None
    buffer = ctypes.create_unicode_buffer(size.value)
    if not kernel.GetComputerNameExW(kind, buffer, ctypes.byref(size)):
        return None
    return buffer.value


def _hostname():
    if os.name != 'nt':
        raise RequirementsUnavailable('配置主机上下文当前仅支持 Windows。')

    def normalized(value):
        if value is None:
            return None
        value = value.strip().rstrip('.')
        return ''.join(chr(ord(char) + 32) if 'A' <= char <= 'Z' else char for char in value) or None

    # Match native preference for physical FQDN, with an OS hostname fallback.
    short = normalized(_computer_name(5))  # ComputerNamePhysicalDnsHostname
    if short is None:
        return None
    fully_qualified = normalized(_computer_name(7))  # ComputerNamePhysicalDnsFullyQualified
    return fully_qualified if fully_qualified and '.' in fully_qualified else short


def _context(root):
    root = Path(root)
    if not root.is_absolute():
        raise RequirementsUnavailable('配置组件根目录无效。')
    return {'root': str(root), 'home_dir': _profile_directory(), 'hostname': _hostname(),
            'auth': {'forced_login_method': None, 'forced_workspaces': None},
            'helper_sha256': helper.RELEASE['sha256'], 'protocol': 3}


@contextmanager
def capture(root, *, deadline=None, cancel_event=None):
    """Capture System/context without a child; pair with evaluate_captured."""
    deadline, cancelled = _limits(deadline, cancel_event)
    context = _context(root)
    _check(deadline, cancelled)
    with reader.capture_pure_system(cancel_event=cancelled) as system:
        _check(deadline, cancelled)
        yield {'native_helper_version': 3, '_native_context': context, '_pure_system': system}


def _verify_capture(root, captured, deadline, cancelled):
    _check(deadline, cancelled)
    if (not isinstance(captured, dict) or captured.get('native_helper_version') != 3
            or captured.get('_native_context') != _context(root)):
        raise WorkspaceConflict('配置组件或主机上下文已变化，请重新读取。')
    reader.verify_pure_system(captured['_pure_system'], cancel_event=cancelled)
    _check(deadline, cancelled)


def _request(captured, mode, documents=(), explicit=None):
    system, context = captured['_pure_system'], captured['_native_context']
    layers = []
    base = context['root']
    if mode in ('configuration', 'user_write'):
        layers.append({'id': 'system', 'kind': 'system', 'base_dir': system['directory'],
                       'content': system['config_text'] or '', 'enabled': True, 'profile': None})
        for document in documents:
            path, base = Path(document['path']), str(document['root'])
            content = document['current']['content']
            if not path.is_absolute() or not Path(base).is_absolute() or not isinstance(content, str):
                raise RequirementsUnavailable('配置文档上下文无效。')
            kind = document.get('kind', 'user' if document['id'] == 'user' else 'project')
            if kind not in ('user', 'project'):
                raise RequirementsUnavailable('配置文档类型无效。')
            layers.append({'id': document['id'], 'kind': kind, 'profile': document.get('profile'),
                'base_dir': str(path.parent), 'content': content, 'enabled': document.get('enabled', True)})
        if explicit is not None:
            if not isinstance(explicit, str):
                raise RequirementsUnavailable('显式配置必须由服务生成。')
            layers.append({'id': 'session-flags', 'kind': 'session_flags', 'base_dir': base,
                           'content': explicit, 'enabled': True, 'profile': None})
    return {'version': 3, 'mode': mode, 'base_dir': base, 'home_dir': context['home_dir'],
            'layers': layers, 'requirements_text': system['requirements_text'],
            'requirements_base_dir': system['directory'], 'hostname': context['hostname'],
            'auth': deepcopy(context['auth'])}


def _invoke(root, request, deadline, cancelled, *, prepared=None):
    _check(deadline, cancelled)
    response = (prepared(request) if prepared is not None else
                helper.run_helper(root, request, deadline=deadline, cancel_event=cancelled))
    _check(deadline, cancelled)
    if response['state'] == 'timeout':
        raise TimeoutError('配置读取超时，请重新读取。')
    if response['state'] == 'invalid':
        if request['mode'] == 'policy' or response.get('result', {}).get('error', {}).get('stage') == 'requirements':
            raise RequirementsUnavailable('安装策略包含无效的完整配置约束。')
        raise ValueError('完整配置包含无效的设置，请打开配置文件修正。')
    if response['state'] != 'valid' or not response.get('cleanup_completed'):
        raise RequirementsUnavailable('无法完成原生配置读取，请重试。')
    return response['result']


def _policy(captured, native):
    details = native['policy']
    result = normalize({'requirements': details['allowlists'] if details['present'] else None})
    unsupported = set(details['unsupported_fields'])
    startup = details['startup_compatibility']
    if not startup['api_login_allowed']:
        unsupported.add('allowed_login_methods')
    if startup['credentials_store'] == 'unsupported':
        unsupported.add('cli_auth_credentials_store')
    if startup['model_provider'] == 'unsupported':
        unsupported.add('model_provider')
    system = captured['_pure_system']
    # Pure read is broader than the already isolated app-server startup path.
    # Keep its existing gate for execution without hiding a readable config.
    try:
        unsupported.update(field for field in reader._preflight(system['requirements_raw'], system['config_raw'])
                           if field in reader._KNOWN)
    except RequirementsUnavailable:
        unsupported.add('native_startup_configuration')
    result.update(deepcopy(captured))
    result.update(installation=deepcopy(system['requirements_raw']), source_stamp=deepcopy(system['source_stamp']),
        unsupported_fields=sorted(unsupported), system_config_revision=reader._digest(system['source_stamp']['config']))
    if 'project_root_markers' in system:
        result['system_project_root_markers'] = deepcopy(system['project_root_markers'])
    result['revision'] = reader._digest({'source': result['source_stamp'], 'context': result['_native_context']})
    return result


def read_policy(root, *, cancel_event=None, deadline=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    with capture(root, deadline=deadline, cancel_event=cancelled) as captured:
        native = _invoke(root, _request(captured, 'policy'), deadline, cancelled)
        _verify_capture(root, captured, deadline, cancelled)
        return _policy(captured, native)


def verify_policy(root, snapshot, *, cancel_event=None, deadline=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    _verify_capture(root, snapshot, deadline, cancelled)
    if (snapshot.get('source_stamp') != snapshot['_pure_system']['source_stamp']
            or snapshot.get('revision') != reader._digest({'source': snapshot['source_stamp'], 'context': snapshot['_native_context']})):
        raise WorkspaceConflict('安装策略捕获记录已改变，请重新读取。')


def verify_runtime(root, snapshot, response, *, cancel_event=None, deadline=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    verify_policy(root, snapshot, deadline=deadline, cancel_event=cancelled)
    with capture(root, deadline=deadline, cancel_event=cancelled) as captured:
        if not _same_capture(captured, snapshot):
            raise WorkspaceConflict('安装策略来源已变化，请重新读取。')
        request = _request(captured, 'policy')
        request['native_requirements_response'] = deepcopy(response)
        result = _invoke(root, request, deadline, cancelled)
        _verify_capture(root, captured, deadline, cancelled)
        if result['policy']['runtime_match'] is not True:
            raise RequirementsUnavailable('执行组件安装策略与捕获的完整约束不一致。')


def evaluate_captured(root, captured, documents, *, explicit=None, deadline, cancel_event=None, prepared=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    _verify_capture(root, captured, deadline, cancelled)
    native = _invoke(root, _request(captured, 'configuration', documents, explicit), deadline, cancelled,
                     prepared=prepared)
    _verify_capture(root, captured, deadline, cancelled)
    return {'projection': native['projection'], 'present': native['present'], 'origins': native['origins'],
            'policy': _policy(captured, native), 'chat_defaults': native['chat_defaults']}


def evaluate(root, policy, documents, *, explicit=None, deadline, cancel_event=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    verify_policy(root, policy, deadline=deadline, cancel_event=cancelled)
    with capture(root, deadline=deadline, cancel_event=cancelled) as captured:
        if not _same_capture(captured, policy):
            raise WorkspaceConflict('安装策略来源已变化，请重新读取。')
        return evaluate_captured(root, captured, documents, explicit=explicit,
            deadline=deadline, cancel_event=cancelled)


def validate_user_write(root, policy, documents, original_content, *, deadline, cancel_event=None):
    deadline, cancelled = _limits(deadline, cancel_event)
    verify_policy(root, policy, deadline=deadline, cancel_event=cancelled)
    with capture(root, deadline=deadline, cancel_event=cancelled) as captured:
        if not _same_capture(captured, policy):
            raise WorkspaceConflict('安装策略来源已变化，请重新读取。')
        request = _request(captured, 'user_write', documents)
        request['user_write_original_content'] = original_content
        native = _invoke(root, request, deadline, cancelled)
        _verify_capture(root, captured, deadline, cancelled)
        return {'projection': native['projection'], 'present': native['present'], 'origins': native['origins'],
                'policy': _policy(captured, native), 'chat_defaults': native['chat_defaults']}


def _same_capture(first, second):
    # Compare original source identity/text, not parsed TOML (NaN != NaN and
    # Python datetime precision is not the source text's precision).
    return (first['_native_context'] == second['_native_context']
        and all(first['_pure_system'][key] == second['_pure_system'][key]
                for key in ('source_stamp', 'directory', 'config_text', 'requirements_text')))
