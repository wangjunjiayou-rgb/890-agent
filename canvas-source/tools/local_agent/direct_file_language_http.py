"""Exact-source language requests cannot supply a file path or a workspace root."""
import asyncio
from fastapi import HTTPException, Request
from .direct_file_language import DirectFileLanguage
from .language_documents import event_operation


def install_direct_file_language_routes(router, workspace, direct, user, body, run, *, language=None, writes=None):
    from .local_file_writes_http import save_response
    language = language or DirectFileLanguage(workspace, direct)
    prefix = '/file-scopes/files/{scope_id}/language'

    async def payload(request, action, target=False):
        fields = {'capabilities': set(), 'locations': {'contents', 'position', 'kind'}, 'hover': {'contents', 'position'},
                  'document': {'contents'}, 'document-update': {'contents', 'lease'}}
        if target:
            fields.update(read=set(), save={'content', 'revision'}, open=set())
        if action not in fields:
            raise HTTPException(404, '文件语言功能不存在。')
        data = await body(request)
        expected = {'client_scope', 'scope_epoch', *fields[action]} | ({'target'} if target else set())
        optional = {'write_request'} if target and action == 'save' else set()
        if request.query_params or not isinstance(data, dict) or set(data) - optional != expected:
            raise HTTPException(400, '精确文件语言功能参数无效。')
        return data

    def execute(owner, scope_id, action, data):
        source = language.source(owner, scope_id, data['client_scope'], data['scope_epoch'])
        target = data.get('target')
        if action == 'capabilities':
            return language.capabilities(owner, source, None, target)
        if action == 'locations':
            return language.locations(owner, source, {key: value for key, value in data.items() if key not in {'client_scope', 'scope_epoch'}})
        if action == 'hover':
            return language.hover(owner, source, {key: value for key, value in data.items() if key not in {'client_scope', 'scope_epoch'}})
        if action in ('document', 'document-update'):
            operation = language.documents.prepare if action == 'document' else language.documents.update
            return operation(owner, source, {key: value for key, value in data.items() if key not in {'client_scope', 'scope_epoch'}})
        if action == 'read':
            return language.targets.read(owner, source, target)
        if action == 'save':
            return language.targets.save(owner, source, target, data['content'], data['revision'])
        return language.targets.open_default(owner, source, target)

    @router.post(prefix + '/{action}')
    async def source_action(request: Request, scope_id: str, action: str):
        owner, data = user(request), await payload(request, action)
        if action == 'document':
            return await event_operation(language.documents, request, run, execute, owner, scope_id, action, data)
        return await run(execute, owner, scope_id, action, data)

    @router.post(prefix + '/target/{action}')
    async def target_action(request: Request, scope_id: str, action: str):
        owner, data = user(request), await payload(request, action, True)
        if action == 'save':
            return await save_response(writes, request, owner, data, run, execute, owner, scope_id, action, data)
        if action == 'document':
            return await event_operation(language.documents, request, run, execute, owner, scope_id, action, data)
        return await run(execute, owner, scope_id, action, data)

    @router.on_event('shutdown')
    async def shutdown():
        await asyncio.to_thread(language.close)

    return language
