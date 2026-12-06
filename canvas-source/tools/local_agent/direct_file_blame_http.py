"""Authenticated exact-file Git provenance; no client-supplied repository or path."""
import asyncio

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .direct_file_blame import DirectFileBlame, DirectFileBlameEvents
from .workspace import WorkspaceConflict


def install_direct_file_blame_routes(router, workspace, user, body, converted, *, direct_paths):
    files, events = DirectFileBlame(workspace, direct_paths), DirectFileBlameEvents(workspace, direct_paths)
    prefix = '/file-scopes/files/{scope_id}/blame'
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}

    def failure(error):
        return HTTPException(409, str(error)) if isinstance(error, WorkspaceConflict) else converted(error)

    async def payload(request, required=(), optional=()):
        value = await body(request)
        keys = {'client_scope', 'scope_epoch', *required}
        if request.query_params or not isinstance(value, dict) or not keys <= set(value) or set(value) - keys - set(optional):
            raise HTTPException(400, '精确文件提交信息参数无效。')
        return value

    @router.post(prefix)
    async def blame(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'revision'}, {'refresh'})
        if 'refresh' in value and value['refresh'] is not True:
            raise HTTPException(400, '提交信息刷新参数无效。')
        try:
            result = await asyncio.to_thread(files.read, owner, scope_id, value['client_scope'], value['scope_epoch'], value['revision'], value.get('refresh', False))
            return JSONResponse(result, headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.post(prefix + '/events')
    async def observe(request: Request, scope_id: str):
        owner, value = user(request), await payload(request)
        try:
            selection = await asyncio.to_thread(events.prepare, owner, scope_id, value['client_scope'], value['scope_epoch'])
        except Exception as error:
            raise failure(error) from None
        return StreamingResponse(events.stream(selection, request.is_disconnected), media_type='text/event-stream',
                                 headers={**headers, 'X-Accel-Buffering': 'no'})

    @router.on_event('shutdown')
    async def close_events():
        await events.close()

    return files, events
