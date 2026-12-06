"""Existing remote view authorization for navigation and editor document streams."""
import asyncio
import threading
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from ..language_documents import event_response
from .remote_hosts import RemoteError
from .remote_file_language import RemoteFileLanguage


def install_remote_language_routes(router, views, user, body, *, language=None):
    language = language or RemoteFileLanguage(views)
    retained = set()
    common = {'client_scope', 'scope_epoch', 'request_id'}

    def failure(error):
        if not isinstance(error, RemoteError): return HTTPException(400, 'invalid_request')
        status = 404 if error.code in ('scope_not_found', 'host_not_found') else 409
        if error.code.startswith('invalid_') or error.code == 'file_token_invalid': status = 400
        if error.code in ('remote_language_failed', 'remote_protocol_invalid', 'local_exit_unconfirmed'): status = 503
        return HTTPException(status, error.code)

    async def finish(operation):
        try: await asyncio.shield(operation)
        except (Exception, asyncio.CancelledError): pass

    @router.post('/remote-file-scopes/{scope_id}/language/{action}')
    async def operation(request: Request, scope_id: str, action: str):
        if action not in ('capabilities', 'hover', 'locations', 'document', 'document-update', 'read'):
            raise HTTPException(404, 'unsupported_operation')
        owner = user(request)
        if request.query_params: raise HTTPException(400, 'invalid_request')
        value = await body(request)
        if type(value) is not dict: raise HTTPException(400, 'invalid_request')
        selector = set(value) & {'file_token', 'target'}
        fields = set() if action in ('capabilities', 'read') else {'contents'}
        if action in ('hover', 'locations'): fields.add('position')
        if action == 'locations': fields.add('kind')
        if action == 'document-update': fields.add('lease')
        if len(selector) != 1 or set(value) != common | selector | fields:
            raise HTTPException(400, 'invalid_request')
        parameters = {key: value[key] for key in selector | fields}
        args = (owner, scope_id, value['client_scope'], value['scope_epoch'], value['request_id'])
        try:
            record = await asyncio.to_thread(language._view, *args[:4])
            if 'file_token' in selector and value['file_token'] not in record['tokens']:
                raise RemoteError('file_token_invalid')
        except Exception as error: raise failure(error) from None
        if action == 'document':
            return event_response(language, (*args, parameters), request)
        cancelled = threading.Event()
        task = asyncio.create_task(asyncio.to_thread(language.operate, *args, action, parameters, cancel=cancelled))
        async def watch():
            while True:
                if (await request.receive())['type'] == 'http.disconnect':
                    cancelled.set(); return
        watcher = asyncio.create_task(watch())
        try:
            return JSONResponse(await asyncio.shield(task), headers={'Cache-Control': 'no-store'})
        except asyncio.CancelledError:
            cancelled.set()
            cleanup = asyncio.create_task(finish(task)); retained.add(cleanup); cleanup.add_done_callback(retained.discard)
            raise
        except Exception as error: raise failure(error) from None
        finally:
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)

    @router.on_event('shutdown')
    async def shutdown():
        await asyncio.to_thread(language.close)
        if retained: await asyncio.gather(*list(retained), return_exceptions=True)
    return language
