"""Cron completion archive using existing conversation guards and W02 receipts."""
from copy import deepcopy
from datetime import timedelta
import threading

from tools.workspace_state import atomic_json
from .scheduler import followup_schedules, instant, stamp
from .sidebar_actions import _locked, _tasks
from .ledger import LedgerConflictError


def _serial(service, owner, cid):
    with service.lock:
        locks = service.__dict__.setdefault('_automation_archive_locks', {})
        return locks.setdefault((owner, cid), threading.RLock())


def _write(service, owner, chat, archived, marker=None):
    chat['archived'] = archived
    chat['metadata_revision'] = chat.get('metadata_revision', 0) + 1
    chat['updated_at'] = service.n['now_ms']()
    if marker is None:
        chat.pop('automation_archive', None)
    else:
        chat['automation_archive'] = {'run_id': marker, 'revision': chat['metadata_revision']}
    atomic_json(service.n['conversation_path'](owner, chat['id']), chat)


def _restore(service, owner, store, run, archive):
    cid = run['conversation_id']
    for entry in archive.get('worktrees', []):
        if entry['state'] not in {'starting', 'archived', 'restoring'}:
            continue
        trees = service.worktrees()
        if entry.get('restore_request'):
            try:
                restored = trees.operation(owner, entry['restore_request']['operation_id'])
            except KeyError:
                restored = None
            if restored is not None:
                if restored['state'] != 'ready':
                    raise LedgerConflictError('原工作树恢复结果尚未确认，请查询原操作。')
                entry['state'] = 'restored'
                store.record_archive(run['id'], archive)
                continue
        try:
            result = trees.operation(owner, entry['archive_request']['operation_id'])
        except KeyError:
            if entry['state'] == 'starting':
                entry['state'] = 'cancelled'
                continue
            raise LedgerConflictError('缺少自动归档的原工作树回执。') from None
        if result['state'] != 'archived':
            raise LedgerConflictError('原工作树归档未确认完成，请查询原操作后恢复。')
        row = trees._record(owner, entry['id'])
        if row.get('lifecycle_operation') != entry['archive_request']['operation_id']:
            raise LedgerConflictError('工作树归档周期已改变，不自动恢复其他操作。')
        if entry.get('restore_request') is None:
            entry['restore_request'] = {'revision': row['revision'], 'operation_id': 'auto-restore-' + run['id'] + '-' + entry['id']}
        entry['state'] = 'restoring'
        store.record_archive(run['id'], archive)
        result = trees.lifecycle().restore(owner, entry['id'], entry['restore_request'])
        if result['state'] != 'ready':
            raise LedgerConflictError('自动归档的工作树恢复未完成，请查询原操作。')
        entry['state'] = 'restored'
        store.record_archive(run['id'], archive)
    with _locked(service, owner):
        chat = service.n['load_conversation'](owner, cid)
        marker = chat.get('automation_archive')
        if marker and marker.get('run_id') == run['id']:
            # Later sidebar actions own the current archive state. Retire our
            # marker without undoing a manual restore or subsequent archive.
            archived = bool(chat.get('archived')) if marker.get('revision') != chat.get('metadata_revision', 0) else False
            _write(service, owner, chat, archived)
    archive['state'] = 'cancelled'
    store.record_archive(run['id'], archive)


def cancel_for_chat(service, owner, cid):
    if not cid:
        return
    database = service.directory(owner) / 'tasks.sqlite'
    if not database.is_file():
        return
    # Do not construct a scheduler for an ordinary conversation that has no runs.
    from contextlib import closing
    import sqlite3
    with closing(sqlite3.connect(database.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        if 'manual_interacted' not in {row[1] for row in db.execute('PRAGMA table_info(schedule_runs)')}:
            return
        if not db.execute('SELECT 1 FROM schedule_runs WHERE conversation_id=?', (cid,)).fetchone():
            return
    store = service.schedules().store(owner)
    store.manual_interaction(cid)
    with _serial(service, owner, cid):
        for run in store.runs():
            if run['conversation_id'] != cid or not run['automation'].get('auto_archive') or not store.get(run['schedule_id'])['is_local']:
                continue
            archive = run.get('archive') or {'state': 'queued', 'worktrees': []}
            if archive['state'] != 'cancelled':
                _restore(service, owner, store, run, archive)


def advance(service, owner, store, run_id):
    run = store.archive_run(run_id)
    if not store.get(run['schedule_id'])['is_local']:
        return
    cid = run['conversation_id']
    if not cid or run['status'] != 'completed' or run['automation'].get('kind') != 'cron' or not run['automation'].get('auto_archive'):
        return
    with _serial(service, owner, cid):
        run = store.archive_run(run_id)
        archive = deepcopy(run.get('archive') or {'state': 'queued', 'worktrees': []})
        try:
            if run['manual_interacted'] or followup_schedules(store.path, cid):
                _restore(service, owner, store, run, archive)
                return
            if archive['state'] == 'queued':
                with _locked(service, owner) as manager:
                    tasks = _tasks(service, owner, cid)
                    if tasks['running'] or tasks['blocked']:
                        return
                    if manager:
                        manager._guard(cid)
                    chat = service.n['load_conversation'](owner, cid)
                    marker = chat.get('automation_archive')
                    if chat.get('archived') and (not marker or marker.get('run_id') != run_id):
                        archive['state'] = 'cancelled'
                        store.record_archive(run_id, archive)
                        return
                    if any(item.get('role') == 'user' and item.get('id') != 'local-user-' + run['request']['idempotency_key'] for item in chat.get('messages', [])):
                        archive['state'] = 'cancelled'
                        store.record_archive(run_id, archive)
                        return
                    if not archive['worktrees']:
                        for identity in chat.get('managed_worktree_ids', []):
                            row = service.worktrees()._record(owner, identity)
                            archive['worktrees'].append({'id': identity, 'state': 'queued', 'archive_request': {
                                'revision': row['revision'], 'operation_id': 'auto-archive-' + run_id + '-' + identity}})
                    archive['not_before'] = stamp(store.clock() + timedelta(seconds=60))
                    # Save preparation before the archive marker. A retry recognizes this marker.
                    store.record_archive(run_id, archive)
                    if not chat.get('archived'):
                        _write(service, owner, chat, True, run_id)
                    archive['state'] = 'chat_archived'
                    store.record_archive(run_id, archive)
            if store.archive_run(run_id)['manual_interacted']:
                _restore(service, owner, store, run, archive)
                return
            if archive['worktrees'] and store.clock() < instant(archive['not_before']):
                return
            for entry in archive['worktrees']:
                if entry['state'] not in {'queued', 'starting'}:
                    continue
                trees = service.worktrees()
                try:
                    result = trees.operation(owner, entry['archive_request']['operation_id'])
                except KeyError:
                    entry['state'] = 'starting'
                    store.record_archive(run_id, archive)
                    result = trees.lifecycle().archive(owner, entry['id'], entry['archive_request'])
                if result['state'] != 'archived':
                    archive['state'] = 'recovery_required'
                    archive['error'] = '工作树归档未完成，保留原操作回执。'
                    store.record_archive(run_id, archive)
                    return
                entry['state'] = 'archived'
                store.record_archive(run_id, archive)
                if store.archive_run(run_id)['manual_interacted']:
                    _restore(service, owner, store, run, archive)
                    return
            archive['state'] = 'done'
            store.record_archive(run_id, archive)
        except Exception as error:
            archive.update(state='recovery_required', error=str(error))
            store.record_archive(run_id, archive)
