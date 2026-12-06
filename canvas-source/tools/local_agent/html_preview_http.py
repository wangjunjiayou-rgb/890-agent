"""Authenticated HTML session controls; resource URLs never carry app credentials."""
from __future__ import annotations

import asyncio
from contextlib import ExitStack
import hashlib
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .artifact_access import file_identity, open_registered_file
from . import html_preview
from .html_preview import HtmlPreviewSessions, RESOURCE_LIMIT
from .workspace import WorkspaceConflict
from .preview_access import supports_preview_request


def install_html_preview_routes(router, service, user, body, converted, workspace, artifact, *, selected_folders=None, direct_html_renders=None):
    def authorize(owner, conversation_id, source):
        with ExitStack() as grants:
            if not isinstance(conversation_id, str) or len(conversation_id) > 200:
                raise ValueError('预览会话标识无效。')
            if not isinstance(source, dict):
                raise ValueError('请选择已登记成果或项目中的 HTML 文件。')
            conversation = service.n['load_conversation'](owner, conversation_id) if conversation_id else None
            if conversation_id and not conversation:
                raise KeyError(conversation_id)
            kind = source.get('kind')
            execution_project = None
            if source.get('project_id') and conversation and conversation.get('managed_worktree_binding') is not None:
                execution_project = service.worktrees().execution_binding(owner, conversation)
                if execution_project['id'] != source['project_id']:
                    raise WorkspaceConflict('当前聊天的工作树已变化，请重新打开预览。')
            if str(source.get('project_id', '')).startswith('managed-worktree-') and execution_project is None:
                raise WorkspaceConflict('请在已绑定此工作树的聊天中打开项目预览。')
            root = None
            binding = None
            prepared = None
            selection = {key: source[key] for key in ('expected_root', 'root_id', 'expected_roots_revision') if key in source}
            if kind == 'project':
                if set(source) - set(selection) != {'kind', 'project_id', 'path'}:
                    raise ValueError('项目预览参数无效。')
                project = execution_project or (conversation or {}).get('local_project') or {}
                if project.get('id') and project['id'] != source['project_id']:
                    raise WorkspaceConflict('当前会话不属于这个项目。')
                binding = grants.enter_context(workspace.file_binding(owner, source['project_id'], **selection))
                root = binding.root
                path = workspace.resolve(root, source['path'])
            elif kind == 'selected-folder':
                if set(source) != {'kind', 'scope_id', 'scope_epoch', 'client_scope', 'path'}:
                    raise ValueError('临时文件夹预览参数无效。')
                if selected_folders is None:
                    raise ValueError('临时文件夹预览尚未启用。')
                binding = grants.enter_context(selected_folders.binding(owner, source['scope_id'],
                    source['client_scope'], source['scope_epoch']))
                root = binding.root
                path = workspace.resolve(root, source['path'])
            elif kind == 'direct-file':
                if set(source) != {'kind', 'scope_id', 'scope_epoch', 'client_scope', 'render_id'}:
                    raise ValueError('精确文件预览参数无效。')
                if direct_html_renders is None:
                    raise ValueError('精确文件预览尚未启用。')
                binding, prepared = grants.enter_context(direct_html_renders.bound(owner, source['scope_id'],
                    source['client_scope'], source['scope_epoch'], source['render_id']))
                if prepared['compiled'] is None:
                    raise ValueError('HTML 依赖资源尚未准备完成。')
                path = binding.path
                # Only the compiled entry is served to the isolated document.
                # Authenticated preparation never grants a parent resource URL.
            elif kind == 'artifact':
                if set(source) - {'kind', 'task_id', 'artifact_id', 'project_id'} or not {'task_id', 'artifact_id'} <= set(source):
                    raise ValueError('成果预览参数无效。')
                if not conversation_id:
                    raise ValueError('请在成果所属会话中打开预览。')
                snapshot = service.manager(owner).snapshot(source['task_id'])
                if snapshot['task']['conversation_id'] != conversation_id:
                    raise KeyError(source['task_id'])
                path, grant = artifact(owner, source['task_id'], source['artifact_id'])
                path = Path(path)
                if source.get('project_id'):
                    binding = grants.enter_context(workspace.file_binding(owner, source['project_id'], **selection))
                    root = binding.root
                    # A portable copy outside the project is not proof of its siblings.
                    if not path.is_relative_to(root):
                        raise ValueError('这个成果副本不在所选项目内，不能自动授予项目资源。请从项目文件打开。')
                    workspace.resolve(root, path.relative_to(root).as_posix())
            else:
                raise ValueError('预览来源无效。')
            if path.suffix.lower() not in {'.html', '.htm'}:
                raise ValueError('此预览入口只支持 HTML 文件。')
            identity = file_identity(path.stat())
            resource_limit = 5 * 1024 * 1024 if kind == 'direct-file' else RESOURCE_LIMIT
            if identity['st_size'] > resource_limit:
                raise ValueError('HTML 文件超过 5 MiB。' if kind == 'direct-file' else 'HTML 文件超过 50 MiB。')
            if kind == 'artifact' and grant is not None and identity != grant['identity']:
                raise WorkspaceConflict('成果文件已改变，请重新登记。')
            digest = hashlib.sha256()
            with open_registered_file(path, identity) as stream:
                while chunk := stream.read(65536):
                    digest.update(chunk)
            if prepared is not None and digest.hexdigest() != prepared['public']['revision']:
                raise WorkspaceConflict('HTML 原文已改变，请重新准备预览。')
            if execution_project is not None:
                latest = service.n['load_conversation'](owner, conversation_id)
                if service.worktrees().execution_binding(owner, latest) != execution_project:
                    raise WorkspaceConflict('当前聊天的工作树已变化，请重新打开预览。')
            if binding is not None:
                binding.verify()
            scope_fields = binding.fields({}) if binding is not None else {}
            preview_scope = {'kind': 'project' if root is not None else 'single-file',
                             'entry': path.name, **scope_fields}
            if kind not in {'selected-folder', 'direct-file'}:
                preview_scope['project_id'] = source.get('project_id')
            resolved = {'entry': str(path), 'root': str(root) if root is not None else None,
                'entry_relative': path.relative_to(root).as_posix() if root is not None else path.name,
                'entry_identity': identity, 'entry_sha256': digest.hexdigest(),
                'binding': {'root': str(root) if root is not None else None, 'entry': str(path), **scope_fields},
                'scope': preview_scope}
            if kind == 'direct-file':
                resolved.update(compiled_html=prepared['compiled'], render_links=dict(prepared['links']))
            return resolved

    previews = HtmlPreviewSessions(authorize)
    service.html_previews = previews
    prefix = '/html-previews'

    def enabled(request):
        if not html_preview.ENABLED:
            raise HTTPException(503, 'HTML 预览尚未启用。')
        if not supports_preview_request(request.scope):
            raise HTTPException(403, '请使用支持安全来源元数据的现代浏览器打开 HTML 预览。')

    async def run(method, *args):
        try:
            result = await asyncio.to_thread(method, *args)
            return JSONResponse(result, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except Exception as error:
            raise converted(error) from None

    @router.post(prefix)
    async def create(request: Request):
        owner = user(request); enabled(request)
        data = await body(request)
        origin = urlsplit(str(request.url))
        return await run(previews.create, owner, data, origin.scheme + '://' + origin.netloc)

    @router.get(prefix + '/{preview_id}')
    async def read(request: Request, preview_id: str, generation: str):
        owner = user(request); enabled(request)
        if set(request.query_params) != {'generation'}:
            raise HTTPException(400, '预览读取参数无效。')
        return await run(previews.read, owner, preview_id, generation)

    @router.post(prefix + '/{preview_id}/reload')
    async def reload(request: Request, preview_id: str):
        owner = user(request); enabled(request)
        return await run(previews.reload, owner, preview_id, await body(request))

    @router.delete(prefix + '/{preview_id}')
    async def revoke(request: Request, preview_id: str):
        owner = user(request); enabled(request)
        data = await body(request)
        if set(data) != {'generation'} or not isinstance(data['generation'], str):
            raise HTTPException(400, '关闭预览参数无效。')
        return await run(previews.revoke, owner, preview_id, data['generation'])

    @router.post(prefix + '/{preview_id}/open-external')
    async def open_external(request: Request, preview_id: str):
        owner = user(request); enabled(request)
        return await run(previews.open_external, owner, preview_id, await body(request))

    @router.post(prefix + '/{preview_id}/resolve-address')
    async def resolve_address(request: Request, preview_id: str):
        owner = user(request); enabled(request)
        return await run(previews.resolve_address, owner, preview_id, await body(request))

    return previews
