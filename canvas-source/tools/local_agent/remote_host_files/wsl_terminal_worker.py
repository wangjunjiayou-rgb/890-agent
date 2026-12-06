"""Guest entry point for a manually opened WSL terminal."""
import json
import os
import pwd
import stat
import sys
import time


def terminal_permission(directory, name, uid):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600
                    or info.st_uid != uid or info.st_nlink != 1 or info.st_size > 1024):
                return False
            permission = json.loads(stream.read(1025))
            return (type(permission) is dict and set(permission) == {'allow_interactive_shell'}
                    and permission['allow_interactive_shell'] is True)
    except (OSError, ValueError):
        return False


def terminal_main(settings, helper, private_directory, verified_binary):
    uid = os.getuid()
    if uid == 0:
        raise ValueError('wsl_chat_root_account')
    user = pwd.getpwuid(uid)
    root = settings['root']
    with helper['bound_target']({'roots': [root], 'path': root['path']}) as (fd, _, metadata):
        if metadata['kind'] != 'directory':
            raise ValueError('wsl_chat_project')
        os.fchdir(fd)
    hello = json.loads(sys.stdin.buffer.readline(512))
    if type(hello.get('id')) != int or hello.get('method') != 'workbench/terminalStatus':
        raise ValueError('wsl_terminal_handshake')
    home = helper['directory'](user.pw_dir)
    result = {'available': False, 'reason': 'terminal_permission_required'}
    try:
        directory = private_directory(home, '.890-wsl-chat')
        if terminal_permission(directory, settings['permission_file'], uid):
            result['reason'] = 'terminal_runtime_unavailable'
            binary = verified_binary(directory, 'codex-app-server', settings['binary_sha256'])
            if os.path.isabs(user.pw_shell) and os.path.isfile(user.pw_shell) and os.access(user.pw_shell, os.X_OK):
                result = {'available': True, 'shell': user.pw_shell, 'home': user.pw_dir}
    except (OSError, ValueError):
        pass
    print(json.dumps({'id': hello['id'], 'result': result}), flush=True)
    if not result['available'] or settings['action'] == 'probe':
        # The RPC reader must receive the response before its transport closes.
        sys.stdin.buffer.read(1)
        return
    state = private_directory(directory, 'terminals', create=True)
    private_directory(state, settings['scope'], create=True)
    runtime_home = os.path.join(user.pw_dir, '.890-wsl-chat', 'terminals', settings['scope'])
    env = {'PATH': '/usr/bin:/bin', 'HOME': runtime_home, 'CODEX_HOME': runtime_home,
           'USER': user.pw_name, 'LOGNAME': user.pw_name, 'LANG': 'C.UTF-8', 'TERM': 'xterm-256color'}
    child = os.fork()
    if child == 0:
        os.execve(binary, ['codex-app-server', '--listen', 'stdio://'], env)
    for stream in (0, 1, 2):
        os.close(stream)
    while not os.waitpid(child, os.WNOHANG)[0]:
        current_dir = os.stat('.890-wsl-chat', dir_fd=home, follow_symlinks=False)
        if (not os.path.samestat(current_dir, os.fstat(directory))
                or not terminal_permission(directory, settings['permission_file'], uid)):
            return  # The existing WSL supervisor reaps the entire process tree.
        with helper['bound_target']({'roots': [root], 'path': root['path']}):
            pass
        time.sleep(1)
