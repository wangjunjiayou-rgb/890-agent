"""Authenticated chat workspace routes for the currently bound WSL host."""
import asyncio
import os
from fastapi import HTTPException, Request

from .wsl_conversation_terminals import WslConversationTerminals


def install_routes(router, service, transcript, user, terminal_body, run):
    if os.name!='nt':
        return
    adapter = getattr(service, 'wsl_conversation_terminals', None)
    if adapter is None:
        adapter = service.wsl_conversation_terminals = WslConversationTerminals(service, transcript)
    prefix='/conversations/{conversation_id}/workspace/wsl-terminals'

    def authenticated(request, allowed=()):
        owner=user(request)
        if any(k not in allowed for k in request.query_params):
            raise HTTPException(400,'WSL 终端查询参数无效。')
        return owner

    @router.get(prefix)
    async def list_wsl_terminals(request:Request, conversation_id:str):
        return await run(adapter.list,authenticated(request),conversation_id)

    @router.post(prefix)
    async def open_wsl_terminal(request:Request, conversation_id:str):
        owner=authenticated(request)
        fields=('operation_id','expected_scope','cols','rows')
        data=await terminal_body(request,fields,fields)
        return await run(adapter.start,owner,conversation_id,data)

    @router.get(prefix+'/{session_id}')
    async def read_wsl_terminal(request:Request, conversation_id:str, session_id:str, after_sequence:int=0):
        return await run(adapter.read,authenticated(request,('after_sequence',)),conversation_id,session_id,after_sequence)

    @router.post(prefix+'/{session_id}/input')
    async def write_wsl_terminal(request:Request, conversation_id:str, session_id:str):
        owner=authenticated(request)
        data=await terminal_body(request,('data',),('data',))
        return await run(adapter.change,owner,conversation_id,session_id,'input',data)

    @router.post(prefix+'/{session_id}/resize')
    async def resize_wsl_terminal(request:Request, conversation_id:str, session_id:str):
        owner=authenticated(request)
        data=await terminal_body(request,('cols','rows'),('cols','rows'))
        return await run(adapter.change,owner,conversation_id,session_id,'resize',data)

    @router.delete(prefix+'/{session_id}')
    async def close_wsl_terminal(request:Request, conversation_id:str, session_id:str):
        return await run(adapter.change,authenticated(request),conversation_id,session_id,'stop')

    @router.on_event('shutdown')
    async def shutdown_wsl_terminals():
        await asyncio.to_thread(adapter.close)
