"""Authenticated preparation channel; rendered HTML never receives this token."""
import asyncio
import json
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .direct_html_renders import DirectHtmlRenders
from .workspace import WorkspaceConflict


def install_direct_html_render_routes(router, direct_paths, user, body, converted):
    renders = DirectHtmlRenders(direct_paths)
    prefix = '/file-scopes/files/{scope_id}/html-renders'
    headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'}
    cleanup_tasks = set()

    def retire(operation, cancel, cleanup):
        cancel.set()
        async def finish():
            try:
                await asyncio.shield(operation)
            except (Exception, asyncio.CancelledError):
                pass
            finally:
                # The worker may hold a scope lock while reading. Never wait
                # for that lock on the request event loop after disconnect.
                await asyncio.to_thread(cleanup)
        task = asyncio.create_task(finish())
        cleanup_tasks.add(task)
        task.add_done_callback(cleanup_tasks.discard)

    async def payload(request, extra, *, compiled=False):
        if compiled:
            # The normal task body limit is 2 MiB. Only this isolated HTML
            # preparation endpoint accepts its bounded UTF-8 expansion.
            chunks = []; size = 0
            async for chunk in request.stream():
                size += len(chunk)
                if size > 32 * 1024 * 1024:
                    raise HTTPException(413,'HTML 准备内容过大。')
                chunks.append(chunk)
            try:
                value = json.loads(b''.join(chunks))
            except (ValueError,UnicodeError):
                raise HTTPException(400,'HTML 准备格式无效。') from None
        else:
            value = await body(request)
        if request.query_params or not isinstance(value,dict) or set(value) != {'client_scope','scope_epoch',*extra}:
            raise HTTPException(400,'HTML 准备参数无效。')
        return value

    async def run(function, *args):
        try:
            return JSONResponse(await asyncio.to_thread(function,*args),headers=headers)
        except WorkspaceConflict as error:
            raise HTTPException(409,str(error)) from None
        except Exception as error:
            raise converted(error) from None

    @router.post(prefix)
    async def begin(request: Request, scope_id: str):
        owner, value = user(request), await payload(request,{'request_id'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(renders.begin,owner,scope_id,
            value['client_scope'],value['scope_epoch'],value['request_id'],cancel))
        returned = False
        try:
            while not operation.done():
                await asyncio.wait({operation},timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response = JSONResponse(operation.result(),headers=headers)
            returned = True
            return response
        except WorkspaceConflict as error:
            raise HTTPException(409,str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            if not returned:
                retire(operation,cancel,lambda:renders.cancel_begin(cancel))

    @router.post(prefix+'/{render_id}/resource')
    async def resource(request: Request, scope_id: str, render_id: str):
        owner, value = user(request), await payload(request,{'relative_path'})
        return await run(renders.resource,owner,scope_id,value['client_scope'],value['scope_epoch'],render_id,value['relative_path'])

    @router.post(prefix+'/{render_id}/commit')
    async def commit(request: Request, scope_id: str, render_id: str):
        owner, value = user(request), await payload(request,{'contents','links'},compiled=True)
        return await run(renders.commit,owner,scope_id,value['client_scope'],value['scope_epoch'],render_id,value['contents'],value['links'])

    @router.delete(prefix+'/{render_id}')
    async def discard(request: Request, scope_id: str, render_id: str):
        owner, value = user(request), await payload(request,set())
        return await run(renders.discard,owner,scope_id,value['client_scope'],value['scope_epoch'],render_id)

    @router.post(prefix+'/{render_id}/follow')
    async def follow(request: Request, scope_id: str, render_id: str):
        owner, value = user(request), await payload(request,{'href'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(renders.follow_link,owner,scope_id,
            value['client_scope'],value['scope_epoch'],render_id,value['href'],cancel))
        returned = False
        try:
            while not operation.done():
                await asyncio.wait({operation},timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response = JSONResponse(operation.result(),headers=headers)
            returned = True
            return response
        except WorkspaceConflict as error:
            raise HTTPException(409,str(error)) from None
        except Exception as error:
            raise converted(error) from None
        finally:
            if not returned:
                retire(operation,cancel,lambda:direct_paths.cancel_related_file(
                    owner,scope_id,value['client_scope'],value['scope_epoch'],cancel))

    @router.on_event('shutdown')
    async def close():
        if cleanup_tasks:
            await asyncio.gather(*list(cleanup_tasks))
        await asyncio.to_thread(renders.close)

    return renders
