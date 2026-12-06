"""Authenticated image bytes bound to the current Markdown file and revision."""
import asyncio
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .markdown_images import MarkdownImages


def install_markdown_image_routes(router, workspace, folders, direct, user, body, converted):
    images = MarkdownImages(workspace, folders, direct)
    pending = set()

    @router.post('/file-markdown/image')
    async def read_image(request: Request):
        owner = user(request)
        value = await body(request)
        if request.query_params or set(value) != {'conversation_id', 'source', 'reference', 'revision'}:
            raise HTTPException(400, 'Markdown 图片读取参数无效。')
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(images.read, owner, value['conversation_id'],
            value['source'], value['reference'], value['revision'], cancel))
        pending.add(operation)
        def completed(task):
            pending.discard(task)
            if not task.cancelled():
                task.exception()
        operation.add_done_callback(completed)
        async def wait_for_disconnect():
            while True:
                message = await request.receive()
                if message['type'] == 'http.disconnect':
                    return
        # The body has already been read. Keep the ASGI receive separate from the
        # route task so a socket probe cannot absorb cancellation of that task.
        disconnect = asyncio.create_task(wait_for_disconnect())
        try:
            done, _ = await asyncio.wait({operation, disconnect}, return_when=asyncio.FIRST_COMPLETED)
            if operation not in done:
                disconnect.result()
                raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers={
                'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except Exception as error:
            raise converted(error) from None
        finally:
            # The retained worker owns its handles until its finally blocks run.
            # Cancellation never closes handles from the HTTP event-loop thread.
            cancel.set()
            disconnect.cancel()
            await asyncio.gather(disconnect, return_exceptions=True)

    @router.on_event('shutdown')
    async def shutdown():
        if pending:
            await asyncio.gather(*list(pending), return_exceptions=True)

    return images
