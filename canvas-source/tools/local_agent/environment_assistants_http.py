"""Environment assistant routes share the authenticated local-agent boundary."""
from fastapi import Request

from .environment_assistants import EnvironmentAssistants


def install_routes(router, service, terminals, bound_request, terminal_body):
    api = getattr(service, 'environment_assistants', None)
    if api is None:
        api = EnvironmentAssistants(service, terminals)
        service.environment_assistants = api
    prefix = '/conversations/{conversation_id}/workspace/environment-assistant'

    @router.get(prefix)
    async def capability(request: Request, conversation_id: str):
        return await bound_request(request, conversation_id, api.capability)

    @router.post(prefix)
    async def create(request: Request, conversation_id: str):
        fields = ('operation_id', 'scope_revision', 'config_path')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.create, data)

    @router.get(prefix + '/{identity}')
    async def get(request: Request, conversation_id: str, identity: str):
        return await bound_request(request, conversation_id, api.get, identity)

    @router.post(prefix + '/{identity}/messages')
    async def messages(request: Request, conversation_id: str, identity: str):
        fields = ('request_id', 'expected_revision', 'message')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.messages, identity, data)

    @router.post(prefix + '/{identity}/answers')
    async def answers(request: Request, conversation_id: str, identity: str):
        data = await terminal_body(request, ('request_id', 'expected_revision', 'response_id', 'answers', 'decision'),
                                   ('request_id', 'expected_revision', 'response_id'))
        return await bound_request(request, conversation_id, api.answers, identity, data)

    @router.post(prefix + '/{identity}/cancel')
    async def cancel(request: Request, conversation_id: str, identity: str):
        fields = ('request_id', 'expected_revision', 'expected_turn_id')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.cancel, identity, data)

    @router.delete(prefix + '/{identity}')
    async def discard(request: Request, conversation_id: str, identity: str):
        fields = ('request_id', 'expected_revision')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.discard, identity, data)
