"""Version-bound file/hunk/section patches published only to a candidate index."""
import os
from pathlib import Path
import secrets
import shutil
import tempfile
import threading
import time

from .git_changes import GIT_TEXT_LIMIT
from .git_hunks import PENDING, TTL, digest
from .git_revert import FILE_LIMIT, TOTAL_LIMIT, GitRevert
from .workspace import WorkspaceConflict


KIND = 'index-actions'


class GitIndexActions:
    def __init__(self, hunks):
        self.hunks, self.workspace, self.changes = hunks, hunks.workspace, hunks.changes
        # Reuse only the existing bounded ordinary-file reader and attribute checks.
        self.reader = GitRevert(hunks)
        self.tokens, self.token_lock = {}, threading.RLock()

    def _index(self, root):
        path = self.hunks._index_path(root)
        if path.exists():
            return self.hunks._index(root)
        if self.workspace._git(root, ['rev-parse', '--verify', 'HEAD'], check=False).returncode == 0:
            raise ValueError('已有提交的仓库缺少索引，请先使用本地 Git 工具修复。')
        if (self.workspace._git(root, ['config', '--bool', 'core.sparseCheckout'], check=False).stdout.strip() == b'true'
                or self.workspace._git(root, ['rev-parse', '--shared-index-path']).stdout.strip()):
            raise ValueError('稀疏或拆分索引暂不支持此操作。')
        return path, b''

    def _check_objects(self, root, entries):
        oids = sorted({entry[key] for entry in entries for key in ('old_oid', 'new_oid') if entry[key].strip('0')})
        if not oids:
            return
        result = self.workspace._git(root, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'],
            input=('\n'.join(oids) + '\n').encode()).stdout.decode().splitlines()
        if len(result) != len(oids) or any(len(line.split()) != 3 or line.split()[1] != 'blob'
                or int(line.split()[2]) > GIT_TEXT_LIMIT for line in result):
            raise ValueError('所选文件缺少完整对象或超过 5 MiB，请分批使用本地 Git 工具处理。')

    def _untracked_patch(self, root, index, entries):
        paths = [entry['path'] for entry in entries if entry['untracked']]
        if not paths:
            return b''
        # Git generates the same native new-file/binary headers in one batch.
        # Intent-to-add exists only in this private index; the real index is not refreshed.
        with tempfile.TemporaryDirectory(prefix='890-index-preview-', dir=index.parent) as temporary:
            private_index = Path(temporary) / 'index'
            self.workspace._git(root, ['read-tree', '--empty'], _index_file=private_index)
            self.workspace._git(root, ['add', '--intent-to-add', '--pathspec-from-file=-', '--pathspec-file-nul'],
                input=b'\0'.join(path.encode() for path in paths) + b'\0', _index_file=private_index)
            return self.workspace._git(root, ['diff', '--binary', '--full-index', '--no-color', '--no-ext-diff',
                '--no-textconv', '--ignore-submodules=dirty', '--'], _index_file=private_index, limit=TOTAL_LIMIT).stdout

    def _capture(self, owner, project_id, root, request, *, include_patch=True):
        scope, mode = request.get('scope'), request.get('mode')
        if scope not in {'file', 'hunk', 'section'} or mode not in {'staged', 'unstaged'}:
            raise ValueError('暂存操作仅适用于本地暂存区或未暂存区。')
        context = request.get('context', 3)
        if type(context) is not int or context not in {3, 20, 100}:
            raise ValueError('无效的原始差异上下文。')
        if not isinstance(request.get('revision'), str) or not request['revision']:
            raise ValueError('需要原显示差异列表的版本。')
        view, args = self.changes._collect(root, mode, None, None)
        if view['revision'] != request['revision']:
            raise WorkspaceConflict('差异列表或比较基线已改变，请刷新。')
        entries = view['entries'] if scope == 'section' else [entry for entry in view['entries'] if entry['path'] == request.get('path')]
        if not entries or len(entries) > FILE_LIMIT:
            raise ValueError('没有可操作的文件，或完整分区超过 500 个文件；请分批处理。')
        if any(entry['status'] == 'U' or any(entry[k] not in {'000000', '100644', '100755'} for k in ('old_mode', 'new_mode')) for entry in entries):
            raise ValueError('合并冲突、符号链接和子模块暂不支持此操作入口。')
        paths = sorted({name for entry in entries for name in (entry['path'], entry['original_path']) if name})
        for path in paths:
            self.changes._validate_path(root, path)
        attributes = self.reader._attrs(root, paths)
        index, before = self._index(root)
        working = {path: self.reader._read(root, path)[0] for path in paths}
        selected = tuple(b'\t' + path.encode() for path in paths)
        rows = self.hunks._entries(root)
        if any(row.endswith(selected) and (not row.startswith(b'H 100') or b' 0\t' not in row) for row in rows if row):
            raise ValueError('所选文件有特殊索引标记或冲突状态，请使用本地 Git 工具。')
        self._check_objects(root, entries)
        if scope != 'section':
            entry = entries[0]
            old = {'identity': 'absent' if entry['old_mode'] == '000000' else entry['old_oid']}
            new = {'identity': 'absent' if entry['new_mode'] == '000000' else
                working[entry['path']]['hash'] if mode == 'unstaged' else entry['new_oid']}
            version = self.changes._file_version(view, entry, old, new)
            if version != request.get('file_revision') or not version:
                raise WorkspaceConflict('原显示文件版本已改变，请刷新。')
        patch = b''
        if include_patch and scope == 'hunk':
            detail = self.changes.detail(owner, project_id, entries[0]['path'], mode, context=context,
                revision=view['revision'], file_revision=version)
            if detail['reason'] or detail['truncated']:
                raise ValueError('不完整或非文本差异不能按单块暂存。')
            chunk = next((item for item in self.hunks._split(detail['diff']) if item['id'] == request.get('hunk_id')), None)
            if chunk is None:
                raise WorkspaceConflict('原始差异块已不存在，请刷新。')
            lines = chunk['patch'].split(b'\n')
            start = next(i for i, line in enumerate(lines) if line.startswith(b'@@ '))
            prefixes = (b'diff --git ', b'new file mode ', b'deleted file mode ', b'index ', b'--- ', b'+++ ')
            patch = b'\n'.join([line for line in lines[:start] if line.startswith(prefixes)] + lines[start:])
        elif include_patch:
            tracked = any(not entry['untracked'] for entry in entries)
            selected_paths = [] if scope == 'section' else paths
            patch = self.workspace._git(root, ['diff', '--binary', '--full-index', '--find-renames', '--no-color',
                '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', *args, '--', *selected_paths], limit=TOTAL_LIMIT).stdout if tracked else b''
            patch += self._untracked_patch(root, index, entries)
        if include_patch and (not patch or len(patch) > TOTAL_LIMIT):
            raise ValueError('没有可应用的完整补丁，或补丁超过 32 MiB。')
        after, _ = self.changes._collect(root, mode, None, None)
        if after['revision'] != view['revision'] or self._index(root)[1] != before:
            raise WorkspaceConflict('比较基线或索引在预览期间改变，请刷新。')
        for path, state in working.items():
            if self.reader._read(root, path)[0] != state:
                raise WorkspaceConflict('文件在预览期间改变，请刷新。')
        return {'owner': owner, 'project_id': project_id, 'root': self.hunks._root_key(root), 'request': request,
            'scope': scope, 'mode': mode, 'operation': 'stage' if mode == 'unstaged' else 'unstage',
            'path': request.get('path'), 'files': [self.changes._public(entry) for entry in entries], 'paths': paths,
            'working': working, 'attributes': attributes, 'patch': patch, 'index': digest(before),
            'index_exists': index.exists(), 'head': view['head_oid'], 'view_revision': view['revision']}

    @staticmethod
    def _stamp(value):
        return tuple(value[key] for key in ('index', 'index_exists', 'head', 'view_revision', 'working', 'attributes'))

    def preview(self, owner, project_id, **request):
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            try:
                self.hunks.require_settled(root)
                if self.hunks.database is None:
                    raise ValueError('当前服务没有可用的 Git 操作收据存储。')
                value = self._capture(owner, project_id, root, request)
            except WorkspaceConflict:
                raise
            except ValueError as error:
                return {'available': False, 'reason': str(error).replace('还原', '暂存'), 'token': None,
                    'scope': request.get('scope'), 'mode': request.get('mode')}
            now = time.time()
            with self.token_lock:
                self.tokens = {key: item for key, item in self.tokens.items() if item['expires'] > now}
                while self.tokens and (len(self.tokens) >= 64 or sum(len(item['patch']) for item in self.tokens.values()) + len(value['patch']) > TOTAL_LIMIT):
                    self.tokens.pop(next(iter(self.tokens)))
                token = secrets.token_urlsafe(32)
                value['expires'] = now + TTL
                self.tokens[token] = value
            return {key: value[key] for key in ('scope', 'mode', 'operation', 'files')} | {'available': True,
                'reason': None, 'token': token, 'expires_at': int((now + TTL) * 1000), 'file_count': len(value['files']),
                'affects': {'index': True, 'worktree': False}}

    def _prior(self, owner, project_id, key, root, signature=None):
        rows = self.hunks._rows(owner=owner, key=key)
        record = rows[0] if rows else None
        if record and (record.get('kind') != KIND or record['project_id'] != project_id
                or record['root'] != self.hunks._root_key(root) or signature is not None and record['signature'] != signature):
            raise WorkspaceConflict('此操作标识属于另一项请求、操作类型或项目目录。')
        return record

    @staticmethod
    def _public(record):
        if record is None:
            return {'receipt': None}
        result = {key: record.get(key) for key in ('kind', 'idempotency_key', 'project_id', 'operation',
            'scope', 'mode', 'path', 'files', 'state', 'outcome', 'message', 'not_applied')}
        if result['state'] in {'prepared', 'applying'}:
            result.update(state='unknown', outcome='unknown', message='暂存结果尚未确认，请核对；不会自动再次执行。')
        return {'receipt': result}

    def receipt(self, owner, project_id, key):
        self.hunks._validate_key(key)
        return self._public(self._prior(owner, project_id, key, self.workspace.root(owner, project_id)))

    def pending(self, owner, project_id):
        root = self.workspace.root(owner, project_id)
        return {'receipts': [self._public(row)['receipt'] for row in self.hunks._rows(owner=owner, root=self.hunks._root_key(root))
            if row.get('kind') == KIND and row['project_id'] == project_id and row['state'] in PENDING]}

    def _classify(self, index, record):
        try:
            current = digest(self.hunks._index_bytes(index)) if index.exists() else digest(b'')
            if record.get('after') == current and index.exists():
                state = 'completed'
            elif record['before'] == current and record['before_exists'] == index.exists():
                state = 'failed'
            else:
                state = 'unknown'
        except (OSError, ValueError):
            state = 'unknown'
        record.update(state=state, outcome=state, message={'completed': '所选暂存操作已完成。',
            'failed': '已核实索引保持操作前状态；本请求不会再次应用，请刷新后重试。',
            'unknown': '无法证明本次索引结果，请核对；不会自动再次应用。'}[state])

    def _recover(self, owner, project_id, token, key, abandon=False):
        self.hunks._validate_key(key)
        signature = self.hunks._signature(token) if token is not None else None
        with self.hunks._admit(owner, project_id) as root:
            record = self._prior(owner, project_id, key, root, signature)
            if record and record['state'] not in PENDING:
                return self._public(record)
            if record is None and (signature is None or abandon):
                raise ValueError('未找到此操作的收据，请先核对原请求。')
            index = self.hunks._index_path(root)
            try:
                with self.hunks._index_lock(index):
                    record = self._prior(owner, project_id, key, root, signature)
                    if record and record['state'] not in PENDING:
                        return self._public(record)
                    if record is None:
                        record = dict(owner=owner, project_id=project_id, root=self.hunks._root_key(root), kind=KIND,
                            signature=signature, idempotency_key=key, state='failed', outcome='failed', not_applied=True,
                            message='此请求未被受理；此标识已停止受理，没有执行暂存操作。')
                        if not self.hunks._claim(record):
                            record = self._prior(owner, project_id, key, root, signature)
                    elif abandon:
                        record.update(state='abandoned', outcome='unknown', message='已停止核对此次结果；未撤销或重做更改，请刷新后按当前索引继续。')
                        self.hunks._save(record)
                    else:
                        self._classify(index, record)
                        self.hunks._save(record)
                    return self._public(record)
            except (OSError, ValueError):
                latest = self._prior(owner, project_id, key, root, signature)
                if latest is None or abandon:
                    raise
                return self._public(latest)

    def check(self, owner, project_id, token, key):
        return self._recover(owner, project_id, token, key)

    def abandon(self, owner, project_id, token, key):
        return self._recover(owner, project_id, token, key, True)

    def _verify(self, owner, project_id, root, preview):
        # The frozen patch is already bound to these exact source states. Rehash
        # them before candidate creation and publication without recreating it.
        fresh = self._capture(owner, project_id, root, preview['request'], include_patch=False)
        if self._stamp(fresh) != self._stamp(preview):
            raise WorkspaceConflict('原预览内容或索引已改变，请刷新。')

    def _candidate(self, root, index, before, preview, candidate):
        if before:
            candidate.write_bytes(before)
        else:
            candidate.unlink()
            self.workspace._git(root, ['read-tree', '--empty'], _index_file=candidate)
        original = self.hunks._entries(root)
        args = ['apply', '--cached', '--whitespace=nowarn'] + (['--reverse'] if preview['operation'] == 'unstage' else [])
        # A whole section can write up to 500 loose objects before publishing its index.
        self.workspace._git(root, args, input=preview['patch'], _index_file=candidate,
                            timeout=90 if preview['scope'] == 'section' else 30)
        after_entries = self.hunks._entries(root, candidate)
        suffixes = tuple(b'\t' + path.encode() for path in preview['paths'])
        other = lambda rows: [row for row in rows if not row.endswith(suffixes)]
        selected = lambda rows: [row for row in rows if row and row.endswith(suffixes)]
        if (other(original) != other(after_entries) or selected(original) == selected(after_entries)
                or any(not row.startswith(b'H 100') or b' 0\t' not in row for row in selected(after_entries))):
            raise WorkspaceConflict('候选索引改变了未选择内容或文件形态不匹配，未发布。')
        return self.hunks._index_bytes(candidate)

    def apply(self, owner, project_id, token, key):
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
                raise WorkspaceConflict('暂存预览已过期或不属于当前项目，请重新预览。')
            index, _ = self._index(root)
            with self.hunks._index_lock(index):
                prior = self._prior(owner, project_id, key, root, signature)
                if prior:
                    return self._public(prior)
                self.hunks.require_settled(root)
                self._verify(owner, project_id, root, preview)
                before = self.hunks._index_bytes(index) if index.exists() else b''
                record = {name: preview[name] for name in ('owner', 'project_id', 'root', 'scope', 'mode', 'operation', 'path', 'files')}
                record.update(kind=KIND, idempotency_key=key, signature=signature, state='prepared', outcome='unknown',
                    before=digest(before), before_exists=index.exists(), after=None, message='正在准备候选索引。')
                if not self.hunks._claim(record):
                    return self._public(self._prior(owner, project_id, key, root, signature))
                candidate = None
                try:
                    fd, name = tempfile.mkstemp(prefix='890-index-action-', dir=index.parent)
                    os.close(fd)
                    candidate = Path(name)
                    after = self._candidate(root, index, before, preview, candidate)
                    record.update(state='applying', after=digest(after))
                    self.hunks._save(record)
                    with candidate.open('r+b') as stream:
                        os.fsync(stream.fileno())
                    if index.exists():
                        shutil.copymode(index, candidate)
                    self._verify(owner, project_id, root, preview)
                    os.replace(candidate, index)  # Separate index.lock stays held through durable completion.
                    record.update(state='completed', outcome='completed', message='已暂存所选更改。' if preview['operation'] == 'stage' else '已取消暂存所选更改。')
                    self.hunks._save(record)
                except Exception:
                    self._classify(index, record)
                    self.hunks._save(record)
                finally:
                    if candidate is not None:
                        candidate.unlink(missing_ok=True)
                        candidate.with_name(candidate.name + '.lock').unlink(missing_ok=True)
                return self._public(record)
