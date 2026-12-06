"""Publish a confirmed native import through the ordinary conversation store."""
import hashlib
import json
from pathlib import Path

from fastapi import HTTPException

from tools.workspace_state import atomic_json
from .conversation_delete_journal import check_disk
from .conversation_fork import ConversationForks
from .dynamic_tool_state import read_state
from .ledger import LedgerConflictError
from .session_import_messages import imported_messages
from .sidebar_actions import _locked


def _load(service, owner, cid):
    try:
        return service.n['load_conversation'](owner, cid)
    except HTTPException as error:
        if error.status_code != 404:
            raise
        return None


def _digest(messages):
    rows = [(m['id'], m['role'], m['content'], m['imported_content']) if 'imported_content' in m
            else (m['id'], m['role'], m['content']) for m in messages]
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def _contains(saved, incoming):
    visible = {m.get('id'): m for m in saved['messages']}
    return all(m['id'] in visible and all(visible[m['id']].get(k) == m[k]
               for k in (('role','content','imported_content') if 'imported_content' in m else ('role','content')))
               for m in incoming)


def history_outside_import(ledger, conversation):
    """Omit the verified prefix already present in the native Cowork thread."""
    messages = conversation['messages']
    if not messages:
        return conversation
    binding = ledger.get_conversation_import(conversation['id'])
    if not binding or binding['provider'] != 'claude-cowork':
        return conversation
    with ledger._lock:
        ledger._check_open()
        row = ledger._db.execute(
            "SELECT outcome FROM external_chat_operations WHERE id=? AND cid=? AND state='published'",
            (binding['operation_id'], conversation['id'])).fetchone()
    if not row:
        return conversation
    receipt = json.loads(row[0])
    count = receipt['count']
    prefix = messages[:count]
    if (len(prefix) != count or not all({'id','role','content'} <= message.keys() for message in prefix)
            or _digest(prefix) != receipt['digest']):
        return conversation
    projected_fields = {'id','role','content','imported_content','created_at','status'}
    enriched = [message for message in prefix if message.keys() - projected_fields]
    return {**conversation, 'messages': enriched + messages[count:]}


def publish_chat(service, owner, journal, operation, runtime, *, cowork_snapshots=None):
    """runtime is a host-opened reader of the destination's captured home, never a browser argument."""
    manager = service.manager(owner)
    op = journal.operation(operation)
    cid, prep = op['cid'], op['preparation']
    if (journal.ledger is not manager.ledger or not prep
            or prep['record']['source_context']['owner'] != owner):
        raise LedgerConflictError('这项导入不属于当前聊天用户。')

    def published():
        saved = _load(service, owner, cid)
        return {'state':'published', 'conversation_id':cid, 'available':saved is not None}

    def hold(reason):
        journal.hold_publication(operation, reason)
        return {'state':'unpublished', 'reason':reason}

    if op['state'] == 'published':
        return published()
    if op['state'] not in ('received','unpublished') or not op['receipt']['successes']:
        raise LedgerConflictError('此导入尚无原生成功回执。')
    success = op['receipt']['successes'][0]
    target = success['target']
    read = runtime.read_thread(target)
    tools = read_state(read, thread_id=target)
    thread = read['thread']
    record = prep['record']
    home = Path(record['reference']['code_home']).resolve(strict=True)
    cwd = Path(record['runtime_base']).resolve(strict=True)
    rollout = Path(thread['path']).resolve(strict=True)
    if (Path(thread['cwd']).resolve(strict=True) != cwd or not rollout.is_file()
            or not any(rollout.is_relative_to(home / directory) for directory in ('sessions', 'archived_sessions'))):
        raise LedgerConflictError('导入返回的线程位置与目标聊天不符。')
    turns = ConversationForks._turns(runtime, target, items_view='full')
    if thread['turns'] != turns or type(thread.get('createdAt')) is not int:
        raise LedgerConflictError('导入的原生历史尚未完整，请重新读取。')
    created = thread['createdAt'] * 1000
    if prep['provider']=='claude-cowork':
        from .cowork_publication import confirmed_messages
        messages = confirmed_messages(service,owner,journal,op,cowork_snapshots,turns,created_at=created)
    else:
        messages = imported_messages(target, turns, created_at=created)
    with _locked(service, owner):
        op = journal.operation(operation)
        if op['state'] == 'published':
            return published()
        try:
            check_disk(service.directory(owner), cid)
        except LedgerConflictError:
            return hold('destination_deleted')
        saved = _load(service, owner, cid)
        previous = journal.last_publication(cid)
        count = previous['count'] if previous else 0
        if previous and (len(messages) < count or _digest(messages[:count]) != previous['digest']):
            return hold('source_history_changed')
        pending = (op['outcome'] or {}).get('writing')
        detail = dict(conversation_id=cid, count=len(messages), digest=_digest(messages))
        if pending and pending != detail:
            return hold('source_history_changed')
        if saved is None and (previous or pending):
            return hold('destination_missing')
        if saved is not None and not previous and not pending:
            return hold('destination_exists')
        project = None
        if 'project_id' in record['source_context']:
            from .session_import_context import destination_binding
            project = destination_binding(service, owner, record)
            if saved is not None and (saved.get('local_project') or {}).get('id') != (project or {}).get('id'):
                return hold('destination_binding_changed')
        binding = manager.ledger.get_conversation_import(cid)
        if binding:
            if (binding['thread_id'] != target or binding['source_key'] != op['source_key']
                    or binding['provider'] != prep['provider'] or binding['captured_configuration'] != record):
                return hold('destination_binding_changed')
        elif previous:
            return hold('destination_binding_missing')
        addition = messages[count:]
        if saved and pending and not _contains(saved, addition):
            return hold('destination_changed')
        elif saved and not pending and {m['id'] for m in addition}.intersection(m.get('id') for m in saved['messages']):
            return hold('destination_changed')

        config_path = service._chat_configuration_path(owner, cid)
        seed = dict(conversation_id=cid, record=record)
        if config_path.exists() and json.loads(config_path.read_bytes()) != seed:
            return hold('destination_configuration_changed')
        if not binding:
            manager.bind_imported_conversation(cid, dict(version=1, provider=prep['provider'],
                source_key=op['source_key'], source_sha256=prep['source_sha256'], operation_id=operation,
                import_id=op['native_id'], captured_configuration=record, thread_id=target,
                dynamic_tools_state=tools, instructions=''))
        if not config_path.exists():
            atomic_json(config_path, seed)
        journal.publication_intent(operation, detail)
        update = None
        if saved is None:
            update = service.n['new_conversation'](owner, success.get('title') or '导入的聊天', persist=False)
            update.update(id=cid, created_at=created, updated_at=max([created]+[m['created_at'] for m in messages]),
                          messages=messages)
            if project is not None:
                update['local_project'] = project
        elif addition and not _contains(saved, addition):
            update = dict(saved, messages=addition, updated_at=max(saved['updated_at'], *(m['created_at'] for m in addition)))
        if update is not None:
            try:
                service.n['save_conversation'](owner, update)
            except Exception:
                if _load(service, owner, cid) == saved:
                    journal.write_not_applied(operation, detail)
                raise
        result = _load(service, owner, cid)
        if result is None or result.get('id') != cid or not _contains(result, addition):
            return hold('destination_write_unconfirmed')
        journal.finish(operation, 'published', detail)
        return {'state':'published', 'conversation_id':cid, 'available':True}
