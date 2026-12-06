"""Two explicit stages. Neither caller paths nor lookup identities are file-consumer grants."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .direct_paths import DirectPaths, DirectPathUnavailable
from .workspace import WorkspaceConflict


def install_direct_path_routes(router, workspace, user, body, converted, *, registry, provider=None):
    direct = provider or DirectPaths(workspace, registry)
    prefix = '/file-scopes/direct'
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}
    cleanup_tasks = set()

    def retire(operation, cancel, cleanup):
        cancel.set()
        async def finish():
            try:
                await asyncio.shield(operation)
            except (Exception, asyncio.CancelledError):
                pass
            finally:
                # A mint can still hold folders.lock. Never acquire it on the
                # HTTP event loop; retain cleanup ownership until it finishes.
                await asyncio.to_thread(cleanup)
        task = asyncio.create_task(finish())
        cleanup_tasks.add(task)
        task.add_done_callback(cleanup_tasks.discard)

    async def payload(request, extra):
        value = await body(request)
        if request.query_params or set(value) != {'client_scope', 'scope_epoch', *extra}:
            raise HTTPException(400, '精确路径查询参数无效。')
        return value

    def failure(error):
        if isinstance(error, WorkspaceConflict):
            return HTTPException(409, str(error))
        if isinstance(error, DirectPathUnavailable):
            return HTTPException(503, str(error))
        if isinstance(error, PermissionError):
            return HTTPException(403, str(error))
        return converted(error)

    @router.post(prefix + '/lookup')
    async def lookup(request: Request):
        owner, value = user(request), await payload(request, {'request_id', 'input', 'context'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(direct.lookup, owner, value['request_id'],
            value['client_scope'], value['scope_epoch'], value['input'], value['context'], cancel))
        returned = False
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response = JSONResponse(operation.result(), headers=headers)
            returned = True
            return response
        except Exception as error:
            raise failure(error) from None
        finally:
            if not returned:
                cancel.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.post(prefix + '/accept')
    async def accept(request: Request):
        owner, value = user(request), await payload(request, {'lookup_id'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(direct.accept, owner, value['lookup_id'],
            value['client_scope'], value['scope_epoch'], cancel))
        returned = False
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response = JSONResponse(operation.result(), headers=headers)
            returned = True
            return response
        except Exception as error:
            raise failure(error) from None
        finally:
            if not returned:
                retire(operation, cancel, lambda: direct.cancel_accept(owner, value['lookup_id'],
                    value['client_scope'], value['scope_epoch'], cancel))

    @router.delete(prefix + '/lookups/{request_id}')
    async def cancel(request: Request, request_id: str):
        owner, value = user(request), await payload(request, set())
        try:
            return JSONResponse(await asyncio.to_thread(direct.cancel_lookup, owner, request_id,
                value['client_scope'], value['scope_epoch']), headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.delete(prefix + '/files/{scope_id}')
    async def revoke_file(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, set())
        try:
            return JSONResponse(await asyncio.to_thread(direct.revoke_file, owner, scope_id,
                value['client_scope'], value['scope_epoch']), headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.post(prefix + '/files/{scope_id}/ancestors')
    async def ancestors(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, set())
        try:
            return JSONResponse(await asyncio.to_thread(direct.ancestors, owner, scope_id,
                value['client_scope'], value['scope_epoch']), headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.post(prefix + '/files/{scope_id}/ancestor')
    async def ancestor(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'ancestor_id'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(direct.accept_ancestor, owner, scope_id,
            value['client_scope'], value['scope_epoch'], value['ancestor_id'], cancel))
        returned = False
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response = JSONResponse(operation.result(), headers=headers)
            returned = True
            return response
        except Exception as error:
            raise failure(error) from None
        finally:
            if not returned:
                retire(operation, cancel, lambda: direct.cancel_ancestor(owner, scope_id,
                    value['client_scope'], value['scope_epoch'], value['ancestor_id'], cancel))

    @router.on_event('shutdown')
    async def shutdown():
        if cleanup_tasks:
            await asyncio.gather(*list(cleanup_tasks), return_exceptions=True)
        await asyncio.to_thread(direct.close)

    return direct
