"""Best-effort W02 archival of an unused target created by a failed handoff.

The original Git restoration proof remains immutable. This child has its own
receipt, never retries an uncertain archive, and never overrides W02 protection.
"""
from copy import deepcopy
import hashlib
import json

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError
from .managed_worktree_handoff_recovery import rolled_back
from .sidebar_actions import _locked


def _read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def _observe(trees, owner, child):
    archive = trees._read(owner)['operations'].get(child['archive_operation'])
    if archive is None:
        return 'unknown'  # A lost submit acknowledgement grants no new submission.
    if (archive['kind'] != 'archive' or archive['worktree_id'] != child['worktree_id']
            or archive['request'] != child['request']):
        raise LedgerConflictError('交接清理子操作身份已改变。')
    if archive['state'] == 'archived' and archive.get('cleanup_state') == 'complete':
        return 'completed'
    return 'retained' if archive['state'] == 'archive_failed' else 'unknown'


def cleanup(handoffs, owner, operation):
    """Called only after explicit Git/check POST returns and source lease exits."""
    service, journal = handoffs.service, handoffs.journal(owner)
    path = service.directory(owner) / 'handoff-target-cleanup' / (operation + '.json')
    key = hashlib.sha256(('handoff-cleanup\0' + operation).encode()).hexdigest()
    try:
        with _locked(service, owner):
            record = journal._read(operation)
            if (record['plan']['target']['kind'] != 'new_worktree'
                    or not journal._rolled_back(record)
                    or record.get('rollback_fence_released') is not True):
                return None
            trees = service.worktrees()
            if path.exists():
                child = _read(path)
                if (child.get('owner') != owner or child.get('handoff_operation') != operation
                        or child['archive_operation'] != key
                        or child['creation']['row']['id'] != child['worktree_id']
                        or child['request'] != {'worktree_id': child['worktree_id'],
                            'operation_id': key, 'revision': child['creation']['row']['revision']}):
                    raise LedgerConflictError('交接清理记录身份不一致。')
                if child['state'] in {'submitted', 'unknown'}:
                    child['state'] = _observe(trees, owner, child)
                    atomic_json(path, child)
                return child  # Never issue another archive after a durable submission.
            binding = _read(service.directory(owner) / 'worktree-handoff-targets' / (operation + '.json'))
            proof = binding.get('created_target')
            if not isinstance(proof, dict):
                return None  # Historical handoffs lack a captured creation/attachment proof.
            identity = proof['row']['id']
        lifecycle = trees.lifecycle()
        # The original create request has no environment selection. Holding these
        # reentrant W02 locks cannot enclose a cleanup script: admission below
        # requires that both the captured and current row have no mapped script.
        with lifecycle._locked(owner, identity, key) as row:
            record = journal._read(operation)
            manager = service.manager(owner)
            cid = record['source_conversation_id']
            if (path.exists() or not journal._rolled_back(record)
                    or record.get('rollback_fence_released') is not True
                    or manager.history_busy(cid)
                    or manager.ledger.get_history_operation(cid) is not None):
                return None
            expected_create = hashlib.sha256(('handoff-create\0' + operation).encode()).hexdigest()
            expected_request = {
                'project_id': record['plan']['source_project_id'],
                'project_revision': record['plan']['source']['project']['revision'],
                'operation_id': expected_create,
                'starting_state': {'type': 'branch', 'ref': record['plan']['branches']['source']},
                'conversation_id': cid}
            created = trees._read(owner)['operations'].get(expected_create)
            chat = service.n['load_conversation'](owner, cid)
            if (created is None or created['kind'] != 'create' or created['state'] != 'ready'
                    or created['worktree_id'] != identity or created['request'] != expected_request
                    or proof['create_operation_id'] != expected_create
                    or row != proof['row'] or row['status'] != 'ready'
                    or row['create_operation'] != expected_create or row['attached_chat_ids'] != [cid]
                    or row.get('environment', {}).get('selection') is not None
                    or binding['target_execution_project']['id'] != 'managed-worktree-' + identity
                    or binding['target_execution_project']['path'] != row['workspace_root']
                    or chat.get('managed_worktree_ids', []) != proof['attachments']
                    or identity not in proof['attachments']
                    or handoffs._chat_identity(chat) != record['plan']['source']['chat']
                    or rolled_back(handoffs, owner, record, live=True) != record['stages']['git']['receipt']):
                return None
            lifecycle._require(lifecycle._flags(owner, row, check_tree=True))
            request = {'worktree_id': identity, 'operation_id': key, 'revision': row['revision']}
            if key in trees._read(owner)['operations']:
                return None  # The one-shot child receipt must precede any W02 operation.
            child = {'owner': owner, 'handoff_operation': operation, 'worktree_id': identity,
                'archive_operation': key, 'request': request, 'state': 'submitted',
                'creation': deepcopy(proof)}
            atomic_json(path, child)
            lifecycle.archive(owner, identity, {'operation_id': key, 'revision': row['revision']})
            child['state'] = _observe(trees, owner, child)
            atomic_json(path, child)
            return child
    except Exception:
        # Restoring the source is already proven. Cleanup is independent and
        # cannot turn it into a successful handoff or repeat uncertain effects.
        return None
