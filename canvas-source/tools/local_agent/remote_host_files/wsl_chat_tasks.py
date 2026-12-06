"""Admission and execution of ordinary conversations on an explicitly selected WSL root."""
import json
import re
import threading
import uuid

from tools.workspace_state import atomic_json
from ..ledger import LedgerConflictError
from ..manager import _Run
from ..runtime import DEFAULT_CHAT_MODEL
from ..transport import TransportTimeoutError
from . import wsl_chat_guest
from .wsl_reasoning import selection


def _choices(profile):
    models = [model for model in profile['models'] if model in wsl_chat_guest.MODELS]
    default = DEFAULT_CHAT_MODEL if DEFAULT_CHAT_MODEL in models else next(iter(models), None)
    return models, default


def targets(registry, owner, host_id=None, config_revision=None):
    rows = []
    for host in registry.list(owner)['hosts']:
        if host.get('kind') != 'wsl' or host['status'] != 'connected':
            continue
        if host_id is not None and (host['host_id'] != host_id or host['config_revision'] != config_revision):
            continue
        descriptor = {key: host[key] for key in ('host_id', 'config_revision', 'connection_epoch')}
        runtime = registry._ensure(owner, host['host_id'], host['config_revision'])
        for root in host['allowed_roots']:
            profile = wsl_chat_guest.probe(runtime, owner, descriptor, project_root=root)
            models, default = _choices(profile)
            available = bool(profile['available'] and models)
            rows.append(dict(**descriptor, root=root, name=host['name'], distribution=host['distribution'],
                             available=available, model=default if available else None,
                             models=models if available else [],apimart_pricing=available and profile.get('apimart_pricing') is True,
                             reasoning_models=profile.get('reasoning_models',{}) if available else {},
                             provider_path=profile['provider_path'], runtime_path=profile['runtime_path']))
    return {'targets': rows}


def registered_target(registry, owner, selector):
    keys = {'host_id', 'config_revision', 'connection_epoch', 'root'}
    if not isinstance(selector, dict) or set(selector) != keys or not all(isinstance(s, str) for s in selector.values()):
        raise ValueError('请选择已连接的 WSL 工作目录。')
    descriptor = {key: selector[key] for key in keys - {'root'}}
    runtime = registry._ensure(owner, descriptor['host_id'], descriptor['config_revision'])
    with runtime.lock:
        record = runtime._record(owner, descriptor['host_id'], descriptor['config_revision'], descriptor['connection_epoch'], True)
        root = next((r for r in record['roots'] if r['path'] == selector['root']), None)
        if record.get('kind') != 'wsl' or not root or type(record.get('uid')) is not int or record['uid'] <= 0:
            raise ValueError('该 WSL 工作目录当前不可用。')
        binding = dict(host_id=descriptor['host_id'], config_revision=descriptor['config_revision'],
                       root=root['path'], root_identity=list(root['identity']), registration_id=record['registration']['id'],
                       username=record['username'], uid=record['uid'], distribution=record['registration']['name'])
    return runtime, descriptor, binding


def resolve(registry, owner, selector):
    runtime, descriptor, binding = registered_target(registry, owner, selector)
    profile = wsl_chat_guest.probe(runtime, owner, descriptor, project_root=binding['root'])
    if not profile['available'] or not profile['models']:
        raise ValueError('此 WSL 工作目录尚未配置可用的聊天模型。')
    return runtime, descriptor, binding, profile


def same_target(saved, binding):
    if not isinstance(saved, dict):
        return False
    return {k:v for k,v in saved.items() if k not in ('model','models','apimart_pricing','reasoning_models','reasoning_effort')} == binding


def current_selector(service, owner, bound):
    status = service.wsl_hosts.status(owner, bound['host_id'], bound['config_revision'])
    return {**{key: bound[key] for key in ('host_id', 'config_revision', 'root')},
            'connection_epoch': status['connection_epoch']}


def read_steer_history(service,owner,manager,task_id,turn_id):
    """Reconcile acknowledgements by native client ID without submitting a turn."""
    with manager._lock, service.conversation_lock:
        task = manager._task(task_id)
        manager._require_local_runtime(task_id,allow_wsl=True)
        meta = manager.metadata(task_id)
        binding = meta['wsl_target']
        cid = task['conversation_id']
        def still_bound():
            conversation = service.n['load_conversation'](owner,cid)
            manager._history_checkpoint(manager._task(task_id),manager.metadata(task_id))
            return (not manager._closed and task_id not in manager._active
                    and not manager.ledger.get_history_operation(cid) and not conversation.get('archived')
                    and not conversation.get('local_project') and same_target(conversation.get('wsl_target'),binding)
                    and manager._task(task_id)['thread_id'] == task['thread_id'])
        if task['provider'] != 'wsl' or not task['thread_id'] or not still_bound():
            return
    hosts,descriptor,current,profile = resolve(service.wsl_hosts,owner,current_selector(service,owner,binding))
    if not same_target(binding,current) or task['model'] not in profile['models']:
        raise LedgerConflictError('请在原 WSL 工作目录中核对这次补充。')
    runtime = wsl_chat_guest.WslGuestRuntime(hosts,owner,descriptor,project_root=binding['root'],
        conversation_id=cid,model=task['model'])
    try:
        runtime.start()
        history = runtime.read_thread(task['thread_id'])['thread']
        if history.get('id') != task['thread_id']:
            raise LedgerConflictError('WSL 返回了不匹配的线程。')
        with manager._lock, service.conversation_lock:
            if still_bound():
                turn = next((t for t in history.get('turns',[]) if t.get('id')==turn_id),{})
                for item in turn.get('items',[]):
                    if item.get('type')=='userMessage' and item.get('clientId'):
                        manager._accept_steer_item(task,turn_id,item)
    finally:
        runtime.close()


def _predecessor(manager, cid, binding):
    manager._guard_queue_action(cid)
    if manager._closed or cid in manager._history_operations or any(
            manager._task(key)['conversation_id'] == cid for key in manager._maintenance):
        raise LedgerConflictError('此聊天正在停止或维护，暂时不能追加排队消息。')
    tasks = [task for task in manager._ordered_tasks(cid) if task['id'] in manager._active or
             task['status'] in {'queued', 'running', 'waiting_input', 'cancelling'}]
    for task in tasks:
        meta = manager.metadata(task['id'])
        if task['provider'] != 'wsl' or not same_target(meta.get('wsl_target'), binding):
            raise LedgerConflictError('排队消息的 WSL 工作目录身份已改变。')
        run = manager._active.get(task['id'])
        if task['status'] == 'cancelling' or run and run.cancel_event.is_set():
            raise LedgerConflictError('当前任务正在停止，请等待完成。')
    return tasks[-1]['id'] if tasks else None


def _previous_thread(manager, cid, binding, *, before=None):
    thread = None
    rows = manager._ordered_tasks(cid) if before else manager.ledger.list_tasks(cid)
    for row in rows:
        if row['id'] == before:
            break
        meta = manager.metadata(row['id'])
        if meta.get('queued_after_id') and not row['thread_id'] and not meta.get('wsl_pending'):
            continue
        if (not same_target(meta.get('wsl_target'), binding) or meta.get('wsl_pending') or not row['thread_id']
                or row.get('status') == 'interrupted' and meta.get('interrupted_turn_id')):
            raise LedgerConflictError('原 WSL 任务的提交结果仍待核实，请检查原任务。')
        thread = row['thread_id']
    return thread


def start(service, owner, data):
    if set(data) - {'attachments','wsl_files','wsl_model','wsl_reasoning_effort','execution_mode','queue_if_busy','queue_edit'} != {'conversation_id', 'message', 'idempotency_key', 'wsl_target'}:
        raise ValueError('WSL 聊天可使用已上传的文件。')
    mode=data.get('execution_mode','execute')
    if mode not in ('plan','execute'):
        raise ValueError('请选择计划模式或执行模式。')
    queue = data.get('queue_if_busy', False)
    edit = data.get('queue_edit')
    if type(queue) is not bool or queue and not data['conversation_id']:
        raise ValueError('排队消息必须属于现有的 WSL 聊天。')
    if edit is not None and (not queue or not isinstance(edit, dict) or set(edit) != {'task_id','edit_id'}
                             or any(not isinstance(value, str) or not value for value in edit.values())):
        raise ValueError('无效的 WSL 排队编辑记录。')
    if 'wsl_model' in data and data['wsl_model'] not in wsl_chat_guest.COMPATIBLE_MODELS:
        raise ValueError('请选择此 WSL 工作目录可用的模型。')
    cid, text, key = (data[k] for k in ('conversation_id', 'message', 'idempotency_key'))
    if (not isinstance(cid, str) or cid and not re.fullmatch('[a-f0-9]{32}', cid)
            or not isinstance(text, str) or not text.strip() or len(text) > 120000
            or not isinstance(key, str) or not re.fullmatch('[A-Za-z0-9_-]{8,100}', key)):
        raise ValueError('无效的 WSL 消息或提交标识。')
    manager = service.manager(owner)
    path = service.directory(owner) / 'requests' / (key + '.json')

    def previous():
        if not path.is_file():
            return None
        row = json.loads(path.read_text(encoding='utf8'))
        if row['request'] != data or not row.get('wsl_task'):
            raise LedgerConflictError('提交标识已被另一项请求使用。')
        task = manager.ledger.get_task(row['wsl_task'])
        if task:
            return {'task':manager._task(task['id']), 'conversation':service.n['load_conversation'](owner,task['conversation_id'])}
        return None

    with service.lock:
        received = previous()
        if received:
            return received
    selector=data['wsl_target']
    if cid and selector is None:
        bound=service.n['load_conversation'](owner,cid).get('wsl_target')
        if not bound:
            raise ValueError('聊天尚未绑定 WSL 工作目录。')
        selector = current_selector(service, owner, bound)
    guest, descriptor, binding, profile = resolve(service.wsl_hosts, owner, selector)
    from .wsl_chat_attachments import load
    attachments = load(service,owner,data['attachments']) if 'attachments' in data else []
    from .wsl_composer_files import references
    remote_files = references(data['wsl_files'],guest,owner,descriptor,binding) if 'wsl_files' in data else []
    with service.lock, manager._lock, service.conversation_lock:
        received = previous()
        if received:
            return received
        prior = json.loads(path.read_text(encoding='utf8')) if path.exists() else None
        if prior and not same_target(prior['binding'], binding):
            raise LedgerConflictError('原提交的 WSL 目录身份已变化。')
        if cid:
            conversation = service.n['load_conversation'](owner, cid)
            if conversation.get('archived') or not same_target(conversation.get('wsl_target'), binding) or conversation.get('local_project'):
                raise LedgerConflictError('此聊天未绑定该 WSL 工作目录。')
        else:
            conversation = prior['conversation_draft'] if prior else service.n['new_conversation'](owner,service.n['display_title'](text),persist=False)
        saved_target = conversation.get('wsl_target') or {}
        prior_model = (prior.get('model') or prior['binding'].get('model')) if prior else None
        models, default = _choices(profile)
        existing_model = prior_model or saved_target.get('model')
        model = data.get('wsl_model', existing_model or default)
        if model not in profile['models'] or (model not in models and model != existing_model):
            raise ValueError('此模型已从 WSL 配置中移除，请重新选择。')
        selected_effort,effort=selection(data,prior,saved_target,model,profile)
        display_target = dict(binding, model=model, models=models,apimart_pricing=profile.get('apimart_pricing') is True,
                              reasoning_effort=selected_effort,reasoning_models=profile.get('reasoning_models',{}))
        cid = conversation['id']
        predecessor = _predecessor(manager, cid, binding) if queue else None
        if prior:
            predecessor = prior.get('queued_after_id')
        if not predecessor:
            manager._guard(cid)
        thread_id = None if predecessor or edit else _previous_thread(manager, cid, binding)
        row = prior or {'request':data,'conversation_id':cid,'conversation_draft':conversation,'binding':binding,'model':model,'wsl_task':uuid.uuid4().hex,
                        'queued_after_id':predecessor,'selected_effort':selected_effort,'effort':effort}
        metadata = {'wsl_target':binding,'idempotency_key':key,'input':text,'access_mode':'request_approval'}
        if remote_files:
            metadata['wsl_files'] = remote_files
        if effort is not None:
            metadata['reasoning_effort']=effort
        if predecessor:
            metadata.update(queued_after_id=predecessor, queue_state='waiting')
        queue_change, status, launch_edit = None, 'queued', False
        if edit:
            old, old_meta = manager._require_queue_edit(cid, **edit, allow_wsl=True)
            if not same_target(old_meta.get('wsl_target'), binding):
                raise LedgerConflictError('原排队消息的 WSL 工作目录身份已改变。')
            position = manager._queue_insertion(cid, old_meta['queue_edit'])
            queue_change, status, launch_edit = manager._replace_queue_entry(
                row['wsl_task'], metadata, old, old_meta, position)
        if not prior:
            atomic_json(path,row)
        conversation['wsl_target'] = display_target
        message = {'id':'local-user-'+key,'role':'user','content':text,'created_at':service.n['now_ms'](),'model':model}
        if remote_files:
            message['local_attachments'] = remote_files
        if effort is not None:
            message['reasoning_effort']=effort
        if attachments:
            message['attachments']=[ref for ref,_,_ in attachments]
        if metadata.get('queued_after_id'):
            message['local_agent_task_id'] = row['wsl_task']
        if not any(item.get('id') == message['id'] for item in conversation['messages']):
            conversation['messages'].append(message)
        service.n['save_conversation'](owner,conversation)
        task = manager.ledger.create_task(cid, model=model, provider='wsl', workdir=binding['root'], mode='plan' if mode=='plan' else 'default',
            task_id=row['wsl_task'], thread_id=thread_id, metadata=metadata, queue_status=status, queue_change=queue_change)
        if metadata.get('queued_after_id'):
            after = metadata['queued_after_id']
            manager.ledger.append_event(task['id'], 'task.queue', {'state':metadata['queue_state'],'after_task_id':after})
            if launch_edit:
                manager._launch_queue(task['id'], None)
            elif prior and after not in manager._active:
                manager._advance_followups(after)
            return {'task':manager._task(task['id']), 'conversation':conversation}
        run = _Run(task['id'], {'model':model}, broker_cleanup='closed')
        run.worker = threading.Thread(target=execute,args=(manager,run,guest,owner,descriptor,task,text,attachments),daemon=True,name='890-wsl-chat')
        manager._active[task['id']] = run
        run.worker.start()
        return {'task':manager._task(task['id']), 'conversation':conversation}


def execute(manager, run, hosts, owner, descriptor, task, text, attachments=(), resume=None):
    task_id = task['id']
    runtime = None
    try:
        with manager._lock:
            if run.cancel_event.is_set():
                return
            manager._status(task_id,'running')
            manager.ledger.append_event(task_id,'task.attempt',{'id':run.attempt_id,'mode':'plan' if task.get('mode')=='plan' else 'execute'})
            manager.ledger.append_event(task_id,'task.run.started',{'id':run.attempt_id})
        effort=manager.metadata(task_id).get('reasoning_effort')
        runtime = wsl_chat_guest.WslGuestRuntime(hosts,owner,descriptor,project_root=task['workdir'],
            conversation_id=task['conversation_id'],model=task['model'],**({'reasoning_effort':effort} if effort else {}))
        with manager._lock:
            run.runtime = runtime
            if run.cancel_event.is_set():
                return
        runtime.start()
        if run.cancel_event.is_set():
            return
        def pending(value):
            meta=manager.metadata(task_id)
            meta['wsl_pending']=value
            manager.ledger.set_metadata(task_id,meta)
        if not resume or not task['thread_id']:
            pending('thread')
        history = (runtime.resume_thread(task['thread_id']) if task['thread_id'] else runtime.start_thread())['thread']
        thread = history['id']
        if not thread or task['thread_id'] and thread != task['thread_id']:
            raise RuntimeError('WSL 返回了不匹配的线程。')
        manager.ledger.update_task(task_id,thread_id=thread)
        if resume is not None:
            from .wsl_chat_resume import confirmed_turn
            confirmation=manager.metadata(task_id).get('wsl_plan_execution') or {}
            try:
                previous = confirmed_turn(history,resume)
                approved = previous is not None and previous['id']==confirmation.get('turn')
                if approved:
                    plans=[item.get('text','').strip() for item in previous.get('items',[]) if item.get('type')=='plan']
                    if previous['status']!='completed' or not plans or plans[-1]!=confirmation['plan'].strip():
                        raise LedgerConflictError('原生计划与已确认的内容不一致，请重新查看。')
            except LedgerConflictError as error:
                with manager._lock:
                    manager.ledger.append_event(task_id,'task.error',{'message':str(error)})
                    manager._status(task_id,'interrupted')
                return
            if previous:
                if approved:
                    text='用户已点击“执行计划”。请按以下已确认的计划，在当前 WSL 工作目录及现有权限内执行：\n'+confirmation['plan']
                elif previous['status']=='completed':
                    with manager._lock:
                        meta=manager.metadata(task_id)
                        meta['turn_submission']={'state':'accepted','turn_id':previous['id']}
                        manager.ledger.set_metadata(task_id,meta)
                        run.read_only_recovery=True
                        manager._import_native_turn(run,{'thread':history})
                        pending(None)
                    return
                else:
                    text='请在原任务中继续尚未完成的工作。先核对上次回合的结果及已有文件，保留已经完成的操作。'
                attachments=()
        pending(None)
        if run.cancel_event.is_set():
            return
        extra = runtime.prepare_attachments(attachments) if attachments else []
        if run.cancel_event.is_set():
            return
        meta=manager.metadata(task_id)
        meta.pop('wsl_before_turn',None)
        if isinstance(history.get('turns'),list):
            meta['wsl_before_turn']=history['turns'][-1]['id'] if history['turns'] else None
        meta['wsl_pending']='turn'
        manager.ledger.set_metadata(task_id,meta)
        options={'attachments':extra} if extra else {}
        if task.get('mode')=='plan':
            options['mode']='plan'
        if meta.get('wsl_files') and (resume is None or not previous):
            from .wsl_composer_files import prompt
            text = prompt(text, meta['wsl_files'])
        turn = runtime.start_turn(thread,text,**options)['turn']['id']
        manager.ledger.update_task(task_id,active_turn_id=turn)
        meta=manager.metadata(task_id)
        meta.update(wsl_last_turn=turn,wsl_pending=None)
        manager.ledger.set_metadata(task_id,meta)
        while not run.cancel_event.is_set():
            try:
                event=runtime.next_event(timeout=.2)
            except TransportTimeoutError:
                continue
            if event.get('method') in {'workbench/hooks/mcpCall','item/tool/call'}:
                runtime.reject_request(event['id'])
                continue
            if event.get('method') == 'turn/diff/updated':
                continue
            with manager._lock:
                if manager._event(run,event):
                    break
        if run.cancel_event.is_set():
            try:
                runtime.interrupt(thread,turn)
            except Exception:
                pass
    except Exception:
        with manager._lock:
            if not run.cancel_event.is_set():
                uncertain=bool(manager.metadata(task_id).get('wsl_pending'))
                manager.ledger.append_event(task_id,'task.error',{'message':'WSL 提交结果待核实，请查看原任务。' if uncertain else 'WSL 执行中断，请检查连接和访客运行环境。'})
                manager._status(task_id,'interrupted' if uncertain else 'failed')
    finally:
        run.stopped.set()
        cleanup_error = False
        if runtime:
            try:
                runtime.close()
            except Exception:
                cleanup_error = True
        with manager._lock:
            if cleanup_error:
                meta = manager.metadata(task_id)
                meta['wsl_pending'] = meta.get('wsl_pending') or 'cleanup'
                manager.ledger.set_metadata(task_id,meta)
                manager.ledger.append_event(task_id,'task.error',{'message':'尚未确认 WSL 进程退出，请检查原任务。'})
                manager._status(task_id,'interrupted')
            elif run.cancel_event.is_set() and manager.metadata(task_id).get('wsl_pending'):
                manager.ledger.append_event(task_id,'task.error',{'message':'已停止等待，原 WSL 提交的结果仍待核实。'})
                manager._status(task_id,'interrupted')
            elif run.cancel_event.is_set():
                manager._status(task_id,'cancelled',active_turn_id=None)
            manager._cancel_approvals(task_id)
            manager.ledger.append_event(task_id,'task.run.finished',{'id':run.attempt_id})
            run.finished=True
            manager._retire(run)
