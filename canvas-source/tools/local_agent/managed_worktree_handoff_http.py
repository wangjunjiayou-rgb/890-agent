"""Owned handoff routes, inactive until the complete candidate is installed."""
import asyncio
from fastapi import Request


def install_routes(router, service, user, body, converted):
    @router.get('/conversations/{conversation_id}/handoff')
    async def plan(request: Request, conversation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.handoffs().plan, owner, conversation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/conversations/{conversation_id}/handoff')
    async def perform(request: Request, conversation_id: str):
        owner, data = user(request), await body(request)
        def run():
            service.handoffs().accept(owner, conversation_id, data)
            return service.handoffs().advance(owner, data['operation_id'])
        try:
            return await asyncio.to_thread(run)
        except Exception as error:
            raise converted(error) from None

    @router.get('/handoff-operations/{operation_id}')
    async def read(request: Request, operation_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.handoffs().journal(owner).read, operation_id)
        except Exception as error:
            raise converted(error) from None

    @router.post('/handoff-operations/{operation_id}/client-state')
    async def client(request: Request, operation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.handoffs().acknowledge_client, owner, operation_id, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/handoff-operations/{operation_id}/check')
    async def check(request: Request, operation_id: str):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(service.handoffs().check, owner, operation_id, data)
        except Exception as error:
            raise converted(error) from None
