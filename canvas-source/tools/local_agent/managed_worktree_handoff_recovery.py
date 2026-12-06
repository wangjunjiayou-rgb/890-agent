"""Read durable outcomes; an explicit original POST alone may settle the journal."""
from copy import deepcopy
import hashlib
import json

from .conversation_fork import ConversationForks
from .sidebar_actions import _metadata, _tasks


def rolled_back(handoffs, owner, record, *, live):
    """Read exact failed-Git/restoration evidence; never mutate Git state."""
    from .managed_worktree_handoff_git import GitHandoff, _hash
    if (record['stages']['source_stop']['state'] != 'completed'
            or record['stages']['git']['state'] not in {'submitted', 'unknown', 'failed'}
            or any(stage['state'] != 'pending' or stage['ticket'] is not None or stage['receipt'] is not None
                   for phase, stage in record['stages'].items() if phase not in {'source_stop', 'git'})):
        return None
    service, operation = handoffs.service, record['id']
    expected = hashlib.sha256(('handoff-git\0' + operation).encode()).hexdigest()[:32]
    target = json.loads((service.directory(owner) / 'worktree-handoff-targets' /
                         (operation + '.json')).read_text(encoding='utf-8'))
    git = GitHandoff(service.directory(owner) / 'worktree-handoff-git', lambda: None)
    moved = git.read(expected)
    plan, failure = moved['plan'], moved.get('failure', {})
    effect = moved['effects'].get(failure.get('phase'), {})
    exit_code = (effect.get('result') or {}).get('returncode')
    if (moved['state'] != 'failed' or moved.get('rollback') != {
                'state': 'completed', 'errors': [], 'restored': ['target', 'source']}
            or effect.get('state') != 'failed' or type(exit_code) is not int or exit_code == 0
            or any(value['state'] not in {'failed', 'completed'} for value in moved['effects'].values())
            or plan != target['git_plan'] or plan['id'] != expected
            or target['source_project_id'] != record['plan']['source_project_id']
            or target['source_execution_project'] != record['plan']['source']['execution']
            or plan['source']['cwd'] != record['plan']['source']['cwd']
            or any(not git._restored(moved['checkpoint'][side], plan[side]) for side in ('source', 'target'))):
        return None
    if live and git._checkpoint(moved) != moved['checkpoint']:
        return None
    proof = {'rolled_back': True, 'operation_id': expected, 'sha256': _hash(moved)}
    prior = record['stages']['git']['receipt']
    if prior is not None and prior != proof:
        return None
    return proof


def known(handoffs, owner, record):
    """No native RPC, Git mutation, browser session creation or outcome write."""
    phase = handoffs.journal(owner)._next(record)
    if phase is None or record['stages'][phase]['state'] not in {'submitted', 'unknown'}:
        return None
    service, operation = handoffs.service, record['id']
    manager = service.manager(owner)
    if phase == 'source_stop':
        handoffs._verify_fence(owner, operation)
        cid = record['source_conversation_id']
        tasks = _tasks(service, owner, cid)
        with manager._lock:
            busy = any(manager._task(key)['conversation_id'] == cid
                for key in (*manager._active, *manager._maintenance, *manager._queue_action_inflight))
        if (busy or tasks['blocked'] or tasks['running'] or tasks['ids'] != record['plan']['source']['tasks']['ids']
                or any(manager.ledger.pending_projections(identity) for identity in tasks['ids'])):
            return None
        return {'receipt': {'stopped': True}}
    forks = handoffs.forks()
    if phase == 'git':
        handoffs._verify_fence(owner, operation)
        receipt = {'completed': True, 'operation_id': hashlib.sha256(('handoff-git\0' + operation).encode()).hexdigest()[:32]}
        forks._target_receipt(owner, operation, receipt)
        return {'receipt': receipt}
    path = forks._path(owner, forks.key(operation))
    native = json.loads(path.read_text(encoding='utf-8'))
    child = native['conversation']['id']
    if (native['handoff_operation_id'] != operation or native['source_conversation_id'] != record['source_conversation_id']
            or native['operation_id'] != forks.key(operation)):
        return None
    handoffs._history_fences(owner, operation, native)
    if native['state'] not in {'created', 'bound', 'completed'}:
        return None  # An unacknowledged native fork can never be resubmitted.
    binding = manager.ledger.get_conversation_fork(child)
    if binding is None or binding != ConversationForks._binding(native, binding['dynamic_tools_state']):
        return None
    authority = handoffs.target_authority(owner, operation, child)
    if phase == 'fork' and native['state'] in {'created', 'bound'}:
        with forks.lock:
            if (owner, native['operation_id']) in forks.busy or (owner, native['operation_id']) in forks.runtimes:
                return None
        return {'publication': native['operation_id']}
    if native['state'] != 'completed' or native.get('publication') != 'published':
        return None
    chat = service.n['load_conversation'](owner, child)
    if chat.get('managed_worktree_binding'):
        service.worktrees().execution_binding(owner, chat)
    if phase == 'fork':
        return {'receipt': {'conversation_id': child, 'native_thread_id': native['thread_id']}}
    if phase == 'publish':
        return {'receipt': {'source_project_id': record['plan']['source_project_id'],
            'source_execution_project': deepcopy(native['handoff_target']['source_execution_project']),
            'target_execution_project': deepcopy(native['handoff_target']['target_execution_project']),
            'target_conversation_id': child}}
    if phase == 'server_migration':
        from .browser_handoff import _load
        result = native.get('handoff_metadata', {}).get('result')
        if (not isinstance(result, dict) or set(result) != {'title', 'pin', 'comments'}
                or any(value not in {'completed', 'not_present', 'warning'} for value in result.values())):
            return None
        browser = service.browser(owner)
        with browser._lock:
            saved = deepcopy(_load(browser)['operations'].get(operation))
        request = {'operation_id': operation, 'source_cid': record['source_conversation_id'],
            'target_cid': child, 'target_workspace': authority['workspace']}
        if not isinstance(saved, dict) or saved.get('request') != request:
            return None
        receipt = saved.get('receipt')
        if (not isinstance(receipt, dict) or any(receipt.get(key) != request[key] for key in request)
                or receipt.get('state') not in {'completed', 'not_present', 'warning'}):
            return None
        return {'receipt': {**result, 'browser': receipt['state']}}
    if phase == 'source_archive':
        if record['client_ack'] is None or record['stages']['client_migration']['state'] != 'completed':
            return None
        intent = native.get('handoff_metadata', {}).get('writes', {}).get('archive_source')
        source = service.n['load_conversation'](owner, record['source_conversation_id'])
        if (not intent or source.get('handoff_metadata_operation') != intent['marker']
                or _metadata(source) != intent['after'] or source.get('archived') is not True):
            return None
        return {'receipt': {'conversation_id': source['id'], 'archived': True, 'cleanup_worktree': False}}
    return None
