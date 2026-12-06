"""Exact-file routes share authenticated view ownership; no path parameter."""
import asyncio
from urllib.parse import quote

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .direct_path_files import DirectPathFiles
from .workspace import WorkspaceConflict
from .workspace_http import _WorkspaceDownloadResponse


def install_direct_path_file_routes(router, direct_paths, user, body, converted, *, writes=None):
    from .local_file_writes_http import save_response
    files = DirectPathFiles(direct_paths)
    prefix = '/file-scopes/files/{scope_id}'
    headers = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'}

    def failure(error):
        if isinstance(error, WorkspaceConflict):
            return HTTPException(409, str(error))
        return converted(error)

    def query(request):
        keys = {'client_id','page_id','view_id','scope_epoch'}
        if set(request.query_params) != keys or any(len(request.query_params.getlist(key)) != 1 for key in keys):
            raise HTTPException(400, '精确文件范围参数无效。')
        return ({key:request.query_params[key] for key in ('client_id','page_id','view_id')}, request.query_params['scope_epoch'])

    async def payload(request, extra=(), optional=()):
        value = await body(request)
        if request.query_params or set(value) - set(optional) != {'client_scope','scope_epoch',*extra}:
            raise HTTPException(400, '精确文件范围参数无效。')
        return value

    async def run(function, *args):
        try:
            return JSONResponse(await asyncio.to_thread(function,*args),headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.get(prefix+'/file')
    async def read(request: Request, scope_id: str):
        owner, (client,epoch) = user(request), query(request)
        return await run(files.read,owner,scope_id,client,epoch)

    @router.put(prefix+'/file')
    async def save(request: Request, scope_id: str):
        owner, value = user(request), await payload(request,{'content','revision'},{'write_request'})
        return await save_response(writes,request,owner,value,run,files.save,owner,scope_id,value['client_scope'],value['scope_epoch'],value['content'],value['revision'])

    @router.post(prefix+'/reference')
    async def reference(request: Request, scope_id: str):
        owner, value = user(request), await payload(request)
        return await run(files.reference,owner,scope_id,value['client_scope'],value['scope_epoch'])

    @router.get(prefix+'/download')
    async def download(request: Request, scope_id: str):
        owner, (client,epoch) = user(request), query(request)
        operation = asyncio.create_task(asyncio.to_thread(files.download,owner,scope_id,client,epoch))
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
                    block = source.read(min(65536,remaining))
                    if not block:
                        raise OSError('文件在下载期间发生变化，请重新下载。')
                    remaining -= len(block)
                    yield block
            finally:
                source.close()
        return _WorkspaceDownloadResponse(source,chunks(),media_type='application/octet-stream',headers={
            **headers, 'Content-Length':str(info['size']),
            'Content-Disposition':"attachment; filename*=UTF-8''"+quote(info['name'],safe=''),
            'X-File-Scope-Id':info['scope_id'], 'X-File-Scope-Epoch':info['scope_epoch']})

    return files
