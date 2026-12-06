"""Authenticated local settings routes; no private key contents cross HTTP."""
import asyncio
import json
import threading

from fastapi import HTTPException,Request
from fastapi.responses import JSONResponse
from .remote_hosts import RemoteError
from .remote_protocol import pairs


def install_remote_host_settings_routes(router,registry,user):
    headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
    retired=set()

    def error(value):
        if not isinstance(value,RemoteError):return HTTPException(400,'invalid_request')
        code=value.code
        status=404 if code=='host_not_found' else 409
        if code.startswith('invalid_') or code in {'host_key_confirmation_required','wsl_discovery_required'}:status=400
        if code in {'configuration_unavailable','host_key_unavailable','host_key_ambiguous','remote_timeout','local_exit_unconfirmed','wsl_unavailable','wsl_discovery_unavailable','wsl_transport_unavailable'}:status=503
        return HTTPException(status,code)

    async def payload(request,fields):
        if request.query_params:raise HTTPException(400,'invalid_request')
        raw=bytearray()
        async for block in request.stream():
            if len(raw)+len(block)>20000:raise HTTPException(413,'request_too_large')
            raw.extend(block)
        try:value=json.loads(bytes(raw),object_pairs_hook=pairs)
        except (ValueError,UnicodeError):raise HTTPException(400,'invalid_request') from None
        if type(value) is not dict or set(value)!=fields:raise HTTPException(400,'invalid_request')
        return value

    async def call(function,*args):
        try:return JSONResponse(await asyncio.to_thread(function,*args),headers=headers)
        except Exception as failure:raise error(failure) from None

    @router.get('/remote-hosts')
    async def listing(request:Request):
        owner=user(request)
        if request.query_params:raise HTTPException(400,'invalid_request')
        return await call(registry.list,owner)

    @router.post('/remote-hosts/probe')
    async def probe(request:Request):
        owner=user(request);value=await payload(request,{'address','port','request_id'})
        cancel=threading.Event();delivered=False
        operation=asyncio.create_task(asyncio.to_thread(registry.probes.probe,owner,value['address'],value['port'],value['request_id'],cancel=cancel))
        try:
            while not operation.done():
                await asyncio.wait({operation},timeout=.04)
                if not operation.done() and await request.is_disconnected():raise asyncio.CancelledError()
            response=JSONResponse(operation.result(),headers=headers);delivered=True;return response
        except Exception as failure:raise error(failure) from None
        finally:
            if not delivered:
                cancel.set()
                async def finish():
                    try:await asyncio.shield(operation)
                    except (Exception,asyncio.CancelledError):pass
                    await asyncio.to_thread(registry.probes.cancel,owner,value['request_id'])
                task=asyncio.create_task(finish());retired.add(task);task.add_done_callback(retired.discard)

    @router.delete('/remote-hosts/probes/{request_id}')
    async def cancel_probe(request:Request,request_id:str):
        owner=user(request);await payload(request,set())
        return await call(registry.probes.cancel,owner,request_id)

    save_fields={'revision','name','address','port','username','identity_file','allowed_roots','challenge_id','accepted_fingerprint'}

    @router.post('/remote-hosts/wsl-distributions')
    async def wsl_distributions(request:Request):
        owner=user(request);await payload(request,set())
        cancel=threading.Event();delivered=False
        operation=asyncio.create_task(asyncio.to_thread(registry.discover_wsl,owner,cancel=cancel))
        try:
            while not operation.done():
                await asyncio.wait({operation},timeout=.04)
                if not operation.done() and await request.is_disconnected():raise asyncio.CancelledError()
            response=JSONResponse(operation.result(),headers=headers);delivered=True;return response
        except Exception as failure:raise error(failure) from None
        finally:
            if not delivered:
                cancel.set()
                async def finish():
                    try:
                        result=await asyncio.shield(operation)
                        for row in result['distributions']:registry.wsl.consume(owner,row['discovery_id'])
                    except (Exception,asyncio.CancelledError):pass
                task=asyncio.create_task(finish());retired.add(task);task.add_done_callback(retired.discard)

    wsl_fields={'revision','name','discovery_id','username','allowed_roots'}

    @router.post('/remote-hosts/wsl')
    async def wsl_create(request:Request):
        owner=user(request);value=await payload(request,wsl_fields)
        return await call(registry.save_wsl,owner,value)

    @router.put('/remote-hosts/wsl/{host_id}')
    async def wsl_edit(request:Request,host_id:str):
        owner=user(request);value=await payload(request,wsl_fields|{'config_revision'})
        return await call(registry.save_wsl,owner,value,host_id)

    @router.post('/remote-hosts')
    async def create(request:Request):
        owner=user(request);value=await payload(request,save_fields)
        return await call(registry.save,owner,value)

    @router.put('/remote-hosts/{host_id}')
    async def edit(request:Request,host_id:str):
        owner=user(request);value=await payload(request,save_fields|{'config_revision'})
        return await call(registry.save,owner,value,host_id)

    @router.delete('/remote-hosts/{host_id}')
    async def remove(request:Request,host_id:str):
        owner=user(request);value=await payload(request,{'revision','config_revision'})
        return await call(registry.delete,owner,host_id,value['revision'],value['config_revision'])

    @router.on_event('shutdown')
    async def shutdown():
        try:await asyncio.to_thread(registry.close)
        finally:
            if retired:await asyncio.gather(*list(retired),return_exceptions=True)
    return registry
