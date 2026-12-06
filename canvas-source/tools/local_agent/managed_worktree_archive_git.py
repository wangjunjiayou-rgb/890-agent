"""Isolated W02 candidate: recoverable Git files, not product authorization.

The integrating owner must hold its live owner/task/attachment mutation lock and
provide fresh protection facts throughout each call. This module adds the common
Git lock, verifies physical boundaries and persists its own recovery receipt. It
does not update chats, grants, configuration bundles or a public capability.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

from tools.workspace_state import atomic_json
from tools.local_agent.file_open_with import _directory_identity
from tools.local_agent.managed_worktrees import common_directory, common_git_lock, git_root, _trees
from tools.local_agent.plugins import _plain
from tools.local_agent.workspace import ProjectWorkspace


class ArchiveBlocked(ValueError):
    pass


FLAGS = ('primary', 'pinned', 'shared', 'active', 'pending', 'unknown')
SNAPSHOT_FIELDS = ('schema_version', 'operation_id', 'root', 'identity', 'head', 'tree', 'commit',
                   'ref', 'source', 'source_identity', 'common_directory', 'retained_root')
GIT = ProjectWorkspace._git


def snapshot_sha256(value):
    """Only immutable snapshot facts; cleanup phases cannot revoke restoration."""
    facts = {key: value[key] for key in SNAPSHOT_FIELDS}
    return hashlib.sha256(json.dumps(facts, sort_keys=True, ensure_ascii=False,
                                    separators=(',', ':')).encode('utf-8')).hexdigest()


def _oid(root, *args):
    return GIT(root, list(args)).stdout.decode('ascii').strip()


def _file_bytes(path):
    _plain(path)
    before = path.stat()
    if not stat.S_ISREG(before.st_mode):
        raise ArchiveBlocked('不支持特殊文件，原工作树已保留。')
    data = path.read_bytes()
    after = path.stat()
    if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
            after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
        raise ArchiveBlocked('文件正在变化，原工作树已保留。')
    return data


class ArchiveGit:
    def __init__(self, source, managed_root, receipts, protection):
        self.source = _plain(Path(source).absolute())
        self.managed = _plain(Path(managed_root).absolute())
        self.receipts = _plain(Path(receipts).absolute())
        self.source_identity = list(_directory_identity(self.source))
        self.managed_identity = list(_directory_identity(self.managed))
        self.receipts_identity = list(_directory_identity(self.receipts))
        self.retained = self.managed / '.890-retained'
        self.common = common_directory(self.source)
        if git_root(self.source) != self.source or self.receipts.is_relative_to(self.managed):
            raise ArchiveBlocked('恢复记录必须位于托管工作树之外。')
        self.protection = protection

    def _source(self):
        if (list(_directory_identity(self.source)) != self.source_identity
                or list(_directory_identity(self.managed)) != self.managed_identity
                or list(_directory_identity(self.receipts)) != self.receipts_identity
                or common_directory(self.source) != self.common):
            raise ArchiveBlocked('仓库或托管目录身份已改变。')

    def _target(self, root, *, present):
        root = Path(root)
        if (not root.is_absolute() or root != root.resolve(strict=False)
                or '..' in root.parts or root == self.managed):
            raise ArchiveBlocked('工作树必须是托管目录内的绝对路径。')
        _plain(root)
        if (not root.is_relative_to(self.managed) or self.source.is_relative_to(root)
                or Path(self.common['path']).is_relative_to(root)):
            raise ArchiveBlocked('工作树越过已核验的托管边界。')
        if present:
            _directory_identity(root)
        return root

    def _guard(self, root):
        flags = self.protection(root)
        if (not isinstance(flags, dict) or set(flags) != set(FLAGS)
                or any(type(value) is not bool for value in flags.values())):
            raise ArchiveBlocked('保护状态未知，原工作树已保留。')
        blocked = [key for key in FLAGS if flags[key]]
        if blocked:
            raise ArchiveBlocked('工作树受保护：' + ', '.join(blocked))

    def _inspect(self, root, *, protected_root=None):
        self._source()
        root = self._target(root, present=True)
        self._guard(protected_root or root)
        rows = _trees(self.source)
        found = next((row for row in rows if Path(row['worktree']).resolve() == root), None)
        if (not found or Path(rows[0]['worktree']).resolve() == root
                or not (root / '.git').is_file() or 'locked' in found or 'prunable' in found):
            raise ArchiveBlocked('只能归档已登记、未锁定的 linked 工作树。')
        if git_root(root) != root or common_directory(root) != self.common:
            raise ArchiveBlocked('工作树实际仓库不匹配。')
        sparse = GIT(root, ['config', '--bool', 'core.sparseCheckout'], check=False).stdout.strip()
        if sparse == b'true':
            raise ArchiveBlocked('暂不支持稀疏检出，原工作树已保留。')
        # Walk ignored directories too: they may contain a nested repository.
        for directory, dirs, files in os.walk(root, followlinks=False):
            for name in dirs + files:
                path = Path(directory) / name
                if path == root / '.git':
                    continue
                if name.lower() == '.git':
                    raise ArchiveBlocked('存在嵌套 Git 仓库，原工作树已保留。')
                _plain(path)
                node = path.lstat()
                if not (stat.S_ISDIR(node.st_mode) or stat.S_ISREG(node.st_mode)):
                    raise ArchiveBlocked('存在特殊文件，原工作树已保留。')
        ignored = GIT(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']).stdout
        if ignored:
            names = ignored.decode('utf-8').split('\0')
            raise ArchiveBlocked('存在未保存的忽略文件，请先移出或另行保存：' + ', '.join(names[:5]).rstrip(', '))
        modes = {}
        for entry in GIT(root, ['ls-files', '--stage', '-z']).stdout.split(b'\0'):
            if not entry:
                continue
            info, name = entry.split(b'\t', 1)
            mode, _, stage = info.decode('ascii').split()
            if mode == '160000':
                raise ArchiveBlocked('存在子模块，原工作树已保留。')
            if stage != '0' or mode not in ('100644', '100755'):
                raise ArchiveBlocked('存在未合并或特殊索引项，原工作树已保留。')
            modes[name.decode('utf-8')] = mode
        return {'identity': list(_directory_identity(root)), 'head': found['HEAD'], 'modes': modes}

    def _tree(self, root, modes):
        """Freeze actual bytes; never run filters or write the checkout's index."""
        raw = GIT(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).stdout
        names = sorted(set(name.decode('utf-8') for name in raw.split(b'\0') if name))
        with tempfile.TemporaryDirectory(prefix='w02-index-', dir=self.receipts) as directory:
            index = Path(directory) / 'index'
            GIT(root, ['read-tree', '--empty'], _index_file=index)
            entries = []
            for name in names:
                path = root / name
                _plain(path)
                if not path.exists() or path.is_dir():
                    continue  # Deleted tracked file, or file replaced by a directory.
                data = _file_bytes(path)
                blob = GIT(root, ['hash-object', '-w', '--no-filters', '--stdin'], input=data).stdout.strip()
                mode = modes.get(name, '100644')
                entries.append(mode.encode() + b' ' + blob + b'\t' + name.encode('utf-8') + b'\0')
            GIT(root, ['update-index', '-z', '--index-info'], input=b''.join(entries), _index_file=index)
            return GIT(root, ['write-tree'], _index_file=index).stdout.decode('ascii').strip()

    def _path(self, operation):
        if not isinstance(operation, str) or not re.fullmatch(r'[a-f0-9]{32}', operation):
            raise ArchiveBlocked('归档操作标识无效。')
        return self.receipts / (operation + '.json')

    def _read(self, operation):
        path = self._path(operation)
        value = json.loads(_file_bytes(path))
        if (value.get('schema_version') != 1 or value.get('operation_id') != operation
                or value.get('source') != str(self.source) or value.get('source_identity') != self.source_identity
                or value.get('common_directory') != self.common
                or value.get('ref') != 'refs/890/worktree-snapshots/' + operation
                or value.get('retained_root') != str(self.retained / operation)
                or value.get('immutable_snapshot_sha256') != snapshot_sha256(value)):
            raise ArchiveBlocked('恢复记录与仓库身份不匹配。')
        self._target(value['root'], present=False)
        self._source()
        if (_oid(self.source, 'rev-parse', '--verify', value['ref'] + '^{commit}') != value['commit']
                or _oid(self.source, 'rev-parse', value['commit'] + '^{tree}') != value['tree']
                or GIT(self.source, ['merge-base', '--is-ancestor', value['head'], value['commit']], check=False).returncode):
            raise ArchiveBlocked('恢复快照缺失或已改变。')
        return value

    def read(self, operation):
        """Verify pinned source/ref/commit/tree, not a caller-supplied receipt."""
        with common_git_lock(self.source):
            return self._read(operation)

    def snapshot_facts(self, operation):
        value = self.read(operation)
        return {key: value[key] for key in (*SNAPSHOT_FIELDS, 'immutable_snapshot_sha256')}

    def restoration_facts(self, operation):
        with common_git_lock(self.source):
            value = self._read(operation)
            root = self._target(value['root'], present=True)
            if (value['state'] != 'restored' or list(_directory_identity(root)) != value['restored_identity']
                    or git_root(root) != root or common_directory(root) != self.common
                    or not any(Path(row['worktree']).resolve() == root for row in _trees(self.source))):
                raise ArchiveBlocked('恢复后的实际工作树身份尚未确认。')
            return {'snapshot': self.snapshot_facts(operation), 'restored_identity': value['restored_identity']}

    def _save(self, value, state):
        value = {**value, 'state': state}
        atomic_json(self._path(value['operation_id']), value)
        return self._read(value['operation_id'])

    def capture(self, root, operation):
        root = self._target(root, present=True)
        if root.is_relative_to(self.retained):
            raise ArchiveBlocked('不能将内部保留目录作为新的归档来源。')
        with common_git_lock(self.source):
            if self._path(operation).exists():
                previous = self._read(operation)
                if previous['root'] != str(root):
                    raise ArchiveBlocked('同一操作不能归档另一工作树。')
                return previous
            facts = self._inspect(root)
            tree = self._tree(root, facts['modes'])
            if self._inspect(root) != facts or self._tree(root, facts['modes']) != tree:
                raise ArchiveBlocked('制作快照时工作树发生变化，原工作树已保留。')
            commit = GIT(root, ['commit-tree', tree, '-p', facts['head']],
                         input=b'890 recoverable worktree snapshot\n',
                         extra=('-c', 'user.name=890 Worktree', '-c', 'user.email=worktree@localhost')).stdout.decode('ascii').strip()
            ref = 'refs/890/worktree-snapshots/' + operation
            GIT(self.source, ['update-ref', ref, commit, '0' * len(commit)])
            value = {'schema_version': 1, 'operation_id': operation, 'root': str(root),
                     'identity': facts['identity'], 'head': facts['head'], 'tree': tree,
                     'commit': commit, 'ref': ref, 'source': str(self.source),
                     'source_identity': self.source_identity, 'common_directory': self.common,
                     'retained_root': str(self.retained / operation)}
            return self._save({**value, 'immutable_snapshot_sha256': snapshot_sha256(value)}, 'snapshot_saved')

    def remove(self, operation):
        with common_git_lock(self.source):
            value = self._read(operation)
            root = self._target(value['root'], present=False)
            if value['state'] == 'archived':
                if root.exists():
                    raise ArchiveBlocked('归档路径已被占用。')
                return value
            if value['state'] not in ('snapshot_saved', 'retaining'):
                raise ArchiveBlocked('当前状态不能移除工作树。')
            self._guard(root)
            retained = self._target(value['retained_root'], present=False)
            if value['state'] == 'retaining' and not root.exists():
                facts = self._inspect(retained, protected_root=root)
                if (facts['identity'] != value['identity'] or facts['head'] != value['head']
                        or self._tree(retained, facts['modes']) != value['tree']):
                    raise ArchiveBlocked('保留目录内容待确认；不重复移动或删除。')
                return self._save({**value, 'retained_identity': facts['identity'], 'cleanup_state': 'pending',
                                   'retained_git_sha256': hashlib.sha256(_file_bytes(retained / '.git')).hexdigest()}, 'archived')
            if retained.exists():
                raise ArchiveBlocked('专属保留目录已被占用，原工作树已保留。')
            facts = self._inspect(root)
            if (facts['identity'] != value['identity'] or facts['head'] != value['head']
                    or self._tree(root, facts['modes']) != value['tree']):
                raise ArchiveBlocked('快照之后文件或目录已改变，原工作树已保留。')
            self.retained.mkdir(exist_ok=True)
            _plain(self.retained)
            if _directory_identity(self.retained)[0] != facts['identity'][0]:
                raise ArchiveBlocked('保留目录必须与原工作树同卷，原工作树已保留。')
            value = self._save(value, 'retaining')  # Durable before an atomic same-volume move.
            self._guard(root)
            self._target(root, present=True)
            if list(_directory_identity(root)) != value['identity']:
                raise ArchiveBlocked('移除前目录身份已改变。')
            GIT(self.source, ['worktree', 'move', str(root), str(retained)])
            return self.remove(operation)  # Reconcile the durable move; never issue a second move.

    def cleanup(self, operation):
        """Separate best-effort space reclamation; archive success is unchanged."""
        with common_git_lock(self.source):
            value = self._read(operation)
            if value['state'] not in ('archived', 'restored'):
                raise ArchiveBlocked('只有归档已确认后才能清理保留目录。')
            retained = self._target(value['retained_root'], present=False)
            self._guard(Path(value['root']))
            registered = any(Path(row['worktree']).resolve() == retained for row in _trees(self.source))
            if not retained.exists() and not registered:
                return self._save({**value, 'cleanup_state': 'complete', 'cleanup_error': None}, value['state'])
            if value.get('cleanup_state') == 'complete':
                raise ArchiveBlocked('已清理的保留路径被重新占用，不执行删除。')
            if (list(_directory_identity(retained)) != value['retained_identity']
                    or not registered and not value.get('cleanup_error')):
                raise ArchiveBlocked('保留目录或 Git 登记身份已改变，不执行删除。')
            expected = {}
            for entry in GIT(self.source, ['ls-tree', '-r', '-z', value['commit']]).stdout.split(b'\0'):
                if entry:
                    info, name = entry.split(b'\t', 1)
                    expected[name.decode('utf-8')] = info.decode('ascii').split()[2]
            # A previous cleanup may have removed only some files. Every remaining
            # byte must still be in the snapshot; new/changed files block deletion.
            for directory, dirs, files in os.walk(retained, followlinks=False):
                for name in dirs + files:
                    path = Path(directory) / name
                    _plain(path)
                    if path.is_dir():
                        if name.lower() == '.git':
                            raise ArchiveBlocked('保留目录出现嵌套仓库，不执行删除。')
                        continue
                    content = _file_bytes(path)
                    if path == retained / '.git':
                        if hashlib.sha256(content).hexdigest() != value['retained_git_sha256']:
                            raise ArchiveBlocked('保留目录 Git 指针已改变。')
                    else:
                        relative = path.relative_to(retained).as_posix()
                        blob = GIT(self.source, ['hash-object', '--no-filters', '--stdin'], input=content).stdout.decode().strip()
                        if expected.get(relative) != blob:
                            raise ArchiveBlocked('保留目录存在未保存的新内容，不执行删除。')
            value = self._save({**value, 'cleanup_state': 'pending'}, value['state'])
            try:
                self._target(retained, present=True)
                if list(_directory_identity(retained)) != value['retained_identity']:
                    raise ArchiveBlocked('清理前保留目录身份已改变。')
                if registered:
                    GIT(self.source, ['worktree', 'remove', '--force', str(retained)])
                else:
                    # Git on Windows can delete its registration before failing
                    # to unlink a locked file. Only the exact retained directory,
                    # whose remaining bytes were all verified above, is eligible.
                    shutil.rmtree(retained)
                if retained.exists():
                    raise ArchiveBlocked('保留目录仍存在，空间清理待重试。')
            except (ValueError, OSError) as exc:
                return self._save({**value, 'cleanup_state': 'pending', 'cleanup_error': str(exc)}, value['state'])
            return self._save({**value, 'cleanup_state': 'complete', 'cleanup_error': None}, value['state'])

    def restore(self, operation):
        with common_git_lock(self.source):
            value = self._read(operation)
            root = self._target(value['root'], present=False)
            if value['state'] == 'restored':
                if list(_directory_identity(root)) != value['restored_identity']:
                    raise ArchiveBlocked('恢复后的目录身份已改变。')
                return value  # A replay must never overwrite subsequent edits.
            if value['state'] != 'archived' or root.exists():
                raise ArchiveBlocked('原恢复路径已被占用或操作尚未完成，未覆盖现有文件。')
            self._guard(root)
            self._save(value, 'restoring')
            # No checkout filters, hooks or EOL conversion may change saved bytes.
            GIT(self.source, ['worktree', 'add', '--no-checkout', '--detach', str(root), value['commit']])
            self._target(root, present=True)
            if common_directory(root) != self.common or git_root(root) != root:
                raise ArchiveBlocked('新工作树身份核验失败；快照和现场已保留。')
            entries = GIT(root, ['ls-tree', '-r', '-z', value['commit']]).stdout
            for entry in entries.split(b'\0'):
                if not entry:
                    continue
                info, name = entry.split(b'\t', 1)
                mode, kind, blob = info.decode('ascii').split()
                relative = Path(name.decode('utf-8'))
                if (kind != 'blob' or mode not in ('100644', '100755') or relative.is_absolute()
                        or '..' in relative.parts or any(part.lower() == '.git' for part in relative.parts)):
                    raise ArchiveBlocked('快照包含不支持的路径或对象，现场已保留。')
                path = root / relative
                _plain(path)
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open('xb') as stream:
                    stream.write(GIT(root, ['cat-file', 'blob', blob], limit=1024 * 1024 * 1024).stdout)
                if os.name != 'nt':
                    path.chmod(0o755 if mode == '100755' else 0o644)
            GIT(root, ['read-tree', value['commit']])
            facts = self._inspect(root)
            if facts['head'] != value['commit'] or self._tree(root, facts['modes']) != value['tree']:
                raise ArchiveBlocked('恢复内容核验失败；快照和现场已保留。')
            return self._save({**value, 'restored_identity': facts['identity']}, 'restored')
