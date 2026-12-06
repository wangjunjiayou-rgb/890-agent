"""Project ordinary-chat, user-visible tool results and plans for Markdown copying."""
from collections import defaultdict
from html import escape
import json
import re

from .ledger import TERMINAL_STATUSES
from .manager import _timeline, redact_diagnostic


def _text(value):
    return str(value).replace('\r\n', '\n').replace('\r', '\n')


def _safe(value):
    return re.sub(r'</?(?:details|summary)\b[^>]*>', lambda match: escape(match[0]), _text(value), flags=re.I)


def _backticks(text, minimum=1):
    return '`' * max(minimum, 1 + max((len(run) for run in re.findall(r'`+', text)), default=0))


def _fence(language, text):
    text = _text(text).rstrip()
    marker = _backticks(text, minimum=3)
    return f'{marker}{language}\n{text}\n{marker}'


def _details(title, body):
    return f'<details><summary>{title}</summary>\n\n{body.strip()}\n\n</details>'


def _json(value):
    return json.dumps(value, ensure_ascii=False, indent=2)


def _mcp_result(detail):
    name = '.'.join(str(detail[k]) for k in ('server', 'tool') if detail.get(k))
    parts = ['MCP tool call', _safe(name), _fence('json', _json(detail.get('arguments')))]
    result = detail.get('result')
    if detail.get('error'):
        parts.append('Error: ' + _safe(detail['error']))
    elif not isinstance(result, dict):
        parts.append('Result: none')
    else:
        for item in result.get('content') or []:
            if not isinstance(item, dict):
                continue
            kind = item.get('type')
            if kind == 'text' and isinstance(item.get('text'), str):
                parts.append(_fence('text', item['text']))
            elif kind in ('image', 'audio'):
                parts.append(f"{kind.title()} output: {_safe(item.get('mimeType', ''))}")
            elif kind in ('resource_link', 'resource'):
                resource = item.get('resource') or item
                parts.append('Resource: ' + _safe(resource.get('title') or resource.get('name') or resource.get('uri', '')))
                if isinstance(resource.get('text'), str):
                    parts.append(_fence('text', resource['text']))
        if result.get('structuredContent') is not None:
            parts.append(_fence('json', _json(result['structuredContent'])))
    return '\n\n'.join(filter(None, parts))


def _tool_block(name, diagnostic):
    detail = diagnostic.get('detail', {})
    output, status = diagnostic.get('output', ''), diagnostic['status']
    if name == 'commandExecution':
        command, code = diagnostic.get('command', ''), diagnostic.get('exit_code')
        parts = [_fence('bash', '$ ' + command)]
        if output.strip():
            parts.append(_fence('text', output))
        if status == 'cancelled':
            parts.append('Stopped')
        elif status == 'completed':
            parts.append('Success')
        else:
            parts.append(f'Failed with exit code {code}' if code is not None else 'Failed')
        return _details('Ran <code>' + escape(command) + '</code>', '\n\n'.join(parts))
    if name == 'fileChange':
        blocks = []
        for change in detail.get('changes') or []:
            kind = change.get('kind')
            if isinstance(kind, dict):
                kind = kind.get('type')
            label = {'add': 'Added', 'create': 'Added', 'delete': 'Deleted', 'remove': 'Deleted'}.get(kind, 'Updated')
            path = '<code>' + escape(str(change.get('path', ''))) + '</code>'
            diff = change.get('diff')
            if diff:
                lines = diff.splitlines()
                adds = sum(line.startswith('+') and not line.startswith('+++') for line in lines)
                removes = sum(line.startswith('-') and not line.startswith('---') for line in lines)
                blocks.append(_details(f'{label} {path} +{adds} -{removes}', _fence('diff', diff)))
            else:
                blocks.append(f'{label} {path}')
        return '\n'.join(blocks)
    if name == 'mcpToolCall':
        if detail.get('tool') in ('890_generate_image', '890_generate_images'):
            return ''
        return _mcp_result(detail)
    if name == 'imageView':
        return 'Viewed an image'
    if name == 'webSearch':
        query = detail.get('query')
        if not isinstance(query, str) or not query.strip():
            return 'Searched the web'
        marker = _backticks(query)
        return 'Searched the web for ' + marker + query + marker
    block = 'Tool call\n\nTool: ' + _safe(name) + '\nStatus: ' + _safe(status)
    return block + '\n\n' + _fence('text', output) if output.strip() else block


def _attempts(manager, task):
    records = defaultdict(list)
    snapshot = manager.snapshot(task['id'], retry_projection=False)
    calls = manager.ledger.list_tools(task['id'])
    names = {call['id']: call['name'] for call in calls}
    activity = {row['id']: row for row in snapshot['activity']}
    attempts, plans, ends = {}, {}, {}
    visible_events, finalized = defaultdict(list), {}
    attempt = None
    for event in manager._all_events(task['id']):
        if event['sequence'] > snapshot['last_sequence']:
            break
        payload = event['payload']
        if event['type'] == 'task.attempt':
            attempt = payload.get('id') or str(event['sequence'])
            attempts[attempt] = payload
        elif event['type'] == 'task.run.finished' and payload.get('id') == attempt:
            ends[attempt] = event['sequence']
        if attempt in ends:
            continue
        visible_events[attempt].append(event)
        if event['type'] == 'task.plan_steps':
            plans[attempt] = payload.get('explanation'), payload.get('plan') or []
        elif event['type'] in ('tool.finished', 'tool.resolved') and payload.get('status') in ('completed', 'failed'):
            finalized[payload['id']] = attempt
    timeline = (item for key in ends for item in _timeline(visible_events[key], calls))
    for item in timeline:
        key = item.get('attempt_id')
        if key not in ends or item['sequence'] >= ends[key]:
            continue
        if item['type'] == 'tool':
            identity = item['call_id']
            name, row = names.get(identity), activity.get(identity, {})
            if (finalized.get(identity) != key or not name or name in ('890_generate_image', '890_generate_images') or
                    row.get('status') not in ('completed', 'cancelled', 'failed')):
                continue
            records[key].append(('tool', (identity, name, row['status'])))
        elif item['type'] == 'agentMessage' and item.get('phase') == 'commentary' and item.get('text'):
            records[key].append(('commentary', item['text']))
        elif item['type'] == 'plan' and item.get('text'):
            records[key].append(('plan', item['text']))
    # Older ledgers may only carry the unversioned reply ID. Never attach an
    # ambiguous legacy reply to a newer attempt of the same task.
    projected = {}
    for key, payload in attempts.items():
        if key not in ends:
            continue
        attempt_id = payload.get('id')
        if attempt_id:
            reply = 'local-' + task['id'] + '-' + attempt_id
        elif len(attempts) == 1:
            reply = 'local-agent-' + task['id']
        else:
            continue
        if payload.get('mode') == 'plan':
            reply += '-plan'
        projected[reply] = records[key], *plans.get(key, (None, []))
    return projected


def project(service, owner, conversation_id):
    conversation = service.n['load_conversation'](owner, conversation_id)
    manager = service.manager(owner)
    origins = service.forks().origins(owner, conversation_id) if conversation.get('forked_from_conversation_id') else {}
    cache, by_message = {}, {}
    for msg in conversation.get('messages', []):
        if (msg.get('role') != 'assistant' or not msg.get('id') or
                msg.get('local_agent_status', 'completed') not in TERMINAL_STATUSES):
            continue
        message_id = msg['id']
        origin = origins.get(message_id) or {}
        source = origin.get('conversation_id', conversation_id)
        task_id = origin.get('task_id') or msg.get('local_agent_task_id')
        if not task_id or origin and origin.get('message_id') != message_id:
            continue
        if (source, task_id) not in cache:
            task = manager.ledger.get_task(task_id)
            if not task or task['conversation_id'] != source:
                continue
            try:
                secrets = (service.provider(task['provider'], task['model'])['api_key'],)
            except Exception:
                secrets = ()  # Old tasks can outlive their configured provider.
            cache[source, task_id] = _attempts(manager, task), secrets
        attempts, secrets = cache[source, task_id]
        binding = attempts.get(message_id)
        if binding is None:
            continue
        items, explanation, steps = binding
        blocks, proposals = [], []
        for kind, item in items:
            if kind == 'tool':
                call_id, name, status = item
                result = manager.diagnostic(task_id, call_id, secrets, activity_status=status)
                block = _tool_block(name, result)
                if block:
                    blocks.append(block)
            elif kind == 'plan':
                # The persisted plan-phase answer already contains its plan.
                if msg.get('local_agent_reply_phase') != 'plan' or _text(item).strip() != _text(msg.get('content') or '').strip():
                    proposals.append('Plan\n\n' + _safe(redact_diagnostic(item, secrets)))
            else:
                blocks.append(_safe(redact_diagnostic(item, secrets)))
        if explanation or steps:
            lines = ['- [' + ('x' if step.get('status') == 'completed' else ' ') + '] ' +
                     _safe(redact_diagnostic(step['step'], secrets)) for step in steps if step.get('step')]
            plan = [_safe(redact_diagnostic(explanation, secrets)).strip()] if isinstance(explanation, str) and explanation.strip() else []
            if lines:
                plan.append('\n'.join(lines))
            if plan:
                blocks.append(_details('Plan', '\n\n'.join(plan)))
        blocks.extend(proposals)
        if blocks:
            by_message[message_id] = blocks
    return {'conversation_id': conversation_id, 'by_message': by_message}

