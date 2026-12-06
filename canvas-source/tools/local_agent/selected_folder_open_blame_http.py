"""Picked-folder file opening and Git provenance under the same local auth router."""
import asyncio

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

from .selected_folder_open_blame import SelectedFolderOpenBlame, SelectedFolderBlameEvents
from .workspace import WorkspaceConflict


def install_selected_folder_open_blame_routes(router, workspace, user, body, converted, *, registry):
    files = SelectedFolderOpenBlame(workspace, registry)
    events = SelectedFolderBlameEvents(workspace, registry)
    prefix = '/file-scopes/{scope_id}/workspace'
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}

    def failure(error):
        return HTTPException(409, str(error)) if isinstance(error, WorkspaceConflict) else converted(error)

    async def payload(request, required, optional=()):
        value = await body(request)
        keys = {'client_scope', 'scope_epoch', *required}
        if request.query_params or not isinstance(value, dict) or not keys <= set(value) or set(value) - keys - set(optional):
            raise HTTPException(400, '临时文件范围参数无效。')
        return value

    async def run(function, *args):
        try:
            return JSONResponse(await asyncio.to_thread(function, *args), headers=headers)
        except Exception as error:
            raise failure(error) from None

    @router.get(prefix + '/open-targets')
    async def targets(request: Request, scope_id: str, path: str, entry_kind: str = 'file'):
        owner = user(request)
        keys = {'client_id', 'page_id', 'view_id', 'scope_epoch', 'path', 'entry_kind'}
        if entry_kind not in ('file','directory') or any(key not in keys or len(request.query_params.getlist(key)) != 1 for key in request.query_params):
            raise HTTPException(400, '临时文件范围参数无效。')
        client = {key: request.query_params.get(key) for key in ('client_id', 'page_id', 'view_id')}
        return await run(files.targets, owner, scope_id, client, request.query_params.get('scope_epoch'), path, entry_kind)

    @router.post(prefix + '/open-with')
    async def open_file(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path', 'target_id'}, {'target_revision', 'expected_root', 'entry_kind', 'entry_revision'})
        data = {key: item for key, item in value.items() if key not in {'client_scope', 'scope_epoch'}}
        return await run(files.open, owner, scope_id, value['client_scope'], value['scope_epoch'], data)

    @router.post(prefix + '/git/blame')
    async def blame(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path', 'revision'}, {'refresh'})
        if 'refresh' in value and value['refresh'] is not True:
            raise HTTPException(400, '提交信息刷新参数无效。')
        return await run(files.blame, owner, scope_id, value['client_scope'], value['scope_epoch'],
                         value['path'], value['revision'], value.get('refresh', False))

    @router.post(prefix + '/git/blame/events')
    async def observe(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'path'})
        try:
            selection = await asyncio.to_thread(events.prepare, owner, scope_id, value['client_scope'], value['scope_epoch'], value['path'])
        except Exception as error:
            raise failure(error) from None
        return StreamingResponse(events.stream(selection, request.is_disconnected), media_type='text/event-stream',
                                 headers={**headers, 'X-Accel-Buffering': 'no'})

    @router.on_event('shutdown')
    async def close_events():
        await events.close()

    return files, events
