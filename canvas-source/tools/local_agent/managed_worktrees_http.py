"""Managed worktree routes; authentication/error conversion use the existing router."""
import asyncio
from fastapi import Request, HTTPException
from .managed_worktree_settings import WorktreeSettingsPending


def install_routes(router, service, user, body, converted):
    @router.get('/worktree-settings')
    async def worktree_settings(request: Request):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.worktrees().settings().get, owner)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktree-settings')
    async def save_worktree_settings(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().settings().save, owner, data)
        except WorktreeSettingsPending as error:
            raise HTTPException(503, str(error)) from None
        except Exception as error:
            raise converted(error) from None

    @router.get('/worktrees/{worktree_id}/lifecycle')
    async def lifecycle(request: Request, worktree_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.worktrees().lifecycle().lifecycle, owner, worktree_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktrees/{worktree_id}/archive')
    async def archive(request: Request, worktree_id: str):
        owner, data = user(request), await body(request)
        try:
            result = await asyncio.to_thread(service.worktrees().lifecycle().archive, owner, worktree_id, data)
            service.worktrees().cleanup().request(owner, trigger='archive:' + data['operation_id'])
            return result
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktrees/{worktree_id}/restore')
    async def restore(request: Request, worktree_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().lifecycle().restore, owner, worktree_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.get('/conversations/{conversation_id}/worktree-context')
    async def chat_context(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.worktrees().chat_context, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.get('/worktrees')
    async def list_worktrees(request: Request, project_id: str | None = None):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.worktrees().list, owner, project_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktrees')
    async def create_worktree(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().create, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.get('/worktree-operations/{operation_id}')
    async def operation(request: Request, operation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.worktrees().operation, owner, operation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktree-operations/{operation_id}/skip-upstream')
    async def skip_upstream(request: Request, operation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().skip_upstream, owner, operation_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktrees/{worktree_id}/attachments')
    async def attach(request: Request, worktree_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().attach, owner, worktree_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktrees/{worktree_id}/conversations')
    async def new_chat(request: Request, worktree_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.worktrees().new_chat, owner, worktree_id, data)
        except Exception as error:
            raise converted(error) from None
