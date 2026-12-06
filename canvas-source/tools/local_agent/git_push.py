"""Explicit project-bound push workflows. A lost reply never retries a commit."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import os
import re
import threading
import time

from .workspace import WorkspaceConflict
from .managed_worktree_fetch import FetchSkipped, FetchExitUnknown


class GitPush:
    def __init__(self, workspace):
        self.workspace = workspace
        self._guard = threading.Lock()
        self._receipts = {}
        self._closed = False

    def close(self):
        with self._guard:
            self._closed = True
            records = list(self._receipts.values())
            for record in records:
                record['cancelled'].set()
        deadline = time.monotonic() + 5
        errors = []
        for record in records:
            if not record['done'].wait(max(0, deadline - time.monotonic())):
                errors.append(RuntimeError('推送仍在结束，请稍后再次关闭。'))
                continue
            try:
                self._close_lease(record, deadline=deadline)
            except Exception as error:
                errors.append(error)
        if errors:
            raise RuntimeError('推送进程退出尚未确认，清理所有权已保留。') from None

    def _close_lease(self, record, *, deadline=None):
        if not record['cleanup'].acquire(blocking=False):
            raise RuntimeError('推送清理仍在进行。')
        try:
            lease = record.get('lease')
            if lease is not None:
                if deadline is None:
                    lease.close()
                else:
                    lease.close(deadline=deadline)
                with self._guard:
                    record.pop('lease', None)
        finally:
            record['cleanup'].release()

    def _text(self, root, args, *, check=True):
        try:
            return self.workspace._git(root, args, check=check).stdout.decode('utf-8').strip()
        except (ValueError, UnicodeError):
            raise ValueError('无法读取 Git 推送配置，请在本地 Git 中检查仓库。') from None

    def _status(self, root, new_branch=None):
        current = self.workspace._status(root)
        result = dict(revision=current.get('revision'), available=False, can_commit_push=False,
                      reason=current.get('reason', ''), branch=None, remote=None, target=None,
                      head=None, upstream=None, ahead=None, behind=None)
        if not current.get('repository'):
            return result
        current_branch = self._text(root, ['symbolic-ref', '--short', '-q', 'HEAD'], check=False)
        branch = new_branch if new_branch is not None else current_branch
        if new_branch is not None:
            reference = self.workspace._branch_name(root, new_branch)
            if self.workspace._git(root, ['show-ref', '--verify', '--quiet', reference], check=False).returncode == 0:
                raise WorkspaceConflict('分支已存在，请选择新的名称。')
        head = self._text(root, ['rev-parse', '--verify', 'HEAD'], check=False)
        result.update(branch=branch or None, head=head or None)
        if not branch:
            result['reason'] = '当前是分离 HEAD，请先切换到本地分支。'
            return result
        reference = self.workspace._branch_name(root, branch)
        remotes = self._text(root, ['remote']).splitlines()
        fields = self._text(root, ['for-each-ref', '--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)', reference]).split('\0')
        upstream, remote, target = (fields + ['', '', ''])[:3]
        remote = remote or next(iter(remotes), '')
        if not remote or remote != '.' and remote not in remotes or remote.startswith('-'):
            result['reason'] = '未配置可推送的远程仓库，请先在本地 Git 中设置远程仓库。'
            return result
        target = target or reference
        if not target.startswith('refs/heads/') or self.workspace._git(root, ['check-ref-format', target], check=False).returncode:
            result['reason'] = '远程分支配置无效，请先在本地 Git 中修正。'
            return result
        # Bind all push URLs without returning credential-bearing configuration.
        urls = ['.'] if remote == '.' else self._text(root, ['remote', 'get-url', '--push', '--all', remote]).splitlines()
        push_config = self._text(root, ['config', '--null', '--get-regexp',
            r'^(push\.|remote\..*\.(push|mirror|receivepack)|branch\..*\.(remote|merge))'], check=False)
        tracking = self._text(root, ['rev-parse', '--verify', upstream], check=False) if upstream else ''
        ahead = behind = None
        if head and tracking:
            counts = self._text(root, ['rev-list', '--left-right', '--count', head + '...' + tracking]).split()
            ahead, behind = map(int, counts)
        identity = [str(root), branch, head, upstream, tracking, remote, target, urls, push_config]
        result.update(remote=remote, target=target, upstream=upstream or None, ahead=ahead, behind=behind,
                      push_revision=hashlib.sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest(),
                      destination_revision=hashlib.sha256(json.dumps([remote, target, urls, push_config]).encode()).hexdigest(),
                      destinations=len(urls),
                      can_commit_push=True, available=bool(head) and ahead != 0,
                      reason='请先创建第一次提交。' if not head else '没有需要推送的新提交。' if ahead == 0 else '')
        return result

    def status(self, owner, project_id, new_branch=None):
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            return self._status(root) if new_branch is None else self._status(root, new_branch)

    @staticmethod
    def _id(value):
        if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,80}', value):
            raise ValueError('推送操作标识无效。')
        return value

    def _root(self, owner, project_id, expected_root=None):
        root = self.workspace.root(owner, project_id)
        if expected_root is not None and (not isinstance(expected_root, str)
                or os.path.normcase(os.path.normpath(expected_root)) != os.path.normcase(str(root))):
            raise WorkspaceConflict('项目目录已改变，请在原项目中核对该操作。')
        return root

    def receipt(self, owner, project_id, operation_id, expected_root=None):
        root = self._root(owner, project_id, expected_root)
        key = (owner, str(root), project_id, self._id(operation_id))
        with self._guard:
            record = self._receipts.get(key)
            if record is None:
                return dict(operation_id=operation_id, state='unknown', commit=None, commit_state='unknown',
                            recoverable=True,
                            message='未找到此操作的回执，可能已重启服务。请检查本地提交和远程分支，不要重复提交。')
            lease = record.get('lease')
        if lease is not None:
            # A failed Job close retains ownership. A read may retry cleanup,
            # but never repeats a Git command or infers the remote write failed.
            try:
                self._close_lease(record)
            except Exception:
                pass
        with self._guard:
            return dict(deepcopy(record['result']), recoverable=record['result']['state']=='unknown'
                        and record['done'].is_set() and record.get('lease') is None)

    def abandon(self, owner, project_id, operation_id, expected_root=None):
        root = self._root(owner, project_id, expected_root)
        key = (owner, str(root), project_id, self._id(operation_id))
        def allowed():
            with self._guard:
                record = self._receipts.get(key)
                if record is not None and (record['result']['state'] != 'unknown'
                        or not record['done'].is_set() or record.get('lease') is not None):
                    raise WorkspaceConflict('操作仍在进行或清理尚未确认，不能停止核对。')
        allowed()
        with self.workspace.lock(root):
            allowed()
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开项目。')
            status = self.workspace._status(root)
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开项目。')
            with self._guard:
                record = self._receipts.get(key)
                if record is None:
                    if len(self._receipts) >= 128:
                        raise WorkspaceConflict('待核对记录过多，请先处理已有操作。')
                    done, cancelled = threading.Event(), threading.Event()
                    done.set(); cancelled.set()
                    self._receipts[key] = dict(fingerprint=None, done=done, cancelled=cancelled, cleanup=threading.Lock(),
                        result=dict(operation_id=operation_id, state='unknown', commit=None, commit_state='unknown',
                                    message='已停止核对；原操作结果仍未知，不会重做。'))
                elif record['result']['state'] != 'unknown' or not record['done'].is_set() or record.get('lease') is not None:
                    raise WorkspaceConflict('操作仍在进行或清理尚未确认，不能停止核对。')
            return dict(acknowledged=True, receipt=self.receipt(owner, project_id, operation_id, str(root)), status=status,
                        message='已停止核对，按当前仓库状态继续；没有撤销或重做任何提交和推送。')

    def apply(self, owner, project_id, data, cancelled, *, commit=False, push=True):
        required = {'operation_id', 'revision', 'push_revision'} | ({'message', 'include_unstaged'} if commit else set())
        if not isinstance(data, dict) or set(data) - {'new_branch'} != required:
            raise ValueError('推送仅接受操作标识和当前仓库版本；提交并推送还需提交说明与文件范围。')
        new_branch = data.get('new_branch')
        if 'new_branch' in data and (not isinstance(new_branch, str) or not new_branch):
            raise ValueError('新分支名称无效。')
        if not push and new_branch is None:
            raise ValueError('此操作需要新分支。')
        operation_id = self._id(data['operation_id'])
        if commit and (type(data['include_unstaged']) is not bool or not isinstance(data['message'], str)
                       or not data['message'].strip() or len(data['message']) > 4000 or '\0' in data['message']):
            raise ValueError('请填写有效的提交说明和文件范围。')
        root = self.workspace.root(owner, project_id)
        fingerprint = hashlib.sha256(json.dumps([commit, push, data], sort_keys=True).encode()).hexdigest()
        key = (owner, str(root), project_id, operation_id)
        with self._guard:
            if self._closed:
                raise WorkspaceConflict('服务正在关闭，不能开始推送。')
            previous = self._receipts.get(key)
            if previous is not None:
                if previous['fingerprint'] is not None and previous['fingerprint'] != fingerprint:
                    raise WorkspaceConflict('同一推送标识不能用于另一项操作。')
                return dict(deepcopy(previous['result']), recoverable=previous['result']['state']=='unknown'
                            and previous['done'].is_set() and previous.get('lease') is None)
            if any(k[:2] == key[:2] and v.get('lease') is not None for k, v in self._receipts.items()):
                raise WorkspaceConflict('此前推送进程退出尚未确认，请先核对原操作回执。')
            # Keep unknown/running receipts; never evict an unresolved write.
            if len(self._receipts) >= 128:
                discard = next((k for k, v in self._receipts.items() if v['result']['state'] in ('completed', 'failed', 'cancelled')), None)
                if discard is None:
                    raise WorkspaceConflict('尚有推送结果未确认，请先核对已有操作。')
                del self._receipts[discard]
            record = {'fingerprint': fingerprint, 'cancelled': cancelled, 'done': threading.Event(), 'cleanup': threading.Lock(),
                      'result': dict(operation_id=operation_id, state='running',
                      commit=None, commit_state='not_started' if commit else 'not_applicable',
                      branch=new_branch, branch_state='not_started' if new_branch else 'not_applicable', message='正在准备推送…')}
            self._receipts[key] = record

        def update(**values):
            with self._guard:
                record['result'].update(values)

        locked = False
        lock = None
        pushing = False
        try:
            lock = self.workspace.lock(root)
            while not locked:
                if cancelled.is_set():
                    raise FetchSkipped()
                locked = lock.acquire(timeout=.1)
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，请重新打开项目。')
            self.workspace._check_git_revision(root, data['revision'])
            before = self._status(root) if new_branch is None else self._status(root, new_branch)
            if before.get('push_revision') != data['push_revision']:
                raise WorkspaceConflict('分支或远程配置已改变，请刷新后再推送。')
            if push and (not before['can_commit_push'] or not commit and not before['available']):
                raise ValueError(before['reason'])
            if cancelled.is_set():
                raise FetchSkipped()
            revision = data['revision']
            if new_branch is not None:
                # Checkout acquires service/manager/repository locks in their original order.
                # Release this read lock first, then revalidate every bound input after checkout.
                lock.release(); locked = False
                checkout = self.workspace.git_create_checkout_branch(owner, project_id, new_branch, revision,
                    _expected_root=root, _cancel=cancelled,
                    _on_start=lambda: update(branch_state='running', message='正在创建并切换到新分支…'))
                update(branch_state='completed', message='新分支已创建，原修改已保留。')
                while not locked:
                    if cancelled.is_set():
                        raise FetchSkipped()
                    locked = lock.acquire(timeout=.1)
                if self.workspace.root(owner, project_id) != root:
                    raise WorkspaceConflict('项目目录已改变，未继续提交或推送。')
                selected = self._status(root)
                if (selected['branch'] != new_branch or selected.get('head') != before.get('head')
                        or selected.get('push_revision') != before.get('push_revision')
                        or selected['revision'] != checkout['status']['revision']):
                    raise WorkspaceConflict('新分支创建后的仓库或推送目标已改变，未继续操作。')
                revision = selected['revision']
                if cancelled.is_set():
                    raise FetchSkipped()
            if commit:
                update(commit_state='running', message='正在创建本地提交…')
                created = self.workspace.git_commit(owner, project_id, data['message'], revision, data['include_unstaged'], _expected_root=root)
                update(commit=created['commit'], commit_state='completed', message='本地提交已完成，正在准备推送…')
            if not push:
                update(state='completed', message='已在新分支创建本地提交。' if commit else '已创建并切换到新分支，原修改已保留。')
                return self.receipt(owner, project_id, operation_id)
            if cancelled.is_set():
                raise FetchSkipped()
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，未继续推送。')
            after = self._status(root)
            if (after['branch'], after.get('destination_revision')) != (before['branch'], before.get('destination_revision')):
                raise WorkspaceConflict('提交后推送目标发生变化，请检查远程配置。')
            if not after['available']:
                raise ValueError(after['reason'])
            args = ['push', '--porcelain']
            if not after['upstream']:
                args.append('--set-upstream')
            args += ['--', after['remote']]
            if not after['upstream']:
                args.append('HEAD:' + after['target'])
            pushing = True
            update(message='正在推送…')
            output = self.workspace._git(root, args, check=False, _cancel=cancelled)
            if output.returncode:
                error = (output.stdout + output.stderr).decode('utf-8', errors='replace').lower()
                reason = ('远程拒绝了推送：请先获取并处理远程更新。' if any(s in error for s in ('non-fast-forward', 'fetch first', '[rejected]'))
                          else '远程认证失败，请在本地 Git 中完成登录后再推送。' if any(s in error for s in ('authentication', 'permission denied', 'could not read username', '403', '401'))
                          else '推送未能确认，请检查远程分支和网络。')
                # A transport failure can happen after the remote accepted data.
                partial = after['destinations'] > 1
                update(state='failed' if not partial and ('远程拒绝' in reason or '认证失败' in reason) else 'unknown',
                       message='部分推送目标可能已成功，请逐一核对；不会自动重试。' if partial else reason)
            else:
                update(state='completed', message='推送成功。')
        except FetchExitUnknown as error:
            with self._guard:
                record['lease'] = error.lease
            update(state='unknown', message='推送进程退出尚未确认，请检查远程分支；不会自动重试。')
        except FetchSkipped:
            update(state='unknown' if pushing else 'cancelled', message='推送已停止，远程结果待核对。' if pushing else '已取消，未开始推送。')
        except WorkspaceConflict as error:
            uncertain_branch = record['result']['branch_state'] == 'running'
            update(state='unknown' if uncertain_branch else 'cancelled' if cancelled.is_set() else 'failed',
                   branch_state='unknown' if uncertain_branch else record['result']['branch_state'], message=str(error))
            if new_branch is None and (record['result']['commit_state'] == 'not_started' or not commit and not pushing):
                raise
        except Exception as error:
            uncertain_commit = record['result']['commit_state'] == 'running'
            uncertain_branch = record['result']['branch_state'] == 'running'
            update(state='unknown' if pushing or uncertain_commit or uncertain_branch else 'failed',
                   branch_state='unknown' if uncertain_branch else record['result']['branch_state'],
                   commit_state='unknown' if uncertain_commit else record['result']['commit_state'],
                   message='推送结果未确认，请检查远程分支；不会自动重试。' if pushing else
                           '本地提交结果未确认，请检查提交历史，不要重复提交。' if uncertain_commit else
                           '新分支结果未确认，请检查当前分支；不会重复创建或提交。' if uncertain_branch else str(error))
        finally:
            if locked:
                lock.release()
            record['done'].set()
        if record['result']['commit_state'] == 'completed' and record['result']['state'] != 'completed':
            update(message='本地提交已成功（' + record['result']['commit'][:8] + '）。' + record['result']['message'] + ' 后续只需推送，不要重复提交。')
        if record['result']['branch_state'] == 'completed' and record['result']['state'] != 'completed':
            update(message='新分支 ' + new_branch + ' 已创建。' + record['result']['message'])
        return self.receipt(owner, project_id, operation_id)
