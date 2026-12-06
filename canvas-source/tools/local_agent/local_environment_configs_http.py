"""Conversation environment editor routes, without process authority."""
from fastapi import Request

from .local_environment_configs import LocalEnvironmentConfigs


def install_routes(router, terminals, bound_request, terminal_body):
    api = LocalEnvironmentConfigs(terminals)
    prefix = '/conversations/{conversation_id}/workspace/environment-configs'

    @router.get(prefix)
    async def list_configs(request: Request, conversation_id: str):
        return await bound_request(request, conversation_id, api.list)

    @router.post(prefix + '/read')
    async def read_config(request: Request, conversation_id: str):
        fields = ('scope_revision', 'config_path')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.read, data)

    @router.post(prefix + '/save')
    async def save_config(request: Request, conversation_id: str):
        fields = ('scope_revision', 'config_path', 'raw', 'expected_revision')
        data = await terminal_body(request, fields, fields)
        return await bound_request(request, conversation_id, api.save, data)

    terminals._environment_config_routes_installed = True
