"""Confirmed reverse patches with durable index/worktree outcome evidence."""
from contextlib import ExitStack
import os
from pathlib import Path
import secrets
import shutil
import stat
import tempfile
import threading
import time

from .artifact_access import expand_windows_short_path, file_identity, open_registered_file
from .git_changes import GIT_TEXT_LIMIT
from .git_hunks import PENDING, TTL, digest
from .git_revert_files import _open, directory_guard, delete_open_file, write_open_file
from .workspace import WorkspaceConflict


TOTAL_LIMIT = 32 * 1024 * 1024
FILE_LIMIT = 500


class GitRevert:
    def __init__(self, hunks):
        self.hunks, self.workspace, self.changes = hunks, hunks.workspace, hunks.changes
        self.tokens, self.token_lock = {}, threading.RLock()

    def _read(self, root, relative):
        path = self.workspace.resolve(root, relative, missing=True)
        if not path.exists():
            return {'exists': False, 'hash': None, 'mode': None}, None
        details = path.stat()
        if not path.is_file() or details.st_nlink != 1 or details.st_size > GIT_TEXT_LIMIT:
            raise ValueError('还原仅支持不超过 5 MiB、没有硬链接的普通文件。')
        with open_registered_file(path, file_identity(details)) as stream:
            raw = stream.read(GIT_TEXT_LIMIT + 1)
        if len(raw) != details.st_size or file_identity(path.stat()) != file_identity(details):
            raise WorkspaceConflict('文件在读取期间改变，请刷新。')
        return {'exists': True, 'hash': digest(raw), 'mode': stat.S_IMODE(details.st_mode)}, raw

    def _index(self, root):
        path = self.hunks._index_path(root)
        return self.hunks._index(root) if path.exists() else (path, b'')

    def _attrs(self, root, paths):
        signature = []
        for offset in range(0, len(paths), 50):
            for cached in ([], ['--cached']):
                raw = self.workspace._git(root, ['check-attr', *cached, '-z', 'filter', 'working-tree-encoding', 'ident', 'text', 'eol', '--', *paths[offset:offset + 50]]).stdout
                signature.append(raw)
                values = raw.split(b'\0')
                if any(values[i + 1] in {b'filter', b'working-tree-encoding', b'ident'} and values[i + 2] not in {b'', b'unspecified', b'unset'} for i in range(0, len(values) - 2, 3)):
                    raise ValueError('所选文件使用过滤器或内容转换规则，请在本地 Git 工具中还原。')
        signature.append(self.workspace._git(root, ['config', '--get-regexp', r'^core\.(autocrlf|eol|safecrlf)$'], check=False).stdout)
        return signature

    def _capture(self, owner, project_id, root, request):
        scope, mode = request.get('scope'), request.get('mode')
        if scope not in {'file', 'hunk', 'section'} or mode not in {'staged', 'unstaged'} or scope == 'section' and mode != 'unstaged':
            raise ValueError('还原仅适用于本地暂存/未暂存文件；全部还原仅适用于未暂存区。')
        context = request.get('context', 3)
        if type(context) is not int or context not in {3, 20, 100}:
            raise ValueError('无效的原始差异上下文。')
        if not isinstance(request.get('revision'), str) or not request['revision']:
            raise ValueError('需要当前差异列表版本。')
        view, args = self.changes._collect(root, mode, None, None)
        if view['revision'] != request['revision']:
            raise WorkspaceConflict('差异列表或基线已改变，请刷新后再还原。')
        entries = view['entries'] if scope == 'section' else [entry for entry in view['entries'] if entry['path'] == request.get('path')]
        if not entries or len(entries) > FILE_LIMIT:
            raise ValueError('没有可还原的文件，或本次文件数超过 500；请分批处理。')
        if scope != 'section' and (not isinstance(request.get('file_revision'), str) or not request['file_revision']):
            raise ValueError('需要原显示文件的内容版本。')
        paths = sorted({name for entry in entries for name in (entry['path'], entry['original_path']) if name})
        for name in paths:
            self.changes._validate_path(root, name)
        attributes = self._attrs(root, paths)
        _, index_bytes = self._index(root)
        patches, versions = [], []
        for entry in entries:
            if entry['status'] == 'U' or any(entry[k] not in {'000000', '100644', '100755'} for k in ('old_mode', 'new_mode')):
                raise ValueError('合并冲突、符号链接和子模块暂不支持此还原入口。')
            old, new, reason = self.changes._sides(root, view, entry)
            if reason:
                raise ValueError('所选文件缺少完整对象或超过读取上限，请使用本地 Git 工具。')
            version = self.changes._file_version(view, entry, old, new)
            versions.append((entry['path'], version))
            if scope != 'section' and version != request['file_revision']:
                raise WorkspaceConflict('文件内容已改变，请刷新原差异。')
            if scope == 'hunk':
                detail = self.changes.detail(owner, project_id, entry['path'], mode, context=context,
                    revision=view['revision'], file_revision=version)
                if detail['reason'] or detail['truncated']:
                    raise ValueError('不完整或非文本差异不能按单块还原。')
                chunks = self.hunks._split(detail['diff'])
                selected = next((chunk for chunk in chunks if chunk['id'] == request.get('hunk_id')), None)
                if selected is None:
                    raise WorkspaceConflict('原差异块已不存在，请刷新。')
                # Native Lo keeps this exact header subset, excluding rename/mode/similarity metadata.
                lines = selected['patch'].split(b'\n')
                start = next(i for i, line in enumerate(lines) if line.startswith(b'@@ '))
                prefixes = (b'diff --git ', b'new file mode ', b'deleted file mode ', b'index ', b'--- ', b'+++ ')
                patch = b'\n'.join([line for line in lines[:start] if line.startswith(prefixes)] + lines[start:])
            elif entry['untracked']:
                result = self.workspace._git(root, ['diff', '--no-index', '--binary', '--full-index', '--no-ext-diff', '--no-textconv', '--', '/dev/null', entry['path']], check=False, limit=TOTAL_LIMIT)
                if result.returncode not in {0, 1}:
                    raise ValueError('无法生成未跟踪文件的完整还原补丁。')
                patch = result.stdout
            else:
                selected_paths = [entry['original_path'], entry['path']] if entry['original_path'] else [entry['path']]
                patch = self.workspace._git(root, ['diff', '--binary', '--full-index', '--find-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', *args, '--', *selected_paths], limit=TOTAL_LIMIT).stdout
            if not patch:
                raise ValueError('所选更改没有可核实的逆向补丁。')
            patches.append(patch)
        working = {name: self._read(root, name) for name in paths}
        attribute_paths = {'.gitattributes'}
        for name in paths:
            parts = Path(name).parts[:-1]
            attribute_paths.update('/'.join((*parts[:count], '.gitattributes')) for count in range(1, len(parts) + 1))
        auxiliary = {name: self._read(root, name) for name in sorted(attribute_paths - set(paths))}
        patch = b''.join(patches)
        if sum(len(raw or b'') for _, raw in [*working.values(), *auxiliary.values()]) + len(patch) > TOTAL_LIMIT:
            raise ValueError('本次还原数据超过 32 MiB，请分批处理。')
        after, _ = self.changes._collect(root, mode, None, None)
        if after['revision'] != view['revision'] or self._index(root)[1] != index_bytes:
            raise WorkspaceConflict('索引或比较基线在预览期间改变，请刷新。')
        for name, (state, _) in (working | auxiliary).items():
            if self._read(root, name)[0] != state:
                raise WorkspaceConflict('工作树在预览期间改变，请刷新。')
        return {'owner': owner, 'project_id': project_id, 'root': self.hunks._root_key(root), 'request': request,
            'scope': scope, 'mode': mode, 'path': request.get('path'), 'files': [self.changes._public(entry) for entry in entries],
            'working': working, 'auxiliary': auxiliary, 'attributes': attributes, 'patch': patch, 'index': digest(index_bytes), 'head': view['head_oid'], 'versions': versions}

    @staticmethod
    def _stamp(value):
        return (value['index'], value['head'], value['versions'], value['patch'], value['attributes'], {name: state for name, (state, _) in (value['working'] | value['auxiliary']).items()})

    def preview(self, owner, project_id, **request):
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            try:
                self.hunks.require_settled(root)
                if self.hunks.database is None:
                    raise ValueError('当前服务没有可用的还原操作收据存储。')
                if os.name != 'nt':
                    raise ValueError('当前还原入口需要 Windows 文件占用保护。')
                value = self._capture(owner, project_id, root, request)
            except WorkspaceConflict:
                raise
            except ValueError as error:
                return {'available': False, 'reason': str(error), 'token': None, 'scope': request.get('scope'), 'mode': request.get('mode')}
            now = time.time()
            size = len(value['patch']) + sum(len(raw or b'') for _, raw in [*value['working'].values(), *value['auxiliary'].values()])
            with self.token_lock:
                self.tokens = {key: item for key, item in self.tokens.items() if item['expires'] > now}
                # Byte-bound frozen previews; evicted previews require an explicit refresh.
                while self.tokens and (len(self.tokens) >= 64 or sum(item['size'] for item in self.tokens.values()) + size > TOTAL_LIMIT):
                    self.tokens.pop(next(iter(self.tokens)))
                token = secrets.token_urlsafe(32)
                value.update(expires=now + TTL, size=size)
                self.tokens[token] = value
            return {'available': True, 'reason': None, 'token': token, 'expires_at': int((now + TTL) * 1000),
                'scope': value['scope'], 'mode': value['mode'], 'files': value['files'], 'file_count': len(value['files']),
                'affects': {'index': value['mode'] == 'staged', 'worktree': True}, 'requires_confirmation': True}

    def _prior(self, owner, project_id, key, root, signature=None):
        rows = self.hunks._rows(owner=owner, key=key)
        value = rows[0] if rows else None
        if value and (value.get('operation') != 'revert' or value['project_id'] != project_id
                or value['root'] != self.hunks._root_key(root) or signature is not None and value['signature'] != signature):
            raise WorkspaceConflict('此操作标识属于另一项请求或项目目录。')
        return value

    @staticmethod
    def _public(value):
        if value is None:
            return {'receipt': None}
        result = {key: value.get(key) for key in ('idempotency_key', 'project_id', 'operation', 'scope', 'mode', 'path', 'files', 'state', 'outcome', 'message', 'not_applied')}
        result['steps'] = {'index': {'state': value.get('index_state', 'not_applicable')},
            'worktree': [{'path': row['path'], 'state': row['state']} for row in value.get('destinations', [])]}
        if result['state'] in {'prepared', 'applying'}:
            result.update(state='unknown', outcome='unknown', message='还原结果尚未确认，请核对；不会自动再次执行。')
        return {'receipt': result}

    def receipt(self, owner, project_id, key):
        self.hunks._validate_key(key)
        return self._public(self._prior(owner, project_id, key, self.workspace.root(owner, project_id)))

    def pending(self, owner, project_id):
        root = self.workspace.root(owner, project_id)
        return {'receipts': [self._public(row)['receipt'] for row in self.hunks._rows(owner=owner, root=self.hunks._root_key(root))
            if row.get('operation') == 'revert' and row['project_id'] == project_id and row['state'] in PENDING]}

    def _classify(self, root, record):
        if record['mode'] == 'staged':
            try:
                current = digest(self._index(root)[1])
                record['index_state'] = 'completed' if record.get('index_after') == current else 'failed' if record['index_before'] == current else 'unknown'
            except (OSError, ValueError):
                record['index_state'] = 'unknown'
        for row in record['destinations']:
            try:
                current = self._read(root, row['path'])[0]
                row['state'] = 'completed' if row.get('after') is not None and current == row['after'] else 'failed' if current == row['before'] else 'unknown'
            except (OSError, ValueError):
                row['state'] = 'unknown'
        states = [row['state'] for row in record['destinations']]
        if record['mode'] == 'staged':
            states.append(record['index_state'])
        state = 'unknown' if 'unknown' in states else 'completed' if all(item == 'completed' for item in states) else 'partial_success' if 'completed' in states else 'failed'
        record.update(state=state, outcome=state, message={'completed': '所选更改已还原。', 'partial_success': '部分还原已完成，部分未完成；请刷新并查看索引与各文件状态。',
            'unknown': '无法证明全部还原结果；请核对，不会自动重放。', 'failed': '还原未完成，已核实目标仍为操作前状态；请刷新后重试。'}[state])
        return record

    def _recover(self, owner, project_id, token, key, abandon=False):
        self.hunks._validate_key(key)
        signature = self.hunks._signature(token) if token is not None else None
        with self.hunks._admit(owner, project_id) as root:
            record = self._prior(owner, project_id, key, root, signature)
            if record and record['state'] not in PENDING:
                return self._public(record)
            if record is None and (signature is None or abandon):
                raise ValueError('未找到此还原收据，请先核对原操作。')
            index = self.hunks._index_path(root)
            try:
                with self.hunks._index_lock(index):
                    record = self._prior(owner, project_id, key, root, signature)
                    if record and record['state'] not in PENDING:
                        return self._public(record)
                    if record is None:
                        record = dict(owner=owner, project_id=project_id, root=self.hunks._root_key(root), signature=signature,
                            idempotency_key=key, operation='revert', state='failed', outcome='failed', mode=None, scope=None,
                            destinations=[], not_applied=True, message='此请求未被受理；此标识已停止受理，没有执行还原。')
                        if not self.hunks._claim(record):
                            record = self._prior(owner, project_id, key, root, signature)
                    elif abandon:
                        record.update(state='abandoned', outcome='unknown', message='已停止核对此次结果；没有撤销或重做操作，请刷新后按当前磁盘状态继续。')
                        self.hunks._save(record)
                    else:
                        self._classify(root, record)
                        self.hunks._save(record)
                    return self._public(record)
            except (OSError, ValueError):
                # A publisher holding the real index lock may still complete. Never persist stale unknown evidence.
                latest = self._prior(owner, project_id, key, root, signature)
                if latest is None or abandon:
                    raise
                return self._public(latest)

    def check(self, owner, project_id, token, key):
        return self._recover(owner, project_id, token, key)

    def abandon(self, owner, project_id, token, key):
        return self._recover(owner, project_id, token, key, True)

    def _candidate(self, root, preview, directory):
        for name, (state, raw) in (preview['working'] | preview['auxiliary']).items():
            if state['exists']:
                target = directory / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(raw)
                os.chmod(target, state['mode'])
        # Both git-dir and the final cwd are explicit: --work-tree alone does not relocate git apply.
        self.workspace._git(root, ['-C', str(directory), 'apply', '--reverse', '--whitespace=nowarn'], input=preview['patch'],
            extra=('--git-dir=' + str(root / '.git'), '--work-tree=' + str(directory)))
        allowed = set(preview['working']) | set(preview['auxiliary'])
        if any(path.relative_to(directory).as_posix() not in allowed for path in directory.rglob('*') if path.is_file()):
            raise WorkspaceConflict('候选补丁改变了未确认文件，未发布工作树修改。')
        return {name: self._read(directory, name) for name in preview['working']}

    def _verify_baseline(self, root, preview, record):
        expected = record.get('index_after') if record.get('index_state') == 'completed' else preview['index']
        if digest(self._index(root)[1]) != expected or self.changes._baseline(root, preview['mode'], None, None)[0]['head_oid'] != preview['head']:
            raise WorkspaceConflict('索引或 HEAD 在发布前改变，未继续还原；请刷新。')
        attributes, expected_attributes = self._attrs(root, list(preview['working'])), preview['attributes']
        if any(Path(row['path']).name == '.gitattributes' and row['state'] == 'completed' and row.get('after') != row['before'] for row in record.get('destinations', [])):
            # Earlier destinations in this same confirmed section can change attributes.
            attributes, expected_attributes = attributes[-1:], expected_attributes[-1:]
        elif record.get('index_state') == 'completed':
            # The checked candidate index may itself reverse staged .gitattributes.
            attributes, expected_attributes = attributes[::2], expected_attributes[::2]
        if attributes != expected_attributes:
            raise WorkspaceConflict('文件转换设置在预览后改变，未继续还原；请刷新。')
        for name, (state, _) in preview['auxiliary'].items():
            if self._read(root, name)[0] != state:
                raise WorkspaceConflict('属性文件在预览后改变，未继续还原；请刷新。')

    def _publish_index(self, owner, project_id, root, preview, record, index):
        fd, filename = tempfile.mkstemp(prefix='890-revert-index-', dir=index.parent)
        candidate = Path(filename)
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write(self.hunks._index_bytes(index))
            original = self.hunks._entries(root)
            self.workspace._git(root, ['apply', '--cached', '--reverse', '--whitespace=nowarn'], input=preview['patch'], _index_file=candidate)
            suffixes = tuple(b'\t' + name.encode() for name in preview['working'])
            other = lambda rows: [row for row in rows if not row.endswith(suffixes)]
            if other(original) != other(self.hunks._entries(root, candidate)):
                raise WorkspaceConflict('候选索引改变了其他文件，未发布。')
            after = self.hunks._index_bytes(candidate)
            if digest(self.hunks._index_bytes(index)) != preview['index']:
                raise WorkspaceConflict('索引在发布前改变，请刷新。')
            if self.changes._baseline(root, preview['mode'], None, None)[0]['head_oid'] != preview['head']:
                raise WorkspaceConflict('HEAD 在发布前改变，请刷新。')
            record.update(index_after=digest(after), state='applying')
            self.hunks._save(record)
            with candidate.open('r+b') as stream:
                os.fsync(stream.fileno())
            shutil.copymode(index, candidate)
            self._verify_baseline(root, preview, record)
            os.replace(candidate, index)  # Keep our separate true index.lock until worktree handling finishes.
            record['index_state'] = 'completed'
            self.hunks._save(record)
        finally:
            candidate.unlink(missing_ok=True)
            candidate.with_name(candidate.name + '.lock').unlink(missing_ok=True)

    def apply(self, owner, project_id, token, key, confirmed):
        if confirmed is not True:
            raise ValueError('还原需要明确确认；取消不会更改文件。')
        self.hunks._validate_key(key)
        signature = self.hunks._signature(token)
        with self.hunks._admit(owner, project_id) as root:
            prior = self._prior(owner, project_id, key, root, signature)
            if prior:
                return self._public(prior)
            self.hunks.require_settled(root)
            with self.token_lock:
                preview = self.tokens.get(token)
            if not preview or preview['expires'] <= time.time() or any(preview[name] != value for name, value in (
                    ('owner', owner), ('project_id', project_id), ('root', self.hunks._root_key(root)))):
                raise WorkspaceConflict('还原预览已过期或不属于当前项目，请重新预览。')
            index, _ = self._index(root)
            with self.hunks._index_lock(index):
                prior = self._prior(owner, project_id, key, root, signature)
                if prior:
                    return self._public(prior)
                self.hunks.require_settled(root)
                fresh = self._capture(owner, project_id, root, preview['request'])
                if self._stamp(fresh) != self._stamp(preview):
                    raise WorkspaceConflict('确认后目标内容或索引改变，请重新预览。')
                with directory_guard(root, [root / name for name in preview['working'] | preview['auxiliary']]) as ensure, ExitStack() as held:
                    handles = {}
                    for name, (state, raw) in preview['auxiliary'].items():
                        if state['exists']:
                            path = root / name
                            source = held.enter_context(open_registered_file(path, file_identity(path.stat())))
                            if source.read(GIT_TEXT_LIMIT + 1) != raw:
                                raise WorkspaceConflict('属性文件在锁定时改变，请重新预览。')
                    for name, (state, raw) in preview['working'].items():
                        if state['exists']:
                            stream = held.enter_context(_open(root / name))
                            if stream.read(GIT_TEXT_LIMIT + 1) != raw:
                                raise WorkspaceConflict('文件在锁定时改变，未执行还原。')
                            handles[name] = stream
                    record = {name: preview[name] for name in ('owner', 'project_id', 'root', 'scope', 'mode', 'path', 'files')}
                    record.update(operation='revert', idempotency_key=key, signature=signature, state='prepared', outcome='unknown',
                        index_before=preview['index'], index_after=None, index_state='not_started' if preview['mode'] == 'staged' else 'not_applicable',
                        destinations=[{'path': name, 'before': state, 'after': None, 'state': 'not_started'} for name, (state, _) in preview['working'].items()])
                    backup = self.hunks.database.parent / 'git-revert-backups' / secrets.token_hex(16)
                    backup.mkdir(parents=True)
                    for row in record['destinations']:
                        raw = preview['working'][row['path']][1]
                        if raw is not None:
                            target = backup / (digest(row['path'].encode()) + '.before')
                            with target.open('xb') as stream:
                                stream.write(raw); stream.flush(); os.fsync(stream.fileno())
                            row['backup'] = str(target)
                    if not self.hunks._claim(record):
                        return self._public(self._prior(owner, project_id, key, root, signature))
                    try:
                        if preview['mode'] == 'staged':
                            self._publish_index(owner, project_id, root, preview, record, index)
                        with tempfile.TemporaryDirectory(prefix='890-revert-candidate-', dir=self.hunks.database.parent) as temp:
                            desired = self._candidate(root, preview, expand_windows_short_path(temp))
                            for row in record['destinations']:
                                row['after'] = desired[row['path']][0]
                            record['state'] = 'applying'
                            self.hunks._save(record)
                            # Create destinations before deleting rename sources; never overwrite a newly-created file.
                            ordered = sorted(record['destinations'], key=lambda row: not row['after']['exists'])
                            for row in ordered:
                                name, state = row['path'], row['after']
                                if state == row['before']:
                                    row['state'] = 'completed'
                                    continue
                                self._verify_baseline(root, preview, record)
                                if state['exists']:
                                    if name not in handles:
                                        ensure(root / name, create=True)
                                        handles[name] = held.enter_context(_open(root / name, create=True))
                                    write_open_file(handles[name], desired[name][1])
                                    if stat.S_IMODE(os.fstat(handles[name].fileno()).st_mode) != state['mode']:
                                        os.chmod(root / name, state['mode'])
                                else:
                                    delete_open_file(handles[name])
                                row['state'] = 'completed'
                                self.hunks._save(record)
                    except Exception:
                        pass  # Classify every actual destination, never replay or roll back over newer data.
                    held.close()
                    self._classify(root, record)
                    self.hunks._save(record)
                    return self._public(record)
