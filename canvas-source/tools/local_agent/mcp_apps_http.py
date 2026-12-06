"""Authenticated host endpoints. The isolated iframe never gets API authority."""
import asyncio

from fastapi import Request
from fastapi.responses import JSONResponse


def install_app_routes(router, service, user, body, converted):
    from .mcp_viewer_sources import discover
    from .viewer_preferences import install_viewer_preference_routes
    install_viewer_preference_routes(router, service, user, body, converted)

    @router.post('/mcp/settings/{server_id}/viewers')
    async def discover_viewers(request: Request, server_id: str):
        owner = user(request)
        try:
            data = await body(request)
            found = await asyncio.to_thread(discover, service, owner, server_id, data, service.mcp_apps.viewers.generation)
            return JSONResponse(found, headers={'Cache-Control':'no-store'})
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/viewers/open')
    async def open_viewer(request: Request):
        owner = user(request)
        try:
            data = await body(request)
            return await asyncio.to_thread(service.mcp_apps.viewers.open, owner, data, str(request.base_url).rstrip('/'))
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/viewers/{registration_id}/rpc')
    async def viewer_rpc(request: Request, registration_id: str):
        owner = user(request)
        try:
            request.scope['_local_agent_file_viewer'] = await asyncio.to_thread(service.mcp_apps.viewers.file_writable, owner, registration_id)
            return await asyncio.to_thread(service.mcp_apps.viewers.rpc, owner, registration_id, await body(request))
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/viewers/{registration_id}/touch')
    async def touch_viewer(request: Request, registration_id: str):
        owner = user(request)
        try:
            if await body(request):
                raise ValueError('查看器续期请求格式无效。')
            return await asyncio.to_thread(service.mcp_apps.viewers.touch, owner, registration_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/viewers/{registration_id}/close')
    async def close_viewer(request: Request, registration_id: str):
        owner = user(request)
        try:
            if await body(request):
                raise ValueError('查看器关闭请求格式无效。')
            return await asyncio.to_thread(service.mcp_apps.viewers.close, owner, registration_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/apps/open')
    async def open_app(request: Request):
        owner = user(request)
        try:
            data = await body(request)
            if set(data) != {'task_id', 'call_id', 'view_id'} or any(not isinstance(value, str) for value in data.values()):
                raise ValueError('组件打开请求无效。')
            # Derived from the trusted workbench request, not a frame-supplied
            # URL. Existing request middleware enforces host/origin admission.
            parent_origin = str(request.base_url).rstrip('/')
            return await asyncio.to_thread(service.mcp_apps.open, owner, data['task_id'],
                                           data['call_id'], data['view_id'], parent_origin)
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/apps/{registration_id}/rpc')
    async def app_rpc(request: Request, registration_id: str):
        owner = user(request)
        try:
            data = await body(request)
            return await asyncio.to_thread(service.mcp_apps.rpc, owner, registration_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/apps/{registration_id}/touch')
    async def touch_app(request: Request, registration_id: str):
        owner = user(request)
        try:
            if await body(request):
                raise ValueError('组件续期请求无效。')
            return await asyncio.to_thread(service.mcp_apps.touch, owner, registration_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/mcp/apps/{registration_id}/close')
    async def close_app(request: Request, registration_id: str):
        owner = user(request)
        try:
            if await body(request):
                raise ValueError('组件关闭请求无效。')
            return await asyncio.to_thread(service.mcp_apps.close_registration, owner, registration_id)
        except Exception as error:
            raise converted(error) from None
