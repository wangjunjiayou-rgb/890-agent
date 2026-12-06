"""Owner-local memory settings; no paths or native RPCs are accepted from clients."""
import asyncio

from fastapi import HTTPException, Request

from .memory_resource import MemoryBusyError, OwnerMemory, available


def install_memory_routes(router, service, user, body, converted):
    def resource(owner):
        if not available():
            raise HTTPException(503, '当前引擎尚不支持记忆，请在更新完成后重试。')
        return OwnerMemory(service.directory(owner))

    @router.get('/memory')
    async def read(request: Request):
        owner = user(request)
        try:
            return await asyncio.to_thread(resource(owner).read)
        except Exception as error:
            raise converted(error)

    async def mutate(request, reset):
        owner = user(request)
        value = await body(request)
        allowed = {'enabled', 'disable_on_external_context', 'revision'}
        if reset:
            allowed.add('confirm')
        if (set(value) != allowed or type(value.get('enabled')) is not bool
                or type(value.get('disable_on_external_context')) is not bool
                or not isinstance(value.get('revision'), str) or len(value['revision']) != 64
                or any(c not in '0123456789abcdef' for c in value['revision'])
                or (reset and value.get('confirm') is not True)):
            raise HTTPException(400, '记忆设置无效；清空需要明确确认。')
        try:
            return await asyncio.to_thread(resource(owner).change,
                enabled=value['enabled'], disable_on_external_context=value['disable_on_external_context'],
                revision=value['revision'], reset=reset)
        except MemoryBusyError as error:
            raise HTTPException(409, str(error))
        except Exception as error:
            raise converted(error)

    @router.post('/memory')
    async def change(request: Request):
        return await mutate(request, False)

    @router.post('/memory/reset')
    async def reset(request: Request):
        return await mutate(request, True)
