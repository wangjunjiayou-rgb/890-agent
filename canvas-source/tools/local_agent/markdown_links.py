"""Explicit local Markdown links, bound to their original document and view."""
from contextlib import ExitStack, contextmanager
import ntpath
from pathlib import Path
import re
import secrets
import threading
from types import SimpleNamespace
import time
from urllib.parse import unquote, urlsplit

from .artifact_access import open_registered_file
from .direct_path_metadata import inspect_path
from .direct_paths import ExactFileBinding
from .file_open_with import (FileOpenWith, NATIVE_EXTENSIONS, _directory_grant,
                             _DispatchedOpenError, dispatch, dispatch_workspace)
from .custom_file_handlers import spawn_custom
from .markdown_sources import markdown_source
from .ledger import LedgerConflictError
from .open_target_preferences import preferred_target
from .workspace import OPEN_DOCUMENT_SUFFIXES, WorkspaceConflict


def resolve_link(source, reference, home):
    if (not isinstance(reference, str) or not reference or len(reference) > 8192 or
            re.search(r'[\x00-\x1f\x7f]', reference) or re.search(r'%(?![0-9a-fA-F]{2})', reference)):
        raise ValueError('文件链接无效。')
    value = reference.strip()
    match = re.fullmatch(r'(.*?):(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?', value)
    if match is None:
        match = re.fullmatch(r'(.*?)#L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?', value)
    location = None
    if match:
        value = match[1]
        numbers = [int(number) if number is not None else None for number in match.groups()[1:]]
        if any(number is not None and number > 9007199254740991 for number in numbers):
            raise ValueError('文件行列位置无效。')
        location = {'line': numbers[0], 'column': numbers[1] if numbers[1] is not None else 1}
    if value.lower().startswith('file:'):
        parts = urlsplit(value)
        if parts.netloc.lower() not in ('', 'localhost'):
            raise ValueError('此入口不打开网络文件链接。')
        value = unquote(parts.path, encoding='utf-8', errors='strict')
        if re.match(r'^/[A-Za-z]:/', value):
            value = value[1:]
    else:
        if not re.match(r'^[A-Za-z]:[\\/]', value) and re.match(r'^[A-Za-z][A-Za-z0-9+.-]*:', value):
            raise ValueError('此入口仅打开本地文件链接。')
        # Native ordinary paths decode the path before ?/# as a component,
        # preserving encoded reserved characters in the suffix as decodeURI.
        split = re.search(r'[?#]', value)
        prefix, tail = (value[:split.start()], value[split.start():]) if split else (value, '')
        reserved = set(';/?:@&=+$,#')
        # Protect decodeURI's reserved escapes while decoding UTF-8 once.
        tail = re.sub(r'%([0-9a-fA-F]{2})', lambda item: '%25' + item[1] if chr(int(item[1], 16)) in reserved else item[0], tail)
        value = unquote(prefix, encoding='utf-8', errors='strict') + unquote(tail, encoding='utf-8', errors='strict')
    if re.match(r'^/[A-Za-z]:[\\/]', value):
        value = value[1:]
    if not value or re.search(r'[\x00-\x1f\x7f]', value) or value.startswith(('\\\\', '//', '/')):
        raise ValueError('文件链接不属于当前 Windows 主机。')
    if value == '~' or value.startswith('~/'):
        value = ntpath.join(str(home), value[2:]) if value != '~' else str(home)
    if not ntpath.isabs(value):
        value = ntpath.join(str(source.parent), value)
    return Path(ntpath.normpath(value)), location


class MarkdownLinks:
    def __init__(self, workspace, folders, direct_paths):
        self.workspace, self.folders, self.direct = workspace, folders, direct_paths
        self.open_with = FileOpenWith(workspace)

    def _preview(self, owner, source, binding, path, metadata, view, verify, cancel):
        client, epoch = view['client_scope'], view['scope_epoch']
        if source['kind'] == 'project':
            roots = self.workspace.roots(owner, source['project_id'])
            origin = {'kind': 'project', 'project_id': source['project_id'], 'expected_roots_revision': roots['roots_revision']}
        elif source['kind'] == 'selected-folder':
            origin = {'kind': 'selected-folder', 'scope_id': source['scope_id']}
        else:
            origin = binding.origin_context
        with self.direct._context(owner, client, epoch, origin) as (context, roots):
            selected = next((root for root in roots if path.is_relative_to(Path(root['path']))), None)
            with self.folders.lock:
                verify()
                self.direct._view(owner, client, epoch)
                if selected:
                    relative = path.relative_to(Path(selected['path'])).as_posix()
                    if origin['kind'] == 'project':
                        descriptor = {'kind': 'project', 'host_id': 'local', 'project_id': origin['project_id'],
                            'root': selected['path'], 'root_id': selected['root_id'], 'roots_revision': context.revision, 'path': relative}
                    else:
                        descriptor = context.fields({'path': relative})
                else:
                    if sum(item['owner'] == owner for item in self.direct.files.values()) >= 64:
                        raise WorkspaceConflict('精确文件范围已达上限。')
                    identity = secrets.token_urlsafe(24)
                    record = {'owner': owner, 'scope_id': identity, 'client': dict(client), 'epoch': epoch,
                              'metadata': metadata, 'touched': time.monotonic(), 'origin_context': dict(origin)}
                    self.direct.files[identity] = record
                    cancel._markdown_mint = (identity, record)
                    descriptor = ExactFileBinding(self.direct, record).fields({})
                descriptor.update(entry_kind='file', absolute_path=str(path))
                return descriptor

    def cleanup(self, cancel):
        receipt = getattr(cancel, '_markdown_mint', None)
        if receipt is not None:
            with self.folders.lock:
                identity, record = receipt
                if self.direct.files.get(identity) is record:
                    self.direct.files.pop(identity)
            cancel._markdown_mint = None

    @contextmanager
    def _bound(self, owner, conversation_id, source, reference, revision, view, cancel):
        cancel = cancel or threading.Event()
        def current():
            if cancel.is_set():
                raise WorkspaceConflict('文件链接操作已取消。')
            self.direct._view(owner, view['client_scope'], view['scope_epoch'])
        if not isinstance(source, dict) or not isinstance(view, dict) or set(view) != {'client_scope', 'scope_epoch'}:
            raise ValueError('文件链接视图无效。')
        current()
        if source.get('kind') in ('selected-folder', 'direct-file') and (
                source.get('client_scope') != view['client_scope'] or source.get('scope_epoch') != view['scope_epoch']):
            raise WorkspaceConflict('文件链接不属于当前页面。')
        with markdown_source(self.workspace, self.folders, self.direct, owner,
                conversation_id, source, revision, current, write=True) as (document, binding, verify), ExitStack() as grants:
            path, location = resolve_link(document, reference, self.direct.home)
            metadata = inspect_path(str(path), self.direct.policy)
            if metadata is None:
                raise FileNotFoundError('文件链接目标不存在。')
            if Path(metadata['absolute_path']) != path:
                raise WorkspaceConflict('文件链接目标已改变。')
            for parent in (*reversed(path.parent.parents), path.parent):
                grants.enter_context(_directory_grant(parent))
            directory = metadata['kind'] == 'directory'
            stream = None
            if directory:
                grants.enter_context(_directory_grant(path))
            else:
                stream = grants.enter_context(open_registered_file(path, metadata['identity']))
            if inspect_path(str(path), self.direct.policy) != metadata:
                raise WorkspaceConflict('文件链接目标已改变。')
            verify()
            yield SimpleNamespace(document=document, binding=binding, verify=verify,
                path=path, location=location, metadata=metadata, directory=directory, stream=stream)

    def _dispatch_bound(self, owner, bound, request):
        path, location, directory, verify = bound.path, bound.location, bound.directory, bound.verify
        chosen = request['target_id']
        if chosen == 'systemDefault' and not directory and path.suffix.lower() not in OPEN_DOCUMENT_SUFFIXES | {'.' + suffix for suffix in NATIVE_EXTENSIONS}:
            raise ValueError('此入口不会运行程序、脚本或快捷方式，请选择编辑器打开。')
        operation, error_message, dispatched = None, None, False
        with self.open_with._selection(owner, request) as (target, _):
            verify()
            try:
                if chosen.startswith('custom:'):
                    operation = spawn_custom(target, path, location=location)
                elif directory:
                    dispatch_workspace(target, path)
                else:
                    dispatch(target, path, location=location)
                dispatched = True
            except _DispatchedOpenError as error:
                dispatched, error_message = True, str(error)
            except OSError:
                raise ValueError('无法向所选应用发送打开请求，请检查应用安装或系统关联。') from None
        try:
            verify()
            scope_current = True
        except (KeyError, ValueError, OSError, LedgerConflictError):
            scope_current = False
        return operation, error_message, dispatched, scope_current

    def open(self, owner, conversation_id, source, reference, revision, view, browser_preview, cancel=None):
        if type(browser_preview) is not bool:
            raise ValueError('文件链接视图无效。')
        cancel = cancel or threading.Event()
        operation, error_message, dispatched = None, None, False
        try:
            with self._bound(owner, conversation_id, source, reference, revision, view, cancel) as bound:
                document, binding, verify = bound.document, bound.binding, bound.verify
                path, location, metadata, directory = bound.path, bound.location, bound.metadata, bound.directory
                verify()
                if not directory and path.suffix.lower() in {'.html', '.htm'} and location is None and browser_preview:
                    selection = self._preview(owner, source, binding, path, metadata, view, verify, cancel)
                    verify()
                    return {'reference': reference, 'source_revision': revision, 'state': 'preview',
                            'applied': False, 'scope_current': True, 'selection': selection}
                targets = self.open_with._registry(owner)
                chosen = 'fileManager' if directory else 'systemDefault' if path.suffix.lower().lstrip('.') in NATIVE_EXTENSIONS - {'htm'} else preferred_target(self.open_with._state(owner), targets, document.parent)
                target = next((item for item in targets if item['id'] == chosen), None)
                if target is None:
                    raise ValueError('所选打开应用当前不可用，请检查默认打开方式。')
                if chosen == 'systemDefault' and not directory and path.suffix.lower() not in OPEN_DOCUMENT_SUFFIXES | {'.' + suffix for suffix in NATIVE_EXTENSIONS}:
                    raise ValueError('此入口不会运行程序、脚本或快捷方式，请选择编辑器打开。')
                request = {'target_id': chosen, **({'target_revision': target['target_revision']} if 'target_revision' in target else {})}
                operation, error_message, dispatched, scope_current = self._dispatch_bound(owner, bound, request)
            try:
                self.open_with._finish_custom(operation)
            except ValueError as error:
                error_message = str(error)
            return {'reference': reference, 'source_revision': revision,
                    'state': 'failed' if error_message else 'completed' if operation else 'requested',
                    'applied': dispatched, 'scope_current': scope_current, 'target_id': chosen,
                    'message': error_message or '已向所选应用发送打开请求。'}
        except BaseException:
            self.cleanup(cancel)
            raise
