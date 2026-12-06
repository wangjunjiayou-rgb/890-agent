"""User elicitation on one retained side's original host MCP tool call."""
from copy import deepcopy
from dataclasses import dataclass, field
import os
import threading
from uuid import uuid4

from . import mcp_elicitation
from .ledger import LedgerConflictError
from .mcp import McpCancelled


@dataclass
class Pending:
    owner: object
    runtime: object
    child: str
    turn: str
    call: str
    closed: threading.Event
    ready: threading.Event = field(default_factory=threading.Event)
    answer: dict | None = None


def _live(entry, pending):
    state = entry.row['data']['owner']
    call = entry.row['data']['tools'].get(pending.call)
    return (not entry.stop.is_set() and not entry.cancel.is_set() and not entry.row['retired']
            and not pending.closed.is_set() and entry.owner is pending.owner and entry.runtime is pending.runtime
            and state['child_id'] == pending.child and state['turn_id'] == pending.turn
            and state['state'] == 'running' and state['phase'] == 'turn_running' and call and call['state'] == 'submitted')


def handler(entry, event, call_id):
    params = event['params']
    owner, runtime, child, turn = entry.owner, entry.runtime, params['threadId'], params['turnId']
    def receive(server, native_id, fields, closed):
        payload = mcp_elicitation.project({**fields, 'serverName':server,'turnId':turn,'mode':fields.get('mode','form')})
        if payload['kind'] != mcp_elicitation.TYPE:
            raise ValueError('工具不能授予本机运行权限。')
        pending = Pending(owner, runtime, child, turn, call_id, closed)
        identity = uuid4().hex
        entry.target.validate()
        with entry.lock:
            if not _live(entry,pending):
                raise McpCancelled('侧聊原工具已结束。',outcome_unknown=True)
            projection = deepcopy(entry.row['data']['projection'])
            projection['requests'].append(dict(id=identity, kind=mcp_elicitation.TYPE, host=True, version=1,
                status='pending', payload=payload, url_opened=False))
            entry.mcp_questions[identity] = pending
            entry.update(projection=projection)
        def finish(delivered):
            with entry.lock:
                if entry.mcp_questions.pop(identity,None) is not pending:
                    return
                projection = deepcopy(entry.row['data']['projection'])
                projection['requests'] = [q for q in projection['requests'] if q['id'] != identity]
                tools = deepcopy(entry.row['data']['tools'])
                tools[call_id].setdefault('mcp_questions',[]).append(
                    dict(id=identity, request_id=native_id, version=1, server=server,
                         delivery='resolved' if delivered else 'unknown', answer=deepcopy(pending.answer)))
                entry.update(projection=projection,tools=tools)
        while not pending.ready.wait(.1):
            with entry.lock:
                live = _live(entry, pending)
            if not live:
                finish(False)
                raise McpCancelled('侧聊原工具已结束。',outcome_unknown=True)
        return pending.answer, finish
    return receive


def _pending(entry, data, request):
    pending = entry.mcp_questions.get(request['id'])
    if (type(data.get('version')) is not int or data['version'] != request['version']
            or not pending or not _live(entry, pending) or pending.ready.is_set()
            or request['status'] != 'pending' or request['payload']['turn_id'] != pending.turn):
        raise LedgerConflictError('原侧聊 MCP 询问已结束或发生变化。')


def validate(entry, data, request):
    _pending(entry, data, request)
    if 'decision' in data:
        raise ValueError('MCP 询问需要明确的表单或链接答复。')
    reply = mcp_elicitation.reply(request['payload'],data.get('answers'))
    if request['payload']['mode']=='url' and reply['action']=='accept' and not request['url_opened']:
        raise LedgerConflictError('请先打开原侧聊中的链接，再继续。')


def open_url(entry, data):
    with entry.commands:
        entry.target.validate()
        with entry.lock:
            projection = deepcopy(entry.row['data']['projection'])
            request = next((q for q in projection['requests'] if q['id']==data['response_id']),None)
            if not request or request['kind']!=mcp_elicitation.TYPE or request['payload']['mode']!='url':
                raise LedgerConflictError('原侧聊中的链接询问已结束。')
            if entry.row['data'].get('purpose')=='wsl_side_chat':
                entry.check_mcp(data,request)
            else:
                _pending(entry,data,request)
            if request['url_opened']:
                return {'opened':True}
            if request.get('opening'):
                raise LedgerConflictError('上次打开链接的结果尚未确认。')
            url = mcp_elicitation._url(request['payload']['url'])
            request['opening'] = True
            entry.update(projection=projection)
            os.startfile(url, 'open')
            request.pop('opening')
            request['url_opened'] = True
            entry.update(projection=projection)
            return {'opened':True}
