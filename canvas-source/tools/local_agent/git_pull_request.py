"""Explicit PR creation stages, using the existing owned Git/process lifecycle."""
from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import os
import re
import shutil
import tempfile
import threading
import uuid
from urllib.parse import urlencode, urlsplit
from pathlib import Path

from .git_push import GitPush
from .managed_worktree_fetch import FetchExitUnknown, FetchSkipped, run
from .workspace import WorkspaceConflict


def repository_url(value):
    """Return a credential-free HTTPS identity, never an arbitrary CLI argument."""
    value = value.strip()
    if re.fullmatch(r'[^/@:]+@[^/:]+:.+', value):
        host, path = value.split('@', 1)[1].split(':', 1)
    else:
        parsed = urlsplit(value)
        if parsed.scheme not in ('https', 'http', 'ssh') or parsed.query or parsed.fragment:
            raise ValueError('远程地址不支持创建 PR。')
        if parsed.port is not None and parsed.port != {'https':443,'http':80,'ssh':22}[parsed.scheme]:
            raise ValueError('此远程服务端口尚未支持创建 PR，请在远程网站操作。')
        host, path = parsed.hostname or '', parsed.path.lstrip('/')
    path = path.rstrip('/').removesuffix('.git')
    if not re.fullmatch(r'[A-Za-z0-9.-]+', host) or not re.fullmatch(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+', path) or any(part in ('.','..') for part in path.split('/')):
        raise ValueError('远程仓库地址无效。')
    return dict(host=host.lower(), path=path, url='https://' + host.lower() + '/' + path)


class GitPullRequest(GitPush):
    """PR receipts use the same cancel/retained-Job/close rules as Git push."""
    def __init__(self, workspace, push):
        super().__init__(workspace)
        self.push = push

    def _close_lease(self, record, *, deadline=None):
        super()._close_lease(record, deadline=deadline)
        path = record.get('body_file')
        if path is not None:
            path.unlink(missing_ok=True)
            record.pop('body_file', None)

    def _record(self, key, fingerprint, cancelled):
        with self._guard:
            if self._closed:
                raise WorkspaceConflict('服务正在关闭，不能开始 PR 操作。')
            previous = self._receipts.get(key)
            if previous is not None:
                if previous['fingerprint'] is not None and previous['fingerprint'] != fingerprint:
                    raise WorkspaceConflict('原操作标识不能用于另一项 PR。')
                return previous, False
            if any(k[:2] == key[:2] and v.get('lease') is not None for k, v in self._receipts.items()):
                raise WorkspaceConflict('此前进程退出尚未确认，请先核对原操作。')
            if len(self._receipts) >= 128:
                discard = next((k for k, v in self._receipts.items() if v['done'].is_set()
                                and v['result']['state'] in ('completed', 'failed', 'cancelled') and not v.get('lease')), None)
                if discard is None:
                    raise WorkspaceConflict('待核对操作过多，请先核对已有操作。')
                del self._receipts[discard]
            record = dict(fingerprint=fingerprint, cancelled=cancelled, done=threading.Event(), cleanup=threading.Lock(),
                          result=dict(operation_id=key[-1], state='running', stage='checking', commit=None,
                                      commit_state='not_started', push_state='not_started', pr_state='not_started',
                                      url=None, message='正在检查 PR 条件…'))
            self._receipts[key] = record
            return record, True

    def _cli(self, root, args, record, *, timeout=10):
        executable = shutil.which('gh')
        if not executable:
            raise ValueError('未安装 GitHub CLI（gh），请安装后再创建 PR。')
        env = dict(os.environ, GH_PROMPT_DISABLED='1', GIT_TERMINAL_PROMPT='0', GCM_INTERACTIVE='never',
                   GH_PAGER='cat', PAGER='cat', GH_NO_UPDATE_NOTIFIER='1', GH_NO_EXTENSION_UPDATE_NOTIFIER='1')
        try:
            return run([executable, *args], cwd=root, env=env, timeout=timeout, cancel=record['cancelled'])
        except FetchExitUnknown as error:
            with self._guard:
                record['lease'] = error.lease
                record['result'].update(state='unknown', message='PR 进程退出尚未确认，请核对原操作；不会自动重试。')
            raise

    def _json(self, root, args, record):
        output = self._cli(root, args, record)
        if output.returncode:
            raise ValueError('无法读取 GitHub 仓库或 PR 状态，请检查权限和连接。')
        try:
            return json.loads(output.stdout)
        except (ValueError, UnicodeError):
            raise ValueError('GitHub CLI 返回了无效状态。') from None

    def _targets(self, root, primary, branch):
        targets = []
        def configured(name):
            value = self._text(root, ['remote', 'get-url', name], check=False)
            if not value:
                return None
            try:
                repository = repository_url(value)
            except ValueError:
                return None
            return repository if repository['host'] == primary['host'] and len(repository['path'].split('/')) == 2 else None
        origin, upstream = configured('origin'), configured('upstream')
        if origin and upstream and origin['url'].casefold() != upstream['url'].casefold():
            targets.append(dict(repository=upstream['url'], head=origin['path'].split('/')[0] + ':' + branch,
                                source_repository=origin['url']))
        if origin:
            targets.append(dict(repository=origin['url'], head=branch, source_repository=None))
        if not any(target['repository'].casefold() == primary['url'].casefold() for target in targets):
            targets.append(dict(repository=primary['url'], head=branch, source_repository=None))
        return targets

    def _discover(self, root, record, targets, branch):
        merged = None
        for target in targets:
            existing = self._json(root, ['pr', 'list', '--repo', target['repository'], '--head', target['head'],
                                        '--author', '@me', '--state', 'all', '--json', 'number,url,state,headRefName'], record)
            if not isinstance(existing, list) or any(not isinstance(item, dict)
                    or type(item.get('number')) is not int
                    or any(not isinstance(item.get(field), str) for field in ('url', 'state', 'headRefName'))
                    for item in existing):
                raise ValueError('GitHub PR 状态无效。')
            matching = [item for item in existing if item['headRefName'] == branch]
            selected = next((item for item in matching if item['state'].upper() == 'OPEN'), None)
            if selected is None:
                selected = next((item for item in matching if item['state'].upper() == 'MERGED'), None)
            if selected is None:
                continue
            url = self._created_url(selected['url'], target['repository'])
            if str(selected['number']) != url.rsplit('/', 1)[1]:
                raise ValueError('GitHub PR 编号与地址不一致。')
            result = dict(url=url, state=selected['state'].upper(), repository=target['repository'])
            if result['state'] == 'OPEN':
                return result
            if merged is None:
                merged = result
        return merged

    def _preview(self, root, record, new_branch=None, *, discover=True):
        push = self.push._status(root) if new_branch is None else self.push._status(root, new_branch)
        state = dict(available=False, reason=push['reason'], push=push, provider=None, head=push['branch'],
                     base=None, repository=None, existing_url=None, view_url=None, view_state=None,
                     view_repository=None,
                     has_open_pr=False, can_view_summary=True,
                     can_open_browser=callable(getattr(os, 'startfile', None)))
        if not push['branch'] or not push.get('remote') or not push.get('head'):
            return state
        if push['remote'] == '.':
            state['reason'] = '本地上游没有远程 PR 服务。'
            return state
        repo = repository_url(self._text(root, ['remote', 'get-url', push['remote']]))
        state.update(repository=repo['url'], provider='gitlab-form' if repo['host'] == 'gitlab.com' else 'github')
        if state['provider'] == 'gitlab-form':
            reference = self._text(root, ['symbolic-ref', '-q', 'refs/remotes/' + push['remote'] + '/HEAD'], check=False)
            base = reference.removeprefix('refs/remotes/' + push['remote'] + '/') if reference else ''
            state.update(base=base or None)
        else:
            auth = self._cli(root, ['auth', 'status', '--active', '--hostname', repo['host']], record)
            if auth.returncode and b'unknown flag: --active' in auth.stderr:
                auth = self._cli(root, ['auth', 'status', '--hostname', repo['host']], record)
            if auth.returncode:
                state['reason'] = 'GitHub CLI 尚未登录此服务，请先在本地完成 gh auth login。'
                return state
            info = self._json(root, ['repo', 'view', repo['url'], '--json', 'url,defaultBranchRef'], record)
            canonical = repository_url(info.get('url', '')) if isinstance(info, dict) else None
            if canonical is None or canonical['host'] != repo['host'] or canonical['path'].casefold() != repo['path'].casefold():
                raise WorkspaceConflict('GitHub 仓库身份已改变，请刷新。')
            repo = canonical
            state['repository'] = repo['url']
            state['base'] = (info.get('defaultBranchRef') or {}).get('name')
            selected = self._discover(root, record, self._targets(root, repo, push['branch']), push['branch']) if discover else None
            if selected is not None:
                url = selected['url']
                state.update(view_url=url, view_state=selected['state'], view_repository=selected['repository'],
                             has_open_pr=selected['state'] == 'OPEN')
                if state['has_open_pr']:
                    state['existing_url'] = url
                    state['reason'] = '当前分支已有 PR，请打开已有 PR。'
                    return state
        if not state['base']:
            state['reason'] = '未找到默认目标分支，请先设置远程默认分支。'
            return state
        self.workspace._branch_name(root, state['base'])
        if state['base'] == state['head']:
            state['reason'] = '当前是默认分支，请先用分支入口创建并切换到工作分支。'
            return state
        identity = [str(root), repo['url'], state['provider'], state['head'], state['base'], push['push_revision']]
        state.update(available=True, reason='', pr_revision=hashlib.sha256(json.dumps(identity).encode()).hexdigest())
        return state

    def branch_status(self, owner, project_id, new_branch, cancelled):
        return self.status(owner, project_id, cancelled, new_branch)

    def status(self, owner, project_id, cancelled, new_branch=None):
        return self._read(owner, project_id, cancelled, new_branch=new_branch)

    def view(self, owner, project_id, data, cancelled):
        return self._read(owner, project_id, cancelled, display=data)

    def open_browser(self, owner, project_id, data, cancelled):
        return self._read(owner, project_id, cancelled, display=data, external=True)

    def _read(self, owner, project_id, cancelled, *, new_branch=None, display=None, external=False):
        root = self._root(owner, project_id, display['expected_root']) if display is not None else self.workspace.root(owner, project_id)
        key = (owner, str(root), project_id, 'read-' + uuid.uuid4().hex)
        record, _ = self._record(key, 'read', cancelled)
        try:
            with self.workspace.lock(root):
                if self.workspace.root(owner, project_id) != root:
                    raise WorkspaceConflict('项目目录已改变。')
                state = self._preview(root, record, discover=display is None) if new_branch is None else self._preview(root, record, new_branch)
                if display is None:
                    return state
                if state['head'] != display['head'] or not state['repository']:
                    raise WorkspaceConflict('当前分支或 PR 已变化，请重新打开。')
                if state['provider'] == 'gitlab-form':
                    saved = self.receipt(owner, project_id, display['operation_id'], str(root)) if display.get('operation_id') else {}
                    url = saved.get('url')
                    if (not external or saved.get('pr_state') != 'form_ready' or not isinstance(url, str)
                            or url != display['url'] or not url.startswith(state['repository'] + '/-/merge_requests/new?')):
                        raise WorkspaceConflict('请从已核对的回执打开 GitLab 表单。')
                else:
                    targets = self._targets(root, repository_url(state['repository']), display['head'])
                    target = next((target for target in targets if isinstance(display['url'], str)
                                   and re.fullmatch(re.escape(target['repository']) + r'/pull/[1-9][0-9]*', display['url'])), None)
                    if target is None:
                        raise WorkspaceConflict('PR 不属于当前已配置的远程仓库，请刷新。')
                    url = self._created_url(display['url'], target['repository'])
                    fields = 'url,number,title,state,isDraft,baseRefName,headRefName,body'
                    query_fields = fields + (',headRepositoryOwner,headRepository' if target['source_repository'] else '')
                    details = self._json(root, ['pr', 'view', url, '--repo', target['repository'], '--json', query_fields], record)
                    if (not isinstance(details, dict) or details.get('url') != url
                            or type(details.get('number')) is not int or str(details['number']) != url.rsplit('/', 1)[1]
                            or details.get('headRefName') != display['head'] or type(details.get('isDraft')) is not bool
                            or details.get('state') not in ('OPEN', 'CLOSED', 'MERGED')
                            or any(not isinstance(details.get(field), str) for field in ('title', 'baseRefName', 'body'))):
                        raise WorkspaceConflict('未能核对 PR 详情，请刷新后再查看。')
                    if target['source_repository']:
                        source = repository_url(target['source_repository'])['path'].split('/')
                        head_owner, head_repository = details.get('headRepositoryOwner'), details.get('headRepository')
                        if (not isinstance(head_owner, dict) or not isinstance(head_repository, dict)
                                or not isinstance(head_owner.get('login'), str) or not isinstance(head_repository.get('name'), str)
                                or head_owner['login'].casefold() != source[0].casefold()
                                or head_repository['name'].casefold() != source[1].casefold()):
                            raise WorkspaceConflict('PR 来源仓库已变化，未能核对当前 fork。')
                if cancelled.is_set():
                    raise FetchSkipped()
                if (self.workspace.root(owner, project_id) != root
                        or self._text(root, ['symbolic-ref', '--short', 'HEAD']) != display['head']
                        or repository_url(self._text(root, ['remote', 'get-url', state['push']['remote']]))['url'].casefold()
                            != state['repository'].casefold()):
                    raise WorkspaceConflict('项目、分支或远程仓库已变化，请重新打开。')
                if state['provider'] != 'gitlab-form' and self._targets(root, repository_url(state['repository']), display['head']) != targets:
                    raise WorkspaceConflict('PR 候选远程仓库已变化，请重新打开。')
                if external:
                    if not callable(getattr(os, 'startfile', None)):
                        raise ValueError('当前系统不支持打开默认浏览器。')
                    os.startfile(url, 'open')
                    return {'opened': True}
                return {field: details[field] for field in fields.split(',')}
        finally:
            record['done'].set()
            with self._guard:
                if not record.get('lease'):
                    self._receipts.pop(key, None)

    @staticmethod
    def _created_url(value, repository):
        if not isinstance(value, str) or not re.fullmatch(re.escape(repository) + r'/pull/[1-9][0-9]*', value.strip()):
            raise ValueError('尚未确认 PR 地址，请检查远程网站后再继续。')
        return value.strip()

    def receipt(self, owner, project_id, operation_id, expected_root=None):
        result = super().receipt(owner, project_id, operation_id, expected_root)
        if result.get('push_operation_id') and result['push_state'] in ('running', 'unknown'):
            child = self.push.receipt(owner, project_id, result['push_operation_id'], expected_root)
            result['recoverable'] = result.get('recoverable', False) and child.get('recoverable', False)
            result.update(commit_state=child['commit_state'], commit=child['commit'], push_state=child['state'])
            if result.get('branch'):
                result.update(branch_state=child.get('branch_state', 'unknown'))
        if 'pr_state' not in result:
            result.update(pr_state='unknown', message='原 PR 操作回执不可用，请先检查本地提交及远程 PR；不会重新创建。')
        return result

    def abandon(self, owner, project_id, operation_id, expected_root=None):
        current = self.receipt(owner, project_id, operation_id, expected_root)
        if not current.get('recoverable'):
            raise WorkspaceConflict('PR 或其推送仍在进行或清理尚未确认，不能停止核对。')
        result = super().abandon(owner, project_id, operation_id, expected_root)
        result['message'] = '已停止核对，原 PR 结果仍未知；没有撤销或重做提交、推送或 PR。'
        return result

    def apply(self, owner, project_id, value, cancelled):
        keys = {'operation_id', 'revision', 'pr_revision', 'action', 'title', 'body', 'is_draft', 'message', 'include_unstaged'}
        if not isinstance(value, dict) or set(value) - {'new_branch'} != keys:
            raise ValueError('PR 参数无效。')
        for name, limit in [('revision', 128), ('pr_revision', 128), ('title', 256), ('body', 16000), ('message', 4000)]:
            if not isinstance(value[name], str) or len(value[name]) > limit or '\0' in value[name]:
                raise ValueError('PR 文本或仓库版本无效。')
        if value['action'] not in ('create', 'push', 'commit-push') or type(value['is_draft']) is not bool or type(value['include_unstaged']) is not bool:
            raise ValueError('PR 操作阶段无效。')
        if value['action'] == 'commit-push' and not value['message'].strip():
            raise ValueError('请先填写或生成提交说明。')
        new_branch = value.get('new_branch')
        if 'new_branch' in value and (not isinstance(new_branch, str) or not new_branch or value['action'] == 'create'):
            raise ValueError('新分支需要先推送，再创建 PR。')
        identity = self._id(value['operation_id'])
        root = self.workspace.root(owner, project_id)
        key = (owner, str(root), project_id, identity)
        record, fresh = self._record(key, hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest(), cancelled)
        if not fresh:
            return self.receipt(owner, project_id, identity, str(root))
        def update(**fields):
            with self._guard:
                record['result'].update(fields)
        if new_branch is not None:
            update(branch=new_branch, branch_state='not_started')
        lock = self.workspace.lock(root)
        locked = creating = False
        try:
            while not locked:
                if cancelled.is_set():
                    raise FetchSkipped()
                locked = lock.acquire(timeout=.1)
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变。')
            self.workspace._check_git_revision(root, value['revision'])
            before = self._preview(root, record) if new_branch is None else self._preview(root, record, new_branch)
            if not before['available']:
                raise ValueError(before['reason'])
            if before['pr_revision'] != value['pr_revision']:
                raise WorkspaceConflict('PR 分支或目标已改变，请刷新后重试。')
            if cancelled.is_set():
                raise FetchSkipped()
            if value['action'] != 'create':
                update(stage='commit-push' if value['action'] == 'commit-push' else 'push', message='正在完成 PR 前的提交和推送…')
                data = dict(operation_id='pr-push-' + hashlib.sha256(identity.encode()).hexdigest(),
                            revision=value['revision'], push_revision=before['push']['push_revision'])
                if value['action'] == 'commit-push':
                    data.update(message=value['message'], include_unstaged=value['include_unstaged'])
                update(push_operation_id=data['operation_id'], push_state='running',
                       commit_state='running' if value['action'] == 'commit-push' else 'not_applicable')
                if new_branch is not None:
                    data['new_branch'] = new_branch
                    # The child checkout must take service/manager before the repository lock.
                    lock.release(); locked = False
                pushed = self.push.apply(owner, project_id, data, cancelled, commit=value['action'] == 'commit-push')
                if new_branch is not None:
                    update(branch_state=pushed.get('branch_state', 'unknown'))
                update(commit=pushed['commit'], commit_state=pushed['commit_state'], push_state=pushed['state'], push_operation_id=data['operation_id'])
                if pushed['state'] != 'completed':
                    update(state=pushed['state'], message=pushed['message'] + ' 尚未创建 PR。')
                    return self.receipt(owner, project_id, identity, str(root))
            elif not before['push']['upstream'] or before['push']['ahead'] != 0:
                raise ValueError('请先推送当前分支，再创建 PR。')
            while not locked:
                if cancelled.is_set():
                    raise FetchSkipped()
                locked = lock.acquire(timeout=.1)
            if cancelled.is_set():
                raise FetchSkipped()
            after = self._preview(root, record)
            if not after['available'] or any(before[name] != after[name] for name in ('repository', 'head', 'base', 'provider')):
                raise WorkspaceConflict(after['reason'] or '提交推送后 PR 目标发生变化，未创建 PR。')
            if self.workspace.root(owner, project_id) != root:
                raise WorkspaceConflict('项目目录已改变，未创建 PR。')
            title = value['title'] if value['title'].strip() else self._text(root, ['log', '-1', '--pretty=%s']) or after['head']
            body = value['body'] if value['body'].strip() else self._text(root, ['log', '-1', '--pretty=%b'])
            if cancelled.is_set():
                raise FetchSkipped()
            if after['provider'] == 'gitlab-form':
                url = after['repository'] + '/-/merge_requests/new?' + urlencode({'merge_request[source_branch]': after['head'],
                       'merge_request[target_branch]': after['base'], 'merge_request[title]': title, 'merge_request[description]': body})
                update(state='completed', stage='form-ready', pr_state='form_ready', url=url,
                       message='MR 表单已准备，请打开 GitLab 检查并提交；尚未创建 MR。')
            else:
                descriptor, filename = tempfile.mkstemp(prefix='890-pr-body-', suffix='.txt')
                record['body_file'] = Path(filename)
                with os.fdopen(descriptor, 'w', encoding='utf8', newline='') as stream:
                    stream.write(body)
                args = ['pr', 'create', '--repo', after['repository'], '--head', after['head'], '--title', title,
                        '--base', after['base'], '--body-file', filename] + (['--draft'] if value['is_draft'] else [])
                creating = True
                update(stage='create-pr', pr_state='running', message='正在创建 PR…')
                output = self._cli(root, args, record, timeout=15)
                if output.returncode:
                    raise ValueError('PR 创建结果未确认，请先检查远程网站；不会自动重试。')
                text = (output.stdout + b'\n' + output.stderr).decode('utf8', errors='replace')
                matches = re.findall(re.escape(after['repository']) + r'/pull/[1-9][0-9]*\b', text)
                if len(set(matches)) != 1:
                    raise ValueError('PR 创建结果未确认，请先检查远程网站；不会自动重试。')
                update(state='completed', stage='completed', pr_state='completed', url=self._created_url(matches[0], after['repository']),
                       number=int(matches[0].rsplit('/', 1)[1]), message='PR 已创建。')
        except FetchSkipped:
            update(state='unknown' if creating else 'cancelled', pr_state='unknown' if creating else 'not_started',
                   message='已停止。创建结果待核对，不能重复创建。' if creating else '已停止后续阶段；已完成的提交或推送会保留。')
        except Exception as error:
            update(state='unknown' if creating or record.get('lease') else 'failed', pr_state='unknown' if creating else 'not_started',
                   message='PR 创建结果未确认，请检查远程网站；不会自动重试。' if creating else str(error))
        finally:
            if locked:
                lock.release()
            try:
                if not record.get('lease'):
                    self._close_lease(record)
            finally:
                record['done'].set()
        return self.receipt(owner, project_id, identity, str(root))
