"""Authenticated hooks settings; request bodies never carry native inspection data."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .configuration_hooks_service import HooksSettings
from .configuration_launcher import LauncherError
from .workspace import WorkspaceConflict


def install_hooks_routes(router, service, user, body, converted):
    settings = getattr(service, 'hooks_settings', None)
    if settings is None:
        settings = service.hooks_settings = HooksSettings(service)

    async def run(request, fn, owner, *args):
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(fn, owner, *args, cancel_event=cancel))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.1)
                if not operation.done() and await asyncio.shield(request.is_disconnected()):
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={'Cache-Control': 'no-store',
                                'X-Content-Type-Options': 'nosniff'})
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except LauncherError:
            raise HTTPException(503, 'Hooks 原生组件尚未就绪或读取未完成，请稍后重新读取。') from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancel.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.get('/configuration/hooks')
    async def read(request: Request):
        owner = user(request)
        pairs = list(request.query_params.multi_items())
        if (any(key != 'project_id' or not value or len(value) > 200 for key, value in pairs)
                or len(pairs) > 1):
            raise HTTPException(400, 'Hooks 列表参数无效。')
        return await run(request, settings.list, owner, dict(pairs).get('project_id'))

    @router.put('/configuration/hooks')
    async def write(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, 'Hooks 保存不接受查询参数。')
        return await run(request, settings.write, owner, await body(request))
