"""Narrow, same-origin local API. No arbitrary App Server RPC is exposed."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.background import BackgroundTask

LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class _ArtifactDownloadResponse(StreamingResponse):
    def __init__(self, source, *args, **kwargs):
        self.source = source
        super().__init__(*args, **kwargs)

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.source.close()


async def task_snapshot_stream(request, service, owner, task_id, initial):
    """Push durable snapshots; disconnecting this observer never cancels work."""
    snapshot = initial
    manager = service.manager(owner)
    clock = asyncio.get_running_loop().time
    while not await request.is_disconnected():
        sequence = snapshot.get("last_sequence", 0)
        yield "event: snapshot\nid: " + str(sequence) + "\ndata: " + json.dumps(snapshot, ensure_ascii=False) + "\n\n"
        task = snapshot["task"]
        if task.get("execution_scope") == "other_device" or (
                not snapshot.get("busy") and task.get("status") not in {"queued", "running", "waiting_input", "cancelling"}):
            return
        # Only rebuild the snapshot on new events or a clock/lifecycle refresh.
        deadline = clock() + 1
        try:
            while True:
                await asyncio.sleep(.25)
                if await request.is_disconnected():
                    return
                changed = await asyncio.to_thread(manager.events, task_id, after_sequence=sequence, limit=1)
                if changed or clock() >= deadline:
                    break
            snapshot = await asyncio.to_thread(service.snapshot, owner, task_id)
        except Exception:
            yield 'event: error\ndata: {"message":"任务更新连接已中断，请重新获取任务状态。"}\n\n'
            return


def _public_project_ids(value, *, allowed_paths=(), path=()):
    """Reserve private execution IDs at the shared public DTO boundary."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {'project_id', 'target_project_id', 'source_project_id'} and isinstance(item, str):
                if item.startswith('managed-worktree-') and (*path, key) not in allowed_paths:
                    raise HTTPException(400, '托管执行项目只能通过当前聊天的工作树绑定使用。')
            if isinstance(item, (dict, list)):
                _public_project_ids(item, allowed_paths=allowed_paths, path=(*path, key))
    elif isinstance(value, list):
        for item in value:
            _public_project_ids(item, allowed_paths=allowed_paths, path=(*path, '*'))


def require_local(request, token=None):
    target = urlsplit(str(request.url))
    origin = request.headers.get("origin", "")
    if not request.client or request.client.host not in {"127.0.0.1", "::1"} or target.hostname not in LOCAL_HOSTS:
        raise HTTPException(403, "本地助手只能在安装工作台的电脑上使用。")
    if origin:
        source = urlsplit(origin)
        if source.scheme != target.scheme or source.netloc != target.netloc or source.path not in {"", "/"}:
            raise HTTPException(403, "请从本机工作台页面操作。")
    elif request.method not in {"GET", "HEAD"}:
        raise HTTPException(403, "请从本机工作台页面操作。")
    if request.headers.get("sec-fetch-site") in {"cross-site", "same-site"}:
        raise HTTPException(403, "请从同一工作台页面操作。")
    if token is not None and not secrets.compare_digest(request.headers.get("x-local-agent-token", ""), token):
        raise HTTPException(403, "本地助手连接已更新，请刷新页面后重试。")
    path_ids = dict(request.path_params)
    route = getattr(request.scope.get('route'), 'path', '')
    if route.startswith('/api/local-agent/projects/{project_id}/workspace/'):
        # Only an already matched workspace route may resolve an owner-ready tree.
        # Body/query IDs still cannot choose a private execution project.
        path_ids.pop('project_id', None)
    _public_project_ids(path_ids)
    for key, value in request.query_params.multi_items():
        _public_project_ids({key: value})


async def body(request):
    from .text_editor_body import json_body
    try:
        value = await json_body(request)
        if not isinstance(value, dict):
            raise ValueError()
        route = getattr(request.scope.get('route'), 'path', '')
        allowed = ()
        if route in {'/api/local-agent/tasks', '/api/local-agent/tasks/{task_id}/steer'}:
            allowed = (('review_comments', '*', 'source', 'project_id'),)
        elif route in {'/api/local-agent/html-previews', '/api/local-agent/file-markdown/image', '/api/local-agent/file-markdown/open-link',
                '/api/local-agent/file-markdown/link-info', '/api/local-agent/file-markdown/link-action', '/api/local-agent/file-markdown/link-download'}:
            allowed = (('source', 'project_id'),)
        _public_project_ids(value, allowed_paths=allowed)
        return value
    except (ValueError, UnicodeError):
        raise HTTPException(400, "请求格式错误") from None


def _select_native(initial, attachments=False, *, canvas=False):
    if os.name != "nt":
        raise ValueError("当前系统请直接填写文件夹的完整路径")
    env = {key: value for key, value in os.environ.items() if key.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "PATH"}}
    command = [sys.executable, "-I", "-B", str(Path(__file__).with_name("folder_dialog.py"))]
    try:
        request = {"initial": str(initial)}
        if attachments:
            request["mode"] = "canvas_attachments" if canvas else "attachments"
        completed = subprocess.run(command, input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
                                   env=env, capture_output=True, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
        if completed.returncode:
            raise ValueError()
        selected = json.loads(completed.stdout.decode("utf-8"))
        valid = (isinstance(selected, list) and len(selected) <= 100 and all(isinstance(path, str) and path for path in selected)) if attachments else isinstance(selected, str)
        if not valid:
            raise ValueError()
        return selected
    except (OSError, ValueError, subprocess.TimeoutExpired):
        raise ValueError("无法打开文件和文件夹选择器，请重试或拖入文件" if attachments else "无法打开文件夹选择器，可直接输入完整路径")


def select_folder(initial):
    return _select_native(initial)


def select_attachments(initial, *, canvas=False):
    return _select_native(initial, attachments=True, canvas=canvas)


def register_local_agent(app, namespace):
    from .integration import WorkbenchAgentService
    service = WorkbenchAgentService(namespace)
    install_routes(app, service, namespace["safe_user_id"])
    return service


def install_routes(app, service, user_resolver):
    from .workspace_git_process import for_service, use, GitOwnerMiddleware
    git_owner = for_service(service)
    app.add_middleware(GitOwnerMiddleware, owner=git_owner)
    router = APIRouter(prefix="/api/local-agent")
    token = secrets.token_urlsafe(32)
    desktop_canvas = None
    if os.environ.get("AGENT890_CANVAS_WORKSPACE") and os.environ.get("AGENT890_DESKTOP_AGENT"):
        from .desktop_canvas_agent import DesktopCanvasAgent
        desktop_canvas = DesktopCanvasAgent(service)

    def user(request, bootstrap=False):
        require_local(request, None if bootstrap else token)
        owner = user_resolver(request.headers.get("x-user-id", ""), request)
        if not bootstrap:
            request.scope['_local_agent_authenticated'] = True
        return owner

    def converted(error):
        from .language_targets import TargetWritePermissionError
        if isinstance(error, HTTPException):
            return error
        if isinstance(error, KeyError):
            return HTTPException(404, "任务或成果不存在")
        if isinstance(error, FileNotFoundError):
            return HTTPException(404, "当前电脑没有这个成果文件，请在原电脑导出或同步受管成果后重试。")
        if isinstance(error, TargetWritePermissionError):
            return HTTPException(403, error.strerror)
        if isinstance(error, PermissionError):
            return HTTPException(403, "当前文件访问被拒绝，请检查文件权限或占用情况。")
        from .ledger import LedgerConflictError
        from .workspace import WorkspaceConflict
        from .configuration_requirements import RequirementsUnavailable
        from .conversation_terminals import ConversationTerminalsUnavailable
        if isinstance(error, (RequirementsUnavailable, ConversationTerminalsUnavailable)):
            return HTTPException(503, str(error))
        if isinstance(error, (LedgerConflictError, WorkspaceConflict)) or type(error).__name__ == "ManagerBusyError":
            return HTTPException(409, str(error))
        if isinstance(error, (ValueError, RuntimeError)):
            return HTTPException(400, str(error))
        return HTTPException(500, "本地助手暂时无法完成操作，请检查任务状态后再继续。")

    @router.post("/editor/selection-edit")
    async def edit_selection(request: Request):
        user(request)
        from .editor_selection_edit import propose
        return await propose(request, service, await body(request))

    @router.post("/dictation/transcribe")
    async def transcribe_dictation(request: Request, language: str):
        user(request)
        from .composer_dictation import transcribe
        return await transcribe(request, language)

    @router.post('/appshots/policy')
    async def appshot_policy(request: Request):
        from .appshots import policy
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(policy, service, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/status")
    async def status(request: Request):
        owner = user(request, True)
        if desktop_canvas:
            return {"available": Path(os.environ["AGENT890_DESKTOP_AGENT"]).is_file(), "token": token,
                    "capabilities": {"skill_catalog": False}}
        value = await asyncio.to_thread(service.availability)
        value["token"] = token
        write_status = file_writes.status()
        from .session_import_settings import available as chat_import_available
        from .session_import_settings import cowork_available
        from .session_import_settings import sync_available as chat_sync_available
        import_sync_ready=bool(value.get('available')) and await asyncio.to_thread(chat_sync_available,service,owner)
        value["local_file_write_epoch"] = write_status['epoch']
        value["local_file_write_admission"] = write_status['admission']
        value["local_file_write_runtime_instance"] = file_writes.runtime_instance
        value["capabilities"] = {"local_read": True, "writes": "access_mode_dependent", "plan": "read_only",
                                 "editor_selection_edit": True, "conversation_delete_attachments": True, "inactive_archive": True,
                                 "access_modes": ["request_approval", "auto_review", "full_access"],
                                 "default_access_mode": "full_access", "task_stream": True,
                                 "manual_compaction": True, "mcp_settings": True, "sidebar_order": True,
                                 "sidebar_attention": True,
                                 "sidebar_actions": True,
                                 "sidebar_project_actions": True,
                                 "project_agent_import": os.name == "nt" and bool(value.get("available")),
                                 "chat_import_history": os.name == "nt" and bool(value.get("available")),
                                 "chat_import": bool(value.get("available")) and chat_import_available(service),
                                 "chat_import_cowork": bool(value.get("available")) and await asyncio.to_thread(cowork_available,service),
                                 "chat_import_sync": import_sync_ready,
                                 "sidebar_batch_reorder": True,
                                 "sidebar_mixed_order": True,
                                 "sidebar_placements": True, "sidebar_membership": True,
                                 "queued_messages": True, "queued_message_actions": True, "queued_message_removal_undo": True,
                                 "queued_side_chat_openings": True,
                                 "local_file_write_outcomes": True, "local_file_write_restart_proofs": file_writes.proofs is not None,
                                 "workspace_file_download": True, "workspace_git_changes": True, "workspace_git_repository_check": True, "chat_copy_directory": True, "workspace_git_hunks": True,
                                 "last_turn_file_changes": True, "workspace_git_full_context": True, "workspace_git_revert": True,
                                 "workspace_git_index_actions": True, "workspace_git_commit_include_unstaged": True, "workspace_git_commit_message": True, "workspace_git_push": True, "workspace_git_pull_request": True, "workspace_git_new_branch": True, "review_comments": True,
                                 "review_comment_suggestions": True, "project_file_quick_open": os.name == 'nt',
                                 "project_text_search": os.name == 'nt',
                                 "project_file_multiroot": os.name == 'nt',
                                 "selected_folder_files": os.name == 'nt',
                                 "direct_path_files": os.name == 'nt',
                                 "markdown_file_images": os.name == 'nt',
                                 "markdown_file_links": os.name == 'nt',
                                 "markdown_file_link_actions": os.name == 'nt',
                                 "remote_files": os.name == 'nt',
                                 "wsl_chat_targets": os.name == 'nt' and hasattr(service,'wsl_hosts'),
                                 "wsl_editor_selection_edit": os.name == 'nt' and hasattr(service,'wsl_hosts'),
                                 "wsl_composer_file_search": os.name == 'nt' and hasattr(service,'wsl_hosts'),
                                 "wsl_composer_file_picker": os.name == 'nt' and hasattr(service,'wsl_hosts'),
                                 "remote_file_edit": os.name == 'nt',
                                 "remote_markdown": os.name == 'nt',
                                 "wsl_side_chat_command": True, "side_chat_command": True, "side_chat_projection": True, "persistent_side_chats": True}
        from . import html_preview
        from .composer_dictation import languages as dictation_languages
        value['capabilities']['dictation_languages'] = await asyncio.to_thread(dictation_languages)
        from .file_open_with import available as open_with_available
        value['capabilities']['workspace_open_with'] = open_with_available()
        value['capabilities']['workspace_open_preferences'] = open_with_available() and callable(getattr(service, 'directory', None))
        value['capabilities']['custom_file_handlers'] = value['capabilities']['workspace_open_preferences']
        value['capabilities']['configuration_layers'] = True
        value['capabilities']['configuration_hooks'] = service.hooks_settings.available()
        value['capabilities']['configuration_requirements'] = True
        value['capabilities']['captured_configuration_execution'] = True
        from . import collaboration_history
        value['capabilities']['collaboration_history'] = await asyncio.to_thread(collaboration_history.available, service, owner)
        value['capabilities']['chat_transcript_activity'] = True
        value['capabilities']['browser_navigation'] = True
        value['capabilities']['browser_viewport'] = True
        value['capabilities']['browser_viewport_screenshot'] = True
        value['capabilities']['browser_history'] = True
        value['capabilities']['browser_downloads'] = True
        value['capabilities']['browser_clear_data'] = True
        value['capabilities']['browser_history_view'] = True
        value['capabilities']['browser_bookmarks'] = True
        from .ultra_execution import registered
        ready = await asyncio.to_thread(registered, root=service.root) if getattr(service, 'root', None) else False
        value['capabilities']['collaboration_execution'] = ready
        value['capabilities']['collaboration_history'] = value['capabilities']['collaboration_history'] or ready
        value['capabilities']['mcp_resource_references'] = True
        from .memory_resource import available as memory_available
        value['capabilities']['owner_memory'] = memory_available()
        value['capabilities']['mcp_apps'] = True
        value['capabilities']['mcp_viewers'] = True
        value['capabilities']['skill_locations'] = True
        value['capabilities']['managed_worktrees'] = True
        value['capabilities']['managed_worktree_archive'] = True
        value['capabilities']['managed_worktree_restore'] = True
        value['capabilities']['managed_worktree_settings'] = True
        value['capabilities']['managed_worktree_handoff'] = True
        catalog = getattr(service, 'skill_catalogs', None)
        value['capabilities']['skill_catalog'] = bool(catalog is not None and catalog.available())
        terminals = getattr(service, 'conversation_terminals', None)
        value['capabilities']['conversation_terminals'] = bool(
            terminals is not None and terminals._routes_installed and not terminals._closed)
        wsl_terminals = getattr(service, 'wsl_conversation_terminals', None)
        value['capabilities']['wsl_workspace_terminals'] = bool(
            wsl_terminals is not None and not wsl_terminals.closed and getattr(service, 'wsl_hosts', None) is not None)
        value['capabilities']['environment_actions'] = bool(
            value['capabilities']['conversation_terminals'] and
            getattr(terminals, '_environment_actions_routes_installed', False))
        value['capabilities']['environment_setup_run'] = bool(
            value['capabilities']['conversation_terminals'] and
            getattr(terminals, '_environment_setup_routes_installed', False))
        value['capabilities']['local_environments'] = bool(
            getattr(service, '_local_environment_routes_installed', False))
        value['capabilities']['environment_configs'] = bool(
            value['capabilities']['conversation_terminals'] and
            getattr(terminals, '_environment_config_routes_installed', False))
        from .preview_access import supports_preview_request
        if html_preview.ENABLED and supports_preview_request(request.scope):
            value["capabilities"]["html_preview"] = True
        from fastapi.responses import JSONResponse
        return JSONResponse(value, headers={"Cache-Control": "no-store"})

    @router.get("/smart-canvases/history")
    async def smart_canvas_history(request: Request, conversation_id: str = "", scope_canvas_id: str = ""):
        from .smart_canvas import canvas_chat_history
        owner = user(request)
        return await asyncio.to_thread(canvas_chat_history, service, owner, conversation_id, scope_canvas_id)

    @router.post("/smart-canvases/{canvas_id}/conversation")
    async def canvas_conversation(request: Request, canvas_id: str):
        from .smart_canvas import conversation
        owner = user(request)
        try:
            data = {} if request.headers.get('content-length') == '0' else await body(request)
            action = data.get("action", "current")
            chat = await asyncio.to_thread(conversation, service, owner, canvas_id, action, data.get("id", ""))
            if action == "list":
                return chat
            return {"id": chat["id"]}
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks")
    async def start(request: Request):
        owner = user(request)
        try:
            if desktop_canvas:
                return await desktop_canvas.start(owner, await body(request))
            return await service.start(owner, await body(request))
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/steer")
    async def steer(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            return await service.steer(owner, task_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/conversations/{conversation_id}/queue")
    async def queued_messages(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.queued_messages, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    async def change_queue(request, conversation_id, action, task_id=None):
        owner, data = user(request), await body(request)
        fields = {"reorder": {"revision", "task_ids"}, "begin": {"revision", "idempotency_key"},
                  "restore": {"revision", "edit_id"}, "remove": {"removal_version"}, "restore-removal": {"removal_version"}}[action]
        try:
            if (set(data) != fields and not (action == "remove" and not data)
                    or "removal_version" in data and type(data["removal_version"]) is not int):
                raise ValueError("队列操作参数无效")
            return await asyncio.to_thread(service.queued_messages, owner, conversation_id, action=action, data=data, task_id=task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/conversations/{conversation_id}/queue/reorder")
    async def reorder_queue(request: Request, conversation_id: str):
        return await change_queue(request, conversation_id, "reorder")

    @router.post("/conversations/{conversation_id}/queue/{task_id}/begin-edit")
    async def begin_queue_edit(request: Request, conversation_id: str, task_id: str):
        return await change_queue(request, conversation_id, "begin", task_id)

    @router.post("/conversations/{conversation_id}/queue/{task_id}/restore-edit")
    async def restore_queue_edit(request: Request, conversation_id: str, task_id: str):
        return await change_queue(request, conversation_id, "restore", task_id)

    @router.post("/conversations/{conversation_id}/queue/{task_id}/remove")
    async def remove_queued_message(request: Request, conversation_id: str, task_id: str):
        return await change_queue(request, conversation_id, "remove", task_id)

    @router.post("/conversations/{conversation_id}/queue/{task_id}/restore-removal")
    async def restore_queue_removal(request: Request, conversation_id: str, task_id: str):
        return await change_queue(request, conversation_id, "restore-removal", task_id)

    @router.post("/conversations/{conversation_id}/queue/{task_id}/send-now")
    async def send_queued_message(request: Request, conversation_id: str, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {"revision", "idempotency_key"}:
                raise ValueError("队列发送参数无效")
            return await asyncio.to_thread(service.send_queued_message, owner, conversation_id, task_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/conversations/{conversation_id}/queue/{task_id}/open-in-side-chat")
    async def open_queued_in_side_chat(request: Request, conversation_id: str, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {'revision','idempotency_key','client_scope'}:
                raise ValueError('队列移交参数无效。')
            return await asyncio.to_thread(service.transfer_queue_to_side_chat, owner, conversation_id, task_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/conversations/{conversation_id}/queue/{task_id}/dismiss-side-chat-opening")
    async def dismiss_queued_side_opening(request: Request, conversation_id: str, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {'revision','idempotency_key','client_scope'}:
                raise ValueError('关闭侧聊标签的参数无效。')
            from .queue_transfer import dismiss_opening
            return await asyncio.to_thread(dismiss_opening,service,owner,conversation_id,task_id,data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/conversations/{conversation_id}/queue/{task_id}/check-send")
    async def check_queue_action(request: Request, conversation_id: str, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {"idempotency_key"} or not isinstance(data["idempotency_key"], str):
                raise ValueError("队列核对参数无效")
            return await asyncio.to_thread(service.check_queue_action, owner, conversation_id, task_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/conversations/{conversation_id}/working-directory")
    async def working_directory(request: Request, conversation_id: str):
        from .conversation_workspaces import copy_directory
        owner = user(request)
        try:
            return await asyncio.to_thread(copy_directory, service, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.get("/projects")
    async def projects(request: Request, include_selection: bool = False):
        owner = user(request)
        try:
            if include_selection:
                return await asyncio.to_thread(service.project_catalog, owner)
            return {"projects": await asyncio.to_thread(service.projects, owner)}
        except Exception as error:
            raise converted(error) from None

    @router.post("/projects")
    async def create_project(request: Request):
        owner, data = user(request), await body(request)
        try:
            return {"project": await asyncio.to_thread(service.create_project, owner, data.get("path"), data.get("name"), **({"workspace_roots":data["workspace_roots"]} if "workspace_roots" in data else {}))}
        except Exception as error:
            raise converted(error) from None

    @router.post("/projects/open-folder")
    async def open_project_folder(request: Request):
        from .project_folder_open import open_folder
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(open_folder, service, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.patch("/projects/{project_id}")
    async def update_project(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {"name"}:
                raise ValueError("仅支持修改项目名称")
            return {"project": await asyncio.to_thread(service.update_project, owner, project_id, data["name"])}
        except Exception as error:
            raise converted(error) from None

    @router.delete("/projects/{project_id}")
    async def remove_project(request: Request, project_id: str):
        owner = user(request)
        try:
            await asyncio.to_thread(workspace._hunks.remove_project, owner, project_id)
            return {"ok": True}
        except Exception as error:
            raise converted(error) from None

    @router.put("/conversations/{conversation_id}/project")
    async def bind_project(request: Request, conversation_id: str):
        owner, data = user(request), await body(request)
        try:
            if "project_id" not in data:
                raise ValueError("请选择项目或明确取消项目绑定")
            return await asyncio.to_thread(service.bind_project, owner, conversation_id, data["project_id"])
        except Exception as error:
            raise converted(error) from None

    @router.get("/tasks")
    async def tasks(request: Request, conversation_id: str):
        owner = user(request)
        try:
            def read_history():
                service.n["load_conversation"](owner, conversation_id)
                manager = service.manager(owner)
                return [manager.snapshot(record["id"]) for record in manager.list_tasks(conversation_id)]
            snapshots = await asyncio.to_thread(read_history)
            if hasattr(service, "present_snapshot"):
                snapshots = [await asyncio.to_thread(service.present_snapshot, owner, item) for item in snapshots]
            settings = (await asyncio.to_thread(service.chat_configuration, owner, conversation_id)
                        if hasattr(service, 'chat_configuration') else {})
            return {"tasks": snapshots, **settings}
        except Exception as error:
            raise converted(error) from None

    @router.get("/conversations/{conversation_id}/transcript-activity")
    async def transcript_activity(request: Request, conversation_id: str):
        owner = user(request)
        from .transcript_activity import project
        try:
            return await asyncio.to_thread(project, service, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.get("/conversations/{conversation_id}/last-turn-diff")
    async def conversation_last_turn_diff(request: Request, conversation_id: str, project_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.conversation_last_turn_diff, owner, conversation_id, project_id)
        except Exception as error:
            raise converted(error) from None

    @router.get("/tasks/{task_id}")
    async def task(request: Request, task_id: str, after_sequence: int = 0):
        owner = user(request)
        try:
            if desktop_canvas:
                return desktop_canvas.snapshot(owner, task_id)
            snapshot = await asyncio.to_thread(service.snapshot, owner, task_id)
            snapshot["events"] = service.manager(owner).events(task_id, after_sequence=max(0, after_sequence))
            return snapshot
        except Exception as error:
            raise converted(error) from None

    @router.get("/tasks/{task_id}/tools/{call_id}/diagnostic")
    async def diagnostic(request: Request, task_id: str, call_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.diagnostic, owner, task_id, call_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/tools/{call_id}/open-search-source")
    async def open_search_source(request: Request, task_id: str, call_id: str):
        owner, data = user(request), await body(request)
        if set(data) != {"url"} or not isinstance(data["url"], str):
            raise HTTPException(400, "请选择一个搜索结果。")
        try:
            return await asyncio.to_thread(service.open_search_source, owner, task_id, call_id, data["url"])
        except Exception as error:
            raise converted(error) from None

    @router.get("/tasks/{task_id}/events")
    async def task_events(request: Request, task_id: str, after_sequence: int = 0):
        owner = user(request)
        try:
            # Always send the current complete snapshot, including on reconnect.
            # Its sequence supersedes the supplied cursor without replaying work.
            snapshot = await asyncio.to_thread(service.snapshot, owner, task_id)
        except Exception as error:
            raise converted(error) from None
        return StreamingResponse(task_snapshot_stream(request, service, owner, task_id, snapshot),
                                 media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    @router.get("/browser")
    async def browser_status(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.browser_status, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/clear-data")
    async def browser_clear_data_summary(request: Request, timeRange: str = "lastHour"):
        from . import browser_clear_data
        owner = user(request)
        try:
            value = await asyncio.to_thread(browser_clear_data.summary, service.browser(owner), timeRange)
            return JSONResponse(value,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/clear-data/version")
    async def browser_clear_data_version(request: Request, after: int = None):
        from . import browser_clear_data
        owner = user(request)
        try:
            if after is not None and not 0<=after<=2**63-1:
                raise ValueError('浏览数据版本无效。')
            browser = service.browser(owner)
            deadline = asyncio.get_running_loop().time()+20
            version = await asyncio.to_thread(browser_clear_data.versions,browser)
            while after is not None and version['revision']==after and asyncio.get_running_loop().time()<deadline:
                if await request.is_disconnected():
                    break
                await asyncio.sleep(.4)
                version = await asyncio.to_thread(browser_clear_data.versions,browser)
            return JSONResponse(version,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/clear-data")
    async def browser_clear_data_delete(request: Request):
        from . import browser_clear_data
        owner, data = user(request), await body(request)
        try:
            value = await asyncio.to_thread(browser_clear_data.clear,service.browser(owner),data)
            return JSONResponse(value,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/downloads")
    async def browser_downloads_list(request: Request, q: str = "", offset: int = 0, before: str | None = None):
        from . import browser_downloads
        owner = user(request)
        try:
            result = await asyncio.to_thread(browser_downloads.listing, service.browser(owner), q, offset, before)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/downloads/action")
    async def browser_download_action(request: Request):
        from . import browser_downloads
        owner, data = user(request), await body(request)
        try:
            result = await asyncio.to_thread(browser_downloads.action, service.browser(owner), data)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/workspace-tab")
    async def workspace_tab(request: Request):
        owner, data = user(request), await body(request)
        try:
            if not isinstance(data, dict) or set(data) != {'conversation_id','revision','action','target'} or data['action'] not in ('new','select','close'):
                raise ValueError('无效的浏览器标签操作。')
            def change():
                cid = data['conversation_id']
                service.n['load_conversation'](owner, cid)
                return service.browser(owner).change_workspace_tab(cid, data['revision'], data['action'], data['target'])
            return JSONResponse(await asyncio.to_thread(change), headers={'Cache-Control':'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/bookmarks")
    async def browser_bookmarks_list(request: Request):
        from . import browser_bookmarks
        owner=user(request)
        try:
            result=await asyncio.to_thread(browser_bookmarks.listing,service.browser(owner))
            return JSONResponse(result,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/bookmarks/open-tab")
    async def browser_bookmark_tab(request: Request):
        owner,data=user(request),await body(request)
        try:
            if not isinstance(data,dict) or set(data)!={"conversation_id","id","revision"}:raise ValueError("打开书签参数无效。")
            def open_tab():
                service.n["load_conversation"](owner,data["conversation_id"])
                return service.browser(owner).open_bookmark_tab(data["conversation_id"],data["id"],data["revision"])
            result=await asyncio.to_thread(open_tab)
            return JSONResponse(result,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/bookmarks")
    async def browser_bookmarks_change(request: Request):
        from . import browser_bookmarks
        owner,data=user(request),await body(request)
        try:
            result=await asyncio.to_thread(browser_bookmarks.change,service.browser(owner),data)
            return JSONResponse(result,headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/history")
    async def browser_history_list(request: Request, q: str = "", source: str = "all", timezone: str = "", offset: int = 0, before: str | None = None):
        from . import browser_history
        owner = user(request)
        try:
            result = await asyncio.to_thread(browser_history.listing, service.browser(owner), q, source, timezone, offset, before)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/history/view")
    async def browser_history_view(request: Request):
        from . import browser_history
        owner, data = user(request), await body(request)
        try:
            result = await asyncio.to_thread(browser_history.view, service.browser(owner), data)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/history/delete")
    async def browser_history_delete(request: Request):
        from . import browser_history
        owner, data = user(request), await body(request)
        try:
            result = await asyncio.to_thread(browser_history.delete, service.browser(owner), data)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/browser/annotation-image")
    async def browser_annotation_image(request: Request, conversation_id: str, image_id: str):
        owner = user(request)
        try:
            value = await asyncio.to_thread(service.browser_annotation_image, owner, conversation_id, image_id)
            return JSONResponse(value, headers={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"})
        except Exception as error:
            raise converted(error) from None

    @router.post("/browser/control")
    async def browser_control(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.browser_control, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/answer")
    async def answer(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            automatic = data.get("auto_resolve", False)
            if type(automatic) is not bool:
                raise ValueError("auto_resolve 必须为布尔值")
            await asyncio.to_thread(service.answer_task, owner, task_id, data["question_id"], data["answers"], version=data.get("version", 1), **({"auto_resolve": True} if automatic else {}))
            return service.snapshot(owner, task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/open-question-url")
    async def open_question_url(request: Request, task_id: str):
        from . import mcp_elicitation
        owner, data = user(request), await body(request)
        try:
            if set(data) != {"question_id", "version"}:
                raise ValueError("请打开当前询问显示的地址。")
            return await asyncio.to_thread(mcp_elicitation.open_url, service, owner, task_id, data["question_id"], data["version"])
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/approve")
    async def approve(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if desktop_canvas:
                return desktop_canvas.control(owner, task_id, data)
            await asyncio.to_thread(service.approve_task, owner, task_id, data["approval_id"],
                                    data["decision"], version=data.get("version", 1))
            return service.snapshot(owner, task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/cancel")
    async def cancel(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if desktop_canvas:
                return desktop_canvas.control(owner, task_id, data, cancel=True)
            pause_queue = data.get("pause_queue", False)
            if not isinstance(pause_queue, bool):
                raise ValueError("pause_queue must be a boolean")
            options = {"pause_queue": pause_queue}
            if "expected_maintenance_id" in data:
                identity = data["expected_maintenance_id"]
                if not isinstance(identity, str) or not identity or len(identity) > 160:
                    raise ValueError("缺少有效的维护操作标识")
                options["expected_maintenance_id"] = identity
            await asyncio.to_thread(service.manager(owner).cancel, task_id, **options)
            return service.snapshot(owner, task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/reconcile")
    async def reconcile(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if data.get("confirmed") is not True:
                raise ValueError("请先核对实际结果，再明确确认")
            note = data.get("note", "")
            if not isinstance(note, str) or len(note) > 2000:
                raise ValueError("核对备注应为不超过2000字的文本")
            await asyncio.to_thread(service.manager(owner).reconcile, task_id, data["call_id"],
                                    data["outcome"], note=note, confirmed=True)
            return service.snapshot(owner, task_id)
        except Exception as error:
            raise converted(error) from None

    async def continue_task(request, task_id, plan):
        owner, data = user(request), await body(request)
        try:
            if not data.get("idempotency_key"):
                raise ValueError("缺少任务提交标识")
            await asyncio.to_thread(service.continue_task, owner, task_id, data["idempotency_key"], execute_plan=plan)
            return service.snapshot(owner, task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/resume")
    async def resume(request: Request, task_id: str):
        return await continue_task(request, task_id, False)

    @router.post("/tasks/{task_id}/execute-plan")
    async def execute_plan(request: Request, task_id: str):
        return await continue_task(request, task_id, True)

    @router.post("/tasks/{task_id}/compact")
    async def compact(request: Request, task_id: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) - {"idempotency_key"}:
                raise ValueError("整理上下文只接受请求标识")
            await asyncio.to_thread(service.compact_task, owner, task_id, data.get("idempotency_key"))
            return await asyncio.to_thread(service.snapshot, owner, task_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/select-folder")
    async def folder(request: Request):
        user(request)
        data = await body(request)
        try:
            chosen = await asyncio.to_thread(select_folder, data.get("path") or service.default_workdir)
            if chosen and data.get("purpose") == "attachment":
                return {"path": service.local_attachments([chosen])[0]["path"]}
            return {"path": str(service.workdir(chosen)) if chosen else ""}
        except Exception as error:
            raise converted(error) from None

    @router.post("/attachments/resolve")
    async def resolve_attachments(request: Request):
        user(request)
        data = await body(request)
        try:
            attachments = await asyncio.to_thread(service.local_attachments, data.get("paths"))
            return {"attachments": attachments}
        except Exception as error:
            raise converted(error) from None

    @router.post("/attachments/upload")
    async def upload_browser_attachments(request: Request):
        from .attachment_upload import upload_attachments
        from fastapi.responses import JSONResponse
        try:
            owner = user(request)
            if request.query_params.get('wsl')=='1':
                return await upload_attachments(request, service.n, receipt_dir=service.directory(owner)/'wsl-upload-receipts')
            return await upload_attachments(request, service.n)
        except Exception as error:
            failure = converted(error)
            return JSONResponse({"detail": failure.detail}, status_code=failure.status_code)

    @router.post("/select-attachments")
    async def attachments_picker(request: Request):
        user(request)
        data = await body(request)
        try:
            if (set(data) - {"path", "source"} or data.get("source") not in (None, "smart_canvas")
                    or (data.get("path") is not None and not isinstance(data["path"], str))):
                raise ValueError("文件选择参数无效")
            initial = data.get("path") or service.default_workdir
            if data.get("source") == "smart_canvas":
                from .folder_dialog import filter_canvas_attachments
                paths = await asyncio.to_thread(select_attachments, initial, canvas=True)
                validated = await asyncio.to_thread(service.local_attachments, paths)
                attachments, warnings = await asyncio.to_thread(filter_canvas_attachments, validated, selection=True)
                return {"attachments": attachments, "warnings": warnings}
            paths = await asyncio.to_thread(select_attachments, initial)
            return {"attachments": service.local_attachments(paths)}
        except Exception as error:
            raise converted(error) from None

    def artifact(owner, task_id, artifact_id):
        from .broker import validate_artifact_path
        from .artifact_access import artifact_content_key, validate_local_artifact, workspace_root_for, open_registered_file
        manager = service.manager(owner)
        snapshot = manager.snapshot(task_id)
        record = next((item for item in snapshot.get("artifacts", []) if item.get("id") == artifact_id), None)
        if not record:
            # Display deduplication must not break a previously shown copy's URL.
            visible = {artifact_content_key(item) for item in snapshot.get("artifacts", [])} - {None}
            for call in manager.ledger.list_tools(task_id) if visible else []:
                result = call.get("result") or {}
                if (call.get("name") not in {"890_generate_image", "890_apimart", "890_register_artifact"}
                        or call.get("status") != "completed" or not isinstance(result, dict)
                        or result.get("success") is not True):
                    continue
                record = next((item for item in result.get("artifacts", []) if isinstance(item, dict)
                               and item.get("id") == artifact_id and artifact_content_key(item) in visible), None)
                if record:
                    break
        if not record:
            raise KeyError(artifact_id)
        if hasattr(service, "portable_artifact"):
            portable = service.portable_artifact(owner, task_id, record)
            if portable:
                path, grant = portable
                return path, {**grant, "filename": record.get("name") or path.name}
        try:
            return validate_artifact_path(snapshot["task"]["workdir"], record["path"]), None
        except ValueError:
            grant = record.get("access_grant")
            mode = snapshot["task"].get("access_mode")
            if (not isinstance(grant, dict) or mode not in {"workspace_write", "full_access", "request_approval", "auto_review"}
                    or snapshot["task"].get("mode") != "execute" or grant.get("mode") != mode
                    or grant.get("path") != record["path"]):
                raise ValueError("这个外部文件没有有效的交付授权") from None
            proven = any(call["name"] in {"890_register_artifact", "890_browser"} and call["status"] == "completed"
                         and isinstance(call["result"], dict) and call["result"].get("success") is True
                         and record["path"] in call["output_paths"]
                         and any(isinstance(item, dict) and item.get("id") == artifact_id
                                 and item.get("path") == record["path"] and item.get("access_grant") == grant
                                 for item in call["result"].get("artifacts", []))
                         for call in manager.ledger.list_tools(task_id))
            approved = mode == "full_access" or any(
                item.get("kind") == "host_artifact_delivery" and item.get("status") == "accepted"
                and item.get("decision") == "accept" and item.get("payload", {}).get("grant_id") == grant.get("id")
                and item.get("payload", {}).get("path") == record["path"]
                for item in snapshot.get("approvals", []))
            root = grant.get('workspace_root')
            if root is not None:
                decision = manager.metadata(task_id).get('workspace_decision') or {}
                roots = (decision.get('workspace') or {}).get('roots', [])
                approved = workspace_root_for(Path(record['path']), roots) == root
            elif mode == 'workspace_write':
                approved = False
            if not proven or not approved:
                raise ValueError("这个外部文件尚未成功登记或未获本次交付批准") from None
            if root is not None:
                with open_registered_file(record['path'], grant['identity'], root):
                    pass
            return validate_local_artifact(record["path"]), grant

    @router.get("/tasks/{task_id}/artifacts/{artifact_id}/download")
    async def download(request: Request, task_id: str, artifact_id: str):
        owner = user(request)
        try:
            path, grant = artifact(owner, task_id, artifact_id)
            if grant is not None:
                from .artifact_access import open_registered_file
                source = open_registered_file(path, grant["identity"], grant.get('workspace_root'))
                def chunks():
                    try:
                        while data := source.read(65536):
                            yield data
                    finally:
                        source.close()
                return _ArtifactDownloadResponse(source, chunks(), media_type="application/octet-stream",
                    headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                             "Content-Length": str(grant["identity"]["st_size"]),
                             "Content-Disposition": "attachment; filename*=utf-8''" + quote(grant.get("filename", path.name))},
                    background=BackgroundTask(source.close))
            return FileResponse(path, filename=path.name, media_type="application/octet-stream", headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/tasks/{task_id}/artifacts/{artifact_id}/presentation-preview")
    async def presentation_preview(request: Request, task_id: str, artifact_id: str):
        from .presentation_preview import preview
        from .artifact_access import open_registered_file
        owner = user(request)
        def convert():
            path, grant = artifact(owner, task_id, artifact_id)
            if path.suffix.lower() != '.pptx':
                raise ValueError('请选择 PPTX 文件。')
            source = open_registered_file(path, grant["identity"], grant.get('workspace_root')) if grant else path.open('rb')
            return preview(source)
        try:
            return Response(await asyncio.to_thread(convert), media_type='application/pdf', headers={'Cache-Control':'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.get('/tasks/{task_id}/artifacts/{artifact_id}/office-preview')
    async def office_document(request: Request, task_id: str, artifact_id: str, sheet: int = 0):
        from .artifact_access import open_registered_file
        from .office_preview import preview
        owner = user(request)
        def read_document():
            path, grant = artifact(owner, task_id, artifact_id)
            source = open_registered_file(path, grant['identity'], grant.get('workspace_root')) if grant else path.open('rb')
            return preview(source, grant.get('filename', path.name) if grant else path.name, sheet)
        try:
            return JSONResponse(await asyncio.to_thread(read_document), headers={'Cache-Control': 'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.post("/tasks/{task_id}/artifacts/{artifact_id}/open-folder")
    async def open_folder(request: Request, task_id: str, artifact_id: str):
        owner = user(request)
        try:
            path, grant = artifact(owner, task_id, artifact_id)
            if os.name == "nt":
                if grant is None:
                    os.startfile(str(path.parent))
                else:
                    from .artifact_access import open_registered_file
                    with open_registered_file(path, grant["identity"], grant.get('workspace_root')):
                        os.startfile(str(path.parent))
            else:
                raise ValueError("请在本地文件管理器打开成果路径")
            return {"ok": True}
        except Exception as error:
            raise converted(error) from None

    from .local_environments_http import install_routes as install_environment_routes
    install_environment_routes(router, service, user, body, converted)
    from .managed_worktrees_http import install_routes as install_worktree_routes
    install_worktree_routes(router, service, user, body, converted)
    from .local_file_writes_http import install_local_file_write_routes
    from .local_file_write_proofs import for_service as file_write_proofs
    file_writes = service.local_file_writes = install_local_file_write_routes(router, user, converted, proofs=file_write_proofs(service))
    from .workspace_http import install_workspace_routes
    workspace, _terminals = install_workspace_routes(router, service, user, body, converted, writes=file_writes)
    from .selected_folder_http import install_selected_folder_routes
    folders = service.selected_folders = install_selected_folder_routes(router, workspace, user, body, converted,
        quick_open=workspace.quick_open, writes=file_writes)
    from .selected_folder_open_blame_http import install_selected_folder_open_blame_routes
    install_selected_folder_open_blame_routes(router, workspace, user, body, converted, registry=folders)

    from .direct_path_http import install_direct_path_routes
    direct = service.direct_paths = install_direct_path_routes(router, workspace, user, body, converted, registry=folders)
    from .direct_path_files_http import install_direct_path_file_routes
    install_direct_path_file_routes(router, direct, user, body, converted, writes=file_writes)
    from .markdown_images_http import install_markdown_image_routes
    install_markdown_image_routes(router, workspace, folders, direct, user, body, converted)
    from .markdown_links_http import install_markdown_link_routes
    install_markdown_link_routes(router, workspace, folders, direct, user, body, converted)
    from .markdown_link_actions_http import install_markdown_link_action_routes
    install_markdown_link_action_routes(router, workspace, folders, direct, user, body, converted)
    from .remote_host_files.remote_host_registry import RemoteHostRegistry
    from .remote_host_files.remote_host_settings_http import install_remote_host_settings_routes
    from .remote_host_files.remote_files_http import install_remote_file_routes
    remote_hosts = RemoteHostRegistry(service.state)
    service.wsl_hosts = remote_hosts
    @router.get('/wsl-chat/targets')
    async def wsl_targets(request: Request, host_id: str | None = None, config_revision: str | None = None):
        from .remote_host_files.wsl_chat_tasks import targets
        owner = user(request)
        if (host_id is None) != (config_revision is None):
            raise HTTPException(400, '请选择完整的 WSL 连接。')
        try:
            return await asyncio.to_thread(targets, remote_hosts, owner, host_id, config_revision)
        except Exception as error:
            raise converted(error) from None
    @router.get('/conversations/{conversation_id}/wsl-queue')
    async def wsl_queue(request: Request, conversation_id: str):
        from .remote_host_files.wsl_native_queue import inspect_queue
        owner = user(request)
        try:
            return await asyncio.to_thread(inspect_queue, service, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/conversations/{conversation_id}/wsl-queue')
    async def change_wsl_queue(request: Request, conversation_id: str):
        from .remote_host_files.wsl_native_queue import inspect_queue
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(inspect_queue, service, owner, conversation_id, data)
        except Exception as error:
            raise converted(error) from None

    install_remote_host_settings_routes(router, remote_hosts, user)
    remote_views = install_remote_file_routes(router, remote_hosts, user, chat_service=service)
    from .remote_host_files.remote_editor_http import install_remote_editor_routes
    install_remote_editor_routes(router, remote_views, user)
    from .remote_host_files.remote_language_http import install_remote_language_routes
    install_remote_language_routes(router, remote_views, user, body)
    from .direct_file_open_http import install_direct_file_open_routes
    install_direct_file_open_routes(router, workspace, user, body, converted, direct_paths=direct)
    from .direct_file_blame_http import install_direct_file_blame_routes
    _, service.direct_file_blame_events = install_direct_file_blame_routes(
        router, workspace, user, body, converted, direct_paths=direct)

    async def selected_file_run(function, *args):
        try:
            value = await asyncio.to_thread(function, *args)
            return JSONResponse(value, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except Exception as error:
            raise converted(error) from None

    from .file_language_http import install_selected_folder_language_routes
    install_selected_folder_language_routes(router, workspace, folders, user, body, selected_file_run, writes=file_writes)
    from .html_preview_http import install_html_preview_routes
    from .direct_file_language_http import install_direct_file_language_routes
    service.direct_file_language = install_direct_file_language_routes(router, workspace, direct, user, body, selected_file_run, writes=file_writes)
    from .direct_html_renders_http import install_direct_html_render_routes
    renders = service.direct_html_renders = install_direct_html_render_routes(router, direct, user, body, converted)
    install_html_preview_routes(router, service, user, body, converted, workspace, artifact,
        selected_folders=folders, direct_html_renders=renders)
    from .project_agent_import import install_routes as install_project_import_routes
    install_project_import_routes(router, workspace, user, body, converted)
    from .memory_http import install_memory_routes
    install_memory_routes(router, service, user, body, converted)
    from .configuration_http import install_configuration_routes
    install_configuration_routes(router, service, user, body, converted)
    from .configuration_hooks_http import install_hooks_routes
    install_hooks_routes(router, service, user, body, converted)
    from .skill_roots_http import install_skill_root_routes
    install_skill_root_routes(router, service, user, body, converted, lambda initial: select_folder(initial))
    from .skill_catalog_http import install_skill_catalog_routes
    install_skill_catalog_routes(router, service, user, converted)
    from .managed_worktree_handoff_http import install_routes as install_handoff_routes
    install_handoff_routes(router, service, user, body, converted)
    from .conversation_fork import install_fork_routes
    install_fork_routes(router, service, user, body, converted)
    from .conversation_edit import install_edit_routes
    install_edit_routes(router, service, user, body, converted)
    from .management_http import install_management_routes
    install_management_routes(router, service, user, body, converted, workspace)
    from .mcp_settings_http import install_mcp_settings_routes
    install_mcp_settings_routes(router, service, user, body)
    from .mcp_resources import install_resource_routes
    install_resource_routes(router, service, user, body)
    from .mcp_apps_http import install_app_routes
    install_app_routes(router, service, user, body, converted)
    from .side_chat import install_side_chat_routes
    install_side_chat_routes(router, service, user, body, converted, app)
    app.include_router(router)

    @app.on_event("startup")
    async def local_agent_startup():
        with use(git_owner):
            service.loop = asyncio.get_running_loop()
            if hasattr(service, "start_background"):
                await service.start_background()

    @app.on_event("shutdown")
    async def local_agent_shutdown():
        with use(git_owner):
            await asyncio.to_thread(service.html_previews.close)
            if hasattr(service, "stop_background"):
                await service.stop_background()
            await asyncio.to_thread(service.close)
