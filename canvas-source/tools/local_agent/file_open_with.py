"""Explicit, project-bound Windows application choices; never changes associations."""
from __future__ import annotations

from contextlib import contextmanager, nullcontext, ExitStack
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import stat
import subprocess
import threading

from .artifact_access import file_identity, local_io_path, open_registered_file, validate_local_artifact, windows_short_path_matches, workspace_root_grant
from .workspace import WorkspaceConflict
from .open_target_preferences import OpenTargetPreferences, preferred_target
from .custom_file_handlers import CustomFileHandlers, spawn_custom, wait_custom


NATIVE_EXTENSIONS = frozenset('pdf png jpg jpeg gif bmp tiff ico webp mov mp4 m4v avi mkv webm mpg mpeg mp3 wav m4a aac aiff aif flac caf zip tar gz tgz bz2 tbz xz txz 7z rar sketch fig psd ai indd xd doc docx xls xlsm xlsx csv ppt pptx key pages numbers html htm'.split())
TARGETS = (
    ('vscode', 'VS Code', 'editor'), ('vscodeInsiders', 'VS Code Insiders', 'editor'),
    ('visualStudio', 'Visual Studio', 'editor'), ('cursor', 'Cursor', 'editor'),
    ('sublimeText', 'Sublime Text', 'editor'), ('zed', 'Zed', 'editor'),
    ('antigravity', 'Antigravity', 'editor'), ('githubDesktop', 'GitHub Desktop', 'editor'),
    ('systemDefault', 'Default app', 'systemDefault'), ('fileManager', 'File Explorer', 'fileManager'),
    ('terminal', 'Terminal', 'terminal'), ('gitBash', 'Git Bash', 'terminal'),
    ('cmder', 'Cmder', 'terminal'), ('wsl', 'WSL', 'terminal'),
    ('androidStudio', 'Android Studio', 'editor'), ('intellij', 'IntelliJ IDEA', 'editor'),
    ('rider', 'Rider', 'editor'), ('pycharm', 'PyCharm', 'editor'),
    ('webstorm', 'WebStorm', 'editor'), ('phpstorm', 'PhpStorm', 'editor'),
)


def available():
    return os.name == 'nt' and callable(getattr(os, 'startfile', None))


def _existing(values):
    for value in values:
        if value:
            path = Path(value)
            try:
                if path.is_file():
                    return str(path.absolute())
            except OSError:
                continue
    return None


def _which(*names):
    # Python 3.10's Windows shutil.which prepends the process cwd implicitly.
    # Only explicit absolute PATH directories are application discovery roots.
    suffixes = os.environ.get('PATHEXT', '.COM;.EXE;.BAT;.CMD').split(';')
    for name in names:
        variants = [name] if Path(name).suffix else [name, *[name + suffix for suffix in suffixes if suffix]]
        result = _existing(Path(directory.strip('"')) / value
                           for directory in os.environ.get('PATH', '').split(os.pathsep)
                           if directory and Path(directory.strip('"')).is_absolute()
                           for value in variants)
        if result:
            return result
    return None


def _roots():
    local = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local')
    return [local / 'Programs', *[Path(os.environ[key]) for key in ('ProgramFiles', 'ProgramFiles(x86)') if os.environ.get(key)]]


def _installed(*parts):
    return _existing(root.joinpath(*relative) for root in _roots() for relative in parts)


def _gui(command, executable):
    if not command:
        return None
    path = Path(command)
    return _existing([path.parent.parent / executable if path.parent.name.lower() == 'bin' else None,
                      path.parent / executable])


def _shortcut_target(path):
    """Read only the IShellLink target, never execute shortcut arguments."""
    import ctypes
    import uuid
    from ctypes import wintypes
    class GUID(ctypes.Structure):
        _fields_ = [('bytes', ctypes.c_ubyte * 16)]
        @classmethod
        def parse(cls, value):
            return cls((ctypes.c_ubyte * 16).from_buffer_copy(uuid.UUID(value).bytes_le))
    ole = ctypes.OleDLL('ole32')
    ole.CoInitialize.restype = ctypes.c_long
    initialized = ole.CoInitialize(None)
    if initialized < 0:
        return None
    link, persist = ctypes.c_void_p(), ctypes.c_void_p()
    def method(pointer, index, restype, *args):
        table = ctypes.cast(pointer, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
        return ctypes.WINFUNCTYPE(restype, ctypes.c_void_p, *args)(table[index])
    try:
        clsid = GUID.parse('00021401-0000-0000-c000-000000000046')
        iid = GUID.parse('000214f9-0000-0000-c000-000000000046')
        ole.CoCreateInstance.argtypes = [ctypes.POINTER(GUID), ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p)]
        if ole.CoCreateInstance(ctypes.byref(clsid), None, 1, ctypes.byref(iid), ctypes.byref(link)) < 0:
            return None
        iid_file = GUID.parse('0000010b-0000-0000-c000-000000000046')
        if method(link, 0, ctypes.c_long, ctypes.POINTER(GUID), ctypes.POINTER(ctypes.c_void_p))(link, ctypes.byref(iid_file), ctypes.byref(persist)) < 0:
            return None
        if method(persist, 5, ctypes.c_long, wintypes.LPCWSTR, wintypes.DWORD)(persist, str(path), 0) < 0:
            return None
        buffer = ctypes.create_unicode_buffer(32768)
        if method(link, 3, ctypes.c_long, wintypes.LPWSTR, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)(link, buffer, len(buffer), None, 4) < 0:
            return None
        return _existing([buffer.value])
    finally:
        for pointer in (persist, link):
            if pointer.value:
                method(pointer, 2, ctypes.c_ulong)(pointer)
        ole.CoUninitialize()


def _shortcut(*names):
    # The two actual Start Menu roots, not a drive-wide application scan.
    pending = [Path(os.environ[key]) / 'Microsoft' / 'Windows' / 'Start Menu' / 'Programs'
               for key in ('APPDATA', 'ProgramData') if os.environ.get(key)]
    remaining = 5000
    while pending and remaining:
        directory = pending.pop()
        try:
            for child in directory.iterdir():
                if remaining <= 0:
                    break
                remaining -= 1
                info = child.lstat()
                if child.is_symlink() or getattr(info, 'st_file_attributes', 0) & 0x400:
                    continue
                if child.is_dir():
                    pending.append(child)
                elif child.name.lower() in {name.lower() for name in names}:
                    try:
                        target = _shortcut_target(child)
                    except OSError:
                        target = None
                    if target:
                        return target
                if not remaining:
                    break
        except OSError:
            continue
    return None


def _visual_studio():
    result = _which('devenv.exe', 'devenv') or _installed(*[
        ('Microsoft Visual Studio', year, edition, 'Common7', 'IDE', 'devenv.exe')
        for year in ('2022', '2019', '2017')
        for edition in ('Community', 'Professional', 'Enterprise', 'Preview', 'BuildTools')])
    if result:
        return result
    vswhere = _existing(Path(os.environ[key]) / 'Microsoft Visual Studio' / 'Installer' / 'vswhere.exe'
                        for key in ('ProgramFiles(x86)', 'ProgramFiles') if os.environ.get(key))
    if vswhere:
        try:
            output = subprocess.run([vswhere, '-products', '*', '-all', '-find', '**\\Common7\\IDE\\devenv.exe',
                                     '-utf8', '-nologo', '-prerelease'], capture_output=True, timeout=3,
                                    creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), check=False)
            if output.returncode == 0:
                return _existing(output.stdout.decode('utf-8', errors='replace').splitlines())
        except (OSError, subprocess.TimeoutExpired):
            pass
    return None


def _jetbrains(commands, prefixes, executables, android=False):
    result = _which(*commands)
    if result:
        return result
    for key in ('ProgramFiles', 'ProgramFiles(x86)'):
        if not os.environ.get(key):
            continue
        folder = Path(os.environ[key]) / 'JetBrains'
        try:
            children = sorted(folder.iterdir(), key=lambda p: p.name, reverse=True)
        except OSError:
            continue
        result = _existing(child / 'bin' / name for child in children
                           if any(child.name.lower().startswith(prefix) for prefix in prefixes)
                           for name in executables)
        if result:
            return result
    return _installed(*[('Android', 'Android Studio', 'bin', name) for name in executables]) if android else None


def _wsl_available():
    executable = _which('wsl.exe')
    if not executable:
        return False
    def query(args):
        result = subprocess.run([executable, *args], capture_output=True, timeout=3, check=False,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if result.returncode or len(result.stdout) > 10240:
            return None
        raw = result.stdout
        return raw.decode('utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else
                          'utf-16-le' if b'\0' in raw else 'utf-8', errors='replace')
    try:
        if query(['--status']) is None:
            return False
        verbose = query(['--list', '--verbose'])
        if verbose and any(line.lstrip().startswith('*') for line in verbose.splitlines()):
            return True
        quiet = query(['--list', '--quiet'])
        return bool(quiet and any(line.strip().lower().startswith('ubuntu') for line in quiet.splitlines()))
    except (OSError, subprocess.TimeoutExpired):
        return False


def discover_targets():
    """Internal executable paths never enter the public target response."""
    if not available():
        return []
    local = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData' / 'Local')
    result = {}
    for id_, command, exe, folder in (
            ('vscode', 'code', 'Code.exe', 'Microsoft VS Code'),
            ('vscodeInsiders', 'code-insiders', 'Code - Insiders.exe', 'Microsoft VS Code Insiders')):
        found = _which(command)
        result[id_] = _gui(found, exe) or (found if found and Path(found).name.lower() == exe.lower() else None) or _installed((folder, exe))
    result['visualStudio'] = _visual_studio()
    cursor = _which('cursor')
    result['cursor'] = (_existing([cursor]) if cursor and Path(cursor).name.lower() == 'cursor.exe' else None)
    if cursor and len(Path(cursor).parents) >= 4 and [p.name.lower() for p in Path(cursor).parents[:3]] == ['bin', 'app', 'resources']:
        result['cursor'] = result['cursor'] or _existing([Path(cursor).parents[3] / 'Cursor.exe'])
    result['cursor'] = result['cursor'] or _installed(('Cursor', 'Cursor.exe'))
    sublime = _which('subl.exe', 'subl')
    result['sublimeText'] = _gui(sublime, 'sublime_text.exe') or sublime or _installed(('Sublime Text', 'sublime_text.exe'), ('Sublime Text', 'subl.exe'))
    result['zed'] = _which('zed.exe', 'zed') or _installed(('Zed', 'Zed.exe'))
    result['antigravity'] = _which('antigravity.exe', 'antigravity.cmd', 'antigravity') or _installed(*[
        (folder, *tail) for folder in ('Antigravity', 'antigravity')
        for tail in (('Antigravity.exe',), ('bin', 'antigravity.cmd'), ('resources', 'app', 'bin', 'antigravity.cmd'))])
    github = _which('github.exe', 'github')
    result['githubDesktop'] = _gui(github, 'GitHubDesktop.exe') or github or _existing([
        local / 'GitHubDesktop' / 'GitHubDesktop.exe', local / 'GitHub Desktop' / 'GitHubDesktop.exe']) or _installed(
        ('GitHub Desktop', 'GitHubDesktop.exe'), ('GitHubDesktop', 'GitHubDesktop.exe'))
    result['systemDefault'] = 'system-default'
    result['fileManager'] = 'file-manager'
    result['terminal'] = _which('wt.exe') or _existing([local / 'Microsoft' / 'WindowsApps' / 'wt.exe']) or _shortcut('Terminal.lnk', 'Windows Terminal.lnk')
    bash = _which('git-bash.exe', 'git-bash')
    result['gitBash'] = _gui(bash, 'git-bash.exe') or bash or _installed(('Git', 'git-bash.exe'), ('Git', 'bin', 'bash.exe'))
    result['cmder'] = _existing([Path(os.environ['CMDER_ROOT']) / 'Cmder.exe'] if os.environ.get('CMDER_ROOT') else []) or _which('cmder.exe', 'cmder') or _shortcut('Cmder.lnk')
    result['wsl'] = result['terminal'] if result['terminal'] and _wsl_available() else None
    for id_, base, prefixes in (
            ('androidStudio', 'studio', ('android studio',)), ('intellij', 'idea', ('intellij idea', 'idea')),
            ('rider', 'rider', ('rider',)), ('pycharm', 'pycharm', ('pycharm',)),
            ('webstorm', 'webstorm', ('webstorm',)), ('phpstorm', 'phpstorm', ('phpstorm',))):
        result[id_] = _jetbrains((base + '64.exe', base + '.exe', base), prefixes,
                                (base + '64.exe', base + '.exe'), id_ == 'androidStudio')
    return [dict(id=id_, label=label, kind=kind, command=result[id_]) for id_, label, kind in TARGETS if result.get(id_)]


def _reveal(path):
    import ctypes
    from ctypes import wintypes
    ole, shell = ctypes.OleDLL('ole32'), ctypes.WinDLL('shell32')
    initialized = ole.CoInitialize(None)
    if initialized < 0:
        raise OSError('无法初始化文件位置操作')
    item = ctypes.c_void_p()
    try:
        shell.SHParseDisplayName.argtypes = [wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p), wintypes.DWORD, ctypes.c_void_p]
        shell.SHParseDisplayName.restype = ctypes.c_long
        shell.SHOpenFolderAndSelectItems.argtypes = [ctypes.c_void_p, wintypes.UINT, ctypes.c_void_p, wintypes.DWORD]
        shell.SHOpenFolderAndSelectItems.restype = ctypes.c_long
        if shell.SHParseDisplayName(str(path), None, ctypes.byref(item), 0, None) < 0 or shell.SHOpenFolderAndSelectItems(item, 0, None, 0) < 0:
            raise OSError('无法打开文件所在位置')
    finally:
        if item.value:
            ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
            ole.CoTaskMemFree(item)
        ole.CoUninitialize()


class _DispatchedOpenError(OSError):
    """The process was created, then reported an immediate launch failure."""


def _dispatch(target, path, *, directory=False, location=None):
    id_, command = target['id'], target['command']
    if id_ == 'systemDefault':
        os.startfile(str(path), 'open')
        return
    if id_ == 'fileManager':
        if directory:
            os.startfile(str(path), 'open')
        else:
            _reveal(path)
        return
    parent = str(path if directory else path.parent)
    args = ([parent] if id_ == 'githubDesktop' else ['-d', parent] if id_ == 'terminal'
            else ['-d', parent, 'wsl.exe'] if id_ == 'wsl' else ['--cd=' + parent] if id_ == 'gitBash'
            else ['/START', parent] if id_ == 'cmder' else [str(path)])
    if location is not None and not directory:
        line, column = location['line'], location['column']
        if id_ in ('vscode', 'vscodeInsiders', 'cursor', 'antigravity'):
            args = ['--goto', f'{path}:{line}:{column}']
        elif id_ in ('sublimeText', 'zed'):
            args = [f'{path}:{line}:{column}']
        elif id_ in ('androidStudio', 'intellij', 'rider', 'pycharm', 'webstorm', 'phpstorm'):
            args = ['--line', str(line), '--column', str(column), str(path)]
    if id_ in ('terminal', 'wsl'):
        args = [value.replace(';', '\\;') for value in args]
    if Path(command).suffix.lower() in ('.cmd', '.bat'):
        # Fixed quoted environment placeholders: never interpolate file data in
        # shell text. Delayed expansion must be off to preserve literal '!'.
        env = os.environ.copy()
        env['WB_OPEN_COMMAND'] = command
        for index, value in enumerate(args):
            env['WB_OPEN_ARG_' + str(index)] = value
        line = '"%WB_OPEN_COMMAND%" ' + ' '.join('"%WB_OPEN_ARG_' + str(i) + '%"' for i in range(len(args)))
        executable = str(Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32' / 'cmd.exe')
        # list2cmdline escapes quotes for the CRT; cmd /s /c needs its own outer
        # quote pair, so only this constant program is supplied as a command line.
        argv = '"' + executable + '" /d /v:off /s /c "' + line + '"'
    else:
        env, argv = None, [command, *args]
    process = subprocess.Popen(argv, shell=False, env=env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if id_ not in ('terminal', 'wsl'):
        try:
            if process.wait(timeout=1) != 0:
                raise _DispatchedOpenError('所选应用在打开请求后立即退出失败')
            return
        except subprocess.TimeoutExpired:
            pass
    # Report early launch failures, but do not hold the file grant until a
    # long-running GUI exits. Source Terminal already acknowledges spawn.
    threading.Thread(target=process.wait, daemon=True, name='file-open-with-reap').start()


def dispatch(target, path, *, location=None):
    return _dispatch(target, path, location=location)


def dispatch_workspace(target, root):
    return _dispatch(target, root, directory=True)


def _directory_identity(root):
    raw = str(root)
    if not root.is_absolute() or raw.startswith(('\\', '//')):
        raise ValueError('仅支持本机项目文件夹')
    for part in root.parts[1:]:
        if ':' in part or part.endswith((' ', '.')) or PureWindowsPath(part).is_reserved():
            raise ValueError('项目文件夹路径无效')
    if os.name == 'nt':
        import ctypes
        function = ctypes.windll.kernel32.GetDriveTypeW
        function.argtypes = [ctypes.c_wchar_p]
        function.restype = ctypes.c_uint
        if function(root.anchor) == 4:
            raise ValueError('不支持网络项目文件夹')
    for part in (*reversed(root.parents), root):
        details = local_io_path(part).lstat()
        if stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 0x400:
            raise ValueError('不支持链接项目文件夹')
    if not stat.S_ISDIR(details.st_mode):
        raise ValueError('项目文件夹不存在')
    return details.st_dev, details.st_ino


@contextmanager
def _directory_grant(root):
    identity = _directory_identity(root)
    handle = None
    if os.name == 'nt':
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                                      ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        kernel.CreateFileW.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL
        kernel.GetFinalPathNameByHandleW.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
        kernel.GetFinalPathNameByHandleW.restype = wintypes.DWORD
        # Read/list access, allow ordinary contents writes, deny directory delete
        # or rename while dispatch is admitted; never follow a final reparse.
        handle = kernel.CreateFileW('\\\\?\\' + str(root), 0x80000000, 3, None, 3, 0x02200000, None)
        if handle == ctypes.c_void_p(-1).value:
            raise ValueError('无法验证项目文件夹，请重新打开菜单')
        try:
            buffer = ctypes.create_unicode_buffer(32768)
            length = kernel.GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
            actual = buffer.value[4:] if buffer.value.startswith('\\\\?\\') else buffer.value
            if not 0 < length < len(buffer) or (
                    os.path.normcase(actual) != os.path.normcase(str(root)) and not windows_short_path_matches(root, actual)):
                raise WorkspaceConflict('项目文件夹真实路径已改变')
        except BaseException:
            kernel.CloseHandle(handle)
            raise
    try:
        if _directory_identity(root) != identity:
            raise WorkspaceConflict('项目文件夹已改变，请重新打开菜单')
        yield identity
    finally:
        if handle is not None:
            kernel.CloseHandle(handle)


class FileOpenWith:
    def __init__(self, workspace):
        self.workspace = workspace

    def _config(self, owner):
        directory = getattr(self.workspace.service, 'directory', None)
        return CustomFileHandlers(directory(owner)) if callable(directory) else None

    def _registry(self, owner):
        targets = discover_targets()
        config = self._config(owner)
        if config is not None:
            targets += config.targets()
        return targets

    def _preferences(self, owner):
        directory = getattr(self.workspace.service, 'directory', None)
        if not callable(directory):
            return None
        configured = self._config(owner).read()['handlers']
        return OpenTargetPreferences(directory(owner), [item[0] for item in TARGETS] + ['custom:' + key for key in configured])

    @contextmanager
    def _selection(self, owner, data):
        custom = isinstance(data.get('target_id'), str) and data['target_id'].startswith('custom:')
        if custom and not isinstance(data.get('target_revision'), str):
            raise WorkspaceConflict('自定义应用配置已改变，请重新打开菜单。')
        if not custom and 'target_revision' in data:
            raise ValueError('内置应用不接受自定义配置版本。')
        config = self._config(owner) if custom else None
        with (config.lock if config is not None else nullcontext()), ExitStack() as grants:
            if custom:
                if config is None or not config.path.exists():
                    raise WorkspaceConflict('自定义应用配置已改变，请重新打开菜单。')
                grants.enter_context(open_registered_file(config.path, file_identity(config.path.stat())))
            targets = self._registry(owner)
            target = next((item for item in targets if item['id'] == data['target_id']), None)
            if custom and (target is None or target['target_revision'] != data['target_revision']):
                raise WorkspaceConflict('自定义应用配置或命令已改变，请重新打开菜单。')
            if target is None:
                raise ValueError('所选应用当前不可用，请刷新列表')
            yield target, targets

    def read_config(self, owner):
        config = self._config(owner)
        if config is None:
            raise ValueError('当前服务不支持用户桌面配置。')
        value = config.read()
        detected = {item['id'] for item in config.targets(value)}
        value['handlers'] = [{'id': 'custom:' + key, 'label': item['label'], 'input': item['input'],
                              'supports_ssh': item['supports_ssh'], 'available': 'custom:' + key in detected}
                             for key, item in value['handlers'].items()]
        return value

    def write_config(self, owner, data):
        if not isinstance(data, dict) or set(data) != {'content', 'revision'}:
            raise ValueError('桌面配置仅接受 TOML 文本和原配置版本。')
        config = self._config(owner)
        if config is None:
            raise ValueError('当前服务不支持用户桌面配置。')
        config.write(data['content'], data['revision'])
        return self.read_config(owner)

    def open_config(self, owner, data):
        if not isinstance(data, dict) or set(data) not in ({'target_id'}, {'target_id', 'target_revision'}):
            raise ValueError('打开桌面配置仅接受应用标识和自定义配置版本。')
        if not available():
            raise ValueError('当前系统不支持这些本机应用操作')
        config = self._config(owner)
        if config is None:
            raise ValueError('当前服务不支持用户桌面配置。')
        operation = None
        with self._selection(owner, data) as (target, _):
            # No GET creates this file; only this explicit action does.
            config.ensure()
            with open_registered_file(config.path, file_identity(config.path.stat())):
                try:
                    if target['id'].startswith('custom:'):
                        operation = spawn_custom(target, config.path)
                    else:
                        dispatch(target, config.path)
                except OSError:
                    raise ValueError('无法向所选应用发送配置文件打开请求。') from None
        self._finish_custom(operation)
        return {'state': 'completed' if operation else 'requested', 'target_id': target['id'],
                'config_path': str(config.path), 'message': '已提交配置文件打开请求。'}

    @staticmethod
    def _finish_custom(operation, *, workspace=False):
        if operation is not None:
            try:
                wait_custom(operation)
            except OSError:
                suffix = '默认应用偏好已保存。' if workspace else ''
                raise ValueError('自定义应用未成功完成打开请求。' + suffix) from None

    def _state(self, owner):
        store = self._preferences(owner)
        return store.read() if store is not None else {'revision': 0, 'perPath': {}}

    @staticmethod
    def _public_targets(targets, preferred=None, *, metadata=False):
        # The optional extractor reads a server-discovered command, never a
        # client path. Its absence in older test services retains static icons.
        try:
            from .file_target_icons import icon_for_target
        except ImportError:
            icon_for_target = lambda target: None
        result = []
        for target in targets:
            item = {key: target[key] for key in ('id', 'label', 'kind')}
            if 'target_revision' in target:
                item['target_revision'] = target['target_revision']
            if metadata:
                item.update(hidden=target['id'] == 'systemDefault', default=target['id'] == preferred)
            try:
                if target['id'].startswith('custom:'):
                    from .custom_target_icons import icon_for_target as custom_icon
                    icon = custom_icon(target)
                else:
                    icon = icon_for_target(target)
            except Exception:
                icon = None
            if icon:
                item['icon_data'] = icon
            result.append(item)
        return result

    def global_targets(self, owner):
        state, targets = self._state(owner), self._registry(owner)
        preferred = preferred_target(state, targets)
        return {'targets': self._public_targets(targets, preferred, metadata=True),
                'preferred_target': preferred, 'revision': state['revision']}

    def set_global(self, owner, data):
        if not isinstance(data, dict) or set(data) not in ({'target_id'}, {'target_id', 'target_revision'}) or not isinstance(data['target_id'], str):
            raise ValueError('默认打开应用仅接受应用标识')
        with self._selection(owner, data) as (_, targets):
            store = self._preferences(owner)
            if store is None:
                raise ValueError('当前服务不支持持久化打开应用偏好')
            state = store.set(data['target_id'])
        preferred = preferred_target(state, targets)
        return {'targets': self._public_targets(targets, preferred, metadata=True),
                'preferred_target': preferred, 'revision': state['revision']}

    def _git_backed(self, root):
        # Open in accepts a registered cwd within a worktree. Keep the shared
        # Git mutation helper's stricter repository-root contract unchanged.
        result = self.workspace._git(root, ['rev-parse', '--is-inside-work-tree'], check=False)
        return result.returncode == 0 and result.stdout.strip() == b'true'

    def workspace_targets(self, owner, project_id):
        root = self.workspace.root(owner, project_id)
        with _directory_grant(root) as identity:
            eligible = self._git_backed(root)
            targets = [target for target in self._registry(owner) if target['id'] != 'systemDefault'] if eligible else []
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开菜单')
            if _directory_identity(root) != identity:
                raise WorkspaceConflict('项目文件夹已改变，请重新打开菜单')
            state = self._state(owner)
            preferred = preferred_target(state, targets, root)
            return {'project_id': project_id, 'root': str(root), 'targets': self._public_targets(targets, preferred, metadata=True),
                    'preferred_target': preferred, 'revision': state['revision'], 'eligible': eligible}

    def open_workspace(self, owner, project_id, data):
        if not isinstance(data, dict) or set(data) not in ({'target_id', 'expected_root'}, {'target_id', 'expected_root', 'target_revision'}):
            raise ValueError('打开项目仅接受应用标识和原项目目录')
        if not available():
            raise ValueError('当前系统不支持这些本机应用操作')
        root = self.workspace.root(owner, project_id)
        if not isinstance(data['expected_root'], str) or os.path.normcase(data['expected_root']) != os.path.normcase(str(root)):
            raise WorkspaceConflict('项目目录已改变，请重新打开菜单')
        operation = None
        with _directory_grant(root) as identity, self._selection(owner, data) as (target, _):
            if not self._git_backed(root):
                raise ValueError('项目 Open in 仅适用于本机 Git 工作区')
            if target['id'] == 'systemDefault':
                raise ValueError('所选项目打开应用当前不可用，请刷新列表')
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开菜单')
            if _directory_identity(root) != identity:
                raise WorkspaceConflict('项目文件夹已改变，请重新打开菜单')
            store = self._preferences(owner)
            if store is None:
                raise ValueError('当前服务不支持持久化打开应用偏好')
            # Source writes global + cwd before dispatch, including a later
            # application failure. A global-only settings update keeps perPath.
            state = store.set(target['id'], root)
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开菜单')
            if _directory_identity(root) != identity:
                raise WorkspaceConflict('项目文件夹已改变，请重新打开菜单')
            try:
                if target['id'].startswith('custom:'):
                    operation = spawn_custom(target, root)
                else:
                    dispatch_workspace(target, root)
            except OSError:
                raise ValueError('无法向所选应用发送项目打开请求；默认应用偏好已保存。') from None
            except ValueError as error:
                raise ValueError(str(error) + '默认应用偏好已保存。') from None
        self._finish_custom(operation, workspace=True)
        return {'project_id': project_id, 'root': str(root), 'target_id': target['id'], 'state': 'completed' if operation else 'requested',
                'preferred_target': target['id'], 'revision': state['revision'], 'message': '已向所选应用发送项目打开请求。'}

    def _file(self, owner, project_id, relative, root=None):
        root = self.workspace.root(owner, project_id) if root is None else root
        if not isinstance(relative, str) or not relative or len(relative) > 8192 or '\0' in relative or ':' in relative:
            raise ValueError('请选择项目内的文件')
        parts = PurePosixPath(relative.replace('\\', '/'))
        if parts.is_absolute() or '..' in parts.parts or any(p.lower() == '.git' for p in parts.parts):
            raise ValueError('不能打开项目外的路径或 Git 内部文件')
        # lstat each raw component before resolve: Windows junctions must not be
        # normalized away even when their eventual target lies inside this root.
        path = validate_local_artifact(root.joinpath(*parts.parts))
        if path != self.workspace.resolve(root, relative):
            raise WorkspaceConflict('文件路径已改变，请重新打开菜单')
        return root, path

    @contextmanager
    def _entry_grant(self, owner, binding, project_id, relative, entry_kind):
        root = binding.root
        if entry_kind == 'directory':
            if not isinstance(relative, str) or not relative or len(relative) > 8192:
                raise ValueError('请选择文件树中的子文件夹')
            path = self.workspace.resolve(root, relative, directory=True)
            if path == root or path.relative_to(root).as_posix() != relative:
                raise ValueError('请选择文件树中的子文件夹')
            identity = _directory_identity(path)
            with workspace_root_grant(path, {'path': str(path), 'identity': list(identity)}):
                def verify():
                    binding.verify()
                    if _directory_identity(path) != identity:
                        raise WorkspaceConflict('文件夹已改变，请重新打开菜单')
                yield path, verify, f'{identity[0]:x}-{identity[1]:x}'
            return
        if entry_kind != 'file':
            raise ValueError('文件树条目类型无效')
        _, path = self._file(owner, project_id, relative, root)
        with open_registered_file(path, file_identity(path.stat())) as source:
            def verify():
                binding.verify()
                if validate_local_artifact(path) != path or file_identity(path.stat()) != file_identity(os.fstat(source.fileno())):
                    raise WorkspaceConflict('文件已改变，请重新打开菜单')
            yield path, verify, None

    def targets(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None, entry_kind='file'):
        with self.workspace.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return self._targets_bound(owner, binding, relative, project_id, entry_kind)

    def _targets_bound(self, owner, binding, relative, project_id=None, entry_kind='file'):
        root = binding.root
        with self._entry_grant(owner, binding, project_id, relative, entry_kind) as (path, verify, entry_revision):
            native = entry_kind == 'file' and path.suffix.lower().lstrip('.') in NATIVE_EXTENSIONS
            targets = self._registry(owner)
            if native:
                targets = [t for t in targets if t['id'] in ('systemDefault', 'fileManager')]
            verify()
            state = self._state(owner)
            preferred = preferred_target(state, targets, root)
            return binding.fields({**({'project_id': project_id} if project_id is not None else {}), 'path': path.relative_to(root).as_posix(), 'name': path.name,
                    'root': str(root), 'mode': 'native' if native else 'editor', **({'entry_kind':'directory','entry_revision':entry_revision} if entry_kind == 'directory' else {}),
                    'targets': self._public_targets(targets), 'preferred_target': preferred, 'revision': state['revision']})

    def open(self, owner, project_id, data):
        if not isinstance(data, dict) or set(data) - {'root_id', 'expected_roots_revision', 'entry_kind', 'entry_revision'} not in ({'path', 'target_id', 'expected_root'}, {'path', 'target_id', 'expected_root', 'target_revision'}):
            raise ValueError('打开文件仅接受路径、应用标识和原项目目录')
        if not available():
            raise ValueError('当前系统不支持这些本机应用操作')
        with self.workspace.file_binding(owner, project_id, data['expected_root'], data.get('root_id'), data.get('expected_roots_revision'), write=True) as binding:
            return self._open_bound(owner, binding, data, project_id)

    def _open_bound(self, owner, binding, data, project_id=None, *, report_dispatch=False):
        root, entry_kind = binding.root, data.get('entry_kind', 'file')
        if not isinstance(data['expected_root'], str) or os.path.normcase(data['expected_root']) != os.path.normcase(str(root)):
            raise WorkspaceConflict('项目目录已改变，请重新打开菜单')
        operation, dispatch_error = None, None
        with self._entry_grant(owner, binding, project_id, data['path'], entry_kind) as (path, verify, entry_revision), self._selection(owner, data) as (target, _):
            if data.get('entry_revision') != entry_revision:
                raise WorkspaceConflict('文件夹已改变，请重新打开菜单')
            if entry_kind == 'file' and path.suffix.lower().lstrip('.') in NATIVE_EXTENSIONS and target['id'] not in ('systemDefault', 'fileManager'):
                raise ValueError('此文件的所选应用当前不可用，请重新打开菜单')
            verify()
            try:
                if target['id'].startswith('custom:'):
                    operation = spawn_custom(target, path)
                else:
                    if entry_kind == 'directory':
                        dispatch_workspace(target, path)
                    else:
                        dispatch(target, path)
            except OSError as error:
                if report_dispatch and isinstance(error, _DispatchedOpenError):
                    dispatch_error = str(error)
                else:
                    raise ValueError('无法向所选应用发送打开请求，请检查应用安装或系统关联。') from None
        state = 'failed' if dispatch_error else ('completed' if operation else 'requested')
        message = dispatch_error or '已向所选应用发送打开请求。'
        try:
            self._finish_custom(operation)
        except ValueError as error:
            if not report_dispatch:
                raise
            state, message = 'failed', str(error)
        return binding.write_result({**({'project_id': project_id} if project_id is not None else {}), 'path': path.relative_to(root).as_posix(), 'target_id': target['id'],
                **({'entry_kind':'directory','entry_revision':entry_revision} if entry_kind == 'directory' else {}), 'state': state, 'message': message, **({'dispatched': True} if report_dispatch else {})})
