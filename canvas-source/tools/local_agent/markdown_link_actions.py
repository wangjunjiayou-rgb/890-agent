"""Explicit Markdown menu actions retain their source and exact target authority."""
from contextlib import ExitStack
import hashlib
import json
import re
import threading

from .direct_path_files import _text
from .file_open_with import NATIVE_EXTENSIONS, available
from .markdown_links import MarkdownLinks
from .open_target_preferences import preferred_target
from .workspace import DOWNLOAD_LIMIT, TEXT_LIMIT, OPEN_DOCUMENT_SUFFIXES, WorkspaceConflict


def target_stamp(bound):
    # Freshness only: every use must independently reacquire the original source.
    return hashlib.sha256(json.dumps(bound.metadata, sort_keys=True,
        ensure_ascii=False, separators=(',', ':')).encode('utf-8')).hexdigest()


def check_stamp(bound, stamp):
    if not isinstance(stamp, str) or not re.fullmatch('[a-f0-9]{64}', stamp):
        raise ValueError('文件动作需要菜单读取时的目标版本。')
    if stamp != target_stamp(bound):
        raise WorkspaceConflict('链接目标已改变，请重新打开文件菜单。')


class MarkdownLinkDownload:
    """A bounded stream owns all source/target pins until completion or disconnect."""
    def __init__(self, stack, bound, info):
        self.stack, self.bound, self.info = stack, bound, info
        self.remaining = info['size']
        self.lock = threading.Lock()
        self.closed = False

    def read(self, size=65536):
        with self.lock:
            if self.closed:
                raise ValueError('下载已关闭。')
            self.bound.verify()
            chunk = self.bound.stream.read(min(size, self.remaining))
            if self.remaining and not chunk:
                raise OSError('文件在下载期间发生变化，请重新下载。')
            self.remaining -= len(chunk)
            self.bound.verify()
            return chunk

    def close(self):
        with self.lock:
            if not self.closed:
                self.closed = True
                self.stack.close()


class MarkdownLinkActions(MarkdownLinks):
    def _menu(self, owner, bound):
        targets = self.open_with._registry(owner) if available() else []
        if bound.directory:
            targets = [target for target in targets if target['id'] == 'fileManager']
        elif bound.path.suffix.lower().lstrip('.') in NATIVE_EXTENSIONS:
            targets = [target for target in targets if target['id'] in ('systemDefault', 'fileManager')]
        chosen = 'fileManager' if bound.directory else preferred_target(
            self.open_with._state(owner), targets, bound.document.parent)
        if not bound.directory and bound.path.suffix.lower() not in OPEN_DOCUMENT_SUFFIXES | {'.' + suffix for suffix in NATIVE_EXTENSIONS}:
            targets = [target for target in targets if target['id'] != 'systemDefault']
        return targets, chosen

    def info(self, owner, conversation_id, source, reference, revision, view, cancel=None):
        with self._bound(owner, conversation_id, source, reference, revision, view, cancel) as bound:
            targets, chosen = self._menu(owner, bound)
            size = bound.metadata['identity']['st_size']
            value = {'reference': reference, 'source_revision': revision,
                'target_stamp': target_stamp(bound), 'resolved_path': str(bound.path),
                'name': bound.path.name, 'kind': bound.metadata['kind'], 'location': bound.location,
                'targets': self.open_with._public_targets(targets), 'preferred_target': chosen,
                'capabilities': {'open_with': bool(targets), 'external_primary': any(t['id'] == chosen for t in targets),
                    'reveal': any(t['id'] == 'fileManager' for t in targets), 'copy_path': True,
                    'copy_contents': not bound.directory and size <= TEXT_LIMIT,
                    'download': not bound.directory and size <= DOWNLOAD_LIMIT}}
            bound.verify()
            return value

    def action(self, owner, conversation_id, source, reference, revision, view, action,
               stamp, target_id=None, target_revision=None, cancel=None):
        if not isinstance(action, str) or action not in {'external-primary', 'open-with', 'reveal', 'copy-path', 'copy-contents'}:
            raise ValueError('不支持的文件动作。')
        if action == 'open-with' and (not isinstance(target_id, str) or not target_id or
                target_revision is not None and not isinstance(target_revision, str)):
            raise ValueError('打开应用标识或版本无效。')
        if action != 'open-with' and (target_id is not None or target_revision is not None):
            raise ValueError('此文件动作不接受打开应用。')
        operation = None
        with self._bound(owner, conversation_id, source, reference, revision, view, cancel) as bound:
            check_stamp(bound, stamp)
            receipt = {'action': action, 'reference': reference, 'source_revision': revision,
                'target_stamp': stamp, 'applied': False, 'scope_current': True}
            if action in {'copy-path', 'copy-contents'}:
                if action == 'copy-path':
                    text = str(bound.path)
                else:
                    if bound.directory or bound.metadata['identity']['st_size'] > TEXT_LIMIT:
                        raise ValueError('仅支持复制不超过 1 MiB 的 UTF-8 文本文件。')
                    text = _text(bound.stream.read(TEXT_LIMIT + 1), bound.path)['content']
                bound.verify()
                return {**receipt, 'state': 'ready', 'text': text}
            targets, preferred = self._menu(owner, bound)
            chosen = target_id if action == 'open-with' else 'fileManager' if action == 'reveal' else preferred
            target = next((item for item in targets if item['id'] == chosen), None)
            if target is None:
                raise ValueError('所选打开应用当前不可用，请重新打开菜单。')
            request = {'target_id': chosen}
            if action == 'open-with':
                if target_revision is not None:
                    request['target_revision'] = target_revision
            elif 'target_revision' in target:
                request['target_revision'] = target['target_revision']
            operation, error, applied, current = self._dispatch_bound(owner, bound, request)
            receipt.update(state='failed' if error else 'completed' if operation else 'requested',
                applied=applied, scope_current=current, target_id=chosen,
                message=error or '已向所选应用发送打开请求。')
        try:
            self.open_with._finish_custom(operation)
        except ValueError as error:
            receipt.update(state='failed', message=str(error))
        return receipt

    def download(self, owner, conversation_id, source, reference, revision, view, stamp, cancel=None):
        stack = ExitStack()
        try:
            bound = stack.enter_context(self._bound(owner, conversation_id, source, reference, revision, view, cancel))
            check_stamp(bound, stamp)
            size = bound.metadata['identity']['st_size']
            if bound.directory or size > DOWNLOAD_LIMIT:
                raise ValueError('仅支持下载不超过 50 MiB 的文件。')
            bound.verify()
            return MarkdownLinkDownload(stack, bound, {'name': bound.path.name, 'size': size,
                'source_revision': revision, 'target_stamp': stamp})
        except BaseException:
            stack.close()
            raise
