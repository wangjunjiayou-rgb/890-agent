"""Move one service-reserved local follow-up to its own native child. No HTTP input is admitted here."""
import hashlib
import json
import os
import re
from types import SimpleNamespace

from tools.chat_skills import requested_workbench_skills
from .ledger import LedgerConflictError
from .side_conversation_capsule import native_id


def dispatch_host():
    from .owner_process_lease import _identity
    try:
        return _identity(os.getpid())
    except (ValueError, RuntimeError, OSError):
        return None


def valid_input(items, message_id):
    if not isinstance(message_id, str) or not re.fullmatch(r'local-user-[A-Za-z0-9_-]{8,100}', message_id):
        return False
    if not isinstance(items, list) or not items:
        return False
    for item in items:
        if not isinstance(item, dict):
            return False
        if item.get('type') == 'text' and set(item) <= {'type','text','text_elements'}:
            if isinstance(item.get('text'), str) and item.get('text_elements', []) == []:
                continue
        if item.get('type') == 'image' and set(item) == {'type','url'} and isinstance(item['url'], str):
            # Already materialized data from the admitted queue record, never dereference an external resource.
            if item['url'].startswith('data:image/'):
                continue
        if item.get('type') == 'skill' and set(item) == {'type','name','path'}:
            if all(isinstance(item[k],str) and item[k] for k in ('name','path')):
                continue
        return False
    return True


def same_configuration(left, right):
    def effective(record):
        return {**record, 'selection':{k:record['selection'][k] for k in ('model','reasoning_effort')}}
    return effective(left) == effective(right)


def available(sides, owner, task, meta, seed):
    draft = seed.get('draft', {})
    original = seed.get('user_message', {})
    message_id = 'local-user-' + str(task.get('idempotency_key', ''))
    if (sides.closed or sides.native_execution_factory is None or task.get('provider') == 'wsl' or meta.get('wsl_target')
            or task.get('mode') != 'execute' or not meta.get('captured_configuration')
            or original.get('id') != message_id or original.get('role') != 'user'
            or not isinstance(meta.get('input'),str) or draft.get('message') != meta['input']
            or original.get('content',meta['input']) != meta['input']
            or not meta['input'].strip() and not any(original.get(k) for k in
                ('review_comments','attachments','local_attachments','annotations','mcp_resource_refs'))
            or draft.get('code_review') or not valid_input(meta.get('steer_input_items'),message_id)):
        return False
    return ((not draft.get('skill_id') or (original.get('skill') or {}).get('id') == draft['skill_id'])
            and (not draft.get('plugin_ids') or bool(original.get('local_plugins')))
            and (not draft.get('local_paths') or bool(original.get('local_attachments')))
            and (not draft.get('reference_images') or 'attachments' in original)
            and isinstance(original.get('attachments',[]),list)
            and all(isinstance(r,dict) and isinstance(r.get('url'),str) for r in original.get('attachments',[])))


def verify_inputs(service, owner, task, meta, seed):
    """Verify references against their original admission without regenerating the frozen prompt."""
    draft, original = seed['draft'], seed['user_message']
    items = meta['steer_input_items']
    text = '\n'.join(item['text'] for item in items if item['type'] == 'text')
    def require(value):
        if not value:
            raise ValueError('排队消息的输入引用已变化。')
    if draft.get('skill_id'):
        held = original['skill']
        skill = service.n['requested_chat_skill'](SimpleNamespace(skill_id=held['id'],
            skill_version=held['version'],mode=draft.get('mode','chat')))
        require(skill and all(skill[k] == held[k] for k in ('id','version')))
    if draft.get('workbench_skill_refs'):
        held = original.get('skills') or [original.get('skill') or {}]
        refs = draft['workbench_skill_refs']
        require(len(held) == len(refs) and all(item.get('id') == ref['id'] and
                (not ref['version'] or item.get('version') == ref['version']) for item, ref in zip(held, refs)))
        payload = SimpleNamespace(skill_id='', skill_version='', mode=draft.get('mode', 'chat'))
        requested_workbench_skills(service.n['requested_chat_skill'], payload, {
            'workbench_skill_refs': [{k: item[k] for k in ('id', 'version')} for item in held]
        })
    if draft.get('plugin_ids'):
        resolved = service.plugins(owner).prepare(draft['plugin_ids'])
        require(resolved['plugins'] == original['local_plugins'] and resolved['instructions'] in text)
    if draft.get('local_paths'):
        paths = service.local_attachments(draft['local_paths'])
        require(paths == original['local_attachments'] and json.dumps(paths,ensure_ascii=False) in text)
    skills = [item for item in items if item['type'] == 'skill']
    if skills or original.get('native_skill_refs'):
        from . import native_skill_inputs
        record = meta['captured_configuration']
        refs = native_skill_inputs.normalize(original.get('native_skill_refs',[]))
        require(skills == native_skill_inputs.resolve(service,owner,refs,conversation_id=task['conversation_id'],
            project_id=record['source_context'].get('project_id'),captured_configuration=record))
    images = 0
    for ref in original.get('attachments',[]):
        url = ref['url']
        if url.startswith('data:image/') or service.n['is_image_reference'](ref):
            images += 1
            continue
        path = service.n['output_file_from_url'](url)
        require(path and json.dumps({'name':ref.get('name'),'path':path},ensure_ascii=False) in text)
        from .artifact_access import validate_local_artifact
        validate_local_artifact(path)
    require(images <= sum(item['type'] == 'image' for item in items))


def transfer(sides, owner, cid, task_id, key, scope, check_only):
    service = sides.service
    manager = service.manager(owner)
    with manager._lock:
        task, meta = manager._task(task_id), manager.metadata(task_id)
        action = meta.get('queue_actions',{}).get(key,{})
        if (task.get('conversation_id') != cid or action.get('id') != key or action.get('task_id') != task_id
                or action.get('client_scope') != scope or action.get('kind') != 'side_chat'
                or meta.get('queue_transfer_id') != key
                or action.get('state') not in ('sending','unknown')):
            raise KeyError(task_id)
    operation = 'queued-' + hashlib.sha256(json.dumps([cid,task_id,key]).encode()).hexdigest()
    data = dict(request_id=operation, conversation_id=cid, client_scope=scope, source_task_id=task_id,
                supports_persistent=True)
    journal = sides._journal(owner)
    row = journal.find_open(operation,data)
    side_id = row['id'] if row else None
    request = dict(kind='message',source_task_id=task_id,client_user_message_id='local-user-'+task['idempotency_key'],
                   message=meta['input'],selected_text_attachments=None)
    def result(state, message, thread_id=None, turn_id=None):
        return dict(state=state,side_id=side_id,thread_id=thread_id,turn_id=turn_id,message=message)
    def prior():
        effect = journal.read_effect(side_id,operation) if side_id else None
        if not effect:
            return None
        receipt = effect['result'] or {}
        if (effect['request'].get('source_task_id') != task_id
                or effect['request'].get('client_user_message_id') != request['client_user_message_id']):
            raise ValueError('原侧聊回执不属于这条排队消息。')
        if (effect['state'] == 'acknowledged' and native_id(receipt.get('child_id')) and native_id(receipt.get('turn_id'))
                and receipt.get('phase') in ('turn_running','turn_terminal')):
            return result('accepted','消息已在侧边聊天中发送。',receipt['child_id'],receipt['turn_id'])
        if effect['state'] == 'acknowledged' and receipt.get('transfer_state') == 'rejected':
            return result('rejected',receipt['message'])
        retained = journal.read(side_id)['data']
        latest = retained.get('last_submission') or {}
        native = retained.get('owner') or {}
        if (latest.get('request_id') == operation and latest.get('client_user_message_id') == request['client_user_message_id']
                and native.get('phase') in ('turn_running','turn_terminal')
                and native_id(native.get('child_id')) and native_id(native.get('turn_id'))):
            try:
                journal.finish_effect(side_id,operation,native)
            except LedgerConflictError:
                current = journal.read_effect(side_id,operation) or {}
                settled = current.get('result') or {}
                if (current.get('state') != 'acknowledged' or settled.get('child_id') != native['child_id']
                        or settled.get('turn_id') != native['turn_id']):
                    raise
            return result('accepted','消息已在侧边聊天中发送。',native['child_id'],native['turn_id'])
        return result('unknown','侧聊原生提交结果尚未确认。')
    def reject_before_submit(message):
        if not side_id:
            return result('rejected',message)
        existing = prior()
        if existing:
            return existing
        if journal.record_unsubmitted(side_id,operation,request,message):
            try:
                # Release only the unsubmitted view created for this queue item. An active or shared side stays owned.
                sides.discard(owner,side_id,scope,unsubmitted_task=task_id)
            except (KeyError, ValueError, RuntimeError):
                return result('rejected',message+' 该侧聊尚需完成关闭。')
        return prior()
    previous = prior()
    if previous:
        return previous
    host = meta.get('queue_transfer_host')
    if host and (check_only or dispatch_host() != host):
        from .owner_process_lease import _identity
        try:
            if type(host['pid']) is not int or not isinstance(host['created'],str):
                raise ValueError()
            current = _identity(host['pid'])
        except (KeyError, ValueError, RuntimeError, OSError):
            return result('unknown','无法核对原提交进程的身份。')
        if current != host:
            # Re-read only after proving the sole admitted submitting process is gone.
            # Every native turn submission durably reserves an effect first.
            row = journal.find_open(operation,data)
            side_id = row['id'] if row else None
            return prior() or result('rejected','原提交进程已退出，侧聊没有登记过首条消息提交。')
        return result('unknown','原提交进程仍在运行，尚未取得侧聊回执。')
    if check_only:
        return result('unknown','尚未取得原侧聊提交回执。')
    def opening_closed():
        return manager.metadata(task_id)['queue_actions'][key].get('opening_closed',False)
    closed_message = '待打开的侧聊已关闭，首条消息尚未提交。'
    with sides.lock:
        if (owner,operation) in sides.queue_transfers:
            return result('unknown','正在核对原侧聊操作。')
        sides.queue_transfers.add((owner,operation))
    try:
        # A previous caller may have finished between the first lookup and local ownership.
        row = journal.find_open(operation,data)
        side_id = row['id'] if row else None
        previous = prior()
        if previous:
            return previous
        with manager._lock:
            closed = opening_closed()
        if closed:
            return reject_before_submit(closed_message)
        try:
            seed = service._queue_draft(owner,manager,task_id)
        except (KeyError, ValueError, OSError):
            return reject_before_submit('这条排队消息的原始记录无法复核，尚未发送。')
        if not available(sides,owner,task,meta,seed):
            return reject_before_submit('该排队消息的原始输入或配置无法完整移交。')
        try:
            service._verify_initial_configuration_grants(owner,task)
            verify_inputs(service,owner,task,meta,seed)
        except Exception:
            return reject_before_submit('原排队配置、工作目录或输入引用已变化，消息尚未发送。')
        if row is None:
            try:
                side_id = sides.create(owner,data,require_persistent=True)['id']
            except Exception as error:
                row = journal.find_open(operation,data)
                if not row:
                    from .side_chat import SideChatStateConflict
                    if isinstance(error,SideChatStateConflict):
                        return result('rejected',str(error))
                    return result('rejected','未能创建受管侧聊，消息尚未发送。')
                side_id = row['id']
                return reject_before_submit('侧聊打开未完成，首条消息尚未提交。')
        try:
            with sides.lock:
                session = sides._scoped(owner,side_id,scope)
                execution = session.get('native_execution')
                ready = (execution is not None and session['cleanup_done'].is_set() and session['status'] == 'idle'
                         and session.get('context_kind') == 'native_fork' and session.get('persistent')
                         and session['native_row']['data'].get('purpose') == 'attached_side_create')
        except KeyError:
            return reject_before_submit('原侧聊视图已关闭或变化，首条消息尚未提交。')
        if not ready:
            return reject_before_submit('侧聊尚未完成原生准备，首条消息尚未提交。')
        message_id = seed['user_message']['id']
        items = meta['steer_input_items']
        display = {k:seed['user_message'][k] for k in ('attachments','local_attachments','annotations',
            'review_comments','local_plugins','skill','native_skill_refs','mcp_resource_refs') if seed['user_message'].get(k)}
        if display:
            request['user_context'] = display
        def reserve():
            with manager._lock, sides.lock:
                if opening_closed():
                    raise LedgerConflictError(closed_message)
                if (sides._scoped(owner,side_id,scope) is not session or session['deleted']
                        or session['status'] != 'idle' or session['messages']):
                    raise ValueError('侧聊已变化，不能作为这条排队消息的新侧聊。')
                _, fresh = journal.reserve_effect(side_id,operation,request)
                if not fresh:
                    raise ValueError('原排队提交正在核对。')
                execution.update(last_submission={'request_id':operation,'client_user_message_id':message_id,
                    'message':meta['input'],'selected_text_attachments':None, 'user_context':display})
                session['messages'].append(dict(id=message_id,role='user',content=meta['input'],**display))
                session['accepted_sequence'] += 1
                session['status'] = 'running'
        try:
            receipt = execution.submit_queued(task,meta,items,message_id,reserve)
            if (native_id(receipt.get('child_id')) and native_id(receipt.get('turn_id'))
                    and receipt['child_id'] == session.get('thread_id') and receipt.get('phase') in ('turn_running','turn_terminal')):
                journal.finish_effect(side_id,operation,receipt)
        except Exception:
            old = prior()
            if old:
                return old
            # The native call is always preceded by reserve(). An explicitly terminated local validation
            # before this boundary is a known non-submission, independent of the fork's existence.
            with manager._lock:
                closed = opening_closed()
            message = closed_message if closed else '该侧聊未能按原排队配置准备首条消息，消息尚未发送。'
            return reject_before_submit(message)
        return prior() or result('unknown','尚未取得原侧聊提交回执。')
    finally:
        with sides.lock:
            sides.queue_transfers.discard((owner,operation))
