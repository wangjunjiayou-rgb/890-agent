"""Authenticated editor JSON uses a temporary spool, not a file-content cap."""
import asyncio
import json
import tempfile

from fastapi import HTTPException


BODY_LIMIT = 2 * 1024 * 1024
SPOOL_MEMORY = 1024 * 1024
SAVE_ROUTES = {
    ('PUT', '/api/local-agent/projects/{project_id}/workspace/file'),
    ('PUT', '/api/local-agent/file-scopes/{scope_id}/workspace/file'),
    ('PUT', '/api/local-agent/file-scopes/files/{scope_id}/file'),
    ('POST', '/api/local-agent/projects/{project_id}/workspace/language/target/save'),
    ('POST', '/api/local-agent/file-scopes/language/target/{action}'),
    ('POST', '/api/local-agent/file-scopes/files/{scope_id}/language/target/{action}'),
}


NAVIGATION_ROUTES = {
    ('POST', '/api/local-agent/remote-file-scopes/{scope_id}/language/{action}'),
    ('POST', '/api/local-agent/projects/{project_id}/workspace/language/locations'),
    ('POST', '/api/local-agent/projects/{project_id}/workspace/language/hover'),
    ('POST', '/api/local-agent/projects/{project_id}/workspace/language/document'),
    ('POST', '/api/local-agent/projects/{project_id}/workspace/language/document-update'),
    ('POST', '/api/local-agent/file-scopes/{scope_id}/workspace/language/{action}'),
    ('POST', '/api/local-agent/file-scopes/language/target/{action}'),
    ('POST', '/api/local-agent/file-scopes/files/{scope_id}/language/{action}'),
    ('POST', '/api/local-agent/file-scopes/files/{scope_id}/language/target/{action}'),
}


def editor_navigation(request):
    route = getattr(request.scope.get('route'), 'path', '')
    return (request.scope.get('_local_agent_authenticated') is True and
            (request.method, route) in NAVIGATION_ROUTES and
            ('{action}' not in route or request.path_params.get('action') in ('locations', 'hover', 'document', 'document-update')))


def editor_save(request):
    route = getattr(request.scope.get('route'), 'path', '')
    return (request.scope.get('_local_agent_authenticated') is True and
            (request.method, route) in SAVE_ROUTES and
            ('{action}' not in route or request.path_params.get('action') == 'save'))


async def json_body(request):
    limit = None if editor_save(request) or editor_navigation(request) else BODY_LIMIT
    if (request.scope.get('_local_agent_authenticated') is True and
            request.scope.get('_local_agent_file_viewer') is True and request.method == 'POST' and
            getattr(request.scope.get('route'), 'path', '') == '/api/local-agent/mcp/viewers/{registration_id}/rpc'):
        from .mcp_viewer_file_write import JSON_LIMIT
        limit = JSON_LIMIT
    length = request.headers.get('content-length')
    if limit is not None and length and length.isdecimal() and int(length) > limit:
        raise HTTPException(413, '任务内容过大')
    spool = tempfile.SpooledTemporaryFile(max_size=SPOOL_MEMORY, mode='w+b')
    transferred = False
    try:
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if limit is not None and total > limit:
                raise HTTPException(413, '任务内容过大')
            if total > SPOOL_MEMORY:
                spool.rollover()
            spool.write(chunk)
        if not total:
            spool.write(b'{}')
        spool.seek(0)

        def parse():
            # Parsing creates the document string, as required by the editor.
            # This worker owns cleanup even if its HTTP await is cancelled.
            try:
                return json.load(spool)
            finally:
                spool.close()

        operation = asyncio.get_running_loop().run_in_executor(None, parse)
        transferred = True
        try:
            return await asyncio.shield(operation)
        except asyncio.CancelledError:
            operation.add_done_callback(lambda completed: None if completed.cancelled() else completed.exception())
            raise
    finally:
        if not transferred:
            spool.close()
