"""Generate a proposal through the provider belonging to one editable WSL file grant."""
import base64
import re
import threading
import zlib
from pathlib import Path

from ..editor_selection_edit import replacement_text, selection_payload, selection_prompt
from ..transport import TransportError
from . import wsl_chat_guest as guest
from .remote_file_views import CombinedCancel
from .remote_hosts import RemoteError

WORKER = Path(__file__).with_name('wsl_selection_worker.py').read_text(encoding='utf8')


def file_binding(editor, owner, record, key, file_token, editor_token):
    grant = editor.grants.get(editor_token)
    if not grant or grant['key'] != key or grant['file_token'] != file_token or file_token not in record['tokens']:
        raise RemoteError('editor_token_invalid')
    descriptor = record['host']
    hosts = editor.hosts
    runtime = hosts._ensure(owner, descriptor['host_id'], descriptor['config_revision']) if hasattr(hosts,'_ensure') else hosts
    with runtime.lock:
        host = runtime._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
        if host.get('kind') != 'wsl':raise RemoteError('selection_host_unavailable')
        entry = host['tokens'].get(file_token)
        if not entry or entry['epoch'] != descriptor['connection_epoch']:raise RemoteError('file_token_invalid')
        path = entry['path']
        roots = [root['path'] for root in host['roots'] if path.startswith(root['path'].rstrip('/') + '/')]
        if not roots:raise RemoteError('outside_roots')
        return runtime, grant, max(roots, key=len), dict(path=path, identity=list(entry['identity']), revision=grant['revision'])


def guest_request(hosts, owner, descriptor, root, file, expected_provider, payload, cancelled):
    settings, _ = guest._describe(hosts, owner, descriptor, root)
    settings.update(action='selection-edit', file=file, expected_provider=expected_provider)
    if cancelled():raise RemoteError('cancelled')
    # The WSL launcher uses a Windows command line. Only bootstrap code and verified path bindings go there.
    program = WORKER + '\n' + guest._bootstrap(settings)
    packed = base64.b64encode(zlib.compress(program.encode('utf8'))).decode('ascii')
    stream = guest.WslChatTransport(hosts, owner, descriptor, 'import base64,zlib\nexec(zlib.decompress(base64.b64decode('+repr(packed)+')))')
    done = threading.Event()
    def watch():
        while not done.wait(.1):
            if cancelled():
                stream.close()
                return
    monitor = threading.Thread(target=watch, daemon=True)
    monitor.start()
    try:
        if cancelled():raise RemoteError('cancelled')
        result = stream.request('workbench/selectionEdit' if payload else 'workbench/selectionCapabilities',
                                payload or {}, timeout=100 if payload else 15)
        if result.get('reason') in {'file_changed','selection_model_changed'}:raise RemoteError(result['reason'])
        return result
    except TransportError:
        if cancelled():raise RemoteError('cancelled') from None
        if payload:raise RemoteError('selection_provider_error') from None
        return {}
    finally:
        done.set()
        stream.close()
        monitor.join()


def selection_request(editor, owner, scope, fields, generate, *, cancel=None):
    request_id = fields['request_id']
    editor.request_id(request_id)
    client, epoch = fields['client_scope'], fields['scope_epoch']
    file_token, token = fields['file_token'], fields['editor_token']
    if not isinstance(file_token, str) or not isinstance(token, str):raise RemoteError('invalid_request')
    key = editor.key(owner, scope, client, epoch)
    views = editor.views
    with editor.lock:
        if editor.closed:raise RemoteError('closed')
        record = views._get(owner, scope, client, epoch)
        runtime, grant, root, file = file_binding(editor, owner, record, key, file_token, token)
        identity = grant.get('selection_provider')
        data = fields.get('selection')
        payload = None
        if generate:
            if not identity:raise RemoteError('selection_host_unavailable')
            try:
                prompt = selection_prompt(data)
                prompt.encode('utf8')
            except (UnicodeError, ValueError):raise RemoteError('invalid_selection') from None
            if data['provider'] != 'wsl' or data['file_path'] != file['path']:raise RemoteError('invalid_selection')
            if data['model'] not in grant['selection_models']:raise RemoteError('selection_model_changed')
            payload = selection_payload(data['model'], prompt)
        if request_id in record['history'] or request_id in record['requests']:raise RemoteError('request_retired')
        if not views.slots.acquire(False):raise RemoteError('remote_busy')
        own = threading.Event()
        record['requests'][request_id] = own
        editor.active += 1
    combined = CombinedCancel(own, cancel)
    try:
        result = guest_request(runtime, owner, record['host'], root, file, identity, payload, lambda: combined.is_set() or editor.closed)
        with editor.lock:
            if combined.is_set() or not editor.current(key, record):raise RemoteError('cancelled')
            current_runtime, current, _, current_file = file_binding(editor, owner, record, key, file_token, token)
            if current_runtime is not runtime or current is not grant or current_file != file:raise RemoteError('editor_token_invalid')
            if generate:
                if grant.get('selection_provider') != identity:raise RemoteError('selection_model_changed')
                try:text = replacement_text(result, data['selected_text'])
                except ValueError:raise RemoteError('selection_provider_error') from None
                item = dict(path=file['path'], replacement_text=text, model=data['model'])
            else:
                models = result.get('models')
                identity = result.get('provider_identity')
                available = (isinstance(models,list) and bool(models) and all(m in guest.COMPATIBLE_MODELS for m in models)
                             and isinstance(identity,str) and re.fullmatch('[a-f0-9]{64}',identity) is not None)
                grant.update(selection_provider=identity if available else None, selection_models=tuple(models) if available else ())
                item = dict(path=file['path'],available=available, models=models if available else [],model=models[0] if available else None)
            return {**views.fields(record), 'request_id':request_id, 'item':item}
    finally:
        with editor.changed:
            record['requests'].pop(request_id,None)
            views._history(record,request_id)
            editor.active -= 1
            editor.changed.notify_all()
        views.slots.release()
