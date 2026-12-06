"""View-bound exact metadata lookup and explicit acceptance. QA candidate; no HTTP path grants."""
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import time

from .direct_path_metadata import inspect_path, parse_input
from .file_open_with import _directory_grant
from .managed_worktree_fetch import deadline_lock, reap_query_exit, run, FetchExitUnknown, FetchSkipped
from .selected_folders import client_scope
from .workspace import WorkspaceConflict
from .workspace_roots import capture_roots

LOOKUP_SECONDS = 2.0
LOOKUP_TTL = 120


class DirectPathUnavailable(RuntimeError):
    pass


class ExactFileBinding:
    modern = True
    kind = 'direct-file'

    def __init__(self, provider, record):
        self.provider, self.record = provider, record
        self.path = Path(record['metadata']['absolute_path'])
        self.identity = dict(record['metadata']['identity'])
        self.origin_context = json.loads(json.dumps(record['origin_context']))

    def verify(self):
        self.provider._file_live(self.record)
        current = inspect_path(str(self.path), self.provider.policy)
        old = self.record['metadata']
        if (current['kind'] != 'file' or current['parent_identity'] != old['parent_identity'] or
                any(current['identity'][key] != old['identity'][key] for key in ('st_dev', 'st_ino'))):
            raise WorkspaceConflict('精确文件身份已改变，请重新选择。')
        self.identity = current['identity']
        self.provider._file_live(self.record)

    def fields(self, value):
        return {**value, 'kind': self.kind, 'host_id': 'local', 'scope_id': self.record['scope_id'],
                'scope_epoch': self.provider.folders.epoch, 'absolute_path': str(self.path), 'name': self.path.name}

    def write_result(self, value, applied=True):
        try:
            self.verify()
            current = True
        except (KeyError, OSError, ValueError):
            current = False
        return {**self.fields(value), 'applied': bool(applied), 'scope_current': current}


class DirectPaths:
    def __init__(self, workspace, folders, *, home=None):
        self.workspace, self.folders = workspace, folders
        # home is host-owned construction configuration, never an HTTP input.
        self.home = Path.home() if home is None else Path(home)
        service = workspace.service
        self.policy = {'state': str(service.state.resolve()), 'programs':
            [str((service.root / name).resolve()) for name in ('static', 'tools', 'python', 'CLI', 'API', 'data/private')]}
        self.tickets, self.lookups, self.files = {}, {}, {}
        self.cancelled_requests = {}
        self.retained = []
        self.recovery_lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(2)
        self.closed = False

    def _view(self, owner, client, epoch):
        scope = client_scope(client)
        self.folders._epoch(epoch)
        if self.closed or (owner, *scope) in self.folders.retired_views:
            raise WorkspaceConflict('文件页面已关闭，请重新打开。')
        return (owner, *scope)

    def _prune(self):
        now = time.monotonic()
        self.cancelled_requests = {key: created for key, created in self.cancelled_requests.items() if now-created < LOOKUP_TTL}
        for key, ticket in list(self.tickets.items()):
            if ticket['done'] and now - ticket['created'] >= LOOKUP_TTL:
                self.tickets.pop(key, None)
                self.lookups.pop(ticket.get('lookup_id'), None)
        for key, record in list(self.files.items()):
            if now-record['touched'] >= 3600:
                self.files.pop(key, None)

    @contextmanager
    def _context(self, owner, client, epoch, context, deadline=None):
        if not isinstance(context, dict):
            raise ValueError('精确文件查询需要当前真实目录范围。')
        if set(context) == {'kind', 'project_id', 'expected_roots_revision'} and context['kind'] == 'project':
            with capture_roots(self.workspace, owner, context['project_id'], context['expected_roots_revision'], deadline=deadline) as scope:
                if not scope.roots:
                    raise ValueError('请先选择文件夹。')
                yield scope, scope.roots
                scope.verify()
        elif set(context) == {'kind', 'scope_id'} and context['kind'] == 'selected-folder':
            with self.folders.binding(owner, context['scope_id'], client, epoch, deadline=deadline) as binding:
                yield binding, [{'path': str(binding.root), 'root_id': binding.root_id}]
        else:
            raise ValueError('精确文件查询目录范围无效。')

    def _recover(self, deadline):
        with deadline_lock(self.recovery_lock, deadline):
            with self.folders.lock:
                retained = list(self.retained)
            for lease in retained:
                try:
                    lease.close(deadline=deadline)
                except FetchExitUnknown:
                    raise DirectPathUnavailable('之前的精确查询进程退出尚未确认，请稍后重试。') from None
                contexts = getattr(lease, '_direct_contexts', None)
                if contexts is not None:
                    # Recovery only releases pins; expired query post-validation is
                    # deliberately skipped after the worker's exit is confirmed.
                    contexts.__exit__(RuntimeError, RuntimeError('discarded query'), None)
                    lease._direct_contexts = None
                grants = getattr(lease, '_quick_open_root_grants', None)
                if grants is not None:
                    grants.close()
                    lease._quick_open_root_grants = None
                with self.folders.lock:
                    self.retained.remove(lease)

    def _metadata(self, path, deadline, cancelled):
        environment = {key: value for key, value in os.environ.items()
                       if key.upper() in {'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'TEMP', 'TMP'}}
        request = json.dumps({'path': path, 'policy': self.policy}, ensure_ascii=True)
        remaining = deadline-time.monotonic()-.2
        if remaining <= 0:
            raise DirectPathUnavailable('精确文件查询超时，请重试。')
        result = run([sys.executable, '-I', '-B', str(Path(__file__).with_name('direct_path_metadata.py')), request],
            env=environment, timeout=remaining, cancel=cancelled, deadline=deadline)
        if cancelled.is_set() or time.monotonic() >= deadline:
            raise DirectPathUnavailable('精确文件查询已取消或超时。')
        if result.returncode or len(result.stdout) > 65536:
            raise DirectPathUnavailable('精确文件元数据查询未完成，请重试。')
        value = json.loads(result.stdout)
        if value.get('error') == 'denied':
            raise PermissionError(value['message'])
        if value.get('error') == 'unsupported':
            raise ValueError(value['message'])
        if value.get('error'):
            raise DirectPathUnavailable(value['message'])
        return value['item']

    def lookup(self, owner, request_id, client, epoch, value, context, cancelled=None):
        deadline = time.monotonic()+LOOKUP_SECONDS
        parsed = parse_input(value, self.home)
        if parsed is None:
            raise ValueError('此输入不是精确绝对路径查询。')
        query, path = parsed
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}', request_id):
            raise ValueError('文件查询身份无效。')
        context = json.loads(json.dumps(context))
        cancelled = cancelled or threading.Event()
        with self.folders.lock:
            key = self._view(owner, client, epoch)
            self._prune()
            if (*key, request_id) in self.cancelled_requests:
                raise WorkspaceConflict('精确文件查询已取消。')
            previous = self.tickets.get(key)
            if previous and previous['request_id'] == request_id:
                if previous['query'] != query or previous['context'] != context:
                    raise WorkspaceConflict('同一查询身份不能更改路径。')
                if previous['cancel'].is_set():
                    raise WorkspaceConflict('精确文件查询已取消。')
                if previous['done'] and 'result' in previous:
                    return previous['result']
                raise WorkspaceConflict('精确文件查询仍在进行中。')
            if previous:
                previous['cancel'].set()
                self.lookups.pop(previous.get('lookup_id'), None)
            if len(self.tickets) >= 128 and key not in self.tickets:
                raise WorkspaceConflict('文件查询页面已达上限，请关闭不用的页面。')
            ticket = {'request_id': request_id, 'query': query, 'context': context, 'cancel': cancelled,
                      'created': time.monotonic(), 'done': False, 'key': key, 'client': dict(client), 'epoch': epoch}
            self.tickets[key] = ticket
        if not self.slots.acquire(blocking=False):
            ticket['done'] = True
            raise DirectPathUnavailable('精确文件查询正忙，请重试。')
        contexts = ExitStack()
        try:
            self._recover(deadline)
            _, roots = contexts.enter_context(self._context(owner, client, epoch, context, deadline))
            outside = context['kind'] == 'selected-folder' and not Path(path).is_relative_to(Path(roots[0]['path']))
            metadata = None if outside else self._metadata(path, deadline, cancelled)
            contexts.close()
            with deadline_lock(self.folders.lock, deadline):
                self._view(owner, client, epoch)
                if cancelled.is_set() or self.tickets.get(key) is not ticket or time.monotonic() >= deadline:
                    raise WorkspaceConflict('精确文件查询已失效。')
                item = None
                if metadata is not None:
                    lookup_id = secrets.token_urlsafe(24)
                    ticket.update(lookup_id=lookup_id, metadata=metadata)
                    self.lookups[lookup_id] = ticket
                    item = {name: metadata[name] for name in ('kind', 'label', 'absolute_path')}
                    item['lookup_id'] = lookup_id
                result = {'mode': 'direct', 'host_id': 'local', 'scope_epoch': epoch,
                          'query': query, 'request_id': request_id, 'item': item}
                ticket['result'] = result
                return result
        except FetchExitUnknown as error:
            error.lease._direct_contexts = contexts.pop_all()
            with self.folders.lock:
                self.retained.append(error.lease)
            reap_query_exit(error.lease, self._recover, LOOKUP_SECONDS)
            raise DirectPathUnavailable('精确查询进程退出尚未确认，请稍后重试。') from None
        except (FetchSkipped, subprocess.TimeoutExpired, TimeoutError):
            raise DirectPathUnavailable('精确文件查询已取消或超时。') from None
        finally:
            try:
                contexts.close()
            except TimeoutError:
                raise DirectPathUnavailable('精确文件查询已取消或超时。') from None
            finally:
                ticket['done'] = True
                self.slots.release()

    def _ticket(self, owner, lookup_id, client, epoch):
        key = self._view(owner, client, epoch)
        self._prune()
        ticket = self.lookups.get(lookup_id)
        if ticket is None or ticket['key'] != key or self.tickets.get(key) is not ticket or ticket['cancel'].is_set():
            raise WorkspaceConflict('精确文件查询已失效，请重新搜索。')
        return ticket

    def accept(self, owner, lookup_id, client, epoch, cancelled=None):
        cancelled = cancelled or threading.Event()
        operation = cancelled
        try:
            result = self._accept(owner, lookup_id, client, epoch, cancelled, operation)
            if cancelled.is_set():
                raise WorkspaceConflict('精确文件选择已取消。')
            return result
        except BaseException:
            self.cancel_accept(owner, lookup_id, client, epoch, operation)
            raise

    def _discard_accepted(self, ticket):
        accepted = ticket.pop('accepted', None)
        ticket.pop('accepted_by', None)
        if accepted and accepted['kind'] == 'direct-file':
            self.files.pop(accepted['scope_id'], None)
        elif accepted and accepted.get('origin') == 'direct-directory':
            self.folders.records.pop(accepted['scope_id'], None)
            self.folders.touched.pop(accepted['scope_id'], None)

    def cancel_accept(self, owner, lookup_id, client, epoch, operation):
        operation.set()
        with self.folders.lock:
            self._cleanup_mint(owner, client, epoch, ('lookup', lookup_id), operation)

    def _remember_mint(self, owner, client, epoch, source, operation, entry, descriptor):
        # This private per-call receipt survives deletion of lookup/file indexes.
        identity = descriptor.get('scope_id')
        kind = 'file' if descriptor['kind'] == 'direct-file' else 'folder' if descriptor.get('origin') in {'direct-directory', 'direct-ancestor'} else None
        records = self.files if kind == 'file' else self.folders.records if kind == 'folder' else {}
        operation._direct_mint = {'key': (owner, *client_scope(client), epoch, source), 'kind': kind,
            'identity': identity, 'record': records.get(identity), 'entry': entry}

    def _cleanup_mint(self, owner, client, epoch, source, operation):
        receipt = getattr(operation, '_direct_mint', None)
        if not receipt or receipt['key'] != (owner, *client_scope(client), epoch, source):
            return
        records = self.files if receipt['kind'] == 'file' else self.folders.records if receipt['kind'] == 'folder' else {}
        identity, record, entry = receipt['identity'], receipt['record'], receipt['entry']
        if record is not None and records.get(identity) is record:
            records.pop(identity)
            if receipt['kind'] == 'folder':
                self.folders.touched.pop(identity, None)
        if entry.get('accepted_by') is operation:
            entry.pop('accepted', None)
            entry.pop('accepted_by', None)
        operation._direct_mint = None

    def _accept(self, owner, lookup_id, client, epoch, cancelled, operation):
        with self.folders.lock:
            ticket = self._ticket(owner, lookup_id, client, epoch)
        path = Path(ticket['metadata']['absolute_path'])
        with self._context(owner, client, epoch, ticket['context']) as (context, roots), ExitStack() as pins:
            for ancestor in (*reversed(path.parent.parents), path.parent):
                pins.enter_context(_directory_grant(ancestor))
            current = inspect_path(str(path), self.policy)
            if 'accepted' not in ticket and current != ticket['metadata']:
                raise WorkspaceConflict('文件在查询后已改变，请重新搜索。')
            old = ticket['metadata']
            if (current['kind'] != old['kind'] or current['parent_identity'] != old['parent_identity'] or
                    any(current['identity'][key] != old['identity'][key] for key in ('st_dev', 'st_ino'))):
                raise WorkspaceConflict('文件在查询后已替换，请重新搜索。')
            selected = next((root for root in roots if path.is_relative_to(Path(root['path']))), None)
            with self.folders.lock:
                self._ticket(owner, lookup_id, client, epoch)
                if cancelled.is_set():
                    raise WorkspaceConflict('精确文件选择已取消。')
                if 'accepted' in ticket:
                    accepted = ticket['accepted']
                    if accepted['kind'] == 'direct-file':
                        self._file_live(self.files.get(accepted['scope_id']))
                    elif accepted['kind'] == 'selected-folder':
                        self.folders._get(owner, accepted['scope_id'], client, epoch)
                    return {'selection': dict(accepted)}
                if selected:
                    relative = path.relative_to(Path(selected['path'])).as_posix()
                    relative = '' if relative == '.' else relative
                    if ticket['context']['kind'] == 'project':
                        descriptor = {'kind': 'project', 'host_id': 'local', 'project_id': ticket['context']['project_id'],
                            'root': selected['path'], 'root_id': selected['root_id'], 'roots_revision': context.revision, 'path': relative}
                    else:
                        descriptor = context.fields({'path': relative})
                elif current['kind'] == 'directory':
                    root = Path(self.workspace.service.workdir(path)).resolve()
                    with _directory_grant(root) as identity:
                        if list(identity) != [current['identity'][key] for key in ('st_dev', 'st_ino')]:
                            raise WorkspaceConflict('文件夹身份已改变。')
                        descriptor = self.folders._mint_verified(owner, client, epoch, root, identity)
                    descriptor.update(path='', origin='direct-directory')
                else:
                    if sum(item['owner'] == owner for item in self.files.values()) >= 64:
                        raise WorkspaceConflict('精确文件范围已达上限。')
                    scope_id = secrets.token_urlsafe(24)
                    record = {'owner': owner, 'scope_id': scope_id, 'client': dict(client), 'epoch': epoch,
                              'metadata': current, 'touched': time.monotonic(), 'origin_context': dict(ticket['context'])}
                    self.files[scope_id] = record
                    descriptor = ExactFileBinding(self, record).fields({})
                descriptor.update(entry_kind=current['kind'], absolute_path=str(path))
                ticket['accepted'] = descriptor
                ticket['accepted_by'] = operation
                self._remember_mint(owner, client, epoch, ('lookup', lookup_id), operation, ticket, descriptor)
                return {'selection': dict(descriptor)}

    def _file_live(self, record):
        with self.folders.lock:
            self._prune()
            if record is None or self.files.get(record['scope_id']) is not record:
                raise WorkspaceConflict('精确文件范围已失效，请重新选择。')
            self._view(record['owner'], record['client'], record['epoch'])
            record['touched'] = time.monotonic()

    @contextmanager
    def file_binding(self, owner, scope_id, client, epoch, *, write=False):
        with self.folders.lock:
            self._view(owner, client, epoch)
            record = self.files.get(scope_id)
            if record is None or record['owner'] != owner or record['client'] != client:
                raise KeyError(scope_id)
            self._file_live(record)
        binding = ExactFileBinding(self, record)
        with ExitStack() as pins:
            for ancestor in (*reversed(binding.path.parent.parents), binding.path.parent):
                pins.enter_context(_directory_grant(ancestor))
            binding.verify()
            yield binding
            if not write:
                binding.verify()

    def cancel_lookup(self, owner, request_id, client, epoch):
        if not isinstance(request_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}', request_id):
            raise ValueError('文件查询身份无效。')
        with self.folders.lock:
            key = self._view(owner, client, epoch)
            self._prune()
            if len(self.cancelled_requests) >= 256 and (*key, request_id) not in self.cancelled_requests:
                raise WorkspaceConflict('取消记录已达上限，请稍后重试。')
            self.cancelled_requests[(*key, request_id)] = time.monotonic()
            ticket = self.tickets.get(key)
            if ticket and ticket['request_id'] == request_id:
                ticket['cancel'].set()
                self._discard_accepted(ticket)
                self.lookups.pop(ticket.get('lookup_id'), None)
        return {'cancelled': True, 'scope_epoch': epoch}

    def revoke_file(self, owner, scope_id, client, epoch):
        with self.folders.lock:
            self._view(owner, client, epoch)
            record = self.files.get(scope_id)
            if record is None or record['owner'] != owner or record['client'] != client:
                raise KeyError(scope_id)
            self.files.pop(scope_id)
        return {'revoked': True, 'scope_epoch': epoch}

    def ancestors(self, owner, scope_id, client, epoch):
        with self.file_binding(owner, scope_id, client, epoch) as binding:
            if len(binding.path.parents) > 64:
                raise ValueError('路径层级超过当前祖先导航上限。')
            offered, records = [], {}
            previous = binding.record.get('ancestors', {})
            for path in binding.path.parents:
                item = {'label': path.name or str(path), 'absolute_path': str(path)}
                try:
                    with _directory_grant(path) as identity:
                        if Path(self.workspace.service.workdir(path)).resolve() != path:
                            raise WorkspaceConflict('目录真实路径已改变。')
                    old = next((value for value in previous.values() if value['path'] == path and value['identity'] == identity), None)
                    entry = old or {'ancestor_id': secrets.token_urlsafe(24), 'path': path, 'identity': identity}
                    records[entry['ancestor_id']] = entry
                    item.update(available=True, ancestor_id=entry['ancestor_id'])
                except (OSError, ValueError):
                    item.update(available=False, reason='此目录受当前本机文件范围限制，暂不能打开。')
                offered.append(item)
            with self.folders.lock:
                binding.verify()
                binding.record['ancestors'] = records
            return {'host_id': 'local', 'scope_id': scope_id, 'scope_epoch': epoch, 'items': offered}

    def accept_ancestor(self, owner, scope_id, client, epoch, ancestor_id, cancelled=None):
        cancelled = cancelled or threading.Event()
        try:
            with self.file_binding(owner, scope_id, client, epoch, write=True) as binding:
                with self.folders.lock:
                    entry = binding.record.get('ancestors', {}).get(ancestor_id)
                    if entry is None:
                        raise WorkspaceConflict('祖先目录选择已失效，请重新打开路径导航。')
                with _directory_grant(entry['path']) as identity:
                    if identity != entry['identity'] or Path(self.workspace.service.workdir(entry['path'])).resolve() != entry['path']:
                        raise WorkspaceConflict('祖先目录身份已改变，请重新选择。')
                    with self.folders.lock:
                        binding.verify()
                        if cancelled.is_set() or binding.record.get('ancestors', {}).get(ancestor_id) is not entry:
                            raise WorkspaceConflict('祖先目录选择已取消。')
                        existing = entry.get('accepted')
                        if existing:
                            try:
                                self.folders._get(owner, existing['scope_id'], client, epoch)
                            except KeyError:
                                pass
                            else:
                                return {'selection': dict(existing)}
                        descriptor = self.folders._mint_verified(owner, client, epoch, entry['path'], identity)
                        descriptor.update(path='', entry_kind='directory', absolute_path=str(entry['path']), origin='direct-ancestor')
                        entry.update(accepted=descriptor, accepted_by=cancelled)
                        self._remember_mint(owner, client, epoch, ('ancestor', scope_id, ancestor_id), cancelled, entry, descriptor)
                if cancelled.is_set():
                    raise WorkspaceConflict('祖先目录选择已取消。')
                return {'selection': dict(descriptor)}
        except BaseException:
            self.cancel_ancestor(owner, scope_id, client, epoch, ancestor_id, cancelled)
            raise

    def cancel_ancestor(self, owner, scope_id, client, epoch, ancestor_id, operation):
        operation.set()
        with self.folders.lock:
            self._cleanup_mint(owner, client, epoch, ('ancestor', scope_id, ancestor_id), operation)

    def accept_related_file(self, owner, source_scope, client, epoch, path, cancelled=None):
        """Internal HTML-link handoff. The HTTP caller supplies an opaque rendered link, never this path."""
        cancelled = cancelled or threading.Event()
        try:
            with self.file_binding(owner, source_scope, client, epoch) as source:
                path = Path(path)
                if (source.path.suffix.lower() not in {'.html', '.htm'} or path.suffix.lower() not in {'.html', '.htm'} or
                        not path.is_absolute() or not path.is_relative_to(source.path.parent)):
                    raise ValueError('HTML 链接不在已验证的文档目录内。')
                with self._context(owner, client, epoch, source.origin_context) as (origin, roots), ExitStack() as pins:
                    for ancestor in (*reversed(path.parent.parents), path.parent):
                        pins.enter_context(_directory_grant(ancestor))
                    metadata = inspect_path(str(path), self.policy)
                    actual = Path(metadata['absolute_path'])
                    if metadata['kind'] != 'file' or not actual.is_relative_to(source.path.parent):
                        raise ValueError('HTML 链接不是已验证目录内的普通文档。')
                    selected = next((root for root in roots if actual.is_relative_to(Path(root['path']))), None)
                    with self.folders.lock:
                        source.verify()
                        if cancelled.is_set():
                            raise WorkspaceConflict('HTML 文档打开已取消。')
                        if selected:
                            relative = actual.relative_to(Path(selected['path'])).as_posix()
                            if source.origin_context['kind'] == 'project':
                                descriptor = {'kind': 'project', 'host_id': 'local', 'project_id': source.origin_context['project_id'],
                                    'root': selected['path'], 'root_id': selected['root_id'], 'roots_revision': origin.revision, 'path': relative}
                            else:
                                descriptor = origin.fields({'path': relative})
                        else:
                            self._prune()
                            if sum(item['owner'] == owner for item in self.files.values()) >= 64:
                                raise WorkspaceConflict('精确文件范围已达上限。')
                            identity = secrets.token_urlsafe(24)
                            record = {'owner': owner, 'scope_id': identity, 'client': dict(client), 'epoch': epoch,
                                'metadata': metadata, 'touched': time.monotonic(), 'origin_context': dict(source.origin_context)}
                            self.files[identity] = record
                            descriptor = ExactFileBinding(self, record).fields({})
                        descriptor.update(entry_kind='file', absolute_path=str(actual))
                        receipt = {'accepted': descriptor, 'accepted_by': cancelled}
                        self._remember_mint(owner, client, epoch, ('related', source_scope), cancelled, receipt, descriptor)
            if cancelled.is_set():
                raise WorkspaceConflict('HTML 文档打开已取消。')
            return {'selection': dict(descriptor)}
        except BaseException:
            self.cancel_related_file(owner, source_scope, client, epoch, cancelled)
            raise

    def cancel_related_file(self, owner, source_scope, client, epoch, operation):
        operation.set()
        with self.folders.lock:
            self._cleanup_mint(owner, client, epoch, ('related', source_scope), operation)

    def close(self):
        with self.folders.lock:
            self.closed = True
            for ticket in self.tickets.values():
                ticket['cancel'].set()
            self.files.clear()
        deadline = time.monotonic()+LOOKUP_SECONDS
        while any(not item['done'] for item in list(self.tickets.values())) and time.monotonic() < deadline:
            time.sleep(.01)
        if any(not item['done'] for item in list(self.tickets.values())):
            raise DirectPathUnavailable('精确文件查询仍在退出。')
        self._recover(deadline)
