"""Workspace routes share the local agent's existing same-origin token boundary."""
from __future__ import annotations

import asyncio
import threading
from urllib.parse import quote

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from .workspace import ProjectWorkspace, WorkspaceConflict
from .git_changes import GitChanges
from .git_hunks import GitHunks
from .git_revert import GitRevert
from .git_index_actions import GitIndexActions
from .terminal import TerminalSessions
from .review_suggestions import ReviewSuggestions, SuggestionsUnavailable
from .quick_open import QuickOpen, QuickOpenUnavailable
from .file_open_with import FileOpenWith


class _WorkspaceDownloadResponse(StreamingResponse):
    def __init__(self, source, *args, **kwargs):
        self.source = source
        super().__init__(*args, **kwargs)

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.source.close()


def install_workspace_routes(router, service, user, body, converted, *, writes=None):
    from .local_file_writes_http import save_response
    workspace = ProjectWorkspace(service)
    from .git_push import GitPush
    push_workflow = getattr(service, "workspace_push", None)
    if push_workflow is None:
        push_workflow = service.workspace_push = GitPush(workspace)
    from .git_pull_request import GitPullRequest
    pr_workflow = getattr(service, "workspace_pull_requests", None)
    if pr_workflow is None:
        pr_workflow = service.workspace_pull_requests = GitPullRequest(workspace, push_workflow)
    from .git_pull_request_message import install_pr_message_route
    install_pr_message_route(router, workspace, service, user, body, converted)
    from .git_commit_message import install_git_commit_message_routes
    install_git_commit_message_routes(router, workspace, service, user, body, converted)
    changes = GitChanges(workspace)
    hunks = GitHunks(workspace, changes)
    reverts = GitRevert(hunks)
    index_actions = GitIndexActions(hunks)
    suggestions = ReviewSuggestions(workspace)
    quick_open = QuickOpen(workspace)
    workspace.quick_open = quick_open
    @router.on_event('shutdown')
    async def close_quick_open():
        await asyncio.to_thread(quick_open.close)
    open_with = FileOpenWith(workspace)
    from .conversation_terminals import ConversationTerminals
    conversation_terminals = getattr(service, 'conversation_terminals', None)
    if conversation_terminals is None:
        terminals = TerminalSessions(getattr(service, "root", None) / "python" if getattr(service, "root", None) else None)
        conversation_terminals = ConversationTerminals(service, terminals)
        service.conversation_terminals = conversation_terminals
    else:
        terminals = conversation_terminals.registry
    prefix = "/projects/{project_id}/workspace"

    async def run(fn, *args):
        try:
            value = await asyncio.to_thread(fn, *args)
            return JSONResponse(value, headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None

    from .file_language_http import install_file_language_routes
    install_file_language_routes(router, workspace, user, body, run, writes=writes)

    async def suggest(request, project_id, method, *args):
        owner = user(request)
        allowed = {'query'} if method == 'files' else set()
        if any(key not in allowed for key in request.query_params):
            raise HTTPException(400, '候选查询参数无效。')
        cancelled = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(
            getattr(suggestions, method), owner, project_id, *args, cancelled=cancelled))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=0.1)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except SuggestionsUnavailable as error:
            raise HTTPException(503, str(error)) from None
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancelled.set()
            # The owned worker closes its process. Consume a late cancellation
            # failure without cancelling the thread future or leaking warnings.
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.get(prefix + '/file-search')
    async def file_search(request: Request, project_id: str, query: str = ''):
        return await suggest(request, project_id, 'files', query)

    @router.get(prefix + '/skills')
    async def project_skills(request: Request, project_id: str):
        return await suggest(request, project_id, 'skills')

    @router.get(prefix + '/roots')
    async def roots(request: Request, project_id: str):
        if request.query_params:
            raise HTTPException(400, '目录范围读取不接受路径参数。')
        return await run(workspace.roots, user(request), project_id)

    @router.post(prefix + '/reference')
    async def file_reference(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if (request.query_params or not isinstance(data, dict) or
                set(data) not in ({'path'}, {'path', 'root_id', 'expected_roots_revision'},
                                  {'path', 'root_id', 'expected_roots_revision', 'expected_root'})):
            raise HTTPException(400, '文件引用参数无效。')
        selection = [data.get(key) for key in ('expected_root', 'root_id', 'expected_roots_revision')] if 'root_id' in data else []
        return await run(workspace.reference, owner, project_id, data['path'], *selection)

    @router.get(prefix + '/text-search')
    @router.get(prefix + '/quick-open')
    async def quick_open_files(request: Request, project_id: str, query: str = '', expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        owner = user(request)
        text = request.url.path.endswith('/text-search')
        allowed = {'query', 'expected_root', 'root_id', 'expected_roots_revision'}
        if text:
            allowed.add('file_mask')
        if (any(key not in allowed for key in request.query_params) or
                any(len(request.query_params.getlist(key)) != 1 for key in request.query_params)):
            raise HTTPException(400, '文件查询参数无效。')
        cancelled = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(
            quick_open.files, owner, project_id, query, expected_root, cancelled,
            *([root_id, expected_roots_revision] if root_id is not None or expected_roots_revision is not None else []),
            **({'text': True, 'file_mask': request.query_params.get('file_mask', '')} if text else {})))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except QuickOpenUnavailable as error:
            raise HTTPException(503, str(error)) from None
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancelled.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.post(prefix + '/quick-open/recent')
    async def quick_open_recent(request: Request, project_id: str):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '最近打开记录不接受查询参数。')
        return await run(quick_open.record_open, owner, project_id, await body(request))

    @router.get(prefix + "/tree")
    async def tree(request: Request, project_id: str, path: str = "", offset: int = 0, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        return await run(workspace.tree, user(request), project_id, path, offset, expected_root,
            *([root_id, expected_roots_revision] if root_id is not None or expected_roots_revision is not None else []))

    @router.get(prefix + '/git/review-context')
    async def review_context(request: Request, project_id: str):
        from .code_review_git import context
        if request.query_params:
            raise HTTPException(400, '审查上下文不接受查询参数。')
        return await run(context, workspace, user(request), project_id)

    @router.get(prefix + "/file")
    async def read(request: Request, project_id: str, path: str, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        return await run(workspace.read, user(request), project_id, path, expected_root,
            *([root_id, expected_roots_revision] if root_id is not None or expected_roots_revision is not None else []))

    @router.post(prefix + "/new-document")
    async def new_document(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if not isinstance(data, dict) or set(data) != {'name', 'expected_root'} or not data['expected_root']:
            raise HTTPException(400, '请选择保存文件的项目。')
        return await run(workspace.new_document, owner, project_id, data['name'], data['expected_root'])

    @router.get(prefix + "/presentation-preview")
    async def slides(request: Request, project_id: str, path: str, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        from .presentation_preview import preview
        owner = user(request)
        if not path.lower().endswith('.pptx'):
            raise HTTPException(400, '请选择 PPTX 文件。')
        def convert():
            source, _ = workspace.download(owner, project_id, path, expected_root, root_id, expected_roots_revision)
            return preview(source)
        try:
            return Response(await asyncio.to_thread(convert), media_type='application/pdf', headers={'Cache-Control':'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.get(prefix + '/office-preview')
    async def office_document(request: Request, project_id: str, path: str, sheet: int = 0, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        from .office_preview import preview
        owner = user(request)
        def read_document():
            source, _ = workspace.download(owner, project_id, path, expected_root, root_id, expected_roots_revision)
            return preview(source, path, sheet)
        try:
            return JSONResponse(await asyncio.to_thread(read_document), headers={'Cache-Control': 'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.get(prefix + "/download")
    async def download(request: Request, project_id: str, path: str, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None):
        owner = user(request)
        selection = [expected_root, root_id, expected_roots_revision] if any(value is not None for value in (expected_root, root_id, expected_roots_revision)) else []
        opening = asyncio.create_task(asyncio.to_thread(workspace.download, owner, project_id, path, *selection))
        try:
            source, info = await asyncio.shield(opening)
        except asyncio.CancelledError:
            def close_when_ready(task):
                if not task.cancelled() and task.exception() is None:
                    task.result()[0].close()
            opening.add_done_callback(close_when_ready)
            raise
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None
        def chunks():
            try:
                remaining = info["size"]
                while remaining:
                    data = source.read(min(65536, remaining))
                    if not data:
                        raise OSError("文件在下载期间发生变化，请重新下载。")
                    remaining -= len(data)
                    yield data
            finally:
                source.close()
        return _WorkspaceDownloadResponse(source, chunks(), media_type="application/octet-stream",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                     "Content-Length": str(info["size"]),
                     "Content-Disposition": "attachment; filename*=UTF-8''" + quote(info["name"], safe=""),
                     **({'X-Workspace-Root-Id': info['root_id'], 'X-Workspace-Roots-Revision': info['roots_revision'],
                         'X-Workspace-Root': quote(info['root'], safe='')} if 'root_id' in info else {})})

    @router.post(prefix + "/open")
    async def open_default(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        selection = [data.get(key) for key in ('expected_root', 'root_id', 'expected_roots_revision')] if any(key in data for key in ('expected_root', 'root_id', 'expected_roots_revision')) else []
        return await run(workspace.open_default, owner, project_id, data.get('path'), *selection)

    @router.get(prefix + '/open-targets')
    async def open_targets(request: Request, project_id: str, path: str, expected_root: str | None = None, root_id: str | None = None, expected_roots_revision: str | None = None, entry_kind: str = 'file'):
        owner = user(request)
        if (entry_kind not in ('file','directory') or any(key not in {'path', 'expected_root', 'root_id', 'expected_roots_revision', 'entry_kind'} for key in request.query_params) or
                any(len(request.query_params.getlist(key)) != 1 for key in request.query_params)):
            raise HTTPException(400, '应用列表仅接受一个文件路径')
        selection = [expected_root, root_id, expected_roots_revision] if any(value is not None for value in (expected_root, root_id, expected_roots_revision)) else []
        if entry_kind == 'directory':
            selection = [expected_root, root_id, expected_roots_revision, entry_kind]
        return await run(open_with.targets, owner, project_id, path, *selection)

    @router.get('/open-targets')
    async def global_open_targets(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '全局应用列表不接受路径参数')
        return await run(open_with.global_targets, owner)

    @router.get('/custom-file-handlers/config')
    async def custom_config(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '桌面配置不接受路径参数')
        return await run(open_with.read_config, owner)

    @router.put('/custom-file-handlers/config')
    async def save_custom_config(request: Request):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '桌面配置不接受路径参数')
        return await run(open_with.write_config, owner, data)

    @router.post('/custom-file-handlers/config/open')
    async def open_custom_config(request: Request):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '桌面配置不接受路径参数')
        return await run(open_with.open_config, owner, data)

    @router.put('/open-target-preference')
    async def global_open_preference(request: Request):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '默认打开应用不接受查询参数')
        return await run(open_with.set_global, owner, data)

    @router.post(prefix + '/show-folder')
    async def show_project_folder(request: Request, project_id: str):
        owner = user(request)
        data = await body(request)
        def show():
            import os
            from .file_open_with import _directory_grant
            directory = workspace.root(owner, project_id)
            if set(data) != {'expected_root'} or os.path.normcase(str(directory)) != os.path.normcase(str(data['expected_root'])):
                raise WorkspaceConflict('项目文件夹已改变，请重新打开菜单。')
            with _directory_grant(directory):
                os.startfile(str(directory), 'open')
            return {'opened': True}
        return await run(show)

    @router.get(prefix + '/open-in-targets')
    async def workspace_open_targets(request: Request, project_id: str):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '项目应用列表不接受路径参数')
        return await run(open_with.workspace_targets, owner, project_id)

    @router.post(prefix + '/open-in')
    async def workspace_open_in(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '打开项目不接受查询参数')
        return await run(open_with.open_workspace, owner, project_id, data)

    @router.post(prefix + '/open-with')
    async def open_in_target(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '打开文件不接受查询参数')
        return await run(open_with.open, owner, project_id, data)

    @router.put(prefix + "/file")
    async def save(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if 'write_request' in data:
            required = {'path', 'content', 'revision', 'write_request'}
            optional = {'expected_root', 'root_id', 'expected_roots_revision'}
            if not required <= set(data) or set(data) - required - optional:
                raise HTTPException(400, 'invalid_write_payload')
        selection = [data.get(key) for key in ('expected_root', 'root_id', 'expected_roots_revision')] if any(key in data for key in ('expected_root', 'root_id', 'expected_roots_revision')) else []
        return await save_response(writes, request, owner, data, run, workspace.save, owner, project_id, data.get("path"), data.get("content"), data.get("revision"), *selection)

    @router.get(prefix + "/git/status")
    async def status(request: Request, project_id: str, repository_only: bool = False):
        return await run(workspace.git_repository if repository_only else workspace.git_status, user(request), project_id)

    @router.get(prefix + "/git/diff")
    async def diff(request: Request, project_id: str, path: str = "", staged: bool = False,
                   mode: str | None = None, base_branch: str | None = None, commit: str | None = None,
                   context: int = 3, revision: str | None = None, file_revision: str | None = None):
        if mode is not None:
            return await run(hunks.preview, user(request), project_id, path, mode, base_branch, commit, context, revision, file_revision)
        return await run(workspace.git_diff, user(request), project_id, path, staged)

    @router.get(prefix + "/git/changes")
    async def changes_list(request: Request, project_id: str, mode: str = "uncommitted", base_branch: str | None = None,
                           commit: str | None = None, offset: int = 0, revision: str | None = None):
        return await run(changes.list, user(request), project_id, mode, base_branch, commit, offset, revision)

    @router.get(prefix + "/git/branches")
    async def branches(request: Request, project_id: str):
        return await run(workspace.git_branches, user(request), project_id)

    @router.get(prefix + "/git/context")
    async def full_context(request: Request, project_id: str, path: str, mode: str,
                           revision: str, file_revision: str, base_branch: str | None = None, commit: str | None = None):
        return await run(changes.context, user(request), project_id, path, mode, base_branch, commit, revision, file_revision)

    @router.post(prefix + "/git/revert/preview")
    async def revert_preview(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        common = {"scope", "mode", "revision"}
        allowed = common | ({"context"} if data.get("scope") == "section" else {"context", "path", "file_revision"})
        if data.get("scope") == "hunk":
            allowed.add("hunk_id")
        if not common <= set(data) or not set(data) <= allowed:
            raise HTTPException(400, "还原预览仅接受来源、范围与原始版本。")
        return await run(lambda: reverts.preview(owner, project_id, **data))

    @router.post(prefix + "/git/index-actions/preview")
    async def index_preview(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        required = {"scope", "mode", "revision"}
        if data.get("scope") != "section":
            required |= {"path", "file_revision"}
        if data.get("scope") == "hunk":
            required.add("hunk_id")
        if not required <= set(data) or not set(data) <= required | {"context"}:
            raise HTTPException(400, "暂存预览仅接受范围、来源及原始版本。")
        return await run(lambda: index_actions.preview(owner, project_id, **data))

    async def index_operation(request, project_id, method):
        owner, data = user(request), await body(request)
        allowed = [{"token", "idempotency_key"}] if method == index_actions.apply else [{"token", "idempotency_key"}, {"idempotency_key"}]
        if set(data) not in allowed or "token" in data and not isinstance(data["token"], str):
            raise HTTPException(400, "暂存操作仅接受预览凭据与操作标识。")
        return await run(method, owner, project_id, data.get("token"), data.get("idempotency_key"))

    @router.post(prefix + "/git/index-actions/apply")
    async def index_apply(request: Request, project_id: str):
        return await index_operation(request, project_id, index_actions.apply)

    @router.post(prefix + "/git/index-actions/check")
    async def index_check(request: Request, project_id: str):
        return await index_operation(request, project_id, index_actions.check)

    @router.post(prefix + "/git/index-actions/abandon")
    async def index_abandon(request: Request, project_id: str):
        return await index_operation(request, project_id, index_actions.abandon)

    @router.get(prefix + "/git/index-actions/receipts/{key}")
    async def index_receipt(request: Request, project_id: str, key: str):
        return await run(index_actions.receipt, user(request), project_id, key)

    @router.get(prefix + "/git/index-actions/pending")
    async def index_pending(request: Request, project_id: str):
        return await run(index_actions.pending, user(request), project_id)

    async def revert_operation(request, project_id, operation):
        owner, data = user(request), await body(request)
        allowed = [{"token", "idempotency_key", "confirmed"}] if operation == reverts.apply else [{"token", "idempotency_key"}, {"idempotency_key"}]
        if set(data) not in allowed or "token" in data and not isinstance(data["token"], str):
            raise HTTPException(400, "还原操作仅接受预览凭据、确认与操作标识。")
        args = (data.get("confirmed"),) if operation == reverts.apply else ()
        return await run(operation, owner, project_id, data.get("token"), data.get("idempotency_key"), *args)

    @router.post(prefix + "/git/revert/apply")
    async def revert_apply(request: Request, project_id: str):
        return await revert_operation(request, project_id, reverts.apply)

    @router.post(prefix + "/git/revert/check")
    async def revert_check(request: Request, project_id: str):
        return await revert_operation(request, project_id, reverts.check)

    @router.post(prefix + "/git/revert/abandon")
    async def revert_abandon(request: Request, project_id: str):
        return await revert_operation(request, project_id, reverts.abandon)

    @router.get(prefix + "/git/revert/receipts/{key}")
    async def revert_receipt(request: Request, project_id: str, key: str):
        return await run(reverts.receipt, user(request), project_id, key)

    @router.get(prefix + "/git/revert/pending")
    async def revert_pending(request: Request, project_id: str):
        return await run(reverts.pending, user(request), project_id)

    async def hunk_operation(request, project_id, method):
        owner, data = user(request), await body(request)
        allowed = [{"token", "idempotency_key"}] if method == hunks.apply else [{"token", "idempotency_key"}, {"idempotency_key"}]
        if set(data) not in allowed or "token" in data and not isinstance(data["token"], str):
            raise HTTPException(400, "差异块操作仅接受凭据与操作标识。")
        return await run(method, owner, project_id, data.get("token"), data.get("idempotency_key"))

    @router.post(prefix + "/git/hunks/apply")
    async def hunk_apply(request: Request, project_id: str):
        return await hunk_operation(request, project_id, hunks.apply)

    @router.post(prefix + "/git/hunks/check")
    async def hunk_check(request: Request, project_id: str):
        return await hunk_operation(request, project_id, hunks.check)

    @router.post(prefix + "/git/hunks/abandon")
    async def hunk_abandon(request: Request, project_id: str):
        return await hunk_operation(request, project_id, hunks.abandon)

    @router.get(prefix + "/git/hunks/receipts/{key}")
    async def hunk_receipt(request: Request, project_id: str, key: str):
        return await run(hunks.receipt, user(request), project_id, key)

    @router.get(prefix + "/git/hunks/pending")
    async def hunk_pending(request: Request, project_id: str):
        return await run(hunks.pending, user(request), project_id)

    @router.get(prefix + "/git/history")
    async def history(request: Request, project_id: str, limit: int = 30, offset: int = 0):
        return await run(workspace.git_history, user(request), project_id, limit, offset)

    async def branch_operation(request, project_id, method):
        owner, data = user(request), await body(request)
        if set(data) - {"name", "revision"}:
            raise HTTPException(400, "分支操作只接受名称和仓库版本")
        return await run(method, owner, project_id, data.get("name"), data.get("revision"))

    @router.post(prefix + "/git/branches")
    async def create_branch(request: Request, project_id: str):
        return await branch_operation(request, project_id, workspace.git_create_branch)

    @router.post(prefix + "/git/switch")
    async def switch_branch(request: Request, project_id: str):
        return await branch_operation(request, project_id, workspace.git_switch_branch)

    @router.post(prefix + "/git/stage")
    async def stage(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        return await run(workspace.git_change, owner, project_id, "stage", data.get("paths"), data.get("revision"))

    @router.post(prefix + "/git/unstage")
    async def unstage(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        return await run(workspace.git_change, owner, project_id, "unstage", data.get("paths"), data.get("revision"))

    @router.post(prefix + "/git/commit")
    async def commit(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        return await run(workspace.git_commit, owner, project_id, data.get("message"), data.get("revision"), data.get("include_unstaged", False))

    @router.get(prefix + '/git/push-status')
    async def push_status(request: Request, project_id: str):
        if request.query_params:
            if set(request.query_params) != {'new_branch'} or len(request.query_params.getlist('new_branch')) != 1 or not request.query_params['new_branch']:
                raise HTTPException(400, '仅接受一个新分支名称。')
            return await run(push_workflow.status, user(request), project_id, request.query_params['new_branch'])
        return await run(push_workflow.status, user(request), project_id)

    @router.get(prefix + '/git/push-result')
    async def push_result(request: Request, project_id: str, operation_id: str, expected_root: str):
        if set(request.query_params) != {'operation_id','expected_root'} or any(len(request.query_params.getlist(key)) != 1 for key in ('operation_id','expected_root')):
            raise HTTPException(400, '仅接受一个推送操作标识。')
        return await run(push_workflow.receipt, user(request), project_id, operation_id, expected_root)

    @router.post(prefix + '/git/push/abandon')
    async def abandon_push(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if request.query_params or set(data) != {'operation_id','expected_root'}:
            raise HTTPException(400, '停止核对仅接受原推送操作标识。')
        return await run(push_workflow.abandon, owner, project_id, data['operation_id'], data['expected_root'])

    async def push_operation(request, project_id, commit, *, push=True):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, '推送不接受查询参数。')
        if await request.is_disconnected():
            raise asyncio.CancelledError()
        cancelled = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(push_workflow.apply, owner, project_id, data, cancelled, commit=commit, **({} if push else {"push": False})))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.1)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancelled.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.post(prefix + '/git/push')
    async def push(request: Request, project_id: str):
        return await push_operation(request, project_id, False)

    @router.post(prefix + '/git/commit-and-push')
    async def commit_and_push(request: Request, project_id: str):
        return await push_operation(request, project_id, True)

    @router.post(prefix + '/git/create-checkout')
    async def create_checkout(request: Request, project_id: str):
        return await push_operation(request, project_id, False, push=False)

    @router.post(prefix + '/git/commit-new-branch')
    async def commit_new_branch(request: Request, project_id: str):
        return await push_operation(request, project_id, True, push=False)

    async def pr_operation(request, method, *args):
        if await request.is_disconnected():
            raise asyncio.CancelledError()
        cancelled = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(method, *args, cancelled))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.1)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={'Cache-Control':'no-store'})
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancelled.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.get(prefix + '/git/pr-status')
    async def pr_status(request: Request, project_id: str):
        owner = user(request)
        if request.query_params:
            if set(request.query_params) != {'new_branch'} or len(request.query_params.getlist('new_branch')) != 1 or not request.query_params['new_branch']:
                raise HTTPException(400, '仅接受一个新分支名称。')
            return await pr_operation(request, pr_workflow.branch_status, owner, project_id, request.query_params['new_branch'])
        return await pr_operation(request, pr_workflow.status, owner, project_id)

    @router.post(prefix + '/git/pr')
    async def create_pr(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if request.query_params:
            raise HTTPException(400, 'PR 创建不接受查询参数。')
        return await pr_operation(request, pr_workflow.apply, owner, project_id, data)

    async def display_pr(request, project_id, action):
        owner, data = user(request), await body(request)
        fields = {'expected_root', 'head', 'url'}
        if (request.query_params or set(data) not in (fields, fields | {'operation_id'})
                or any(not isinstance(value, str) or not value for value in data.values())):
            raise HTTPException(400, '请从当前项目中选择已核对的 PR。')
        return await pr_operation(request, action, owner, project_id, data)

    @router.post(prefix + '/git/pr/view')
    async def view_pr(request: Request, project_id: str):
        return await display_pr(request, project_id, pr_workflow.view)

    @router.post(prefix + '/git/pr/open-browser')
    async def open_pr_in_browser(request: Request, project_id: str):
        return await display_pr(request, project_id, pr_workflow.open_browser)

    @router.get(prefix + '/git/pr-result')
    async def pr_result(request: Request, project_id: str, operation_id: str, expected_root: str):
        owner = user(request)
        if set(request.query_params) != {'operation_id','expected_root'} or len(request.query_params.multi_items()) != 2:
            raise HTTPException(400, 'PR 核对仅接受原操作标识和目录。')
        return await run(pr_workflow.receipt, owner, project_id, operation_id, expected_root)

    @router.post(prefix + '/git/pr/abandon')
    async def abandon_pr(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        if request.query_params or set(data) != {'operation_id','expected_root'}:
            raise HTTPException(400, 'PR 停止核对仅接受原操作标识和目录。')
        return await run(pr_workflow.abandon, owner, project_id, data['operation_id'], data['expected_root'])

    async def terminal_call(request, project_id, fn, *args):
        owner = user(request)
        try:
            root = await asyncio.to_thread(workspace.root, owner, project_id)
        except Exception as error:
            raise converted(error) from None
        if fn == terminals.start:
            return await run(fn, owner, project_id, root, *args)
        return await run(fn, owner, project_id, *args)

    @router.get("/terminal-shells")
    async def terminal_shells(request: Request):
        user(request)
        return await run(terminals.shells)

    @router.get(prefix + "/terminals")
    async def terminal_list(request: Request, project_id: str):
        return await terminal_call(request, project_id, terminals.list)

    @router.post(prefix + "/terminals")
    async def terminal_start(request: Request, project_id: str):
        user(request)
        data = await body(request)
        return await terminal_call(request, project_id, terminals.start, data.get("cols", 100), data.get("rows", 28), data.get("shell", "powershell"))

    @router.get(prefix + "/terminals/{session_id}")
    async def terminal_read(request: Request, project_id: str, session_id: str, after_sequence: int = 0):
        return await terminal_call(request, project_id, terminals.read, session_id, after_sequence)

    @router.post(prefix + "/terminals/{session_id}/input")
    async def terminal_input(request: Request, project_id: str, session_id: str):
        user(request)
        data = await body(request)
        return await terminal_call(request, project_id, terminals.write, session_id, data.get("data"))

    @router.post(prefix + "/terminals/{session_id}/resize")
    async def terminal_resize(request: Request, project_id: str, session_id: str):
        user(request)
        data = await body(request)
        return await terminal_call(request, project_id, terminals.resize, session_id, data.get("cols"), data.get("rows"))

    @router.delete(prefix + "/terminals/{session_id}")
    async def terminal_stop(request: Request, project_id: str, session_id: str):
        return await terminal_call(request, project_id, terminals.stop, session_id)

    bound_prefix = '/conversations/{conversation_id}/workspace/terminals'
    from .local_environment_actions import LocalEnvironmentActions
    environment_actions = LocalEnvironmentActions(conversation_terminals)
    action_prefix = '/conversations/{conversation_id}/workspace/environment-actions'

    @router.get(action_prefix)
    async def conversation_environment_actions(request: Request, conversation_id: str):
        return await bound_request(request, conversation_id, environment_actions.list)

    @router.post(action_prefix + '/run')
    async def conversation_environment_action_run(request: Request, conversation_id: str):
        data = await terminal_body(request, ('operation_id', 'expected_registry_id', 'scope_revision',
            'config_path', 'config_revision', 'action_index', 'cols', 'rows', 'shell'),
            ('operation_id', 'expected_registry_id', 'scope_revision', 'config_path', 'config_revision', 'action_index'))
        return await bound_request(request, conversation_id, environment_actions.run, data)

    @router.post(action_prefix + '/setup')
    async def conversation_environment_setup_run(request: Request, conversation_id: str):
        data = await terminal_body(request, ('operation_id', 'expected_registry_id', 'scope_revision',
            'config_path', 'config_revision', 'cols', 'rows', 'shell'),
            ('operation_id', 'expected_registry_id', 'scope_revision', 'config_path', 'config_revision'))
        return await bound_request(request, conversation_id, environment_actions.run_setup, data)

    async def bound_request(request, conversation_id, method, *args):
        owner = user(request)
        allowed = {'after_sequence'} if method == conversation_terminals.read else set()
        if any(key not in allowed for key in request.query_params):
            raise HTTPException(400, '聊天终端查询参数无效。')
        return await run(method, owner, conversation_id, *args)

    async def terminal_body(request, allowed, required=()):
        user(request)
        data = await body(request)
        if set(data) - set(allowed) or set(required) - set(data):
            raise HTTPException(400, '聊天终端请求字段无效。')
        return data

    from .collaboration_http import install_routes as install_collaboration_routes
    install_collaboration_routes(router, service, bound_request, terminal_body)
    from .wsl_terminal_http import install_routes as install_wsl_terminal_routes
    install_wsl_terminal_routes(router, service, terminals, user, terminal_body, run)

    @router.get(bound_prefix)
    async def conversation_terminal_list(request: Request, conversation_id: str):
        return await bound_request(request, conversation_id, conversation_terminals.list)

    @router.post(bound_prefix)
    async def conversation_terminal_start(request: Request, conversation_id: str):
        data = await terminal_body(request, ('cols', 'rows', 'shell'))
        return await bound_request(request, conversation_id, conversation_terminals.start,
                                   data.get('cols', 100), data.get('rows', 28), data.get('shell', 'powershell'))

    @router.get(bound_prefix + '/{session_id}')
    async def conversation_terminal_read(request: Request, conversation_id: str, session_id: str, after_sequence: int = 0):
        return await bound_request(request, conversation_id, conversation_terminals.read, session_id, after_sequence)

    @router.post(bound_prefix + '/{session_id}/input')
    async def conversation_terminal_input(request: Request, conversation_id: str, session_id: str):
        data = await terminal_body(request, ('data',), ('data',))
        return await bound_request(request, conversation_id, conversation_terminals.write, session_id, data['data'])

    @router.post(bound_prefix + '/{session_id}/resize')
    async def conversation_terminal_resize(request: Request, conversation_id: str, session_id: str):
        data = await terminal_body(request, ('cols', 'rows'), ('cols', 'rows'))
        return await bound_request(request, conversation_id, conversation_terminals.resize, session_id, data['cols'], data['rows'])

    @router.delete(bound_prefix + '/{session_id}')
    async def conversation_terminal_stop(request: Request, conversation_id: str, session_id: str):
        return await bound_request(request, conversation_id, conversation_terminals.stop, session_id)

    @router.post(bound_prefix + '/{session_id}/activate')
    async def conversation_terminal_activate(request: Request, conversation_id: str, session_id: str):
        data = await terminal_body(request, ('expected_registry_id', 'cols', 'rows'), ('expected_registry_id',))
        return await bound_request(request, conversation_id, conversation_terminals.activate, session_id,
                                   data['expected_registry_id'], data.get('cols', 100), data.get('rows', 28))

    @router.post(bound_prefix + '/{session_id}/claim')
    async def conversation_terminal_claim(request: Request, conversation_id: str, session_id: str):
        data = await terminal_body(request, ('expected_registry_id',), ('expected_registry_id',))
        return await bound_request(request, conversation_id, conversation_terminals.claim, session_id, data['expected_registry_id'])

    @router.on_event("shutdown")
    async def shutdown_workspace():
        await asyncio.to_thread(conversation_terminals.close)

    from .local_environment_configs_http import install_routes as install_environment_config_routes
    install_environment_config_routes(router, conversation_terminals, bound_request, terminal_body)
    from .environment_assistants_http import install_routes as install_environment_assistant_routes
    install_environment_assistant_routes(router, service, conversation_terminals, bound_request, terminal_body)

    conversation_terminals._routes_installed = True
    conversation_terminals._environment_actions_routes_installed = True
    conversation_terminals._environment_setup_routes_installed = True
    return workspace, terminals
