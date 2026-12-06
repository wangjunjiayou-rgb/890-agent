"""One-request POSIX metadata reader, sent over pinned SSH stdio; no child processes."""
import base64
from contextlib import contextmanager
import posixpath
import hashlib
import json
import os
import pwd
import signal
import stat
import sys

MAX_READ = 65536


def fail(code):
    raise ValueError(code)


def path_text(value):
    if not isinstance(value, str) or not value or len(value) > 8192:
        fail('invalid_path')
    if any(ord(c) < 32 for c in value) or '\\' in value:
        fail('invalid_path')
    if '..' in value.split('/'):
        fail('invalid_path')
    if value == '~' or value.startswith('~/'):
        value = pwd.getpwuid(os.getuid()).pw_dir + value[1:]
    if not value.startswith('/') or value.startswith('//'):
        fail('invalid_path')
    return os.path.normpath(value)


def directory(path):
    current = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for part in path.strip('/').split('/') if path != '/' else []:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=current)
            os.close(current)
            current = child
        return current
    except BaseException:
        os.close(current)
        raise


def identity(info):
    return [info.st_dev, info.st_ino]


@contextmanager
def bound_target(request):
    path = path_text(request['path'])
    matches = [r for r in request['roots'] if path == r['path'] or path.startswith(r['path'].rstrip('/') + '/')]
    if not matches:
        fail('outside_roots')
    root = max(matches, key=lambda r: len(r['path']))
    root_fd = directory(root['path'])
    opened = [root_fd]
    try:
        if identity(os.fstat(root_fd)) != root['identity']:
            fail('root_changed')
        relative = os.path.relpath(path, root['path'])
        parts = [] if relative == '.' else relative.split('/')
        parent = root_fd
        for part in parts[:-1]:
            parent = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            opened.append(parent)
        if parts:
            target = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            opened.append(target)
        else:
            target = root_fd
        before = os.fstat(target)
        if not (stat.S_ISREG(before.st_mode) or stat.S_ISDIR(before.st_mode)):
            fail('unsupported_file')
        value = dict(path=path, kind='file' if stat.S_ISREG(before.st_mode) else 'directory',
                     identity=identity(before), size=before.st_size, modified_ns=before.st_mtime_ns)
        yield target, before, value
        # Reopen the root and path after reading. A renamed/replaced ancestor must
        # not let a held handle return bytes under a now-different path identity.
        check_root = directory(root['path'])
        try:
            if identity(os.fstat(check_root)) != root['identity']:
                fail('root_changed')
        finally:
            os.close(check_root)
        check_parent = directory(os.path.dirname(path))
        try:
            visible = os.stat(os.path.basename(path), dir_fd=check_parent, follow_symlinks=False) if path != '/' else os.fstat(check_parent)
            if identity(visible) != identity(before) or stat.S_ISLNK(visible.st_mode):
                fail('file_changed')
        finally:
            os.close(check_parent)
    finally:
        for fd in reversed(opened):
            os.close(fd)


def read_bytes(target, before, limit):
    if not stat.S_ISREG(before.st_mode):
        fail('unsupported_file')
    if before.st_size > limit:
        fail('too_large')
    data = bytearray()
    while len(data) <= limit:
        block = os.read(target, min(65536, limit + 1 - len(data)))
        if not block:
            break
        data.extend(block)
    after = os.fstat(target)
    if len(data) > limit:
        fail('too_large')
    if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
        fail('file_changed')
    return bytes(data)


def inspect(request):
    try:
        with bound_target(request) as (target, before, value):
            if request['action'] == 'read':
                if value['kind'] != 'file' or value['identity'] != request['identity']:
                    fail('file_changed')
                data = read_bytes(target, before, MAX_READ)
                value.update(data=base64.b64encode(data).decode('ascii'), revision=hashlib.sha256(data).hexdigest())
            return value
    except FileNotFoundError:
        if request['action'] == 'metadata':
            return {'path': path_text(request['path']), 'exists': False}
        raise


def markdown(request):
    from remote_markdown import TEXT_LIMIT, IMAGE_LIMIT, resolve_reference
    with bound_target(request) as (source, before, value):
        if value['kind'] != 'file' or value['identity'] != request['identity']:
            fail('file_changed')
        if posixpath.splitext(value['path'])[1].lower() not in {'.md', '.markdown'}:
            fail('unsupported_file')
        raw = read_bytes(source, before, TEXT_LIMIT)
        try:
            text = raw.decode('utf-8')
        except UnicodeError:
            fail('unsupported_file')
        if '\x00' in text:
            fail('unsupported_file')
        revision = hashlib.sha256(raw).hexdigest()
        if request['action'] == 'markdown-read':
            return dict(value, data=base64.b64encode(raw).decode('ascii'), revision=revision)
        if revision != request['source_revision']:
            fail('file_changed')
        image = request['action'] == 'markdown-image'
        path, location = resolve_reference(value['path'], request['reference'], pwd.getpwuid(os.getuid()).pw_dir, image=image)
        with bound_target({'roots': request['roots'], 'path': path}) as (target, info, metadata):
            if image:
                data = read_bytes(target, info, IMAGE_LIMIT)
                result = dict(reference=request['reference'], source_revision=revision,
                              target=metadata, data=base64.b64encode(data).decode('ascii'),
                              revision=hashlib.sha256(data).hexdigest())
            else:
                result = dict(reference=request['reference'], source_revision=revision,
                              target=metadata, location=location)
            # Retain the actual source descriptor while using its reference.
            # Rehash before returning, not just a pathname or an old inode stamp.
            os.lseek(source, 0, os.SEEK_SET)
            if hashlib.sha256(read_bytes(source, before, TEXT_LIMIT)).hexdigest() != revision:
                fail('file_changed')
            return result


def main():
    # This independently limits a remote helper even if the local SSH process
    # disappears before it can deliver cancellation. No subprocesses are used.
    signal.signal(signal.SIGALRM, lambda *_: os._exit(124))
    signal.setitimer(signal.ITIMER_REAL, 5.0)
    line = sys.stdin.buffer.readline(20001)
    editor_frame = line == b'890-editor-save\n'
    if editor_frame:
        from remote_edit import REQUEST_LIMIT
        line = sys.stdin.buffer.readline(REQUEST_LIMIT + 1)
        if len(line) > REQUEST_LIMIT:
            fail('request_too_large')
    elif len(line) > 20000:
        fail('request_too_large')
    request = json.loads(line)
    if editor_frame != (request.get('action') == 'editor-save'):
        fail('invalid_request')
    if editor_frame:
        for sig in (signal.SIGALRM, signal.SIGHUP, signal.SIGTERM):
            signal.signal(sig, lambda *_: fail('cancelled'))
    nonce = request['nonce']
    with open('/proc/self/stat') as process_stat:
        start_time = process_stat.read().rsplit(')', 1)[1].split()[19]
    print(json.dumps({'event': 'ready', 'nonce': nonce, 'pid': os.getpid(), 'start_time': start_time}), flush=True)
    try:
        if request['action'] == 'home':
            roots = []
            for value in request['roots']:
                path = path_text(value)
                fd = directory(path)
                try:
                    roots.append({'path': path, 'identity': identity(os.fstat(fd))})
                finally:
                    os.close(fd)
            result = {'home': pwd.getpwuid(os.getuid()).pw_dir, 'uid': os.getuid(), 'platform': 'posix', 'roots': roots}
        elif request['action'] in {'editor-read', 'editor-save'}:
            import remote_edit
            result = (remote_edit.inspect if request['action'] == 'editor-read' else remote_edit.save)(request, sys.modules[__name__])
        elif request['action'] in {'markdown-read', 'markdown-image', 'markdown-link'}:
            result = markdown(request)
        elif request['action'] in {'metadata', 'read'}:
            result = inspect(request)
        elif request['action'] in {'tree','search'}:
            import remote_search
            result = getattr(remote_search,request['action'])(request)
        else:
            fail('unsupported_operation')
        print(json.dumps({'nonce': nonce, 'result': result}), flush=True)
    except (OSError, ValueError, KeyError) as error:
        publication=request.get('_editor_publication') if request['action']=='editor-save' else None
        if publication is not None:
            publication['scope_current']=False
            print(json.dumps({'nonce':nonce,'result':publication}),flush=True)
        else:
            code = str(error) if isinstance(error, ValueError) else 'remote_file_unavailable'
            print(json.dumps({'nonce': nonce, 'error': code}), flush=True)


if __name__ == '__main__':
    main()
