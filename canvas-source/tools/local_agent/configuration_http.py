"""Authenticated configuration controls; no generic native config RPC."""
import asyncio

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from .configuration import Configuration
from .configuration_requirements import RequirementsUnavailable
from .workspace import WorkspaceConflict


def install_configuration_routes(router, service, user, body, converted):
    configuration = Configuration(service)

    async def run(fn, *args):
        try:
            value = await asyncio.to_thread(fn, *args)
            return JSONResponse(value, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
        except WorkspaceConflict as error:
            raise HTTPException(409, str(error)) from None
        except RequirementsUnavailable as error:
            raise HTTPException(503, str(error)) from None
        except Exception as error:
            raise converted(error) from None

    @router.get('/configuration')
    async def read(request: Request):
        owner = user(request)
        if any(key not in {'project_id', 'model'} or len(request.query_params.getlist(key)) != 1 for key in request.query_params):
            raise HTTPException(400, '配置读取参数无效。')
        return await run(configuration.read, owner, request.query_params.get('project_id') or None,
                         request.query_params.get('model'))

    @router.put('/configuration/value')
    async def write(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '配置保存不接受查询参数。')
        return await run(configuration.write, owner, await body(request))

    @router.post('/configuration/open')
    async def open_config(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '打开配置不接受查询参数。')
        return await run(configuration.open, owner, await body(request))

    @router.put('/configuration/chat-defaults')
    async def write_chat_defaults(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, '默认模型保存不接受查询参数。')
        return await run(configuration.write_chat_defaults, owner, await body(request))

    @router.get('/configuration/chat-context')
    async def chat_context(request: Request):
        owner = user(request)
        allowed = {'provider', 'project_id', 'conversation_id'}
        if any(key not in allowed or len(request.query_params.getlist(key)) != 1 for key in request.query_params):
            raise HTTPException(400, '聊天配置读取参数无效。')
        return await run(service.chat_configuration_context, owner, request.query_params.get('provider'),
                         request.query_params.get('project_id') or None,
                         request.query_params.get('conversation_id') or None)

    @router.get('/configuration/recent-models')
    async def recent_models(request: Request):
        owner = user(request)
        providers = request.query_params.getlist('provider')
        if set(request.query_params) != {'provider'} or len(providers) != 1 or not providers[0]:
            raise HTTPException(400, '请选择一个模型平台。')
        from .ledger import recent_model_configurations
        return await run(recent_model_configurations, service.directory(owner) / 'tasks.sqlite', providers[0])

    @router.get('/configuration/code-review-capability')
    async def code_review_capability(request: Request):
        owner = user(request)
        if set(request.query_params) != {'conversation_id'} or len(request.query_params.getlist('conversation_id')) != 1:
            raise HTTPException(400, '审查能力读取参数无效。')
        from .code_review_capability import read as read_capability
        return await run(read_capability, service, owner, request.query_params['conversation_id'])
