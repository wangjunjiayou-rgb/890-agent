"""Bounded UTF-8 editor wire contract and exact-file POSIX publication."""
import base64
import hashlib
import os
import re
import stat
import uuid

READ_LIMIT = 20 * 1024 * 1024
WRITE_LIMIT = 10 * 1024 * 1024
REQUEST_LIMIT = 64 * 1024 * 1024
OUTPUT_LIMIT = ((READ_LIMIT + 2) // 3) * 4 + 32768
ACTIONS = {'editor-read', 'editor-save'}


def text_bytes(content, encoding='utf-8'):
    if not isinstance(content, str) or '\0' in content or encoding not in {'utf-8', 'utf-8-sig'}:
        raise ValueError('invalid_content')
    try:
        raw = content.encode(encoding)
    except UnicodeError:
        raise ValueError('invalid_content') from None
    if len(raw) > WRITE_LIMIT:
        raise ValueError('too_large')
    return raw


def decode_text(raw):
    if len(raw) > READ_LIMIT or b'\0' in raw:
        raise ValueError('unsupported_file')
    encoding = 'utf-8-sig' if raw.startswith(b'\xef\xbb\xbf') else 'utf-8'
    try:
        return raw.decode(encoding), encoding
    except UnicodeError:
        raise ValueError('unsupported_file') from None


def verify_authorities(request, helper):
    for root in request.get('language_authorities', []):
        fd = helper.directory(root['path'])
        try:
            if helper.identity(os.fstat(fd)) != root['identity']:
                helper.fail('root_changed')
        finally:
            os.close(fd)


def inspect(request, helper):
    verify_authorities(request, helper)
    with helper.bound_target(request) as (target, before, value):
        if value['kind'] != 'file' or value['identity'] != request['identity']:
            helper.fail('file_changed')
        if before.st_nlink != 1:
            helper.fail('hardlinked_file')
        raw = helper.read_bytes(target, before, READ_LIMIT)
        _, encoding = decode_text(raw)
        editable = False
        parent = helper.directory(os.path.dirname(value['path']))
        try:
            try:
                check = os.open(os.path.basename(value['path']), os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
            except PermissionError:
                pass
            else:
                try:
                    if helper.identity(os.fstat(check)) != value['identity']:
                        helper.fail('file_changed')
                    editable = len(raw) <= WRITE_LIMIT
                finally:
                    os.close(check)
        finally:
            os.close(parent)
        verify_authorities(request, helper)
        return dict(value, data=base64.b64encode(raw).decode('ascii'), revision=hashlib.sha256(raw).hexdigest(),
                    encoding=encoding, editable=editable)


def save(request, helper):
    import fcntl
    import signal
    path = helper.path_text(request['path'])
    matches = [r for r in request['roots'] if path == r['path'] or path.startswith(r['path'].rstrip('/') + '/')]
    if not matches:
        helper.fail('outside_roots')
    root = max(matches, key=lambda r: len(r['path']))
    root_fd = parent = target = temporary_fd = None
    temporary = temporary_identity = None
    published = None
    request.pop('_editor_publication',None)
    def own_temporary():
        try:
            info=os.stat(temporary,dir_fd=parent,follow_symlinks=False)
            return stat.S_ISREG(info.st_mode) and helper.identity(info)==temporary_identity
        except OSError:
            return False
    try:
        root_fd = helper.directory(root['path'])
        if helper.identity(os.fstat(root_fd)) != root['identity']:
            helper.fail('root_changed')
        parent = helper.directory(os.path.dirname(path))
        parent_identity = helper.identity(os.fstat(parent))
        name = os.path.basename(path)
        target = os.open(name, os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        fcntl.flock(target, fcntl.LOCK_EX)

        def verify(expected):
            verify_authorities(request, helper)
            check_root = helper.directory(root['path'])
            try:
                if helper.identity(os.fstat(check_root)) != root['identity']:
                    helper.fail('root_changed')
            finally:
                os.close(check_root)
            check_parent = helper.directory(os.path.dirname(path))
            try:
                if helper.identity(os.fstat(check_parent)) != parent_identity:
                    helper.fail('file_changed')
                visible = os.stat(name, dir_fd=check_parent, follow_symlinks=False)
                if not stat.S_ISREG(visible.st_mode) or helper.identity(visible) != expected:
                    helper.fail('file_changed')
                if visible.st_nlink != 1:
                    helper.fail('hardlinked_file')
            finally:
                os.close(check_parent)

        before = os.fstat(target)
        if not stat.S_ISREG(before.st_mode) or helper.identity(before) != request['identity']:
            helper.fail('file_changed')
        verify(request['identity'])
        raw = helper.read_bytes(target, before, READ_LIMIT)
        _, encoding = decode_text(raw)
        if hashlib.sha256(raw).hexdigest() != request['revision']:
            helper.fail('revision_conflict')
        if encoding != request['encoding']:
            helper.fail('file_changed')
        content = text_bytes(request['content'], encoding)
        temporary = '.890-editor-' + uuid.uuid4().hex
        temporary_fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=parent)
        temporary_identity = helper.identity(os.fstat(temporary_fd))
        offset = 0
        while offset < len(content):
            offset += os.write(temporary_fd, content[offset:offset + 65536])
        info = os.fstat(temporary_fd)
        if (info.st_uid, info.st_gid) != (before.st_uid, before.st_gid):
            os.fchown(temporary_fd, before.st_uid, before.st_gid)
        os.fchmod(temporary_fd, stat.S_IMODE(before.st_mode))
        os.fsync(temporary_fd)
        verify(request['identity'])
        os.lseek(target, 0, os.SEEK_SET)
        if hashlib.sha256(helper.read_bytes(target, before, READ_LIMIT)).hexdigest() != request['revision']:
            helper.fail('revision_conflict')
        after = os.fstat(temporary_fd)
        if not own_temporary():
            helper.fail('file_changed')
        receipt = dict(outcome='saved', applied=True, scope_current=True, path=path, kind='file',
                       identity=helper.identity(after), size=len(content), modified_ns=after.st_mtime_ns,
                       revision=hashlib.sha256(content).hexdigest(), encoding=encoding, durability='confirmed')
        blocked = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGALRM, signal.SIGHUP, signal.SIGTERM})
        try:
            verify_authorities(request, helper)
            os.replace(temporary, name, src_dir_fd=parent, dst_dir_fd=parent)
            published = receipt
            request['_editor_publication'] = published
            temporary = None
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, blocked)
        os.fsync(parent)
        verify(published['identity'])
        return published
    except (OSError, ValueError):
        if published is None:
            raise
        published.update(scope_current=False, durability='unconfirmed')
        return published
    finally:
        if temporary_fd is not None:
            try:
                os.close(temporary_fd)
            except OSError:
                if published is not None:
                    published['scope_current'] = False
        if temporary is not None and parent is not None and own_temporary():
            try:
                os.unlink(temporary, dir_fd=parent)
            except OSError:
                pass
        for descriptor in [target, parent, root_fd]:
            if descriptor is not None:
                try:
                    os.close(descriptor)
                except OSError:
                    if published is not None:
                        published['scope_current'] = False


def validate(payload, value, require, integer, absolute, identity):
    common = {'path', 'kind', 'identity', 'size', 'modified_ns', 'revision', 'encoding'}
    reading = payload['action'] == 'editor-read'
    require(set(value) == common | ({'data', 'editable'} if reading else {'outcome', 'applied', 'scope_current', 'durability'}))
    require(value['path'] == payload['path'] and absolute(value['path']) and value['kind'] == 'file')
    require(identity(value['identity']) and integer(value['size'], 0, READ_LIMIT if reading else WRITE_LIMIT))
    require(integer(value['modified_ns'], -(1 << 63), (1 << 63) - 1))
    require(value['encoding'] in {'utf-8', 'utf-8-sig'})
    require(isinstance(value['revision'], str) and re.fullmatch('[0-9a-f]{64}', value['revision']) is not None)
    if reading:
        require(value['identity'] == payload['identity'] and type(value['editable']) is bool)
        require(not value['editable'] or value['size'] <= WRITE_LIMIT)
        require(isinstance(value['data'], str) and len(value['data']) <= ((READ_LIMIT + 2) // 3) * 4)
        raw = base64.b64decode(value['data'], validate=True)
        require(base64.b64encode(raw).decode('ascii') == value['data'])
        require(decode_text(raw)[1] == value['encoding'])
    else:
        require(value['outcome'] == 'saved' and value['applied'] is True and type(value['scope_current']) is bool)
        require(value['durability'] in {'confirmed', 'unconfirmed'} and value['encoding'] == payload['encoding'])
        raw = text_bytes(payload['content'], payload['encoding'])
    require(len(raw) == value['size'] and hashlib.sha256(raw).hexdigest() == value['revision'])
