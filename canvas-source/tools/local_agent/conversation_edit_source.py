"""Read-only proof of the latest user message's original native input.

The edit service must separately reserve history and verify the current native
thread before reverting it. This module never recovers, dispatches, or writes.
"""
from copy import deepcopy
import json
import re

_MISSING = object()
_DELIMITER = '\n本次用户请求：\n'
_QUEUE_PREFIX = '上一条任务的最新结果（仅作上下文，不要重复执行）：\n'


class EditSourceUnavailable(ValueError):
    """The saved evidence cannot prove an unambiguous editable source."""


def _text_span(items, body, span=_MISSING, *, item_index=0):
    if (not isinstance(body, str) or not isinstance(items, list) or not items
            or any(not isinstance(item, dict) for item in items)
            or type(item_index) is not int or not 0 <= item_index < len(items)
            or items[item_index].get('type') != 'text' or not isinstance(items[item_index].get('text'), str)
            or items[item_index].get('text_elements')):
        raise EditSourceUnavailable('原请求正文格式无法安全替换。')
    text = items[item_index]['text']
    if span is not _MISSING:
        if (not isinstance(span, list) or len(span) != 2 or any(type(at) is not int for at in span)
                or not len(_DELIMITER) <= span[0] <= span[1] <= len(text)
                or text[span[0]:span[1]] != body
                or text[span[0] - len(_DELIMITER):span[0]] != _DELIMITER):
            raise EditSourceUnavailable('原请求的固定正文位置无效。')
        return list(span)
    if not body.strip():
        raise EditSourceUnavailable('空正文缺少私有固定位置记录，不能安全编辑。')
    marker = _DELIMITER + body
    at = text.find(marker)
    if at < 0 or text.find(marker, at + 1) >= 0:
        raise EditSourceUnavailable('原请求正文位置不唯一，不能安全编辑。')
    start = at + len(_DELIMITER)
    return [start, start + len(body)]


def _has_auxiliary(message):
    return any(isinstance(message.get(field), list) and message[field]
               for field in ('attachments', 'local_attachments', 'annotations', 'review_comments'))


def _first_turn(ledger, task_id, meta, *, single_attempt=False):
    attempt, bindings, steers, cursor = None, [], set(), 0
    attempts = set()
    while True:
        rows = ledger.list_events(task_id, after_sequence=cursor, limit=1000)
        if not rows:
            break
        for row in rows:
            payload = row['payload']
            if row['type'] == 'task.run.started':
                value = payload.get('id')
                if (attempt is None or single_attempt) and (not isinstance(value, str) or not value):
                    raise EditSourceUnavailable('原始回合受理记录不完整。')
                if attempt is None:
                    attempt = value
                if single_attempt:
                    attempts.add(value)
            elif row['type'] == 'task.run.bound' and attempt is not None and payload.get('id') == attempt:
                bindings.append((payload.get('thread_id'), payload.get('turn_id')))
            elif row['type'] == 'task.steered':
                steers.add(payload.get('turn_id'))
        cursor = rows[-1]['sequence']
    if (single_attempt and attempts != {attempt}):
        raise EditSourceUnavailable('排队任务已进入后续回合，缺少不可变的首次派发输入。')
    if (not bindings or any(not isinstance(value, str) or not value for pair in bindings for value in pair)
            or len(set(bindings)) != 1):
        raise EditSourceUnavailable('缺少唯一的原始回合受理凭据，不能使用当前活动回合代替。')
    thread_id, turn_id = bindings[0]
    requests = meta.get('steer_requests', {})
    if (None in steers or turn_id in steers or not isinstance(requests, dict)
            or any(not isinstance(item, dict) or not item.get('turn_id') or item.get('turn_id') == turn_id
                   for item in requests.values())):
        raise EditSourceUnavailable('该回合包含补充消息，暂不支持编辑其中单条消息。')
    return attempt, thread_id, turn_id


def _queued_input(meta, items, attempt, turn_id):
    """Prove the first queued dispatch, retaining its saved predecessor snapshot."""
    edit, receipt, sent = meta.get('queue_edit'), meta.get('turn_submission'), meta.get('turn_input')
    if (not isinstance(meta.get('queued_after_id'), str) or not meta['queued_after_id'].strip()
            or meta.get('queue_state') != 'dispatched' or meta.get('queue_initial_turn') is not True
            or meta.get('queue_source_task_id') is not None
            or edit is not None and (not isinstance(edit, dict) or edit.get('state') != 'restored')
            or not isinstance(receipt, dict) or receipt.get('state') != 'accepted'
            or receipt.get('attempt_id') != attempt or receipt.get('turn_id') != turn_id
            or not isinstance(sent, list) or len(sent) != len(items) + 1 or sent[1:] != items):
        raise EditSourceUnavailable('排队任务的首次派发凭据或原始输入不完整。')
    prefix = sent[0]
    if (not isinstance(prefix, dict) or set(prefix) != {'type', 'text'} or prefix['type'] != 'text'
            or not isinstance(prefix['text'], str) or not prefix['text'].startswith(_QUEUE_PREFIX)):
        raise EditSourceUnavailable('排队任务的原始上下文格式不一致。')
    try:
        context = json.loads(prefix['text'][len(_QUEUE_PREFIX):])
    except json.JSONDecodeError:
        raise EditSourceUnavailable('排队任务的原始上下文无效。') from None
    if (not isinstance(context, dict) or set(context) != {'status', 'reply', 'plan', 'artifacts', 'unconfirmed_operations'}
            or any(not isinstance(context[key], str) for key in ('status', 'reply', 'plan'))
            or any(not isinstance(context[key], list) for key in ('artifacts', 'unconfirmed_operations'))):
        raise EditSourceUnavailable('排队任务的原始上下文记录不完整。')
    return sent


def resolve(service, owner, cid, message_id=None):
    """Return a detached, private source snapshot; reject unproven provenance.

    message_index is the zero-based cut position, including the selected user
    message. input_items retain original prepared input and, for a proven first
    queued dispatch only, its saved predecessor context. Mutable later turn
    input and active_turn_id cannot substitute for original dispatch evidence.
    """
    manager = service.manager(owner)
    with service.lock, manager._lock, service.conversation_lock:
        conversation = service.n['load_conversation'](owner, cid)
        if conversation.get('id') != cid or conversation.get('archived'):
            raise EditSourceUnavailable('聊天身份已改变或已归档，不能编辑历史消息。')
        messages = conversation.get('messages')
        if not isinstance(messages, list) or any(not isinstance(item, dict) for item in messages):
            raise EditSourceUnavailable('聊天消息记录无效。')
        users = [(index, item) for index, item in enumerate(messages) if item.get('role') == 'user']
        if not users:
            raise EditSourceUnavailable('当前聊天没有可编辑的用户消息。')
        index, message = users[-1]
        identity = message.get('id')
        if message_id is not None and message_id != identity:
            raise EditSourceUnavailable('只能编辑当前最后一条用户消息。')
        if (not isinstance(identity, str) or not identity.startswith('local-user-')
                or sum(item.get('id') == identity for item in messages) != 1):
            raise EditSourceUnavailable('用户消息没有唯一的本地提交身份。')
        key = identity[len('local-user-'):]
        if not re.fullmatch(r'[A-Za-z0-9_-]{8,100}', key):
            raise EditSourceUnavailable('用户消息的提交身份无效。')
        if message.get('steer_status') is not None or message.get('local_queue_state') is not None:
            raise EditSourceUnavailable('补充消息或仍在编辑队列中的消息暂不支持此历史编辑方式。')
        path = service.directory(owner) / 'requests' / (key + '.json')
        try:
            record = json.loads(path.read_text(encoding='utf-8'))
        except (FileNotFoundError, json.JSONDecodeError):
            raise EditSourceUnavailable('缺少当前聊天的私有原请求，暂不支持编辑继承或导入的消息。') from None
        if not isinstance(record, dict) or record.get('conversation_id') != cid:
            raise EditSourceUnavailable('原请求不属于当前聊天，不能凭公开来源字段编辑继承消息。')
        request, prepared = record.get('request'), record.get('prepared')
        if (not isinstance(request, dict) or not isinstance(prepared, dict)
                or request.get('idempotency_key') != key or request.get('conversation_id') not in (None, '', cid)):
            raise EditSourceUnavailable('私有原请求身份不一致。')
        saved_message = prepared.get('message')
        if (not isinstance(saved_message, dict) or saved_message.get('id') != identity
                or saved_message.get('role') != 'user' or request.get('message') != saved_message.get('content')
                or any(message.get(field) != value for field, value in saved_message.items())):
            raise EditSourceUnavailable('当前消息或附件与私有原请求不一致。')
        matches = [task for task in manager.list_tasks(cid) if task.get('idempotency_key') == key
                   and task.get('conversation_id') == cid]
        if len(matches) != 1 or record.get('task_id') not in (None, matches[0]['id']):
            raise EditSourceUnavailable('原请求与任务账本没有唯一对应关系。')
        task = matches[0]
        manager._require_local_runtime(task['id'])
        meta = manager.metadata(task['id'])
        items = prepared.get('input_items')
        if meta.get('input') != request.get('message') or meta.get('input_items') != items:
            raise EditSourceUnavailable('任务账本与原请求输入不一致。')
        queued = any(meta.get(field) is not None for field in
                     ('queued_after_id', 'queue_state', 'queue_initial_turn', 'queue_edit', 'queue_source_task_id'))
        attempt, thread_id, turn_id = _first_turn(manager.ledger, task['id'], meta, single_attempt=queued)
        item_index = prepared.get('body_item_index', 0)
        span = _text_span(items, request.get('native_skill_text', request['message']),
                          prepared.get('body_span', _MISSING), item_index=item_index)
        if queued:
            items = _queued_input(meta, items, attempt, turn_id)
            item_index += 1
        if not request['message'].strip() and not _has_auxiliary(saved_message):
            raise EditSourceUnavailable('原空正文消息没有可保留的附件或标注。')
        return deepcopy({'conversation': conversation, 'message': message, 'message_id': identity,
            'message_index': index, 'task': task, 'meta': meta, 'request_record': record,
            'request': request, 'prepared': prepared, 'request_key': key, 'thread_id': thread_id,
            'turn_id': turn_id, 'attempt_id': attempt, 'input_items': items, 'text_span': span,
            'body_item_index': item_index})


def replace_text(source, text):
    """Replace only the proven original body; keep other input items unchanged."""
    if not isinstance(text, str):
        raise ValueError('编辑后的消息必须是文本。')
    if not text.strip():
        text = ''
    if not text and not _has_auxiliary(source['message']):
        raise ValueError('编辑后的消息不能为空。')
    items = source['input_items']
    body = source['request'].get('native_skill_text', source['request']['message'])
    item_index = source.get('body_item_index', 0)
    span = _text_span(items, body, source.get('text_span'), item_index=item_index)
    frozen = source['prepared'].get('body_span', _MISSING)
    if frozen is not _MISSING and frozen != span:
        raise EditSourceUnavailable('原请求正文位置已改变，不能继续编辑。')
    result = deepcopy(items)
    start, end = span
    result[item_index]['text'] = items[item_index]['text'][:start] + text + items[item_index]['text'][end:]
    return result
