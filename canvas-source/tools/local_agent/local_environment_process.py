"""Owned Windows script process. No model, native-agent or ConPTY dependency."""
from contextlib import ExitStack
import codecs
import json
import os
from pathlib import Path
import subprocess
import threading

from tools.local_agent.artifact_access import file_identity, open_registered_file
from tools.local_agent.terminal import TerminalSessions
from tools.local_agent.transport import _WindowsJob


_INTERNAL = {'CODEX_SOURCE_TREE_PATH', 'CODEX_WORKTREE_PATH', 'CODEX_SETUP_EXIT_CODE',
             'OLDPWD', 'PWD', 'SHELLOPTS', 'SHLVL', '_'}
_HOST_FIXED = {'WB_LOCAL_AGENT_API_KEY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
               'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
               'CODEX_CA_CERTIFICATE', 'PYTHONUTF8', 'PYTHONIOENCODING'}
_BASE = {'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATH', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE',
         'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
         'PROGRAMDATA', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'USERNAME', 'USERDOMAIN'}


def base_environment(source_root, worktree_root):
    env = {key: value for key, value in os.environ.items() if key.upper() in _BASE}
    env.update(PYTHONUTF8='1', PYTHONIOENCODING='utf-8',
               CODEX_SOURCE_TREE_PATH=str(source_root), CODEX_WORKTREE_PATH=str(worktree_root))
    return env


def environment_delta(before, after):
    """Windows case folding; internal/multiline values do not become authority."""
    for values in (before, after):
        if not isinstance(values, dict) or any(not isinstance(k, str) or not isinstance(v, str)
                                               or not k or '=' in k or '\0' in k + v for k, v in values.items()):
            raise ValueError('Invalid captured environment')
        if len({key.upper() for key in values}) != len(values):
            raise ValueError('Conflicting Windows environment names')
    old = {key.upper(): (key, value) for key, value in before.items()}
    new = {key.upper(): (key, value) for key, value in after.items()}
    added, removed, omitted = {}, [], []
    for folded in sorted(old.keys() | new.keys()):
        previous, current = old.get(folded), new.get(folded)
        if previous is not None and current is not None and previous[1] == current[1]:
            continue
        name = (current or previous)[0]
        if folded in _INTERNAL or folded.startswith('BASH_FUNC_'):
            continue
        if (folded in _HOST_FIXED or '*' in name or '?' in name
                or any('\n' in item[1] or '\r' in item[1] for item in (previous, current) if item is not None)):
            omitted.append(name)
            continue
        if current is None:
            removed.append(name)
        else:
            added[name] = current[1]
    delta = dict(version=1, set=added, exclude=removed) if added or removed else None
    return delta, omitted


def _quote(path):
    return "'" + str(path).replace("'", "''") + "'"


def _wrapper(script, before, after):
    # The user script cannot start until Job assignment and PID persistence
    # succeed. Its environment capture is JSON so multiline values stay visible.
    return '\n'.join([
        "$ErrorActionPreference = 'Stop'",
        "if ([Console]::ReadLine() -ne '890_SETUP_GO') { exit 125 }",
        "$PSNativeCommandUseErrorActionPreference = $true",
        "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
        "$OutputEncoding = [Console]::OutputEncoding",
        "function Save-890Environment($destination) {",
        "  $values = @{}; Get-ChildItem Env: | ForEach-Object { $values[$_.Name] = $_.Value }",
        "  [IO.File]::WriteAllText($destination, ($values | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))",
        "}",
        'Save-890Environment ' + _quote(before),
        '$exitCode = 0',
        'try {',
        '  & ' + _quote(script),
        '  $exitCode = if ($null -eq $LASTEXITCODE) { if ($?) { 0 } else { 1 } } else { [int]$LASTEXITCODE }',
        '} catch {',
        '  [Console]::Error.WriteLine($_.ToString()); $exitCode = 1',
        '} finally {',
        '  if ($exitCode -eq 0) { Save-890Environment ' + _quote(after) + ' }',
        '}',
        'exit $exitCode',
    ])


def _creation_time(process):
    import ctypes
    from ctypes import wintypes
    times = [wintypes.FILETIME() for _ in range(4)]
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.GetProcessTimes.argtypes = [wintypes.HANDLE, *([ctypes.POINTER(wintypes.FILETIME)] * 4)]
    api.GetProcessTimes.restype = wintypes.BOOL
    if not api.GetProcessTimes(int(process._handle), *[ctypes.byref(value) for value in times]):
        raise OSError(ctypes.get_last_error(), 'Cannot verify setup process identity')
    return (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime


class UnconfirmedExit(RuntimeError):
    """The coordinator must retain lease and retry close; never repeat script."""
    def __init__(self, lease):
        super().__init__('Environment process exit could not be confirmed')
        self.lease = lease


class ProcessLease:
    def __init__(self):
        self.process, self.job = None, None
        self.pins, self.readers = ExitStack(), []
        self.closed = False

    def close(self):
        if self.closed:
            return
        errors = []
        if self.job is not None:
            try:
                self.job.close()
                self.job = None
            except BaseException as error:
                errors.append(error)
        if self.process is not None:
            try:
                if self.process.poll() is None:
                    self.process.kill()
                self.process.wait(timeout=5)
            except BaseException as error:
                errors.append(error)
        for reader in self.readers:
            reader.join(5)
            if reader.is_alive():
                errors.append(RuntimeError('Environment log reader did not exit'))
        if errors:
            raise UnconfirmedExit(self) from errors[0]
        if self.process is not None:
            for stream in (self.process.stdin, self.process.stdout, self.process.stderr):
                if stream is not None and not stream.closed:
                    stream.close()
        self.pins.close()
        self.closed = True


def run_windows(spec, directory, cancel, on_started, on_output):
    """Return only after owned process and Job descendants are confirmed stopped.

    Any exception after launch is unknown to the caller, never retryable failure.
    This implementation is staged; real process verification has not yet run.
    """
    if os.name != 'nt':
        raise ValueError('This staged executor supports the installed Windows host only')
    if cancel.is_set():
        return dict(state='cancelled', exit_code=None, process_closed=True, delta=None, omitted=[])
    if not spec['script']:
        return dict(state='succeeded', exit_code=0, process_closed=True, delta=None, omitted=[], skipped=True)
    shells = TerminalSessions._shell_commands()
    shell = shells.get('pwsh') or shells.get('powershell')
    if shell is None:
        return dict(state='failed', exit_code=None, process_closed=True, delta=None, omitted=[], error='PowerShell unavailable')
    script, wrapper = directory / 'script.ps1', directory / 'wrapper.ps1'
    before, after = directory / 'before.json', directory / 'after.json'
    script.write_text(spec['script'].replace('\r\n', '\n'), encoding='utf-8-sig')
    wrapper.write_text(_wrapper(script, before, after), encoding='utf-8-sig')
    lease = ProcessLease()
    reader_errors = []
    def read(stream, label):
        decoder = codecs.getincrementaldecoder('utf-8')('replace')
        try:
            while chunk := stream.read1(4096):
                on_output(label, decoder.decode(chunk))
            tail = decoder.decode(b'', final=True)
            if tail:
                on_output(label, tail)
        except BaseException as error:
            reader_errors.append(error)
            cancel.set()
        finally:
            stream.close()
    try:
        for path in (script, wrapper):
            lease.pins.enter_context(open_registered_file(path, file_identity(path.stat())))
        lease.job = _WindowsJob()
        try:
            process = lease.process = subprocess.Popen([shell['executable'], '-NoLogo', '-NoProfile', '-NonInteractive',
                '-ExecutionPolicy', 'Bypass', '-File', str(wrapper)], cwd=spec['cwd'],
                env=base_environment(spec['source_root'], spec['root']), stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, shell=False,
                creationflags=subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP)
        except OSError:
            return dict(state='failed', exit_code=None, process_closed=True, delta=None, omitted=[], error='Cannot start setup shell')
        lease.job.assign(process.pid)
        on_started(dict(pid=process.pid, creation_time=_creation_time(process), executable=shell['executable']))
        for stream, label in ((process.stdout, 'stdout'), (process.stderr, 'stderr')):
            thread = threading.Thread(target=read, args=(stream, label), daemon=True, name='890-environment-' + label)
            lease.readers.append(thread)
            thread.start()
        if not cancel.is_set():
            process.stdin.write(b'890_SETUP_GO\n')
            process.stdin.flush()
        process.stdin.close()
        while process.poll() is None and not cancel.wait(.05):
            pass
        cancelled, exit_code = cancel.is_set(), process.poll()
        lease.close()  # Includes all descendants, process handles and log readers.
        if reader_errors:
            raise RuntimeError('Environment log could not be saved') from reader_errors[0]
        state = 'cancelled' if cancelled else 'succeeded' if exit_code == 0 else 'failed'
        delta, omitted, warning = None, [], None
        if state == 'succeeded' and spec['stage'] == 'setup':
            try:
                delta, omitted = environment_delta(json.loads(before.read_bytes()), json.loads(after.read_bytes()))
            except (OSError, ValueError, UnicodeError):
                warning = 'Script succeeded but its environment capture is unavailable'
        return dict(state=state, exit_code=exit_code, process_closed=True, delta=delta, omitted=omitted, warning=warning)
    finally:
        lease.close()
