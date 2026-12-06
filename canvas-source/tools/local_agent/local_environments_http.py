"""Environment routes use the existing authenticated local-agent router."""
import asyncio
from fastapi import Request
from .local_environments_api import LocalEnvironmentAPI


def install_routes(router, service, user, body, converted):
    api = LocalEnvironmentAPI(service)

    @router.get('/projects/{project_id}/local-environments')
    async def catalog(request: Request, project_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(api.list, owner, project_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/projects/{project_id}/local-environments/read')
    async def read(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(api.read, owner, project_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/projects/{project_id}/local-environments/save')
    async def save(request: Request, project_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(api.save, owner, project_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.get('/worktree-operations/{operation_id}/environment')
    async def status(request: Request, operation_id: str, offset: int = 0):
        owner = user(request)
        try:
            return await asyncio.to_thread(api.status, owner, operation_id, offset)
        except Exception as error:
            raise converted(error) from None

    @router.post('/worktree-operations/{operation_id}/environment/{action}')
    async def control(request: Request, operation_id: str, action: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(api.control, owner, operation_id, action, data)
        except Exception as error:
            raise converted(error) from None

    service._local_environment_routes_installed = True
