"""Source-bound file menus; clipboard/save destination remain client user actions."""
import asyncio
import threading
from urllib.parse import quote

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .markdown_link_actions import MarkdownLinkActions, MarkdownLinkDownload


FIELDS = {'conversation_id', 'source', 'reference', 'revision', 'view'}
HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}


def install_markdown_link_action_routes(router, workspace, folders, direct, user, body, converted):
    actions = MarkdownLinkActions(workspace, folders, direct)
    pending, retired, downloads = {}, set(), set()

    def retain(coro):
        task = asyncio.create_task(coro)
        retired.add(task)
        def done(task):
            retired.discard(task)
            if not task.cancelled():
                task.exception()
        task.add_done_callback(done)
        return task

    async def close_download(value):
        try:
            await asyncio.to_thread(value.close)
        finally:
            downloads.discard(value)

    async def invoke(request, owner, value, method, *extra):
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(method, owner, value['conversation_id'],
            value['source'], value['reference'], value['revision'], value['view'], *extra, cancel=cancel))
        retiring = False
        def retire():
            nonlocal retiring
            if retiring:
                return
            retiring = True
            cancel.set()
            async def finish():
                try:
                    result = await asyncio.shield(operation)
                except (Exception, asyncio.CancelledError):
                    return
                if isinstance(result, MarkdownLinkDownload):
                    await close_download(result)
            retain(finish())
        pending[operation] = retire
        def completed(task):
            pending.pop(task, None)
            if not task.cancelled():
                task.exception()
        operation.add_done_callback(completed)
        async def disconnected():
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
            result = operation.result()
            if isinstance(result, MarkdownLinkDownload):
                downloads.add(result)
            delivered = True
            return result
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

    async def payload(request, required, optional=frozenset()):
        owner, value = user(request), await body(request)
        if request.query_params or not isinstance(value, dict) or not required <= set(value) <= required | optional:
            raise HTTPException(400, 'Markdown 文件动作参数无效。')
        return owner, value

    @router.post('/file-markdown/link-info')
    async def info(request: Request):
        owner, value = await payload(request, FIELDS)
        result = await invoke(request, owner, value, actions.info)
        return JSONResponse(result, headers=HEADERS)

    @router.post('/file-markdown/link-action')
    async def action(request: Request):
        owner, value = await payload(request, FIELDS | {'action', 'target_stamp'}, {'target_id', 'target_revision'})
        if (value['action'] == 'open-with' and 'target_id' not in value or
                value['action'] != 'open-with' and {'target_id', 'target_revision'} & set(value) or
                'target_revision' in value and not isinstance(value['target_revision'], str)):
            raise HTTPException(400, '打开应用参数与文件动作不一致。')
        result = await invoke(request, owner, value, actions.action, value['action'], value['target_stamp'],
            value.get('target_id'), value.get('target_revision'))
        return JSONResponse(result, headers=HEADERS)

    class DownloadResponse(StreamingResponse):
        def __init__(self, stream):
            self.stream = stream
            def chunks():
                while block := stream.read(65536):
                    yield block
            details = stream.info
            super().__init__(chunks(), media_type='application/octet-stream', headers={**HEADERS,
                'Content-Length': str(details['size']),
                'Content-Disposition': "attachment; filename*=UTF-8''" + quote(details['name'], safe=''),
                'X-Markdown-Source-Revision': details['source_revision'],
                'X-Markdown-Target-Stamp': details['target_stamp']})

        async def __call__(self, scope, receive, send):
            try:
                await super().__call__(scope, receive, send)
            finally:
                await asyncio.shield(retain(close_download(self.stream)))

    @router.post('/file-markdown/link-download')
    async def download(request: Request):
        owner, value = await payload(request, FIELDS | {'target_stamp'})
        result = await invoke(request, owner, value, actions.download, value['target_stamp'])
        try:
            return DownloadResponse(result)
        except BaseException:
            await asyncio.shield(retain(close_download(result)))
            raise

    @router.on_event('shutdown')
    async def shutdown():
        for retire in list(pending.values()):
            retire()
        if pending:
            await asyncio.gather(*list(pending), return_exceptions=True)
        for download in list(downloads):
            retain(close_download(download))
        if retired:
            await asyncio.gather(*list(retired), return_exceptions=True)

    return actions
