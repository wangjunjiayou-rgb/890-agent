"""Project only the retained child's admitted events; no task success inference."""
from copy import deepcopy

from .manager import redact_diagnostic


def initial():
    return dict(messages=[], tools=[], plan=[], requests=[], retrying=None, last_turn=None)


def project(previous, event):
    value = deepcopy(previous)
    method, params = event.get('method'), event.get('params') or {}
    turn = params.get('turnId') or (params.get('turn') or {}).get('id')
    item = params.get('item') or {}
    item_id = str(params.get('itemId') or item.get('id') or '')
    if method in ('item/agentMessage/delta', 'item/plan/delta') or (
            method in ('item/started', 'item/completed') and item.get('type') in ('agentMessage', 'plan')):
        key = str(turn) + ':' + item_id
        message = next((entry for entry in value['messages'] if entry['id'] == key), None)
        if message is None:
            message = dict(id=key, role='assistant', text='', status='running',
                           kind='plan' if method == 'item/plan/delta' or item.get('type') == 'plan' else 'message')
            value['messages'].append(message)
        if method.endswith('/delta'):
            message['text'] += str(params.get('delta') or '')
        elif method == 'item/completed':
            message.update(text=str(item.get('text') or ''), status='completed')
        if item.get('phase') in ('commentary', 'final_answer'):
            message['phase'] = item['phase']
    elif method in ('item/started', 'item/completed') and item.get('type') in (
            'commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'imageView', 'contextCompaction'):
        key = str(turn) + ':' + item_id
        tool = next((entry for entry in value['tools'] if entry['id'] == key), None)
        if tool is None:
            tool = dict(id=key, kind=item['type'], output='')
            value['tools'].append(tool)
        tool['status'] = 'running' if method == 'item/started' else str(item.get('status') or 'completed')
        for name in ('command', 'cwd', 'name', 'query', 'exitCode'):
            if name in item:
                tool[name] = item[name]
        if item.get('aggregatedOutput') is not None:
            tool['output'] = redact_diagnostic(item['aggregatedOutput'])[-65536:]
    elif method == 'item/commandExecution/outputDelta':
        key = str(turn) + ':' + item_id
        tool = next((entry for entry in value['tools'] if entry['id'] == key), None)
        if tool is not None:
            tool['output'] = (tool['output'] + redact_diagnostic(params.get('delta') or ''))[-65536:]
    elif method == 'turn/plan/updated':
        value['plan'] = [dict(step=str(item.get('step') or ''), status=item.get('status'))
                         for item in params.get('plan', []) if isinstance(item, dict)]
    elif method == 'serverRequest/resolved':
        value['requests'] = [entry for entry in value['requests'] if entry.get('native_id') != params.get('requestId')]
    elif method == 'error':
        value['retrying'] = dict(message=redact_diagnostic((params.get('error') or {}).get('message') or ''),
                                 will_retry=params.get('willRetry') is True)
    elif method == 'turn/completed':
        value['last_turn'] = dict(id=turn, status=(params.get('turn') or {}).get('status'))
        value['retrying'] = None
        # The native turn can end before an independently running host tool.
        # Keep its real approval visible until that tool resolves or is closed.
        value['requests'] = [entry for entry in value['requests'] if entry.get('host')]
    return value


def continuation(record, projection, *, tool_work_pending=False):
    """AO owns no follow-up queue, goal or descendants; all submits are explicit.

    Their empty state is established by this owner and the private native guard,
    rather than guessed from an absent native hasPendingContinuation property.
    """
    if record.get('phase') in ('turn_submitted', 'launch_submitted', 'fork_submitted', 'boundary_submitted'):
        return None
    if tool_work_pending or projection.get('requests'):
        return True
    turn = projection.get('last_turn')
    if not turn or turn.get('id') != record.get('turn_id'):
        return None
    return False if turn.get('status') in ('completed', 'failed', 'interrupted') else True
