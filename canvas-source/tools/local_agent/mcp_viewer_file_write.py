"""Write only the existing file selected for a user-opened viewer."""
import base64
import binascii
from contextlib import ExitStack, contextmanager
import hashlib
import os
import re
import tempfile

from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant
from .language_targets import open_target


MAX_BYTES = 256 * 1024 * 1024
# JSON can escape each UTF-8 byte as six ASCII bytes. This also accommodates
# base64 and bounded protocol fields; it does not change other HTTP limits.
JSON_LIMIT = MAX_BYTES * 6 + 64 * 1024


def write_payload(params):
    fields = set(params)
    if (fields not in ({'uri', 'text'}, {'uri', 'blob'}, {'uri', 'text', 'ifMatch'}, {'uri', 'blob', 'ifMatch'})
            or not isinstance(params.get('uri'), str) or not params['uri']
            or ('ifMatch' in params and (not isinstance(params['ifMatch'], str) or not params['ifMatch']))):
        raise ValueError('文件写回参数无效。')
    name = 'text' if 'text' in params else 'blob'
    value = params[name]
    if not isinstance(value, str):
        raise ValueError('文件写回内容无效。')
    if name == 'text':
        try:
            raw = value.encode('utf8')
        except UnicodeEncodeError:
            # Match TextEncoder for an unpaired JSON surrogate.
            raw = re.sub('[\ud800-\udfff]', '\ufffd', value).encode('utf8')
    else:
        try:
            raw = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError('文件写回需要有效的 base64 内容。') from None
    return raw


def fingerprint(params):
    # Hash the exact submitted string incrementally; do not duplicate a large
    # blob through json.dumps. Equivalent bytes with changed params are not a
    # replay of the same request identity.
    name = 'text' if 'text' in params else 'blob'
    digest = hashlib.sha256()
    for offset in range(0, len(params[name]), 1024 * 1024):
        digest.update(params[name][offset:offset + 1024 * 1024].encode('utf8', 'surrogatepass'))
    return [params['uri'], params.get('ifMatch'), name, digest.hexdigest()]


@contextmanager
def selected_file(workspace, selected, *, write=False):
    args = selected['binding']
    with workspace.file_binding(args['owner'], args['project_id'], args['expected_root'], args['root_id'],
                                args['expected_roots_revision'], write=write) as binding:
        with workspace.lock(binding.root), ExitStack() as pins:
            path = workspace.resolve(binding.root, args['relative'], missing=write)
            # Keep all directory ancestors in place while the exact file is
            # open. Legacy single-root selections need these pins as well.
            for directory in (*reversed(path.parent.parents), path.parent):
                pins.enter_context(_directory_grant(directory))
            details = binding.root.stat()
            if (details.st_dev, details.st_ino) != selected['directory_id']:
                raise ValueError('文件所在的项目目录已被替换。')
            for directory, expected in selected.get('parents', []):
                details = os.stat(directory)
                if (details.st_dev, details.st_ino) != tuple(expected):
                    raise ValueError('文件所在的目录已被替换。')
            binding.verify()
            yield binding, path


def _etag(path):
    try:
        identity = file_identity(path.stat())
    except FileNotFoundError:
        return 'missing'
    with open_registered_file(path, identity) as stream:
        digest = hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
        return digest.hexdigest()


def _recreate(binding, path, params, raw, before_submit):
    if 'ifMatch' in params and params['ifMatch'] != 'missing':
        return {'outcome': 'conflict', 'etag': 'missing'}
    fd, temporary = tempfile.mkstemp(prefix='.890-viewer-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        binding.verify()
        before_submit()
        try:
            # Windows rename is atomic and refuses an existing destination.
            # POSIX rename replaces, so use an exclusive same-directory link.
            if os.name == 'nt':
                os.rename(temporary, path)
            else:
                os.link(temporary, path)
        except FileExistsError:
            return {'outcome': 'conflict', 'etag': _etag(path)}
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    receipt = binding.write_result({'outcome': 'saved', 'etag': hashlib.sha256(raw).hexdigest()})
    return {key: receipt[key] for key in ('outcome', 'etag')}


def write_file(workspace, selected, params, raw, before_submit):
    handle = selected['uri']
    if not (params['uri'] == handle or params['uri'].startswith(handle + '/')):
        raise ValueError('资源不属于当前选中的文件。')
    if len(raw) > MAX_BYTES:
        return {'outcome': 'too-large', 'maxBytes': MAX_BYTES}
    with selected_file(workspace, selected, write=True) as (binding, path):
        workspace._check_hunk_pending(binding.root)
        try:
            identity = file_identity(path.stat())
        except FileNotFoundError:
            return _recreate(binding, path, params, raw, before_submit)
        with open_target(path, identity, True) as stream, tempfile.TemporaryFile() as original:
            digest = hashlib.sha256()
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
                original.write(chunk)
            etag = digest.hexdigest()
            if 'ifMatch' in params and params['ifMatch'] != etag:
                return {'outcome': 'conflict', 'etag': etag}
            binding.verify()
            before_submit()
            applied = hashlib.sha256(raw).hexdigest()
            if applied != etag:
                try:
                    stream.seek(0)
                    stream.write(raw)
                    stream.truncate()
                    stream.flush()
                    os.fsync(stream.fileno())
                except BaseException:
                    # Keep the exact exclusive handle until rollback settles.
                    original.seek(0)
                    stream.seek(0)
                    while chunk := original.read(1024 * 1024):
                        stream.write(chunk)
                    stream.truncate()
                    stream.flush()
                    os.fsync(stream.fileno())
                    raise
        # A late scope revocation cannot turn completed bytes into a retry.
        receipt = binding.write_result({'outcome': 'saved', 'etag': applied})
        return {key: receipt[key] for key in ('outcome', 'etag')}
