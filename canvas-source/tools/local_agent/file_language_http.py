"""F07 routes inherit the agent router's same-origin/token authentication."""
import asyncio
from fastapi import HTTPException, Request
from fastapi.responses import StreamingResponse
from .file_language import FileLanguage
from .language_documents import event_operation
from .git_blame import GitBlame
from .git_blame_events import GitBlameEvents
from .workspace import WorkspaceConflict
from .ledger import LedgerConflictError


def install_file_language_routes(router, workspace, user, body, run, *, writes=None):
    from .local_file_writes_http import save_response
    language, blame = FileLanguage(workspace), GitBlame(workspace)
    blame_events = GitBlameEvents(workspace)
    prefix = '/projects/{project_id}/workspace'

    async def payload(request, keys, scoped=False, optional=()):
        data = await body(request)
        shapes = keys if isinstance(keys[0], set) else [set(keys)]
        extra = {'expected_root', 'root_id', 'expected_roots_revision'} if scoped else set()
        if request.query_params or not isinstance(data, dict) or set(data) - extra - set(optional) not in shapes or 'target' in data and set(data) & extra:
            from fastapi import HTTPException
            raise HTTPException(400, '文件语言功能请求参数无效。')
        return data

    @router.post(prefix + '/language/capabilities')
    async def capabilities(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path'}, {'target'}], scoped=True)
        return await run(language.capabilities, owner, project_id, data.get('path'), data.get('target'), data.get('expected_root'), data.get('root_id'), data.get('expected_roots_revision'))

    @router.post(prefix + '/language/locations')
    async def locations(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path', 'contents', 'position', 'kind'}, {'target', 'contents', 'position', 'kind'}], scoped=True)
        return await run(language.locations, owner, project_id, data)

    @router.post(prefix + '/language/hover')
    async def hover(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path', 'contents', 'position'}, {'target', 'contents', 'position'}], scoped=True)
        return await run(language.hover, owner, project_id, data)

    @router.post(prefix + '/language/document')
    async def document(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path', 'contents'}, {'target', 'contents'}], scoped=True)
        return await event_operation(language.documents, request, run, language.documents.prepare, owner, project_id, data)

    @router.post(prefix + '/language/document-update')
    async def update_document(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path', 'contents', 'lease'}, {'target', 'contents', 'lease'}], scoped=True)
        return await run(language.documents.update, owner, project_id, data)

    @router.post(prefix + '/git/blame')
    async def active_line_blame(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, [{'path', 'revision'}, {'path', 'revision', 'refresh'}], scoped=True)
        if 'refresh' in data and data['refresh'] is not True:
            raise HTTPException(400, '提交信息刷新参数无效。')
        return await run(blame.read, owner, project_id, data['path'], data['revision'], data.get('refresh', False), data.get('expected_root'), data.get('root_id'), data.get('expected_roots_revision'))

    @router.post(prefix + '/git/blame/events')
    async def observe_blame(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, ['path'], scoped=True)
        try:
            selection = await asyncio.to_thread(blame_events.prepare, owner, project_id, data['path'], data.get('expected_root'), data.get('root_id'), data.get('expected_roots_revision'))
        except (WorkspaceConflict, LedgerConflictError):
            raise HTTPException(409, '项目目录已改变，请重新打开文件。') from None
        except Exception:
            raise HTTPException(400, '当前文件无法订阅 Git 变更。') from None
        return StreamingResponse(blame_events.stream(selection, request.is_disconnected), media_type='text/event-stream',
                                 headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})

    @router.on_event('shutdown')
    async def close_file_language():
        try:
            await blame_events.close()
        finally:
            await asyncio.to_thread(language.close)

    @router.post(prefix + '/language/target/read')
    async def read_target(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, ['target'])
        return await run(language.targets.read, owner, project_id, data['target'])

    @router.post(prefix + '/language/target/save')
    async def save_target(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, ['target', 'content', 'revision'], optional={'write_request'})
        return await save_response(writes, request, owner, data, run, language.targets.save, owner, project_id, data['target'], data['content'], data['revision'])

    @router.post(prefix + '/language/target/open')
    async def open_target(request: Request, project_id: str):
        owner = user(request)
        data = await payload(request, ['target'])
        return await run(language.targets.open_default, owner, project_id, data['target'])

    return language


def install_selected_folder_language_routes(router, workspace, folders, user, body, run, *, language=None, writes=None):
    from .local_file_writes_http import save_response
    from .selected_folder_language import SelectedFolderLanguage
    language = language or SelectedFolderLanguage(workspace, folders)

    async def selected_payload(request, action, target=False):
        shapes = {'capabilities': set(), 'locations': {'contents', 'position', 'kind'}, 'hover': {'contents', 'position'},
                  'document': {'contents'}, 'document-update': {'contents', 'lease'}}
        if target:
            shapes.update({'read': set(), 'save': {'content', 'revision'}, 'open': set()})
        if action not in shapes:
            raise HTTPException(404, '文件语言功能不存在。')
        data = await body(request)
        keys = shapes[action] | {'client_scope', 'scope_epoch', 'target' if target else 'path'}
        optional = {'write_request'} if target and action == 'save' else set()
        if request.query_params or not isinstance(data, dict) or set(data) - optional != keys:
            raise HTTPException(400, '文件语言功能请求参数无效。')
        return data

    def execute(owner, scope_id, action, data):
        target = data.get('target')
        source = (language.source(owner, scope_id, data['client_scope'], data['scope_epoch']) if scope_id is not None
                  else language.targets.source_for_target(owner, target, data['client_scope'], data['scope_epoch']))
        if action == 'capabilities':
            return language.capabilities(owner, source, data.get('path'), target)
        if action == 'locations':
            return language.locations(owner, source, {key: value for key, value in data.items() if key not in ('client_scope', 'scope_epoch')})
        if action == 'hover':
            return language.hover(owner, source, {key: value for key, value in data.items() if key not in ('client_scope', 'scope_epoch')})
        if action in ('document', 'document-update'):
            operation = language.documents.prepare if action == 'document' else language.documents.update
            return operation(owner, source, {key: value for key, value in data.items() if key not in ('client_scope', 'scope_epoch')})
        if action == 'read':
            return language.targets.read(owner, source, target)
        if action == 'save':
            return language.targets.save(owner, source, target, data['content'], data['revision'])
        return language.targets.open_default(owner, source, target)

    @router.post('/file-scopes/{scope_id}/workspace/language/{action}')
    async def selected_language(request: Request, scope_id: str, action: str):
        owner = user(request)
        data = await selected_payload(request, action)
        if action == 'document':
            return await event_operation(language.documents, request, run, execute, owner, scope_id, action, data)
        return await run(execute, owner, scope_id, action, data)

    @router.post('/file-scopes/language/target/{action}')
    async def selected_target(request: Request, action: str):
        owner = user(request)
        data = await selected_payload(request, action, target=True)
        if action == 'save':
            return await save_response(writes, request, owner, data, run, execute, owner, None, action, data)
        if action == 'document':
            return await event_operation(language.documents, request, run, execute, owner, None, action, data)
        return await run(execute, owner, None, action, data)

    @router.on_event('shutdown')
    async def close_selected_language():
        await asyncio.to_thread(language.close)

    return language
