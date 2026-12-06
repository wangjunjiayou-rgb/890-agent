"""Bounded, reconnectable ConPTY sessions owned by explicit local user actions."""
from __future__ import annotations

from collections import deque
import ctypes
from ctypes import wintypes
import importlib
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import threading
import time
import uuid


_IMPORT_LOCK = threading.Lock()


def _load_winpty():
    """The bundled Windows Python can run terminals without network installation."""
    with _IMPORT_LOCK:
        try:
            return importlib.import_module("winpty")
        except ImportError:
            abi = f"cp{sys.version_info.major}{sys.version_info.minor}-win_amd64"
            vendor = Path(__file__).parent / "vendor" / "pywinpty" / "3.0.5" / abi
            if sys.maxsize <= 2**32 or not (vendor / "winpty" / "__init__.py").is_file():
                raise
            location = str(vendor)
            if location not in sys.path:
                sys.path.insert(0, location)
            return importlib.import_module("winpty")


class _ProcessJob:
    """Closing a terminal also closes descendants, not just its shell."""
    def __init__(self, pid):
        self.lock = threading.Lock()
        self.confirm_on_close = False
        self.exit_confirmed = False
        class Limits(ctypes.Structure):
            _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                        ("flags", wintypes.DWORD), ("min_working", ctypes.c_size_t),
                        ("max_working", ctypes.c_size_t), ("active", wintypes.DWORD),
                        ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD), ("scheduling", wintypes.DWORD)]

        class Extended(ctypes.Structure):
            _fields_ = [("basic", Limits), ("io", ctypes.c_uint64 * 6), ("process_memory", ctypes.c_size_t),
                        ("job_memory", ctypes.c_size_t), ("peak_process", ctypes.c_size_t), ("peak_job", ctypes.c_size_t)]

        self.api = ctypes.WinDLL("kernel32", use_last_error=True)
        self.api.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        self.api.CreateJobObjectW.restype = wintypes.HANDLE
        self.api.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        self.api.SetInformationJobObject.restype = wintypes.BOOL
        self.api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.api.OpenProcess.restype = wintypes.HANDLE
        self.api.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        self.api.AssignProcessToJobObject.restype = wintypes.BOOL
        self.api.CloseHandle.argtypes = [wintypes.HANDLE]
        self.api.CloseHandle.restype = wintypes.BOOL
        self.handle = self.api.CreateJobObjectW(None, None)
        process = None
        try:
            info = Extended()
            info.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not self.handle or not self.api.SetInformationJobObject(self.handle, 9, ctypes.byref(info), ctypes.sizeof(info)):
                raise OSError(ctypes.get_last_error(), "无法为终端创建进程管理")
            process = self.api.OpenProcess(0x0100 | 0x0001, False, pid)
            if not process or not self.api.AssignProcessToJobObject(self.handle, process):
                raise OSError(ctypes.get_last_error(), "无法管理终端子进程")
        except Exception:
            self.close()
            raise
        finally:
            if process:
                self.api.CloseHandle(process)

    def close(self):
        with self.lock:
            if self.handle:
                if self.confirm_on_close and not self._confirm_exit():
                    return False
                self.api.CloseHandle(self.handle)
                self.handle = None
            return self.exit_confirmed

    def _confirm_exit(self):
        """Keep the action's job handle until every managed process has exited."""
        class Accounting(ctypes.Structure):
            _fields_ = [('user', ctypes.c_int64), ('kernel', ctypes.c_int64),
                        ('period_user', ctypes.c_int64), ('period_kernel', ctypes.c_int64),
                        ('faults', wintypes.DWORD), ('total', wintypes.DWORD),
                        ('active', wintypes.DWORD), ('terminated', wintypes.DWORD)]
        self.api.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
        self.api.TerminateJobObject.restype = wintypes.BOOL
        self.api.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int,
            ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
        self.api.QueryInformationJobObject.restype = wintypes.BOOL
        if not self.api.TerminateJobObject(self.handle, 1):
            return False
        deadline = time.monotonic() + 5
        while True:
            info = Accounting()
            if not self.api.QueryInformationJobObject(self.handle, 1, ctypes.byref(info),
                                                       ctypes.sizeof(info), None):
                return False
            if info.active == 0:
                self.exit_confirmed = True
                return True
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.02)


class TerminalSessions:
    BUFFER_LIMIT = 1024 * 1024
    SNAPSHOT_LIMIT = 256 * 1024
    SEED_LIMIT = 128
    OWNER_SEED_LIMIT = 32
    IDLE_SECONDS = 30 * 60

    def __init__(self, python_dir=None):
        self.python_dir = Path(python_dir) if python_dir else None
        self._lock = threading.RLock()
        self._sessions = {}
        self.registry_id = uuid.uuid4().hex
        self._seed_operations = {}
        self._closed = threading.Event()
        self._sweeper = None

    @staticmethod
    def available():
        if os.name != "nt":
            return {"available": False, "reason": "本地终端目前支持 Windows 10 及以上系统"}
        try:
            _load_winpty()
            return {"available": True, "backend": "ConPTY", "scope": "windows_user"}
        except ImportError:
            return {"available": False, "reason": "当前安装包缺少终端组件，请使用完整开发包"}

    @staticmethod
    def _shell_commands():
        if os.name != "nt":
            return {}
        system = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32"
        commands = {}

        def on_path(name):
            for directory in os.environ.get("PATH", "").split(os.pathsep):
                folder = Path(directory.strip('"'))
                if folder.is_absolute() and folder.resolve() != Path.cwd().resolve() and (folder / name).is_file():
                    return folder / name
            return None

        def add(identity, label, candidates, arguments):
            for candidate in candidates:
                if candidate and Path(candidate).is_absolute() and Path(candidate).is_file():
                    commands[identity] = {"id": identity, "label": label, "executable": str(Path(candidate).resolve()), "arguments": arguments}
                    break

        setup = "[Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding"
        ps_args = ["-NoLogo", "-NoProfile", "-NoExit", "-Command"]
        # The Windows inbox line editor can erase the first typed character when
        # repainting a syntax-error prompt across a wrapped console line.
        legacy_prompt = ("; if ((Get-Module PSReadLine).Version -eq [version]'2.0.0') "
                         "{ Set-PSReadLineOption -PromptText '' }")
        add("powershell", "Windows PowerShell", [system / "WindowsPowerShell" / "v1.0" / "powershell.exe"],
            [*ps_args, setup + legacy_prompt])
        add("pwsh", "PowerShell 7", [Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "PowerShell" / "7" / "pwsh.exe", on_path("pwsh.exe")], [*ps_args, setup])
        add("cmd", "Command Prompt", [system / "cmd.exe"], ["/d", "/k", "chcp 65001 >nul"])
        git = on_path("git.exe")
        git_roots = [Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Git",
                     Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Git"]
        if git and Path(git).is_absolute():
            git_roots[:0] = [Path(git).parent.parent, Path(git).parent.parent.parent]
        add("git-bash", "Git Bash", [directory / "bin" / "bash.exe" for directory in git_roots
            if (directory / "cmd" / "git.exe").is_file() or (directory / "bin" / "git.exe").is_file()], ["--noprofile", "--norc", "-i"])
        return commands

    def shells(self):
        capability = self.available()
        return {**capability, "default_shell": "powershell",
                "shells": [{"id": value["id"], "label": value["label"]} for value in self._shell_commands().values()] if capability["available"] else []}

    @staticmethod
    def dimensions(cols, rows):
        if type(cols) is not int or type(rows) is not int or not 20 <= cols <= 400 or not 5 <= rows <= 150:
            raise ValueError("终端尺寸应为 20–400 列、5–150 行")
        return cols, rows

    def _environment(self, item=None, environment=None):
        # The app's provider tokens must not be inherited by manual shell sessions.
        allowed = {"SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP", "USERPROFILE",
                   "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
                   "PROGRAMDATA", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "USERNAME", "USERDOMAIN"}
        env = {key: value for key, value in os.environ.items() if key.upper() in allowed}
        if self.python_dir and (self.python_dir / "python.exe").is_file():
            env["PATH"] = str(self.python_dir) + os.pathsep + str(self.python_dir / "Scripts") + os.pathsep + env.get("PATH", "")
        env.update(TERM="xterm-256color", COLORTERM="truecolor", PYTHONIOENCODING="utf-8")
        if environment is not None:
            from .managed_environment_consumer import AdmittedEnvironment
            if type(environment) is not AdmittedEnvironment or item is None:
                raise ValueError('终端初始化环境缺少私有准入。')
            env = environment.apply(environment._service, item['owner'],
                item['conversation_id'], item['root'], env)
        return "\0".join(f"{key}={value}" for key, value in env.items()) + "\0"

    @staticmethod
    def _scope(conversation_id, root):
        if not isinstance(conversation_id, str) or not conversation_id or len(conversation_id) > 200:
            raise ValueError("缺少终端所属聊天")
        if not isinstance(root, (str, Path)) or not Path(root).is_absolute():
            raise ValueError("缺少已确认的终端项目目录")
        return conversation_id, os.path.normcase(str(Path(root).resolve()))

    def _require_registry(self, expected_registry_id):
        if expected_registry_id != self.registry_id:
            raise ValueError("终端注册实例已变化，原会话不可恢复；未创建新进程")

    def _new_item(self, owner, project_id, root, cols, rows, shell, conversation_id=None):
        if conversation_id is not None:
            self._scope(conversation_id, root)
        return {"id": uuid.uuid4().hex, "owner": owner, "project_id": project_id, "root": str(root),
                "pty": None, "job": None, "cols": cols, "rows": rows, "running": False,
                "exit_code": None, "sequence": 0, "events": deque(), "buffer_size": 0,
                "last_seen": time.monotonic(), "created_at": int(time.time() * 1000),
                "lock": threading.RLock(), "reason": "", "shell": shell, "title": "",
                "conversation_id": conversation_id, "registry_id": self.registry_id,
                "activation_state": "new"}

    def start(self, owner, project_id, root, cols=100, rows=28, shell="powershell", *, conversation_id=None, environment=None):
        item = self._new_item(owner, project_id, root, cols, rows, shell, conversation_id)
        with self._lock:
            self._spawn(item, **({'environment': environment} if environment is not None else {}))
            self._sessions[item['id']] = item
            return self._public(item)

    @staticmethod
    def _action_input(shell, cwd, command):
        if shell in ('powershell', 'pwsh'):
            path = "'" + str(cwd).replace("'", "''") + "'"
            text = re.sub(r'\r\n|\r|\n', '\r\n', command)
            return f'Set-Location -LiteralPath {path}; if ($?) {{\r\n{text}\r\n}}\r\n'
        if shell == 'cmd':
            path = '"' + str(cwd).replace('"', '""') + '"'
            return 'cd /d ' + path + ' && ' + re.sub(r'\r\n|\r|\n', '\r\n', command) + '\r\n'
        return 'cd ' + shlex.quote(str(cwd).replace('\\', '/')) + ' && ' + re.sub(
            r'\r\n|\r|\n', '\n', command) + '\n'

    def _spawn(self, item, environment=None):
        """Called with registry lock; the only place that starts a process."""
        capabilities = self.available()
        if not capabilities["available"]:
            raise ValueError(capabilities["reason"])
        cols, rows, shell = item['cols'], item['rows'], item['shell']
        self.dimensions(cols, rows)
        commands = self._shell_commands()
        if not isinstance(shell, str) or shell not in commands:
            raise ValueError("所选终端 Shell 不可用，请在设置中选择已安装的 Shell")
        command = commands[shell]
        winpty = _load_winpty()
        with self._lock:
            if self._closed.is_set():
                raise ValueError("终端服务正在关闭")
            if self._sweeper is None:
                self._sweeper = threading.Thread(target=self._expire, daemon=True, name="workspace-terminal-expiry")
                self._sweeper.start()
            live = [session for session in self._sessions.values() if session["running"]]
            if len(live) >= 12 or sum(session["owner"] == item['owner'] for session in live) >= 4:
                raise ValueError("最多同时打开 4 个终端，请先关闭不用的终端")
            for closed in sorted((session for session in self._sessions.values()
                                  if not session["running"] and not session.get('seed_operation')
                                  and not session.get('action_exit_unconfirmed')
                                  and not (session.get('action_slot') and session.get('job')
                                           and not session['job'].exit_confirmed)),
                                 key=lambda item: item["created_at"])[:-24]:
                self._sessions.pop(closed["id"], None)
            pty = job = None
            item['activation_state'] = 'activating'
            try:
                pty = winpty.PTY(cols, rows, backend=winpty.Backend.ConPTY)
                args = subprocess.list2cmdline(command["arguments"])
                if not pty.spawn(command["executable"], cmdline=" " + args, cwd=item.get('action_cwd', item['root']), env=(self._environment(item, environment) if environment is not None else self._environment())):
                    raise ValueError("无法启动本地终端")
                job = _ProcessJob(pty.pid)
                job.confirm_on_close = bool(item.get('action_slot'))
                item.update(pty=pty, job=job, running=True, activation_state='running')
                if not item.get('seed_operation') and not item.get('action_slot'):
                    item['title'] = command['label']
                thread = threading.Thread(target=self._read, args=(item,), daemon=True, name="workspace-terminal-output")
                item["thread"] = thread
                thread.start()
            except Exception:
                item.update(running=False, activation_state='failed', reason='终端启动未完成，未自动重试')
                if job:
                    job.close()
                elif getattr(pty, "pid", None):
                    if item.get('action_slot'):
                        item['action_exit_unconfirmed'] = True
                    # Only the process just created by this failed start is terminated.
                    subprocess.run(["taskkill.exe", "/PID", str(pty.pid), "/T", "/F"], capture_output=True,
                                   creationflags=subprocess.CREATE_NO_WINDOW, timeout=5)
                item['pty'] = None
                raise

    def run_action(self, owner, project_id, root, *, conversation_id, slot, command, title,
                   cwd, cols=None, rows=None, shell='powershell', environment=None):
        """Private server-selected action; never accepts a caller's session ID."""
        if (not isinstance(command, str) or not command
                or '\0' in command or not isinstance(slot, str) or not slot):
            raise ValueError('环境动作内容无效。')
        session_id = uuid.uuid5(uuid.NAMESPACE_URL,
            '\n'.join((self.registry_id, owner, conversation_id, slot))).hex
        with self._lock:
            item = self._sessions.get(session_id)
            cols = cols if cols is not None else item['cols'] if item else 100
            rows = rows if rows is not None else item['rows'] if item else 28
            self.dimensions(cols, rows)
            if item is None:
                item = self._new_item(owner, project_id, root, cols, rows, shell, conversation_id)
                item.update(id=session_id, action_slot=slot, generation=0)
                self._sessions[session_id] = item
            else:
                self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
                if item.get('action_slot') != slot or item['activation_state'] in ('invalidated', 'expired'):
                    raise ValueError('原动作终端已失效，未向其他终端发送命令。')
                if item.get('action_exit_unconfirmed'):
                    item.update(activation_state='failed', reason='原动作终端启动后的退出状态未确认，未重新运行。')
                    return self._public(item)
                self._stop(item)
                thread = item.get('thread')
                if thread:
                    thread.join(timeout=6)
                if ((thread and thread.is_alive())
                        or (item.get('job') and not item['job'].exit_confirmed)):
                    item.update(activation_state='failed', reason='原动作进程尚未确认退出，未重新运行。')
                    return self._public(item)
            with item['lock']:
                item.update(cols=cols, rows=rows, shell=shell, action_cwd=str(cwd), title=title,
                    exit_code=None, reason='', pty=None, job=None, generation=item['generation'] + 1)
                item['events'].clear()
                item['buffer_size'] = 0
                # Keep the output cursor monotonic; the new generation resets
                # the renderer without making an in-flight old cursor skip data.
                self._append(item, '\x1bc')
            try:
                self._spawn(item, **({'environment': environment} if environment is not None else {}))
                with item['lock']:
                    if not item['running'] or item['pty'] is None:
                        raise ValueError('动作终端在发送命令前已结束。')
                    # The configured action is interpreted only by its new shell.
                    text = self._action_input(item['shell'], cwd, command)
                    for offset in range(0, len(text), 16384):
                        item['pty'].write(text[offset:offset + 16384])
            except Exception:
                self._stop(item, 'failed')
                item['reason'] = '动作启动未完成；请检查此终端，未自动重试。'
                return self._public(item)
            return self._public(item)

    def adopt_legacy(self, owner, project_id, session_id, *, conversation_id, root):
        """Explicit server-authorized claim, not proof of the historical chat."""
        scope = self._scope(conversation_id, root)
        with self._lock:
            item = self._sessions.get(session_id)
            if (not item or item['owner'] != owner or item['project_id'] != project_id
                    or self._scope(conversation_id, item['root']) != scope):
                raise KeyError(session_id)
            if item.get('conversation_id') not in (None, conversation_id):
                raise ValueError('终端已属于另一条聊天，未重新认领')
            with item['lock']:
                item.update(conversation_id=conversation_id, registry_id=self.registry_id)
                item.setdefault('activation_state', 'running' if item['running'] else 'exited')
                return self._public(item)

    def _snapshot(self, item):
        with item['lock']:
            data = ''.join(event['data'] for event in item['events']).encode('utf-8')
            truncated = (len(data) > self.SNAPSHOT_LIMIT
                         or item.get('seed_truncated', False)
                         or bool(item['events'] and item['events'][0]['sequence'] > 1))
            buffer = data[-self.SNAPSHOT_LIMIT:].decode('utf-8', errors='ignore')
            return {'cwd': item['root'], 'shell': item['shell'], 'title': item['title'],
                    'buffer': buffer, 'truncated': truncated, 'sequence': item['sequence'],
                    'running': item['running'], 'exit_code': item['exit_code']}

    def snapshot(self, owner, project_id, session_id, *, conversation_id, root):
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            if not item.get('conversation_id'):
                raise ValueError('旧终端尚未明确认领到来源聊天')
            with item['lock']:
                return {'registry_id': self.registry_id, 'session': self._public(item), 'snapshot': self._snapshot(item)}

    def seed(self, owner, operation_id, *, source_conversation_id, source_project_id, source_root,
             source_session_id, target_conversation_id, target_project_id, target_root, expected_registry_id):
        """Copy registry-owned display state; never copy a process or send stdin.

        All chat/project/root identities must be authorized by the service. The
        caller persists registry_id with its operation; restart is not adoption.
        """
        self._require_registry(expected_registry_id)
        if not isinstance(operation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', operation_id):
            raise ValueError('缺少有效的终端继承操作标识')
        source_scope = self._scope(source_conversation_id, source_root)
        target_scope = self._scope(target_conversation_id, target_root)
        if source_conversation_id == target_conversation_id:
            raise ValueError('终端分支必须属于独立的目标聊天')
        signature = (source_scope, source_project_id, target_scope, target_project_id)
        with self._lock:
            if self._closed.is_set():
                raise ValueError('终端服务正在关闭')
            operation = self._seed_operations.get((owner, operation_id))
            if operation and operation['scope'] != signature:
                raise ValueError('终端继承操作已属于另一来源或目标')
            if operation and source_session_id in operation['sessions']:
                item = self._sessions[operation['sessions'][source_session_id]]
                with item['lock']:
                    return {'registry_id': self.registry_id, 'operation_id': operation_id,
                            'session': self._public(item), 'snapshot': self._snapshot(item)}
            count = sum(len(value['sessions']) for value in self._seed_operations.values())
            owned = sum(len(value['sessions']) for (who, _), value in self._seed_operations.items() if who == owner)
            if count >= self.SEED_LIMIT or owned >= self.OWNER_SEED_LIMIT:
                raise ValueError('终端继承记录已达上限，未丢弃旧操作或创建新会话')
            source = self._get(owner, source_project_id, source_session_id,
                               conversation_id=source_conversation_id, root=source_root)
            if not source.get('conversation_id'):
                raise ValueError('旧终端尚未明确认领到来源聊天')
            if source.get('activation_state') in {'invalidated', 'expired', 'failed'}:
                raise ValueError('来源终端已失效，未创建替代会话')
            with source['lock']:
                snapshot = self._snapshot(source)
                item = self._new_item(owner, target_project_id, target_root, source['cols'], source['rows'],
                                      snapshot['shell'], target_conversation_id)
            item.update(activation_state='seeded', seed_operation=operation_id,
                        source_session_id=source_session_id, title=snapshot['title'],
                        seed_truncated=snapshot['truncated'])
            self._append(item, snapshot['buffer'])
            self._sessions[item['id']] = item
            if operation is None:
                operation = {'scope': signature, 'sessions': {}}
                self._seed_operations[(owner, operation_id)] = operation
            operation['sessions'][source_session_id] = item['id']
            return {'registry_id': self.registry_id, 'operation_id': operation_id,
                    'session': self._public(item), 'snapshot': self._snapshot(item)}

    def activate(self, owner, project_id, session_id, cols=100, rows=28, *,
                 conversation_id, root, expected_registry_id, environment=None):
        self._require_registry(expected_registry_id)
        self.dimensions(cols, rows)
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            if not item.get('seed_operation'):
                raise ValueError('此会话不是待激活的继承终端')
            with item['lock']:
                if item['activation_state'] == 'seeded':
                    item.update(cols=cols, rows=rows)
                    self._spawn(item, **({'environment': environment} if environment is not None else {}))
                # A failed/closed/exited session is a tombstone, never a new spawn.
                return self._public(item)

    def invalidate(self, owner, conversation_id, *, root=None):
        if not isinstance(conversation_id, str) or not conversation_id:
            raise ValueError('缺少终端所属聊天')
        with self._lock:
            invalidated = []
            for item in self._sessions.values():
                if (item['owner'] == owner and item.get('conversation_id') == conversation_id
                        and (root is None or self._scope(conversation_id, item['root']) == self._scope(conversation_id, root))):
                    item['reason'] = '终端所属聊天或项目目录已失效'
                    self._stop(item, 'invalidated')
                    invalidated.append(item['id'])
            return invalidated

    @staticmethod
    def _public(item):
        result = {key: item[key] for key in ("id", "project_id", "root", "cols", "rows", "running", "exit_code", "created_at", "reason", "shell", "title")}
        if item.get('conversation_id'):
            result.update(conversation_id=item['conversation_id'], registry_id=item['registry_id'],
                          activation_state=item['activation_state'])
        if item.get('action_slot'):
            result.update(generation=item['generation'], cwd=item.get('action_cwd', item['root']),
                          action_slot=item['action_slot'])
        return result

    def _append(self, item, data):
        with item["lock"]:
            for offset in range(0, len(data), 16384):
                chunk = data[offset:offset + 16384]
                item["sequence"] += 1
                item["events"].append({"sequence": item["sequence"], "data": chunk})
                item["buffer_size"] += len(chunk.encode("utf-8"))
            while item["buffer_size"] > self.BUFFER_LIMIT and item["events"]:
                item["buffer_size"] -= len(item["events"].popleft()["data"].encode("utf-8"))

    def _read(self, item):
        pty = item["pty"]
        try:
            while item["running"] and not self._closed.is_set():
                data = pty.read(blocking=False)
                if data:
                    self._append(item, data)
                    # Drain queued chunks immediately. PSReadLine emits many tiny
                    # chunks, which can remain buffered after the shell exits.
                    continue
                if pty.iseof():
                    break
                time.sleep(0.02)
        except Exception:
            if item["running"]:
                item["reason"] = "终端连接已结束"
        finally:
            with item["lock"]:
                try:
                    item["exit_code"] = pty.get_exitstatus()
                except Exception:
                    pass  # A broken PTY must still release its process group.
                item["running"] = False
                if item.get('activation_state') not in {'closed', 'invalidated', 'expired', 'failed'}:
                    item['activation_state'] = 'exited'
                item["job"].close()
                item["pty"] = None

    def _get(self, owner, project_id, session_id, *, conversation_id=None, root=None):
        with self._lock:
            item = self._sessions.get(session_id)
            if not item or item["owner"] != owner or item["project_id"] != project_id:
                raise KeyError(session_id)
            if item.get('conversation_id'):
                if (conversation_id != item['conversation_id'] or root is None
                        or self._scope(conversation_id, root) != self._scope(conversation_id, item['root'])):
                    raise KeyError(session_id)
            elif conversation_id is not None or root is not None:
                raise ValueError('旧终端尚未明确认领到来源聊天')
            item["last_seen"] = time.monotonic()
            return item

    def list(self, owner, project_id, *, conversation_id=None, root=None):
        if conversation_id is not None or root is not None:
            self._scope(conversation_id, root)
        with self._lock:
            sessions = [self._public(item) for item in self._sessions.values()
                        if item['owner'] == owner and item['project_id'] == project_id
                        and item.get('conversation_id') == conversation_id
                        and (conversation_id is None or self._scope(conversation_id, root) == self._scope(conversation_id, item['root']))]
            return {**self.available(), 'registry_id': self.registry_id, 'sessions': sessions}

    def read(self, owner, project_id, session_id, after_sequence=0, *, conversation_id=None, root=None):
        if type(after_sequence) is not int or after_sequence < 0:
            raise ValueError("无效的终端输出序号")
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            return self._read_page(item, after_sequence)

    def _read_page(self, item, after_sequence):
        with item['lock']:
            events = list(item["events"])
            pending = [event for event in events if event["sequence"] > after_sequence]
            page = pending[:128]
            return {"session": self._public(item), "events": page,
                    "last_sequence": page[-1]["sequence"] if page else after_sequence,
                    "has_more": len(pending) > len(page),
                    "truncated": bool((item.get('seed_truncated') and after_sequence == 0)
                                      or (events and after_sequence < events[0]["sequence"] - 1))}

    def write(self, owner, project_id, session_id, data, *, conversation_id=None, root=None):
        if not isinstance(data, str) or not data or len(data) > 16384 or "\0" in data:
            raise ValueError("终端输入应为不超过 16384 字符的文本")
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            with item["lock"]:
                if not item["running"]:
                    raise ValueError("终端尚未启动或已结束，请显式打开终端")
                item["pty"].write(data)
        return {"ok": True}

    def resize(self, owner, project_id, session_id, cols, rows, *, conversation_id=None, root=None):
        self.dimensions(cols, rows)
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            with item["lock"]:
                if item["running"]:
                    item["pty"].set_size(cols, rows)
                item.update(cols=cols, rows=rows)
                return self._public(item)

    def stop(self, owner, project_id, session_id, *, conversation_id=None, root=None):
        with self._lock:
            item = self._get(owner, project_id, session_id, conversation_id=conversation_id, root=root)
            self._stop(item)
            return self._public(item)

    @staticmethod
    def _stop(item, state='closed'):
        with item["lock"]:
            item["running"] = False
            item['activation_state'] = state
            if item.get('job'):
                item["job"].close()

    def _expire_sessions(self):
        with self._lock:
            expired = [item for item in self._sessions.values()
                       if time.monotonic() - item['last_seen'] > self.IDLE_SECONDS
                       and item.get('activation_state') != 'expired']
            for item in expired:
                item['reason'] = '终端因长时间未连接而关闭'
                self._stop(item, 'expired')
                if item.get('seed_operation'):
                    with item['lock']:
                        item['events'].clear()
                        item['buffer_size'] = 0
                        item['seed_truncated'] = True
                else:
                    if not item.get('action_exit_unconfirmed') and not (
                            item.get('action_slot') and item.get('job') and not item['job'].exit_confirmed):
                        self._sessions.pop(item['id'], None)

    def _expire(self):
        while not self._closed.wait(30):
            self._expire_sessions()

    def close(self):
        self._closed.set()
        with self._lock:
            for item in self._sessions.values():
                self._stop(item)
