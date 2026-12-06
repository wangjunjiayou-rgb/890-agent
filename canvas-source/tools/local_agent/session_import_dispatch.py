"""Submit at most one native mutation for a selected source, then reconcile by reading its history."""
from .ledger import LedgerConflictError
from .session_import_journal import _path_key
from .transport import RpcError


def _histories(session, timeout):
    return session.request('externalAgentConfig/import/readHistories', {}, timeout=timeout)['data']


def detect_selected(session, record, *, timeout=30):
    snapshot = session.admitted_source
    provider, cwd = snapshot['provider'], record['runtime_base']
    found = session.request('externalAgentConfig/detect', {
        'migrationSource':provider, 'includeHome':False, 'cwds':[cwd]}, timeout=timeout)['items']
    if not found:
        return []
    if len(found) != 1 or found[0]['itemType'] != 'SESSIONS':
        raise LedgerConflictError('原生发现结果与本次选择不符。')
    details = found[0]['details']
    rows = details['sessions']
    if (len(rows) != 1 or any(value for key,value in details.items() if key != 'sessions')
            or _path_key(rows[0]['path']) != _path_key(snapshot['path'])
            or _path_key(rows[0]['cwd']) != _path_key(cwd)
            or found[0].get('cwd') is not None and _path_key(found[0]['cwd']) != _path_key(cwd)):
        raise LedgerConflictError('原生发现结果超出当前聊天来源。')
    return found


def submit_if_ready(journal, op_id, session, *, owner, record, timeout=30):
    """Caller owns the per-conversation lease and the initialized, single-source session."""
    op = journal.operation(op_id)
    if op['state'] != 'ready':
        return op['state']
    snapshot = session.admitted_source
    journal.check_selection(op_id, owner=owner, record=record, snapshot=snapshot)
    found = detect_selected(session, record, timeout=timeout)
    if not found:
        journal.finish(op_id, 'deferred', {'reason':'nothing_to_import'})
        return 'deferred'
    provider = snapshot['provider']
    baseline = _histories(session, timeout)
    if not journal.claim(op_id, owner=owner, record=record, snapshot=snapshot,
                         history_ids=[row['importId'] for row in baseline]):
        return journal.operation(op_id)['state']
    # Any timeout or disconnect from here leaves a durable submitted operation.
    # Only read its original history on recovery.
    try:
        reply = session.request('externalAgentConfig/import', {
            'migrationSource':provider, 'providerId':provider, 'source':'workbench',
            'migrationItems':found}, timeout=timeout)
    except RpcError as error:
        if error.code not in (-32600, -32602):
            raise
        journal.rpc_rejected(op_id, error.code)
        return 'failed'
    journal.accepted(op_id, reply['importId'])
    return 'accepted'


def read_completion(journal, op_id, session, *, prior_process_ended=False, timeout=30):
    """Settle empty/failed native completions. A successful thread still needs ordinary publication."""
    op = journal.operation(op_id)
    state = op['state']
    if state not in ('submitted','accepted','unknown','received'):
        return state
    receipt = op['receipt']
    if receipt is None:
        proof = session.admitted_source
        prep = op['preparation']
        if (proof['provider'] != prep['provider'] or proof['source_id'] != op['source_key']
                or proof['revision'] != op['revision'] or proof['sha256'] != prep['source_sha256']
                or _path_key(proof['path']) != prep['source_path']):
            raise LedgerConflictError('当前导入会话与原操作来源不符。')
        receipt = journal.recover_receipt(op_id, _histories(session, timeout), submission_ended=prior_process_ended)
    if receipt is not None and not receipt['successes']:
        if receipt['failures']:
            journal.finish(op_id, 'failed', {'stage':receipt['failures'][0].get('failureStage')})
        else:
            journal.finish(op_id, 'deferred', {'reason':'native_deferred'})
    return journal.operation(op_id)['state']
