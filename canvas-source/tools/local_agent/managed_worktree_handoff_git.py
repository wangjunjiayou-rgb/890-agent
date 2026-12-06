"""Same-repository Git handoff candidate; only private verified owner callers.

The owner keeps dispatch/lifecycle fenced and holds its existing mutation lock.
This module additionally holds the existing common Git lock. It never deletes a
checkout, force-checks out, resets files, invokes native, or accepts HTTP paths.
"""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat

from tools.workspace_state import atomic_json
from tools.local_agent.file_open_with import _directory_identity
from tools.local_agent.managed_worktrees import common_git_lock, _trees
from tools.local_agent.plugins import _plain
from tools.local_agent.workspace import ProjectWorkspace


def _hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                     separators=(',', ':')).encode('utf-8')).hexdigest()


def _key(value):
    if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{32}', value):
        raise ValueError('Git 交接操作标识无效。')
    return value


class _CommandFailed(ValueError):
    """A received exit status, distinct from an interrupted/unacknowledged call."""
    def __init__(self, root, args, returncode):
        super().__init__('Git 交接命令未完成：' + args[0])
        self.root, self.args_list, self.returncode = str(root), list(args), returncode


class GitHandoff:
    def __init__(self, receipts, verify_owner, *, git=ProjectWorkspace._git):
        self.receipts, self.verify_owner, self.git = Path(receipts), verify_owner, git

    def _run(self, root, args, *, check=True, extra=()):
        result = self.git(Path(root), args, check=False, **({'extra': extra} if extra else {}))
        if check and result.returncode:
            raise _CommandFailed(root, args, result.returncode)
        return result

    def _text(self, root, args, *, required=True):
        result = self._run(root, args, check=required)
        return result.stdout.decode('utf-8').strip() if result.returncode == 0 else None

    def _branch(self, root, name):
        if (not isinstance(name, str) or not name or name.startswith('-')
                or self._run(root, ['check-ref-format', 'refs/heads/' + name], check=False).returncode):
            raise ValueError('Git 分支名称无效。')
        return name

    def _facts(self, cwd, *, allow_unmerged=False):
        cwd = _plain(Path(cwd).resolve())
        locations = self._text(cwd, ['rev-parse', '--path-format=absolute', '--show-toplevel',
                                    '--git-common-dir', '--git-path', 'index']).splitlines()
        if len(locations) != 3:
            raise ValueError('Git 目录回执无效。')
        root, common, index = (Path(value).resolve() for value in locations)
        # Reject nested repos, junctions, submodules, unmerged index entries and
        # filters rather than silently changing their semantics during checkout.
        for directory, dirs, files in os.walk(root, followlinks=False):
            if Path(directory) == root and '.git' in dirs:
                dirs.remove('.git')
            for name in dirs + files:
                path = Path(directory) / name
                if path == root / '.git':
                    continue
                _plain(path)
                if name.casefold() == '.git':
                    raise ValueError('嵌套 Git 仓库不能交接。')
        staged = self._run(root, ['ls-files', '--stage', '-z']).stdout
        for entry in staged.split(b'\0'):
            if entry:
                info = entry.split(b'\t', 1)[0].split()
                if info[0] not in (b'100644', b'100755') or (info[2] != b'0' and not allow_unmerged):
                    raise ValueError('子模块、特殊文件或未合并索引不能交接。')
        names = sorted(set(self._run(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
                           .stdout.split(b'\0')) - {b''})
        digest = hashlib.sha256()
        for raw in names:
            name = raw.decode('utf-8')
            path = root / name
            if not path.resolve(strict=False).is_relative_to(root):
                raise ValueError('文件越过 Git 工作区边界。')
            _plain(path)
            digest.update(raw + b'\0')
            if not path.exists():
                digest.update(b'deleted\0')
                continue
            before = path.stat()
            if not stat.S_ISREG(before.st_mode):
                raise ValueError('工作区包含特殊文件。')
            content = path.read_bytes()
            after = path.stat()
            if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (
                    after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
                raise ValueError('工作区文件正在改变。')
            digest.update(hashlib.sha256(content).digest())
        if names:
            attrs = self.git(root, ['check-attr', '-z', '--stdin', 'filter'], input=b'\0'.join(names) + b'\0')
            fields = attrs.stdout.decode('utf-8').split('\0')
            if any(value not in ('unspecified', 'unset') for value in fields[2::3]):
                raise ValueError('过滤器文件暂不支持交接。')
        index_digest = hashlib.sha256(index.read_bytes()).hexdigest() if index.is_file() else None
        status = self._run(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all',
                                 '--ignore-submodules=none']).stdout.decode('utf-8').split('\0')
        headers = dict(row[2:].split(' ', 1) for row in status if row.startswith('# ') and ' ' in row[2:])
        head, branch = headers.get('branch.oid'), headers.get('branch.head')
        if head is None or not re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}', head) or not branch:
            raise ValueError('Git 分支或 HEAD 回执无效。')
        return {'root': str(root), 'cwd': str(cwd), 'root_identity': list(_directory_identity(root)),
                'cwd_identity': list(_directory_identity(cwd)),
                'common': {'path': str(common), 'identity': list(_directory_identity(common))},
                'head': head, 'branch': None if branch == '(detached)' else branch,
                'files_sha256': digest.hexdigest(), 'index_sha256': index_digest,
                'index_entries_sha256': hashlib.sha256(staged).hexdigest(),
                'dirty': any(row and not row.startswith('# ') for row in status)}

    def _refs(self, root, names):
        wanted = {'refs/heads/' + name: name for name in names}
        rows = self._text(root, ['for-each-ref', '--format=%(refname)%00%(objectname)', *wanted]).splitlines()
        result = dict.fromkeys(names)
        for row in rows:
            name, oid = row.split('\0', 1)
            if name in wanted:
                result[wanted[name]] = oid
        return result

    def plan(self, operation, source_cwd, target_cwd, direction, *, worktree_branch=None,
             local_branch=None, default_branch=None):
        _key(operation)
        self.verify_owner()
        with common_git_lock(Path(source_cwd)):
            source, target = self._facts(source_cwd), self._facts(target_cwd)
            if (direction not in ('to-local', 'to-worktree') or source['root'] == target['root']
                    or source['common'] != target['common'] or not source['branch']):
                raise ValueError('交接需要同一仓库中不同的工作区和源分支。')
            source_branch = source['branch']
            if direction == 'to-local':
                if target['dirty']:
                    raise ValueError('请先提交或用 Git stash 保存本地改动，再交接。')
                target_branch, keep_branch = source_branch, None
            else:
                target_branch = self._branch(source['root'], worktree_branch)
                if target_branch == default_branch:
                    raise ValueError('不能将默认分支作为工作树交接分支。')
                keep_branch = local_branch or (source_branch if target_branch != source_branch else None)
                self._branch(source['root'], keep_branch)
                if keep_branch == target_branch:
                    raise ValueError('请选择不同的本地保留分支。')
                if self._text(source['root'], ['rev-parse', '--verify', 'refs/heads/' + keep_branch], required=False) is None:
                    raise ValueError('本地保留分支不存在。')
            for row in _trees(Path(source['root'])):
                if (row.get('branch') == 'refs/heads/' + target_branch
                        and Path(row['worktree']).resolve() not in (Path(source['root']), Path(target['root']))):
                    raise ValueError('目标分支已被另一个工作树占用。')
            target_oid = self._text(source['root'], ['rev-parse', '--verify', 'refs/heads/' + target_branch], required=False)
            if direction == 'to-local' and target_oid not in (None, source['head']):
                raise ValueError('本地分支位于不同提交。')
            for oid in {target_oid or source['head'], *([self._text(source['root'],
                    ['rev-parse', '--verify', 'refs/heads/' + keep_branch])] if keep_branch else [])}:
                entries = self._run(source['root'], ['ls-tree', '-r', '-z', oid]).stdout.split(b'\0')
                names = []
                for entry in filter(None, entries):
                    info, name = entry.split(b'\t', 1)
                    if info.split()[0] not in (b'100644', b'100755'):
                        raise ValueError('目标分支含子模块或特殊文件，不能交接。')
                    names.append(name)
                if names:
                    attrs = self.git(Path(source['root']), ['check-attr', '--source=' + oid, '-z', '--stdin', 'filter'],
                                     input=b'\0'.join(names) + b'\0').stdout.decode('utf-8').split('\0')
                    if any(value not in ('unspecified', 'unset', '') for value in attrs[2::3]):
                        raise ValueError('目标分支含过滤器文件，不能交接。')
            value = {'version': 1, 'id': operation, 'direction': direction, 'source': source, 'target': target,
                     'target_branch': target_branch, 'target_branch_oid': target_oid,
                     'local_branch': keep_branch,
                     'refs': {name: self._text(source['root'], ['rev-parse', '--verify', 'refs/heads/' + name], required=False)
                              for name in {source_branch, target_branch, *([keep_branch] if keep_branch else [])}}}
            value['sha256'] = _hash(value)
            return value

    def check_to_local(self, source_cwd, target_cwd):
        """Cheap read-only clean/branch admission; execute keeps its full CAS."""
        with common_git_lock(Path(source_cwd)):
            source = Path(self._text(source_cwd, ['rev-parse', '--show-toplevel'])).resolve()
            target = Path(self._text(target_cwd, ['rev-parse', '--show-toplevel'])).resolve()
            source_branch = self._text(source, ['symbolic-ref', '--quiet', '--short', 'HEAD'], required=False)
            if not source_branch or source == target:
                raise ValueError('交接需要不同的工作区和已选择的源分支。')
            if self._run(target, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']).stdout:
                raise ValueError('请先提交或用 Git stash 保存本地改动，再交接。')
            for row in _trees(source):
                if (row.get('branch') == 'refs/heads/' + source_branch
                        and Path(row['worktree']).resolve() not in (source, target)):
                    raise ValueError('目标分支已被另一个工作树占用。')
            head = self._text(source, ['rev-parse', '--verify', 'HEAD'])
            target_oid = self._text(source, ['rev-parse', '--verify', 'refs/heads/' + source_branch], required=False)
            if target_oid not in (None, head):
                raise ValueError('本地分支位于不同提交。')

    def _path(self, operation):
        return self.receipts / (_key(operation) + '.json')

    def _read(self, operation):
        record = json.loads(self._path(operation).read_text(encoding='utf-8'))
        plan = record['plan']
        if (record.get('version') != 1 or record.get('id') != operation or plan['id'] != operation
                or plan['sha256'] != _hash({key: value for key, value in plan.items() if key != 'sha256'})):
            raise ValueError('Git 交接记录损坏。')
        return record

    def read(self, operation):
        self.verify_owner()
        return deepcopy(self._read(operation))

    def _save(self, record):
        atomic_json(self._path(record['id']), record)

    def _checkpoint(self, record, *, allow_unmerged=False):
        plan = record['plan']
        return {**{side: self._facts(plan[side]['cwd'], allow_unmerged=allow_unmerged)
                   for side in ('source', 'target')},
                'refs': self._refs(plan['source']['root'], plan['refs'])}

    def _effect(self, record, name, call, *, rollback=False):
        """Only this invocation may execute a new intent; replay never does."""
        if name in record['effects']:
            raise ValueError('已有 Git 阶段不能再次执行。')
        self.verify_owner()
        if self._checkpoint(record, allow_unmerged=rollback) != record['checkpoint']:
            raise ValueError('交接期间工作区发生变化，已停止后续操作。')
        record['effects'][name] = {'state': 'submitted', 'result': None}
        record.update(state='running', phase=name)
        self._save(record)
        try:
            result = call()
            record['checkpoint'] = self._checkpoint(record, allow_unmerged=rollback)
            record['effects'][name].update(state='completed', result=deepcopy(result))
            self._save(record)
            return result
        except Exception as error:
            # Only a returned mutation failure can start rollback in this call.
            # A read failure, lost ACK or failed receipt write remains unknown.
            args = error.args_list if isinstance(error, _CommandFailed) else []
            mutation = args and (args[0] in ('branch', 'switch', 'update-ref')
                or args[:2] in (['stash', 'push'], ['stash', 'apply']))
            if mutation:
                try:
                    before = record['checkpoint']
                    observed = self._checkpoint(record, allow_unmerged=True)
                    record['effects'][name].update(state='failed', result={
                        'command': args[0], 'completed': False, 'returncode': error.returncode})
                    record.setdefault('failure', {'phase': name, 'before': deepcopy(before),
                        'observed': deepcopy(observed)})
                    record.update(state='failed', checkpoint=observed,
                                  error='Git 已返回失败，交接未完成。')
                    self._save(record)
                except Exception:
                    pass
                else:
                    raise
            record.update(state='unknown', error='Git 阶段结果未确认；请保留现场核对，不会重复执行。')
            try:
                self._save(record)
            except OSError:
                pass  # Submitted intent remains durable; never return a new ticket.
            raise

    @staticmethod
    def _restored(actual, original):
        # Git may refresh index stat/cache bytes. Compare the index entries as
        # well as working files; restoring a staged/unstaged split matters.
        return all(actual.get(key) == original.get(key) for key in (
            'root', 'cwd', 'root_identity', 'cwd_identity', 'common', 'head',
            'branch', 'files_sha256', 'index_entries_sha256', 'dirty'))

    def _rollback(self, record):
        """Best-effort normal checkout/apply; never retry an unknown intent."""
        failure, plan = record['failure'], record['plan']
        result = {'state': 'running', 'errors': [], 'restored': []}
        record['rollback'] = result
        self._save(record)
        # Snapshot changes caused by a failed command are not sufficiently
        # attributable to us to overwrite. Other untouched sides may recover.
        changed = {side for side in ('source', 'target')
                   if failure['before'][side] != failure['observed'][side]}
        try:
            self.verify_owner()
            if (self._checkpoint(record, allow_unmerged=True) != record['checkpoint']
                    or failure['before']['refs'] != failure['observed']['refs']):
                raise ValueError('Rollback cannot attribute changed workspace/ref state.')
            for side in ('target', 'source'):
                original, actual = plan[side], record['checkpoint'][side]
                if self._restored(actual, original):
                    result['restored'].append(side)
                    continue
                if side in changed:
                    result['errors'].append('restore-' + side + '-changed-state-preserved')
                    continue
                checkout = record['effects'].get('checkout_' + side, {})
                stash = record['effects'].get('stash_' + side, {})
                if checkout.get('state') == 'completed':
                    args = (['switch', '--detach', '--no-recurse-submodules', '--no-overwrite-ignore', original['head']]
                            if original['branch'] is None else
                            ['switch', '--no-guess', '--no-recurse-submodules', '--no-overwrite-ignore', '--', original['branch']])
                    try:
                        self._effect(record, 'rollback_' + side + '_branch',
                            lambda: self._command(original['root'], args), rollback=True)
                    except _CommandFailed:
                        if record['state'] == 'unknown':
                            raise
                        result['errors'].append('restore-' + side + '-branch-failed')
                        continue
                if stash.get('state') == 'completed':
                    saved = stash['result']
                    marker = '890-handoff:' + record['id'] + ':' + side
                    if (saved['marker'] != marker
                            or self._text(original['root'], ['rev-parse', '--verify', saved['oid'] + '^{commit}']) != saved['oid']
                            or not self._text(original['root'], ['show', '-s', '--format=%s', saved['oid']]).endswith(marker)):
                        raise ValueError('Rollback stash ownership no longer matches.')
                    pin = record['recovery_refs'].get(side)
                    if pin and (pin['oid'] != saved['oid'] or self._text(
                            original['root'], ['rev-parse', '--verify', pin['ref']]) != saved['oid']):
                        raise ValueError('Rollback recovery ref no longer matches.')
                    # Only restore into the clean original branch/head. Never
                    # merge a saved stash into external or conflicted changes.
                    actual = record['checkpoint'][side]
                    if actual['dirty'] or (actual['branch'], actual['head']) != (original['branch'], original['head']):
                        result['errors'].append('restore-' + side + '-stash-blocked')
                        continue
                    try:
                        self._effect(record, 'rollback_' + side + '_stash',
                            lambda: self._command(original['root'], ['stash', 'apply', '--index', saved['oid']]),
                            rollback=True)
                    except _CommandFailed:
                        if record['state'] == 'unknown':
                            raise
                        result['errors'].append('restore-' + side + '-stash-failed')
                        continue
                if self._restored(record['checkpoint'][side], original):
                    result['restored'].append(side)
                else:
                    result['errors'].append('restore-' + side + '-not-confirmed')
            result['state'] = 'completed' if not result['errors'] else 'partial'
            # Keep the private recovery refs and exact stash OIDs, even after
            # restoration. No selector deletion or newly-created tree removal.
            record.update(state='failed', phase=failure['phase'],
                          error='Git 交接失败；原工作区已恢复。' if result['state'] == 'completed'
                          else 'Git 交接失败；部分恢复未完成，已保留现场和恢复记录。')
        except Exception:
            result['state'] = 'unknown' if record['state'] == 'unknown' else 'blocked'
            result['errors'].append('rollback-unconfirmed' if record['state'] == 'unknown'
                                    else 'rollback-state-changed')
        self._save(record)

    def _stash(self, record, side):
        facts = record['checkpoint'][side]
        if not facts['dirty']:
            return None
        root, marker = facts['root'], '890-handoff:' + record['id'] + ':' + side
        def push():
            # This command has no pathspec. Git's own stash subprocesses need
            # their generated pathspecs interpreted to remove saved untracked
            # files; the workspace runner defaults to literal pathspecs.
            self._run(root, ['stash', 'push', '--include-untracked', '-m', marker],
                      extra=('--no-literal-pathspecs',))
            oid = self._text(root, ['rev-parse', '--verify', 'refs/stash^{commit}'])
            subject = self._text(root, ['show', '-s', '--format=%s', oid])
            if not subject.endswith(marker):
                raise ValueError('不能确认刚保存的 stash 身份。')
            return {'oid': oid, 'marker': marker}
        saved = self._effect(record, 'stash_' + side, push)
        ref = 'refs/890/handoffs/' + record['id'] + '/' + side
        self._effect(record, 'pin_' + side, lambda: self._command(root, ['update-ref', ref, saved['oid'], '0' * len(saved['oid'])]))
        record['recovery_refs'][side] = {'ref': ref, **saved}
        self._save(record)
        return saved['oid']

    def _command(self, root, args):
        # Git for Windows also probes its generated <oid>^2^..<oid>^2 as a filename.
        extra = ('-c', 'core.longpaths=true') if os.name == 'nt' and args[:2] == ['stash', 'apply'] else ()
        self._run(root, args, extra=extra)
        return {'command': args[0], 'completed': True}

    def _drop(self, record, side, oid):
        root = record['plan']['source']['root']
        marker = '890-handoff:' + record['id'] + ':' + side
        def drop():
            rows = self._text(root, ['stash', 'list', '--format=%H%x00%gd%x00%gs']).splitlines()
            matches = [parts[1] for row in rows if len(parts := row.split('\0', 2)) == 3
                       and parts[0] == oid and parts[2].endswith(marker)]
            if len(matches) != 1:
                return {'warning': 'stash_cleanup_unconfirmed'}
            # Resolve the exact selector immediately; never drop stash@{0} by assumption.
            if self._text(root, ['rev-parse', '--verify', matches[0]]) != oid:
                return {'warning': 'stash_cleanup_unconfirmed'}
            result = self._run(root, ['stash', 'drop', matches[0]], check=False)
            return {'warning': 'stash_cleanup_failed' if result.returncode else None}
        try:
            outcome = self._effect(record, 'drop_' + side, drop)
        except Exception:
            # The files have already moved and apply was confirmed. Fixed source
            # treats stash cleanup as best effort. Keep the pinned original OID
            # and never turn later user edits or an unconfirmed drop into another
            # apply/checkout request. A submitted cleanup remains diagnosable.
            record['warnings'].append('stash_cleanup_unconfirmed')
            return
        if outcome['warning']:
            record['warnings'].append(outcome['warning'])

    def execute(self, plan):
        """Execute a fresh private plan once; existing/unknown receipts only read."""
        self.verify_owner()
        operation = _key(plan['id'])
        if plan.get('sha256') != _hash({key: value for key, value in plan.items() if key != 'sha256'}):
            raise ValueError('Git 交接计划校验失败。')
        with common_git_lock(Path(plan['source']['root'])):
            if self._path(operation).exists():
                prior = self._read(operation)
                if prior['plan'] != plan:
                    raise ValueError('Git 交接标识不可用于其他计划。')
                return deepcopy(prior)
            record = {'version': 1, 'id': operation, 'plan': deepcopy(plan), 'state': 'prepared', 'phase': None,
                      'effects': {}, 'recovery_refs': {}, 'warnings': [], 'error': None,
                      'checkpoint': {'source': plan['source'], 'target': plan['target'], 'refs': plan['refs']}}
            if self._checkpoint(record) != record['checkpoint']:
                raise ValueError('源或目标已改变，Git 交接尚未执行。')
            self._save(record)
            source, target = plan['source']['root'], plan['target']['root']
            try:
                if plan['target_branch_oid'] is None:
                    self._effect(record, 'create_target_branch', lambda: self._command(source,
                        ['branch', '--', plan['target_branch'], plan['source']['head']]))
                source_stash = self._stash(record, 'source')
                args = (['switch', '--detach', '--no-recurse-submodules', '--no-overwrite-ignore', plan['source']['head']]
                        if plan['direction'] == 'to-local' else
                        ['switch', '--no-guess', '--no-recurse-submodules', '--no-overwrite-ignore', '--', plan['local_branch']])
                self._effect(record, 'checkout_source', lambda: self._command(source, args))
                target_stash = self._stash(record, 'target') if plan['direction'] == 'to-worktree' else None
                self._effect(record, 'checkout_target', lambda: self._command(target,
                    ['switch', '--no-guess', '--no-recurse-submodules', '--no-overwrite-ignore', '--', plan['target_branch']]))
                if source_stash:
                    self._effect(record, 'apply_source', lambda: self._command(target, ['stash', 'apply', '--index', source_stash]))
                if source_stash:
                    self._drop(record, 'source', source_stash)
                if target_stash:
                    self._drop(record, 'target', target_stash)
                record.update(state='completed', phase=None, error=None)
                self._save(record)
            except Exception:
                if record['state'] == 'failed' and 'failure' in record:
                    self._rollback(record)
                if record['state'] != 'unknown':
                    record['state'] = 'failed'
                    if 'rollback' not in record:
                        record['error'] = '交接未完成，已保留目录和恢复记录。'
                    self._save(record)
            return deepcopy(record)
