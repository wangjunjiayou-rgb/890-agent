"""Write-aware editor routes; old read-only request/size/cancellation rules stay unchanged."""
import asyncio
import json
import threading
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from .remote_editor import RemoteFileEditor
from .remote_editor_selection import selection_request
from .remote_edit import REQUEST_LIMIT
from .remote_hosts import RemoteError
from .remote_protocol import pairs


def install_remote_editor_routes(router,views,user):
    editor=RemoteFileEditor(views)
    retained=set()
    headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}

    async def payload(request,fields,limit=20000):
        if request.query_params:raise HTTPException(400,'invalid_request')
        raw=bytearray()
        async for block in request.stream():
            if len(raw)+len(block)>limit:raise HTTPException(413,'request_too_large')
            raw.extend(block)
        try:value=json.loads(bytes(raw),object_pairs_hook=pairs,parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        except (ValueError,UnicodeError):raise HTTPException(400,'invalid_request') from None
        if type(value) is not dict or set(value)!=fields:raise HTTPException(400,'invalid_request')
        return value

    def failure(error):
        if not isinstance(error,RemoteError):return HTTPException(400,'invalid_request')
        code=error.code
        status=404 if code in {'scope_not_found','host_not_found','editor_outcome_unavailable'} else 409
        if code.startswith('invalid_') or code in {'too_large','unsupported_file','hardlinked_file'}:status=400
        if code in {'remote_connection_failed','remote_timeout','remote_protocol_invalid','remote_protocol_failed','host_key_mismatch','local_exit_unconfirmed'}:status=503
        if code == 'selection_provider_error':status=502
        return HTTPException(status,code)

    async def run(request,function,*args):
        cancel=threading.Event()
        operation=asyncio.create_task(asyncio.to_thread(function,*args,cancel=cancel))
        async def watch():
            while True:
                message=await request.receive()
                if message['type']=='http.disconnect':
                    cancel.set();return
        watcher=asyncio.create_task(watch())
        try:
            result=await asyncio.shield(operation)
            return JSONResponse(result,headers=headers)
        except asyncio.CancelledError:
            cancel.set()
            async def finish():
                try:await asyncio.shield(operation)
                except (Exception,asyncio.CancelledError):pass
            task=asyncio.create_task(finish());retained.add(task);task.add_done_callback(retained.discard)
            raise
        except Exception as error:
            raise failure(error) from None
        finally:
            watcher.cancel()
            try:await asyncio.gather(watcher,return_exceptions=True)
            except asyncio.CancelledError:
                cancel.set()
                raise

    common={'client_scope','scope_epoch','request_id'}
    @router.post('/remote-file-scopes/{scope_id}/editor/selection-edit-capabilities')
    async def selection_capabilities(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,common|{'file_token','editor_token'})
        return await run(request,selection_request,editor,owner,scope_id,value,False)

    @router.post('/remote-file-scopes/{scope_id}/editor/selection-edit')
    async def selection_edit(request:Request,scope_id:str):
        from ..text_editor_body import BODY_LIMIT
        owner=user(request);value=await payload(request,common|{'file_token','editor_token','selection'},BODY_LIMIT)
        return await run(request,selection_request,editor,owner,scope_id,value,True)

    @router.post('/remote-file-scopes/{scope_id}/editor/read')
    async def read(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,common|{'file_token'})
        return await run(request,editor.read,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],value['file_token'])

    @router.post('/remote-file-scopes/{scope_id}/editor/save')
    async def save(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,common|{'editor_token','revision','content'},REQUEST_LIMIT)
        return await run(request,editor.save,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],value['editor_token'],value['revision'],value['content'])

    @router.post('/remote-file-scopes/{scope_id}/editor/read-saved')
    async def read_saved(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,common|{'saved_request_id'})
        return await run(request,editor.read_saved,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],value['saved_request_id'])

    @router.post('/remote-file-scopes/{scope_id}/editor/outcome')
    async def outcome(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,common)
        try:result=await asyncio.to_thread(editor.outcome,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'])
        except Exception as error:raise failure(error) from None
        return JSONResponse(result,headers=headers)

    @router.on_event('shutdown')
    async def shutdown():
        await asyncio.to_thread(editor.close)
        if retained:await asyncio.gather(*list(retained),return_exceptions=True)
    return editor
