"""Authenticated explicit link dispatch; no retries or automatic link fetching."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .markdown_links import MarkdownLinks


def install_markdown_link_routes(router, workspace, folders, direct, user, body, converted):
    links = MarkdownLinks(workspace, folders, direct)
    pending = {}
    retired = set()

    @router.post('/file-markdown/open-link')
    async def open_link(request: Request):
        owner, value = user(request), await body(request)
        if request.query_params or set(value) != {'conversation_id', 'source', 'reference', 'revision', 'view', 'browser_preview'}:
            raise HTTPException(400, 'Markdown 文件链接参数无效。')
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(links.open, owner, value['conversation_id'],
            value['source'], value['reference'], value['revision'], value['view'], value['browser_preview'], cancel))
        retiring = False
        def retire():
            nonlocal retiring
            if retiring:
                return
            retiring = True
            cancel.set()
            async def finish():
                try:
                    await asyncio.shield(operation)
                except (Exception, asyncio.CancelledError):
                    pass
                await asyncio.to_thread(links.cleanup, cancel)
            task = asyncio.create_task(finish())
            retired.add(task)
            task.add_done_callback(retired.discard)
        pending[operation] = retire
        def completed(task):
            pending.pop(task, None)
            if not task.cancelled():
                task.exception()
            if cancel.is_set():
                retire()
        operation.add_done_callback(completed)
        async def disconnected():
            # Read the ASGI disconnect in its own cancellable task. Starlette's
            # is_disconnected CancelScope can swallow this handler's cancellation.
            while True:
                if (await request.receive())['type'] == 'http.disconnect':
                    return
        watcher = asyncio.create_task(disconnected())
        delivered = False
        try:
            done, _ = await asyncio.wait({operation, watcher}, return_when=asyncio.FIRST_COMPLETED)
            if watcher in done:
                watcher.result()
                raise asyncio.CancelledError()
            response = JSONResponse(operation.result(), headers={
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
            delivered = True
            return response
        except Exception as error:
            if isinstance(error, FileNotFoundError):
                raise HTTPException(404, '文件链接目标不存在。') from None
            raise converted(error) from None
        finally:
            if not delivered:
                retire()
            watcher.cancel()
            try:
                await asyncio.gather(watcher, return_exceptions=True)
            except asyncio.CancelledError:
                retire()
                raise

    @router.on_event('shutdown')
    async def shutdown():
        for retire in list(pending.values()):
            retire()
        if pending:
            await asyncio.gather(*list(pending), return_exceptions=True)
        if retired:
            await asyncio.gather(*list(retired), return_exceptions=True)

    return links
