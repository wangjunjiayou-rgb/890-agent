"""Explicit picked-folder routes; no project registry or execution-directory side effects."""
import asyncio
import threading
from urllib.parse import quote

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .selected_folder_picker import PickerUnavailable
from .selected_folders import SelectedFolders
from .workspace import WorkspaceConflict
from .quick_open import QuickOpenUnavailable
from .workspace_http import _WorkspaceDownloadResponse


def install_selected_folder_routes(router, workspace, user, body, converted, *, registry=None, quick_open=None, writes=None):
    from .local_file_writes_http import save_response
    from .selected_folder_files import SelectedFolderFiles
    folders = registry if registry is not None else SelectedFolders(workspace.service)
    files = SelectedFolderFiles(workspace, folders, quick_open=quick_open)
    prefix = '/file-scopes'
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}

    def failure(error):
        if isinstance(error, WorkspaceConflict):
            return HTTPException(409, str(error))
        if isinstance(error, (PickerUnavailable, QuickOpenUnavailable)):
            return HTTPException(503, str(error))
        return converted(error)

    def query(request, extra=()):
        keys = {'client_id', 'page_id', 'view_id', 'scope_epoch', *extra}
        if any(key not in keys or len(request.query_params.getlist(key)) != 1 for key in request.query_params):
            raise HTTPException(400, '临时文件范围参数无效。')
        return ({key: request.query_params.get(key) for key in ('client_id', 'page_id', 'view_id')},
                request.query_params.get('scope_epoch'))

    async def payload(request, extra=(), optional=()):
        value = await body(request)
        required = {'client_scope', 'scope_epoch', *extra}
        if request.query_params or not required <= set(value) or set(value) - required - set(optional):
            raise HTTPException(400, '临时文件范围参数无效。')
        return value

    async def run(function, *args):
        try:
            value = await asyncio.to_thread(function, *args)
            return JSONResponse(value, headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.get(prefix + '/status')
    async def status(request: Request):
        user(request)
        if request.query_params:
            raise HTTPException(400, '临时文件范围状态不接受参数。')
        return JSONResponse({'host_id': 'local', 'scope_epoch': folders.epoch}, headers=headers)

    @router.post(prefix + '/pick')
    async def pick(request: Request):
        owner, value = user(request), await payload(request, {'request_id'}, {'initial'})
        cancel = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(folders.pick, owner, value['request_id'],
            value['client_scope'], value['scope_epoch'], value.get('initial'), cancel))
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
                # Metadata only: also revoke a grant minted just as the request left.
                try:
                    folders.cancel_pick(owner, value['request_id'], value['client_scope'], value['scope_epoch'])
                except (WorkspaceConflict, ValueError):
                    pass
            if not operation.done():
                cancel.set()
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.delete(prefix + '/picks/{request_id}')
    async def cancel_pick(request: Request, request_id: str):
        owner, value = user(request), await payload(request)
        return await run(folders.cancel_pick, owner, request_id, value['client_scope'], value['scope_epoch'])

    @router.post(prefix + '/revoke-view')
    async def revoke_view(request: Request):
        owner, value = user(request), await payload(request)
        return await run(folders.revoke_view, owner, value['client_scope'], value['scope_epoch'])

    @router.delete(prefix + '/{scope_id}')
    async def revoke(request: Request, scope_id: str):
        owner, value = user(request), await payload(request)
        return await run(folders.revoke, owner, scope_id, value['client_scope'], value['scope_epoch'])

    @router.get(prefix + '/{scope_id}/workspace/tree')
    async def tree(request: Request, scope_id: str, path: str = '', offset: int = 0):
        owner, (client, epoch) = user(request), query(request, {'path', 'offset'})
        return await run(files.tree, owner, scope_id, client, epoch, path, offset)

    @router.get(prefix + '/{scope_id}/workspace/text-search')
    @router.get(prefix + '/{scope_id}/workspace/quick-open')
    async def search(request: Request, scope_id: str):
        text = request.url.path.endswith('/text-search')
        owner, (client, epoch) = user(request), query(request, {'query', 'file_mask'} if text else {'query'})
        cancelled = threading.Event()
        operation = asyncio.create_task(asyncio.to_thread(files.search, owner, scope_id, client,
            epoch, request.query_params.get('query', ''), cancelled,
            **({'text': True, 'file_mask': request.query_params.get('file_mask', '')} if text else {})))
        try:
            while not operation.done():
                await asyncio.wait({operation}, timeout=.05)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            return JSONResponse(operation.result(), headers=headers)
        except Exception as error:
            raise failure(error) from None
        finally:
            cancelled.set()
            if not operation.done():
                operation.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)

    @router.post(prefix + '/{scope_id}/workspace/quick-open/recent')
    async def recent(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path'})
        return await run(files.record_open, owner, scope_id, value['client_scope'], value['scope_epoch'], value['path'])

    @router.get(prefix + '/{scope_id}/workspace/file')
    async def read(request: Request, scope_id: str, path: str):
        owner, (client, epoch) = user(request), query(request, {'path'})
        return await run(files.read, owner, scope_id, client, epoch, path)

    @router.put(prefix + '/{scope_id}/workspace/file')
    async def save(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path', 'content', 'revision'}, {'write_request'})
        return await save_response(writes, request, owner, value, run, files.save, owner, scope_id, value['client_scope'], value['scope_epoch'],
                         value['path'], value['content'], value['revision'])

    @router.post(prefix + '/{scope_id}/workspace/reference')
    async def reference(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path'})
        return await run(files.reference, owner, scope_id, value['client_scope'], value['scope_epoch'], value['path'])

    @router.post(prefix + '/{scope_id}/workspace/open')
    async def open_default(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path'})
        return await run(files.open_default, owner, scope_id, value['client_scope'], value['scope_epoch'], value['path'])

    @router.get(prefix + '/{scope_id}/workspace/download')
    async def download(request: Request, scope_id: str, path: str):
        owner, (client, epoch) = user(request), query(request, {'path'})
        operation = asyncio.create_task(asyncio.to_thread(files.download, owner, scope_id, client, epoch, path))
        try:
            source, info = await asyncio.shield(operation)
        except asyncio.CancelledError:
            def close_ready(task):
                if not task.cancelled() and task.exception() is None:
                    task.result()[0].close()
            operation.add_done_callback(close_ready)
            raise
        except Exception as error:
            raise failure(error) from None
        def chunks():
            try:
                remaining = info['size']
                while remaining:
                    block = source.read(min(65536, remaining))
                    if not block:
                        raise OSError('文件在下载期间发生变化，请重新下载。')
                    remaining -= len(block)
                    yield block
            finally:
                source.close()
        return _WorkspaceDownloadResponse(source, chunks(), media_type='application/octet-stream', headers={
            **headers, 'Content-Length': str(info['size']),
            'Content-Disposition': "attachment; filename*=UTF-8''" + quote(info['name'], safe=''),
            'X-File-Scope-Id': info['scope_id'], 'X-File-Scope-Epoch': info['scope_epoch'],
            'X-Workspace-Root-Id': info['root_id'], 'X-Workspace-Root': quote(info['root'], safe='')})

    @router.on_event('shutdown')
    async def shutdown():
        try:
            await asyncio.to_thread(files.close)
        finally:
            await asyncio.to_thread(folders.close)

    return folders
