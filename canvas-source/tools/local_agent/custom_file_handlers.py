"""Owner desktop config and literal custom launch inputs; never reads Codex homes."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import uuid

from .artifact_access import file_identity, open_registered_file
from .plugins import _plain
from .suggestion_metadata import parse_toml
from .workspace import WorkspaceConflict

CONFIG_LIMIT = 256 * 1024
DEFAULT_CONFIG = '# 890 owner desktop configuration\n[desktop.custom_file_handlers]\n'
HANDLER_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]{0,63}\Z')
_HOST_ONLY_ENV = frozenset(('BREAKPAD_DUMP_LOCATION', 'CHROME_CRASHPAD_PIPE_NAME', 'CRASHPAD_HANDLER_PID',
                          'ELECTRON_CRASH_REPORTER_PROCESS_TYPE', '__CFBUNDLEIDENTIFIER'))
_locks_guard = threading.Lock()
_locks = {}


def parse_handlers(content):
    try:
        config = parse_toml(content)
    except ValueError:
        return {}, ['配置 TOML 语法无效；自定义应用未加载。']
    desktop = config.get('desktop', {})
    values = desktop.get('custom_file_handlers', {}) if isinstance(desktop, dict) else None
    if not isinstance(values, dict):
        return {}, ['自定义应用配置格式无效；整组自定义应用未加载。']
    handlers = {}
    for key, value in values.items():
        if (not isinstance(value, dict)
                or any(not isinstance(value.get(k), str) or not value[k] for k in ('label', 'icon', 'command'))
                or not isinstance(value.get('args', []), list)
                or any(not isinstance(v, str) for v in value.get('args', []))
                or value.get('input', 'path') not in ('path', 'json_argument', 'json_stdin')
                or type(value.get('supports_ssh', False)) is not bool):
            return {}, ['自定义应用配置格式无效；整组自定义应用未加载。']
        handlers[key] = {k: value[k] for k in ('label', 'icon', 'command')}
        handlers[key].update(args=value.get('args', []), input=value.get('input', 'path'),
                             supports_ssh=value.get('supports_ssh', False))
    warnings = []
    if any(not HANDLER_ID.fullmatch(key) for key in handlers):
        warnings.append('已跳过标识格式无效的自定义应用。')
    valid = {key: value for key, value in handlers.items() if HANDLER_ID.fullmatch(key)}
    # JavaScript Object.entries enumerates canonical uint32 index keys first.
    numeric = sorted((key for key in valid if key.isascii() and key.isdigit()
                      and str(int(key)) == key and int(key) < 4294967295), key=int)
    return {key: valid[key] for key in [*numeric, *[key for key in valid if key not in set(numeric)]]}, warnings


class CustomFileHandlers:
    def __init__(self, directory):
        self.path = Path(directory).absolute() / 'desktop' / 'config.toml'
        with _locks_guard:
            self.lock = _locks.setdefault(os.path.normcase(str(self.path)), threading.RLock())

    def read(self):
        with self.lock:
            _plain(self.path)
            exists = self.path.exists()
            if exists:
                with open_registered_file(self.path, file_identity(self.path.stat())) as stream:
                    raw = stream.read(CONFIG_LIMIT + 1)
                if len(raw) > CONFIG_LIMIT:
                    raise ValueError('用户桌面配置超过 256 KiB，请在配置文件中缩减后重试。')
                try:
                    content = raw.decode('utf-8')
                except UnicodeDecodeError:
                    raise ValueError('用户桌面配置必须使用 UTF-8 编码。') from None
            else:
                raw, content = b'', ''
            handlers, warnings = parse_handlers(content)
            return {'content': content, 'revision': hashlib.sha256(raw).hexdigest(), 'exists': exists,
                    'config_path': str(self.path), 'handlers': handlers, 'warnings': warnings}

    def write(self, content, revision):
        if not isinstance(content, str) or len(content.encode('utf-8')) > CONFIG_LIMIT:
            raise ValueError('配置必须是最多 256 KiB 的 UTF-8 TOML 文本。')
        try:
            parse_toml(content)
        except ValueError:
            raise ValueError('配置 TOML 语法无效；原配置未修改。') from None
        with self.lock:
            current = self.read()
            if not isinstance(revision, str) or revision != current['revision']:
                raise WorkspaceConflict('用户桌面配置已改变，请重新读取后保存。')
            _plain(self.path.parent).mkdir(parents=True, exist_ok=True)
            # Keep the final directory bound while replacing our fixed file.
            from .file_open_with import _directory_grant
            with _directory_grant(self.path.parent):
                temporary = self.path.with_name('config.' + uuid.uuid4().hex + '.tmp')
                try:
                    with temporary.open('xb') as stream:
                        stream.write(content.encode('utf-8'))
                        stream.flush()
                        os.fsync(stream.fileno())
                    if self.read()['revision'] != revision:
                        raise WorkspaceConflict('用户桌面配置已改变，请重新读取后保存。')
                    os.replace(temporary, self.path)
                finally:
                    temporary.unlink(missing_ok=True)
            return self.read()

    def ensure(self):
        with self.lock:
            current = self.read()
            return current if current['exists'] else self.write(DEFAULT_CONFIG, current['revision'])

    def targets(self, snapshot=None):
        from .file_open_with import _existing, _which
        snapshot = snapshot or self.read()
        targets = []
        for key, item in snapshot['handlers'].items():
            try:
                command = _existing([item['command']]) if Path(item['command']).is_absolute() else _which(item['command'])
                if command is None:
                    continue
                identity = file_identity(Path(command).stat())
            except (OSError, ValueError):
                continue
            signature = json.dumps([os.path.normcase(str(self.path)), snapshot['revision'], key, command, identity],
                                   ensure_ascii=False, sort_keys=True, separators=(',', ':'))
            targets.append({'id': 'custom:' + key, 'label': item['label'], 'kind': 'editor',
                            'configuredIcon': item['icon'], 'command': command, 'args': item['args'],
                            'input': item['input'], 'supports_ssh': item['supports_ssh'],
                            'target_revision': hashlib.sha256(signature.encode('utf-8')).hexdigest()})
        return targets


def _batch_argument(value):
    # Both batch %~1 and a %* forwarding shim must see the same literal data.
    # Extra caret layers fix only the latter and contaminate direct arguments.
    if any(char in value for char in '\r\n"') or (value.endswith('\\') and
            re.search(r'[\s()\[\]%!^`<>&|;, *?]', value)):
        raise ValueError('此批处理参数无法保证原样传递，请使用可执行应用或 json_stdin 输入。')
    return value if value.endswith('\\') else '"' + value + '"'


def spawn_custom(target, path, *, location=None):
    """Only spawn under the source grant. Waiting happens after all grants close."""
    payload = {'target': target['id'], 'path': str(path), 'appPath': None, 'location': location}
    args = list(target['args'])
    stdin = None
    if target['input'] == 'path':
        args.append(str(path))
    elif target['input'] == 'json_argument':
        args.append(json.dumps(payload, ensure_ascii=False, separators=(',', ':')))
    else:
        payload.update(hostConfig=None, remoteWorkspaceRoot=None, remotePath=None)
        stdin = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    command = target['command']
    if any('\0' in value for value in [command, *args]):
        raise ValueError('自定义应用命令或参数包含无效字符。')
    env = {key: value for key, value in os.environ.items() if key.upper() not in _HOST_ONLY_ENV}
    if os.name == 'nt' and Path(command).suffix.lower() in ('.cmd', '.bat'):
        env['WB_OPEN_COMMAND'] = command
        for index, value in enumerate(args):
            env['WB_OPEN_ARG_' + str(index)] = _batch_argument(value)
        line = '"%WB_OPEN_COMMAND%" ' + ' '.join('%WB_OPEN_ARG_' + str(i) + '%' for i in range(len(args)))
        executable = str(Path(os.environ.get('SystemRoot', r'C:\Windows')) / 'System32' / 'cmd.exe')
        argv = '"' + executable + '" /d /v:off /s /c "' + line + '"'
    else:
        argv = [command, *args]
    process = subprocess.Popen(argv, shell=False, env=env,
                               stdin=subprocess.PIPE if stdin is not None else subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return process, stdin


def wait_custom(operation):
    process, stdin = operation
    # Explicit write exposes broken stdin instead of communicate() swallowing it.
    error = None
    if stdin is not None:
        try:
            process.stdin.write(stdin)
            process.stdin.flush()
        except OSError as failure:
            error = failure
        finally:
            try:
                process.stdin.close()
            except OSError as failure:
                error = error or failure
    code = process.wait()
    if error is not None or code != 0:
        raise OSError('自定义应用未成功完成打开请求。') from None
