"""Authenticated, bounded native metadata reads; no client filesystem authority."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .skill_catalog_host import CatalogHostError
from .skill_catalog_service import SkillCatalogService


def install_skill_catalog_routes(router, service, user, converted):
    catalog = getattr(service, 'skill_catalogs', None)
    if catalog is None:
        catalog = service.skill_catalogs = SkillCatalogService(service)

    @router.get('/skills/catalog')
    async def read(request: Request):
        owner = user(request)
        pairs = list(request.query_params.multi_items())
        if (any(key not in ('project_id', 'conversation_id') or not value or len(value) > 160 for key, value in pairs)
                or len({key for key, _ in pairs}) != len(pairs)):
            raise HTTPException(400, '技能目录上下文参数无效。')
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(catalog.list, owner, **dict(pairs), cancel_event=cancel))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.1)
                # Starlette probes receive inside its own cancelling scope.
                # Keep that scope from consuming cancellation of this request.
                if not operation.done() and await asyncio.shield(request.is_disconnected()):
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except CatalogHostError as error:
            message = ('原生技能目录尚未就绪，请稍后重试。' if error.stage == 'unavailable'
                       else '技能目录读取未完成，请稍后重试。')
            raise HTTPException(503, message) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            cancel.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
