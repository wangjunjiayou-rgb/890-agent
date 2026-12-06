"""Read-only Cowork JSONL interpretation, owned by the workbench.

This is an import preview, not native rollout generation or a tool executor.
Limits and message shapes follow the locally documented Cowork input protocol.
"""
import datetime
import hashlib
import heapq
import json
import math


MANIFEST_BYTES = 4 * 1024 * 1024
TRANSCRIPT_BYTES = 8 * 1024 * 1024
SESSION_BYTES = 16 * 1024 * 1024
MESSAGE_LIMIT = 10000


class CoworkLimitError(ValueError):
    def __init__(self):
        super().__init__('Cowork 聊天超过可读取的历史大小或消息数量。')


def timestamp(value):
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return int(value * 1000 if value <= 10000000000 else value)
    if isinstance(value, str):
        try:
            date = datetime.datetime.fromisoformat(value.replace('Z', '+00:00'))
            return int(date.timestamp() * 1000)
        except (ValueError, OverflowError, OSError):
            pass
    return None


def _short(value, length):
    return value if len(value) <= length else value[:length - 1] + '…'


def _blocks(content):
    if isinstance(content, str):
        return content.strip(), [], False, [{'type':'text', 'text':content}]
    if not isinstance(content, list):
        return '', [], False, []
    texts, images, only_results, ordered = [], [], bool(content), []
    for block in content:
        if isinstance(block, str):
            texts.append(block)
            ordered.append({'type':'text', 'text':block})
            only_results = False
            continue
        if not isinstance(block, dict):
            continue
        kind = block.get('type')
        if not isinstance(kind, str) or not kind.strip():
            kind = None
        text_count, image_count = len(texts), len(images)
        only_results = only_results and kind in ('tool_result', 'thinking')
        if kind in ('text', None):
            if isinstance(block.get('text'), str) and block['text'].strip():
                texts.append(block['text'])
        elif kind == 'image':
            source = block.get('source')
            if (isinstance(source, dict) and source.get('type') == 'base64'
                    and isinstance(source.get('media_type'), str) and source['media_type'].lower().startswith('image/')
                    and isinstance(source.get('data'), str) and source['data'].strip()):
                images.append('data:' + source['media_type'].split(';')[0].strip().lower() + ';base64,' + source['data'])
            else:
                texts.append('[external unsupported block: image]')
        elif kind == 'tool_use':
            name = block.get('name') if isinstance(block.get('name'), str) else 'unknown'
            data = block.get('input')
            details = []
            if isinstance(data, dict):
                fields = [('description', data.get('description')), ('command', data.get('command')),
                          ('file', data.get('file_path', data.get('file')))]
                details = [label + ': ' + value for label, value in fields if isinstance(value, str)]
            if not details and data is not None:
                details = ['input: ' + _short(json.dumps(data, ensure_ascii=False, separators=(',', ':')), 2000)]
            texts.append('\n'.join(['[external_agent_tool_call: ' + name + ']', *details, '[/external_agent_tool_call]']))
        elif kind == 'tool_result':
            def result_text(value):
                if isinstance(value, str):
                    return [value]
                if isinstance(value, list):
                    return [text for part in value for text in result_text(part)]
                if isinstance(value, dict):
                    return ([value['text']] if isinstance(value.get('text'), str) else []) + result_text(value.get('content'))
                return []
            text = '\n'.join(part for part in result_text(block.get('content')) if part)
            marker = '[external_agent_tool_result: error]' if block.get('is_error') is True else '[external_agent_tool_result]'
            texts.append(marker + '\n' + (_short(text, 4000) + '\n' if text else '') + '[/external_agent_tool_result]')
        elif kind != 'thinking':
            texts.append('[external unsupported block: ' + kind + ']')
        ordered.extend({'type':'text', 'text':text} for text in texts[text_count:])
        ordered.extend({'type':'image', 'data_url':image} for image in images[image_count:])
    return '\n\n'.join(texts).strip(), images, only_results, ordered


def parse(raw):
    if len(raw) > TRANSCRIPT_BYTES:
        raise CoworkLimitError()
    messages = []
    for line in raw.decode('utf-8', errors='replace').split('\n'):
        try:
            item = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(item, dict):
            continue
        if any(key in item and not isinstance(item[key], str) for key in ('role', 'type')):
            continue
        if any(key in item and type(item[key]) is not bool for key in ('isMeta', 'isSidechain')):
            continue
        when = item.get('timestamp')
        if when is not None and (type(when) not in (int, float, str) or
                                 isinstance(when, float) and not math.isfinite(when)):
            continue
        if item.get('isMeta') or item.get('isSidechain'):
            continue
        role = item.get('role', item.get('type'))
        if role not in ('user', 'assistant'):
            continue
        message = item.get('message')
        text, images, result, ordered = _blocks(message.get('content') if isinstance(message, dict) else item.get('content'))
        if not text and not images:
            continue
        messages.append(dict(role='assistant' if result else role, text=text,
                             images=images if role == 'user' else [], content=ordered, timestampMs=timestamp(item.get('timestamp'))))
        if len(messages) > MESSAGE_LIMIT:
            raise CoworkLimitError()
    return messages


def merge(transcripts):
    """Deduplicate mirror occurrences, preserving untimed adjacency and timed order."""
    if len(transcripts) == 1:
        messages = transcripts[0]
        if len(messages) > MESSAGE_LIMIT:
            raise CoworkLimitError()
        return list(messages)
    nodes, edges = {}, {}
    total = 0
    for messages in transcripts:
        total += len(messages)
        if total > MESSAGE_LIMIT:
            raise CoworkLimitError()
        occurrences, previous, previous_time = {}, None, None
        following_times, next_time = [], None
        for message in reversed(messages):
            following_times.append(next_time)
            if message['timestampMs'] is not None:
                next_time = message['timestampMs']
        for message, following in zip(messages, reversed(following_times)):
            signature = json.dumps([message[k] for k in ('timestampMs', 'role', 'content')],
                                   ensure_ascii=False, separators=(',', ':'))
            occurrence = occurrences.get(signature, 0)
            occurrences[signature] = occurrence + 1
            key = (signature, occurrence)
            moment = next((v for v in (message['timestampMs'], previous_time, following) if v is not None), 2**63)
            if key not in nodes:
                nodes[key] = dict(message=message, order=len(nodes), moment=moment, parents=0)
                edges[key] = set()
            nodes[key]['moment'] = min(nodes[key]['moment'], moment)
            if previous is not None and (nodes[previous]['message']['timestampMs'] is None or message['timestampMs'] is None):
                if key not in edges[previous]:
                    edges[previous].add(key)
                    nodes[key]['parents'] += 1
            previous = key
            if message['timestampMs'] is not None:
                previous_time = message['timestampMs']
    ready = [(n['moment'], n['order'], k) for k, n in nodes.items() if not n['parents']]
    heapq.heapify(ready)
    ordered, seen = [], set()
    while ready:
        _, _, key = heapq.heappop(ready)
        seen.add(key)
        ordered.append(nodes[key]['message'])
        for child in edges[key]:
            nodes[child]['parents'] -= 1
            if not nodes[child]['parents']:
                n = nodes[child]
                heapq.heappush(ready, (n['moment'], n['order'], child))
    ordered.extend(n['message'] for k, n in sorted(nodes.items(), key=lambda item:(item[1]['moment'], item[1]['order'])) if k not in seen)
    return ordered


def content_digest(messages):
    return hashlib.sha256(json.dumps(messages, ensure_ascii=False, separators=(',', ':'),
                                     sort_keys=True).encode('utf-8')).hexdigest()
