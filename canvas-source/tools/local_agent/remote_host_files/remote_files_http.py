"""QA-only readonly routes; authenticated owner is provided by the hosting service."""
import asyncio
import json
import threading

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from .remote_hosts import RemoteError
from .remote_file_views import RemoteFileViews
from .remote_protocol import pairs


def install_remote_file_routes(router, hosts, user, *, views=None, chat_service=None):
    views=views or RemoteFileViews(hosts)
    headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
    cleanup_tasks=set()

    async def payload(request,fields):
        if request.query_params:
            raise HTTPException(400,'invalid_request')
        raw=bytearray()
        async for block in request.stream():
            if len(raw)+len(block)>20000:
                raise HTTPException(413,'request_too_large')
            raw.extend(block)
        try:
            value=json.loads(bytes(raw),object_pairs_hook=pairs)
        except (ValueError,UnicodeError):
            raise HTTPException(400,'invalid_request') from None
        if type(value) is not dict or set(value)!=set(fields):
            raise HTTPException(400,'invalid_request')
        return value

    def failure(error):
        if not isinstance(error,RemoteError):
            return HTTPException(400,'invalid_request')
        code=error.code
        status=404 if code in {'host_not_found','scope_not_found'} else 409
        if code.startswith('invalid_') or code in {'outside_roots','unsupported_file','too_large'}:
            status=400
        if code in {'remote_connection_failed','remote_timeout','remote_protocol_invalid','remote_protocol_failed','host_key_mismatch','local_exit_unconfirmed','wsl_unavailable','wsl_discovery_unavailable','wsl_transport_unavailable'}:
            status=503
        return HTTPException(status,code)

    async def run(request,function,*args,cleanup=None):
        cancel=threading.Event()
        operation=asyncio.create_task(asyncio.to_thread(function,*args,cancel=cancel))
        delivered=False
        try:
            while not operation.done():
                await asyncio.wait({operation},timeout=.04)
                if not operation.done() and await request.is_disconnected():
                    raise asyncio.CancelledError()
            response=JSONResponse(operation.result(),headers=headers)
            delivered=True
            return response
        except Exception as error:
            raise failure(error) from None
        finally:
            if not delivered:
                cancel.set()
                async def finish():
                    try:
                        result=await asyncio.shield(operation)
                        if cleanup:
                            await asyncio.to_thread(cleanup,result)
                    except (Exception,asyncio.CancelledError): pass
                task=asyncio.create_task(finish())
                cleanup_tasks.add(task)
                task.add_done_callback(cleanup_tasks.discard)

    if chat_service is not None:
        from .wsl_composer_files import browse_files, search_files

        @router.post('/wsl-chat/file-tree')
        async def browse_chat_files(request: Request):
            owner = user(request)
            data = await payload(request, {'conversation_id','target','path','cursor'})
            return await run(request, browse_files, chat_service, owner, data)

        @router.post('/wsl-chat/file-search')
        async def search_chat_files(request: Request):
            owner = user(request)
            data = await payload(request, {'conversation_id','target','query'})
            return await run(request, search_files, chat_service, owner, data)

    @router.post('/remote-file-hosts/{host_id}/connect')
    async def connect(request:Request,host_id:str):
        owner=user(request);value=await payload(request,{'config_revision'})
        return await run(request,hosts.connect,owner,host_id,value['config_revision'],cleanup=lambda result:hosts.discard_connection(owner,result))

    @router.post('/remote-file-hosts/{host_id}/disconnect')
    async def disconnect(request:Request,host_id:str):
        owner=user(request);value=await payload(request,{'config_revision'})
        try:
            await asyncio.to_thread(hosts.disconnect,owner,host_id,value['config_revision'])
            return JSONResponse({'disconnected':True},headers=headers)
        except Exception as error: raise failure(error) from None

    @router.post('/remote-file-hosts/{host_id}/views')
    async def create(request:Request,host_id:str):
        owner=user(request);value=await payload(request,{'config_revision','connection_epoch','client_scope'})
        host={k:value[k] for k in ('config_revision','connection_epoch')};host['host_id']=host_id
        return await run(request,views.create,owner,host,value['client_scope'],cleanup=lambda result:views.discard_view(owner,value['client_scope'],result))

    @router.post('/remote-file-scopes/{scope_id}/home')
    async def home(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch'})
        try:
            return JSONResponse(await asyncio.to_thread(views.home,owner,scope_id,value['client_scope'],value['scope_epoch']),headers=headers)
        except Exception as error: raise failure(error) from None

    @router.post('/remote-file-scopes/{scope_id}/metadata')
    async def metadata(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch','request_id','path'})
        return await run(request,views.operate,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],'metadata',value['path'],cleanup=lambda result:views.discard_metadata(owner,value['client_scope'],result))

    @router.post('/remote-file-scopes/{scope_id}/read')
    async def read(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch','request_id','file_token'})
        return await run(request,views.operate,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],'read',value['file_token'])

    @router.post('/remote-file-scopes/{scope_id}/markdown/{action}')
    async def markdown(request:Request,scope_id:str,action:str):
        if action not in {'read','image','link'}:raise HTTPException(404,'unsupported_operation')
        owner=user(request)
        fields={'client_scope','scope_epoch','request_id','file_token'} | (set() if action=='read' else {'source_revision','reference'})
        value=await payload(request,fields)
        parameters={key:value[key] for key in fields-{'client_scope','scope_epoch','request_id'}}
        cleanup=(lambda result:views.discard_metadata(owner,value['client_scope'],result)) if action=='link' else None
        return await run(request,views.operate,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],
                         'markdown-'+action,parameters,cleanup=cleanup)

    @router.delete('/remote-file-scopes/{scope_id}/requests/{request_id}')
    async def cancel(request:Request,scope_id:str,request_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch'})
        try:
            return JSONResponse(await asyncio.to_thread(views.cancel,owner,scope_id,value['client_scope'],value['scope_epoch'],request_id),headers=headers)
        except Exception as error: raise failure(error) from None

    @router.post('/remote-file-scopes/{scope_id}/tree')
    async def tree(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch','request_id','root_id','path','cursor'})
        parameters={key:value[key] for key in ('root_id','path','cursor')}
        return await run(request,views.operate,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],'tree',parameters)

    @router.post('/remote-file-scopes/{scope_id}/search')
    async def search(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch','request_id','root_id','query'})
        parameters={key:value[key] for key in ('root_id','query')}
        return await run(request,views.operate,owner,scope_id,value['client_scope'],value['scope_epoch'],value['request_id'],'search',parameters)

    @router.delete('/remote-file-scopes/{scope_id}')
    async def revoke(request:Request,scope_id:str):
        owner=user(request);value=await payload(request,{'client_scope','scope_epoch'})
        try:
            return JSONResponse(await asyncio.to_thread(views.revoke,owner,scope_id,value['client_scope'],value['scope_epoch']),headers=headers)
        except Exception as error: raise failure(error) from None

    @router.on_event('shutdown')
    async def shutdown():
        await asyncio.to_thread(views.close)
        if cleanup_tasks:
            await asyncio.gather(*list(cleanup_tasks),return_exceptions=True)

    return views
