"""Public history for Settings. Private source paths, captured configuration and native IDs stay local."""
from .session_import_publication import _load


def _public_reason(op):
    """Expose only recorded, known reason codes, never native messages or paths."""
    state, detail = op['state'], op['outcome'] or {}
    if state == 'unknown':
        return 'native_outcome_unconfirmed'
    if state == 'deferred' and detail.get('pending_operation'):
        return 'prior_import_unresolved'
    reason = detail.get('reason')
    if state in ('failed', 'unpublished', 'deferred') and isinstance(reason, str) and reason in (
            'preparation_failed', 'source_changed', 'native_request_rejected', 'native_deferred',
            'publication_unavailable', 'source_history_changed', 'destination_deleted',
            'destination_missing', 'destination_exists', 'destination_binding_changed',
            'destination_binding_missing', 'destination_changed',
            'destination_configuration_changed', 'destination_write_unconfirmed'):
        return reason
    if state == 'failed':
        stage = detail.get('stage')
        stages = {
            'session_missing':'source_session_unavailable',
            'session_preparation_task_failed':'session_preparation_failed',
            'failed_to_prepare_session':'session_preparation_failed',
            'failed_to_create_thread':'native_thread_creation_failed',
            'failed_to_append_thread_items':'native_history_append_failed',
            'failed_to_update_thread_metadata':'native_metadata_update_failed',
            'failed_to_persist_thread':'native_history_save_failed',
            'failed_to_shutdown_thread':'native_history_close_failed',
        }
        if isinstance(stage, str) and stage in stages:
            return stages[stage]
        if isinstance(stage, str) and stage in {'failed_to_load_session_config_'+kind for kind in (
                'not_found','permission_denied','already_exists','invalid_input','invalid_data',
                'is_a_directory','not_a_directory','timed_out','write_zero','unexpected_eof',
                'storage_full','quota_exceeded','file_too_large','read_only_filesystem','other')}:
            return 'session_configuration_failed'
        return 'import_failed'
    if state in ('unpublished', 'deferred'):
        return 'import_needs_review'
    return None


def public_history(service, owner, journal):
    if service.manager(owner).ledger is not journal.ledger:
        raise ValueError('导入历史不属于当前用户。')
    result = []
    for batch in journal.history():
        counts = dict(running=0, published=0, failed=0, skipped=0, needs_review=0)
        children = []
        for op in batch['operations']:
            state = op['state']
            detail = op['outcome'] or {}
            entry = {}
            if state == 'published':
                chat = _load(service, owner, op['cid'])
                if chat is not None and chat.get('id') == op['cid']:
                    entry.update(conversation_id=op['cid'], title=chat.get('title') or '导入的聊天')
                else:
                    entry['available'] = False
            elif state == 'deferred' and detail.get('reason') == 'nothing_to_import':
                state = 'skipped'
            elif state in ('unpublished','deferred','unknown'):
                state = 'needs_review'
            elif state != 'failed':
                state = 'running'
            if state in ('failed', 'needs_review'):
                entry['reason'] = _public_reason(op)
            counts[state] += 1
            children.append(dict(state=state, **entry))
        result.append(dict(request_id=batch['request_id'],provider=batch['provider'],started_at=batch['started_at'],
                           completed_at=batch['completed_at'],counts=counts,items=children))
    return result
