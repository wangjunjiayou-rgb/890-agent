"""Loaded only into a verified WSL selection-edit worker after provider and registration checks."""
import hashlib
import http.client
import json
import os
import sys


def editor_selection(settings, helper, endpoint, key, models, identity):
    request = json.loads(sys.stdin.buffer.readline(8 * 1024 * 1024 + 1))
    try:
        result = selection_result(settings, helper, endpoint, key, models, identity, request)
    except (FileNotFoundError, NotADirectoryError, PermissionError):
        result = {'reason':'file_changed'}
    except ValueError as error:
        if str(error) not in {'file_changed','root_changed','selection_model_changed'}:raise
        result = {'reason':'selection_model_changed' if str(error)=='selection_model_changed' else 'file_changed'}
    print(json.dumps({'id':request['id'],'result':result}), flush=True)
    sys.stdin.buffer.read(1)  # The transport owns the verified process until it closes the pipe.


def selection_result(settings, helper, endpoint, key, models, identity, request):
    target = settings['file']
    with helper['bound_target']({'roots':[settings['root']], 'path':target['path']}) as (fd, stat, meta):
        if meta['kind'] != 'file' or meta['identity'] != target['identity'] or stat.st_nlink != 1:
            raise ValueError('file_changed')
        if request['method'] == 'workbench/selectionCapabilities':
            result = dict(models=models, provider_identity=identity)
        elif request['method'] == 'workbench/selectionEdit':
            payload = request['params']
            if identity != settings['expected_provider'] or payload['model'] not in models:
                raise ValueError('selection_model_changed')
            if set(payload) != {'model','store','stream','tools','instructions','input'} or payload['tools'] != [] or payload['store'] is not False or payload['stream'] is not False:
                raise ValueError('selection_payload_invalid')
            if stat.st_size > 10 * 1024 * 1024:
                raise ValueError('file_changed')
            with os.fdopen(os.dup(fd),'rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != target['revision']:
                    raise ValueError('file_changed')
            cls = http.client.HTTPSConnection if endpoint.scheme == 'https' else http.client.HTTPConnection
            connection = cls(endpoint.hostname, endpoint.port, timeout=90)
            try:
                connection.request('POST', endpoint.path.rstrip('/') + '/responses', body=json.dumps(payload).encode(),
                                   headers={'Content-Type':'application/json', 'Authorization':'Bearer '+key})
                response = connection.getresponse()
                if not 200 <= response.status < 300:raise ValueError('selection_provider_error')
                raw = response.read(2 * 1024 * 1024 + 1)
                if len(raw) > 2 * 1024 * 1024:raise ValueError('selection_provider_error')
                reply = json.loads(raw)
                # Only assistant edits return to the host. Do not forward response metadata or reasoning.
                output = []
                for item in reply['output']:
                    if item.get('type') == 'reasoning':continue
                    if item.get('type') != 'message' or item.get('role') != 'assistant':raise ValueError('selection_provider_error')
                    parts = []
                    for part in item['content']:
                        if part.get('type') != 'output_text' or not isinstance(part.get('text'), str):raise ValueError('selection_provider_error')
                        parts.append({'type':'output_text','text':part['text']})
                    output.append(dict(type='message', role='assistant', content=parts))
                result = dict(status=reply.get('status'), error=bool(reply.get('error')), incomplete_details=bool(reply.get('incomplete_details')), output=output)
            finally:
                connection.close()
        else:
            raise ValueError('invalid_request')
    return result
