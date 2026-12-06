"""Project native imported turns into ordinary 890 messages; local turns have their own projection."""
import re
import uuid

from .ledger import LedgerConflictError


_EXTERNAL_TURN = re.compile(r'external-import-turn-[1-9][0-9]*\Z')
_NOTE_START = re.compile(r'^\[external_agent_tool_(call|result)(?::[^\]]*)?\]$')
_NOTE_END = re.compile(r'^\[/external_agent_tool_(call|result)\]$')


def _assistant_text(text):
    if (text.strip() == '<EXTERNAL SESSION IMPORTED>' or
            text.lstrip().startswith(('[external tool call:', '[external tool result]', '[external tool result:'))):
        return ''
    if '[external_agent_tool_' not in text:
        return text
    kept = []
    note = None
    removed = False
    for line in re.split(r'\r?\n', text):
        if note:
            end = _NOTE_END.fullmatch(line.strip())
            if end and end[1] == note:
                note = None
        else:
            start = _NOTE_START.fullmatch(line.strip())
            if start:
                note = start[1]
                removed = True
            else:
                kept.append(line)
    return re.sub(r'\n{3,}', '\n\n', '\n'.join(kept)).strip() if removed else text


def imported_messages(thread_id, turns, *, created_at):
    """Return stable message IDs for the paged, confirmed native thread, in native order."""
    namespace = uuid.UUID(thread_id)
    messages, seen = [], set()
    timestamp = next((turn['startedAt'] * 1000 for turn in turns if _EXTERNAL_TURN.fullmatch(turn['id'])
                      and type(turn.get('startedAt')) is int), created_at)
    for turn in turns:
        if not _EXTERNAL_TURN.fullmatch(turn['id']):
            continue
        if turn['status'] != 'completed' or not isinstance(turn.get('items'), list):
            raise LedgerConflictError('导入的原生回合尚未完整，暂不能同步聊天。')
        started = turn.get('startedAt')
        if type(started) is int:
            timestamp = max(timestamp, started * 1000)
        for item in turn['items']:
            if item.get('type') == 'userMessage':
                content = item.get('content')
                if not isinstance(content, list) or not all(isinstance(block, dict)
                        and block.get('type') == 'text' and isinstance(block.get('text'), str) for block in content):
                    raise LedgerConflictError('导入的用户消息内容无法核对。')
                role, text = 'user', '\n'.join(block['text'] for block in content)
            elif item.get('type') == 'agentMessage' and isinstance(item.get('text'), str):
                role, text = 'assistant', _assistant_text(item['text'])
            else:
                raise LedgerConflictError('导入的消息类型无法核对。')
            item_id = item.get('id')
            if not isinstance(item_id, str) or not item_id or (turn['id'], item_id) in seen:
                raise LedgerConflictError('导入的原生消息标识无效或重复。')
            seen.add((turn['id'], item_id))
            if text:
                mid = uuid.uuid5(namespace, turn['id']+'\0'+item_id).hex
                messages.append(dict(id=mid, role=role, content=text, status='done', created_at=timestamp))
    return messages
