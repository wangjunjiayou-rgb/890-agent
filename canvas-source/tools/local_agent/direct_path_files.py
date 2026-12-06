"""File consumers accept a previously selected exact file, never a caller path."""
import hashlib
import os

from .artifact_access import open_registered_file
from .language_targets import open_target
from .workspace import DOWNLOAD_LIMIT, WorkspaceConflict
from .text_editor_capacity import EDITOR_READ_LIMIT, loaded_state


def _text(raw, path, *, loading=True):
    if (loading and len(raw) > EDITOR_READ_LIMIT) or b'\0' in raw:
        raise ValueError('此文件不适合文本编辑，请使用预览或下载')
    encoding = 'utf-8-sig' if raw.startswith(b'\xef\xbb\xbf') else 'utf-8'
    try:
        content = raw.decode(encoding)
    except UnicodeDecodeError:
        raise ValueError('此文件不是 UTF-8 文本，请使用本地编辑器打开') from None
    return {'path':path.name, 'name':path.name, 'content':content, 'encoding':encoding,
            'revision':hashlib.sha256(raw).hexdigest(), 'size':len(raw)}


class DirectPathFiles:
    def __init__(self, direct_paths):
        self.direct_paths = direct_paths

    def read(self, owner, scope_id, client, epoch):
        with self.direct_paths.file_binding(owner, scope_id, client, epoch) as binding:
            if binding.identity['st_size'] > EDITOR_READ_LIMIT:
                raise ValueError('文件超过 20 MiB，请下载或使用本地编辑器打开')
            with open_registered_file(binding.path, binding.identity) as stream:
                value = _text(stream.read(EDITOR_READ_LIMIT+1), binding.path)
            try:
                with open_target(binding.path, binding.identity, True):
                    pass
                read_only = False
            except (OSError, ValueError):
                read_only = True
            return binding.fields({**value, **loaded_state(value['size'], permission_readonly=read_only)})

    def save(self, owner, scope_id, client, epoch, content, revision):
        if not isinstance(content, str) or not isinstance(revision, str) or not revision:
            raise ValueError('保存需要文本内容与读取时的文件版本')
        with self.direct_paths.file_binding(owner, scope_id, client, epoch, write=True) as binding:
            # The existing exact-target opener denies concurrent writes/deletes.
            # In-place saving retains the explicitly accepted file identity.
            with open_target(binding.path, binding.identity, True) as stream:
                original = stream.read()
                current = _text(original, binding.path, loading=False)
                if current['revision'] != revision:
                    raise WorkspaceConflict('文件已被其他操作修改。请重新读取并合并修改后保存。')
                raw = content.encode(current['encoding'])
                if '\0' in content:
                    raise ValueError('仅支持不含空字符的 UTF-8 文本文件')
                binding.verify()
                if raw != original:
                    try:
                        stream.seek(0); stream.write(raw); stream.truncate(); stream.flush(); os.fsync(stream.fileno())
                    except BaseException:
                        # Keep the exclusive handle while restoring a failed write.
                        stream.seek(0); stream.write(original); stream.truncate(); stream.flush(); os.fsync(stream.fileno())
                        raise
            # A revoke after commit must not turn a completed save into a retry.
            return binding.write_result({**_text(raw, binding.path, loading=False), 'readOnly':False, 'readOnlyReason':None})

    def download(self, owner, scope_id, client, epoch):
        source = None
        try:
            with self.direct_paths.file_binding(owner, scope_id, client, epoch) as binding:
                if binding.identity['st_size'] > DOWNLOAD_LIMIT:
                    raise ValueError('文件超过 50 MiB，请使用本地文件管理器复制。')
                source = open_registered_file(binding.path, binding.identity)
                value = binding.fields({'name':binding.path.name, 'size':os.fstat(source.fileno()).st_size})
            return source, value
        except BaseException:
            if source is not None:
                source.close()
            raise

    def reference(self, owner, scope_id, client, epoch):
        with self.direct_paths.file_binding(owner, scope_id, client, epoch) as binding:
            with open_registered_file(binding.path, binding.identity):
                binding.verify()
                return binding.fields({'path':binding.path.name, 'reference':{
                    'kind':'file', 'name':binding.path.name, 'path':str(binding.path)}})
