"""Exact-file application operations under the existing authenticated router."""
import asyncio

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .direct_file_open import DirectFileOpen
from .workspace import WorkspaceConflict


def install_direct_file_open_routes(router, workspace, user, body, converted, *, direct_paths):
    files = DirectFileOpen(workspace, direct_paths)
    prefix = '/file-scopes/files/{scope_id}'
    headers = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}

    async def payload(request, required=(), optional=()):
        value = await body(request)
        keys = {'client_scope', 'scope_epoch', *required}
        if request.query_params or not isinstance(value, dict) or not keys <= set(value) or set(value) - keys - set(optional):
            raise HTTPException(400, '精确文件范围参数无效。')
        return value

    async def run(function, *args):
        try:
            return JSONResponse(await asyncio.to_thread(function, *args), headers=headers)
        except Exception as error:
            raise (HTTPException(409, str(error)) if isinstance(error, WorkspaceConflict) else converted(error)) from None

    @router.get(prefix + '/open-targets')
    async def targets(request: Request, scope_id: str):
        owner = user(request)
        keys = {'client_id', 'page_id', 'view_id', 'scope_epoch'}
        if set(request.query_params) != keys or any(len(request.query_params.getlist(key)) != 1 for key in keys):
            raise HTTPException(400, '精确文件范围参数无效。')
        client = {key: request.query_params[key] for key in ('client_id', 'page_id', 'view_id')}
        return await run(files.targets, owner, scope_id, client, request.query_params['scope_epoch'])

    @router.post(prefix + '/open-with')
    async def open_file(request: Request, scope_id: str):
        owner, value = user(request), await payload(request, {'target_id'}, {'target_revision'})
        data = {key: item for key, item in value.items() if key not in {'client_scope', 'scope_epoch'}}
        return await run(files.open, owner, scope_id, value['client_scope'], value['scope_epoch'], data)

    @router.post(prefix + '/open')
    async def open_default(request: Request, scope_id: str):
        owner, value = user(request), await payload(request)
        return await run(files.open_default, owner, scope_id, value['client_scope'], value['scope_epoch'])

    return files
