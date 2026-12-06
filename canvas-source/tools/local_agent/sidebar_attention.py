"""Owner-scoped unread snapshots and read-only attention projection.

No manager or scheduler is instantiated here. Reading/clearing indicators never
acknowledges an approval, answers a question, or dispatches work.
"""
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import time
import uuid

from fastapi import HTTPException
from tools.workspace_state import atomic_json
from .ledger import foreign_runtime_home


_RESULTS = {'completed', 'failed', 'cancelled', 'interrupted', 'plan_ready', 'needs_attention', 'missed'}
_ID = re.compile(r'[A-Za-z0-9_-]{1,128}')


def _database(service, owner):
    return service.directory(owner) / 'tasks.sqlite'


def _connect(path):
    db = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=rw', uri=True, timeout=5)
    db.row_factory = sqlite3.Row
    return db


def _tables(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def _run_revision(run):
    # Include result identity, not unrelated schedule metadata or the read marker.
    value = {key: run.get(key) for key in ('id', 'schedule_id', 'revision', 'status', 'task_id',
             'conversation_id', 'error', 'created_at', 'started_at', 'finished_at', 'waited')}
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def annotate_runs(database, runs):
    markers = {}
    if Path(database).is_file():
        with closing(_connect(database)) as db:
            if 'schedule_run_reads' in _tables(db):
                markers = {row['run_id']: row['result_revision'] for row in db.execute('SELECT * FROM schedule_run_reads')}
    from .automation_execution import completion
    def quiet(run):
        value = run.get('notification')
        if isinstance(value, str):
            value = json.loads(value)
        if value is None:
            automation = run.get('automation') or {}
            if isinstance(automation, str):
                automation = json.loads(automation)
            # Unobserved success must not be treated as an empty heartbeat response.
            value = completion(automation, run.get('status'), 'pending result observation')
        return value is not None and value.get('decision') == 'DONT_NOTIFY'
    return [{**run, 'read_state_revision': _run_revision(run),
             'unread': run.get('status') in _RESULTS and not quiet(run)
                 and markers.get(run['id']) != _run_revision(run)} for run in runs]


def _runs(service, owner):
    path = _database(service, owner)
    if not path.is_file():
        return []
    with closing(_connect(path)) as db:
        if 'schedule_runs' not in _tables(db):
            return []
        rows = [dict(row) for row in db.execute('SELECT * FROM schedule_runs')]
    return annotate_runs(path, rows)


def mark_run(service, owner, identity, revision):
    if not isinstance(identity, str) or not _ID.fullmatch(identity) or not isinstance(revision, str) or not re.fullmatch('[a-f0-9]{64}', revision):
        raise ValueError('无效的自动化已读版本')
    path = _database(service, owner)
    if not path.is_file():
        raise KeyError(identity)
    with closing(_connect(path)) as db, db:
        db.execute('BEGIN IMMEDIATE')
        if 'schedule_runs' not in _tables(db):
            raise KeyError(identity)
        row = db.execute('SELECT * FROM schedule_runs WHERE id=?', (identity,)).fetchone()
        if not row:
            raise KeyError(identity)
        run = dict(row)
        if _run_revision(run) != revision or run['status'] not in _RESULTS:
            raise HTTPException(409, '自动化已有新结果，请重新读取后再标记。')
        db.execute('CREATE TABLE IF NOT EXISTS schedule_run_reads (run_id TEXT PRIMARY KEY, result_revision TEXT NOT NULL, read_at TEXT NOT NULL)')
        db.execute('INSERT INTO schedule_run_reads VALUES(?,?,?) ON CONFLICT(run_id) DO UPDATE SET result_revision=excluded.result_revision,read_at=excluded.read_at',
                   (identity, revision, datetime.now(timezone.utc).isoformat()))
    return {'id': identity, 'unread': False, 'read_state_revision': revision}


def _conversations(service, owner):
    records, failed = [], []
    # Unlike paginated/search summaries, this enumerates the whole owned store.
    for path in sorted(Path(service.n['user_dir'](owner)).glob('*.json')):
        if not _ID.fullmatch(path.stem):
            continue
        try:
            value = service.n['load_conversation'](owner, path.stem)
            if value.get('id') != path.stem:
                raise ValueError('identity mismatch')
            revision = value.get('read_state_revision', 0)
            if type(revision) is not int or revision < 0:
                raise ValueError('invalid revision')
            records.append(value)
        except Exception:
            failed.append({'kind': 'conversation', 'id': path.stem, 'state': 'unavailable'})
    return records, failed


def _cache(service):
    if not hasattr(service, '_sidebar_unread_snapshots'):
        service._sidebar_unread_snapshots = {}
    cache = service._sidebar_unread_snapshots
    for key, item in list(cache.items()):
        if item['expires'] < time.monotonic():
            del cache[key]
    return cache


def unread_snapshot(service, owner):
    with service.lock, service.conversation_lock:
        records, failed = _conversations(service, owner)
        runs = _runs(service, owner)
        items = [{'kind': 'conversation', 'id': item['id'], 'revision': item.get('read_state_revision', 0)}
                 for item in records if item.get('unread') is True]
        items += [{'kind': 'schedule_run', 'id': item['id'], 'revision': item['read_state_revision']}
                  for item in runs if item['unread']]
        cache = _cache(service)
        previous = [key for key, value in cache.items() if value['owner'] == owner]
        for key in previous[:-3]:
            del cache[key]
        identity = uuid.uuid4().hex
        cache[identity] = {'owner': owner, 'items': items, 'failed': failed, 'expires': time.monotonic() + 300, 'receipt': None}
    return {'owner': owner, 'snapshot_id': identity, 'conversations': sum(item['kind'] == 'conversation' for item in items),
            'schedule_runs': sum(item['kind'] == 'schedule_run' for item in items), 'unavailable': len(failed),
            'coverage': ['local-conversations', 'local-schedule-runs']}


def clear_unreads(service, owner, identity):
    if not isinstance(identity, str) or not re.fullmatch('[a-f0-9]{32}', identity):
        raise ValueError('无效的未读快照')
    with service.lock:
        snapshot = _cache(service).get(identity)
        if not snapshot or snapshot['owner'] != owner:
            raise HTTPException(409, '未读快照已过期，请重新确认。')
        if snapshot['receipt'] is not None:
            return snapshot['receipt']
        results = list(snapshot['failed'])
        for item in snapshot['items']:
            try:
                if item['kind'] == 'schedule_run':
                    update = mark_run(service, owner, item['id'], item['revision'])
                else:
                    with service.conversation_lock:
                        record = service.n['load_conversation'](owner, item['id'])
                        if record.get('id') != item['id'] or record.get('read_state_revision', 0) != item['revision']:
                            raise HTTPException(409, '聊天已有新结果。')
                        record.update(unread=False, read_state_revision=item['revision'] + int(record.get('unread') is True))
                        atomic_json(service.n['conversation_path'](owner, item['id']), record)
                        update = {key: record[key] for key in ('id', 'unread', 'read_state_revision')}
                results.append({'kind': item['kind'], 'id': item['id'], 'state': 'cleared', 'update': update})
            except HTTPException as error:
                results.append({'kind': item['kind'], 'id': item['id'], 'state': 'conflict' if error.status_code == 409 else 'unavailable'})
            except Exception:
                results.append({'kind': item['kind'], 'id': item['id'], 'state': 'unavailable'})
        receipt = {'owner': owner, 'snapshot_id': identity, 'results': results,
                   'cleared': sum(row['state'] == 'cleared' for row in results),
                   'conflicts': sum(row['state'] == 'conflict' for row in results),
                   'failed': sum(row['state'] == 'unavailable' for row in results)}
        snapshot['receipt'] = receipt
        return receipt


def pending_attention(db, conversation_ids=None):
    """Project real pending requests in one owner ledger, scoped to visible chats.

    Only question rows and approval events are read; token/tool output and task
    snapshots are not loaded. An older pending task can precede a queued turn.
    """
    if conversation_ids is None:
        tasks = db.execute('SELECT id,conversation_id,status,mode,thread_id,updated_at FROM tasks ORDER BY created_at DESC,id DESC').fetchall()
    else:
        identities = tuple(set(conversation_ids))
        if not identities:
            return {}
        marks = ','.join('?' for _ in identities)
        tasks = db.execute(f'SELECT id,conversation_id,status,mode,thread_id,updated_at FROM tasks WHERE conversation_id IN ({marks}) ORDER BY created_at DESC,id DESC', identities).fetchall()
    by_id = {task['id']: task for task in tasks}
    reasons = {}
    for start in range(0, len(tasks), 400):
        identities = [task['id'] for task in tasks[start:start + 400]]
        marks = ','.join('?' for _ in identities)
        for row in db.execute(f"SELECT task_id,json_extract(payload,'$.kind') FROM questions WHERE task_id IN ({marks}) AND status='pending'", identities):
            task = by_id[row[0]]
            if (task['status'] in {'running', 'waiting_input'}
                    or row[1] == 'async' and task['status'] in {'completed', 'plan_ready', 'interrupted', 'failed'}):
                reasons[row[0]] = ('input', None)
        seen = set()
        for row in db.execute(f"SELECT task_id,payload FROM events WHERE type='task.approval' AND task_id IN ({marks}) ORDER BY sequence DESC", identities):
            value = json.loads(row[1])
            key = (row[0], value['id'])
            if key in seen:
                continue
            seen.add(key)
            task = by_id[row[0]]
            if value.get('status') != 'pending' or task['mode'] == 'plan':
                continue
            if task['status'] in {'running', 'waiting_input'}:
                reasons.setdefault(row[0], ('approval', None))
            elif (task['status'] in {'failed', 'interrupted'} and task['thread_id']
                    and value.get('kind') == 'guardian_denied'):
                review = value.get('payload', {}).get('review_id')
                if isinstance(review, str) and review:
                    reason, reviews = reasons.setdefault(row[0], ('approval', set()))
                    if reason == 'approval':
                        reviews.add(review)
    local = {}
    identities = list(reasons)
    for start in range(0, len(identities), 400):
        selected = identities[start:start + 400]
        marks = ','.join('?' for _ in selected)
        metadata = {row[0]: json.loads(row[1]) for row in db.execute(
            f'SELECT task_id,payload FROM task_metadata WHERE task_id IN ({marks})', selected)}
        for identity in selected:
            meta = metadata.get(identity, {})
            reason, reviews = reasons[identity]
            if foreign_runtime_home(meta.get('runtime_home')):
                continue
            if reviews and not (meta.get('access_mode') == 'auto_review'
                    and any(meta.get('guardian_denials', {}).get(review) for review in reviews)
                    and not meta.get('guardian_retry') and not meta.get('guardian_override')):
                continue
            local[identity] = reason
    result = {}
    for task in tasks:
        reason = local.get(task['id'])
        current = result.get(task['conversation_id'])
        if reason and (current is None or reason == 'input' and current['reason'] != 'input'):
            result[task['conversation_id']] = {'reason': reason, 'task_id': task['id'], 'updated_at': task['updated_at']}
    return result


def _waiting(service, owner):
    path = _database(service, owner)
    if not path.is_file():
        return {}
    result = {}
    with closing(_connect(path)) as db:
        db.execute('BEGIN')
        tables = _tables(db)
        tasks = db.execute('SELECT * FROM tasks ORDER BY created_at DESC,id DESC').fetchall() if 'tasks' in tables else []
        if tasks:
            result.update(pending_attention(db))
        seen = set()
        for task in tasks:
            cid = task['conversation_id']
            latest = cid not in seen
            seen.add(cid)
            row = db.execute('SELECT payload FROM task_metadata WHERE task_id=?', (task['id'],)).fetchone()
            metadata = json.loads(row[0]) if row else {}
            if foreign_runtime_home(metadata.get('runtime_home')):
                continue  # Synced records cannot prove a live local request.
            unknown = latest and task['status'] in {'failed', 'interrupted'} and metadata.get('turn_submission', {}).get('state') == 'pending'
            if unknown:
                result.setdefault(cid, {'reason': 'submission_unknown', 'updated_at': task['updated_at']})
    for run in _runs(service, owner):
        if run['status'] == 'needs_attention' and run.get('conversation_id'):
            result.setdefault(run['conversation_id'], {'reason': 'schedule_needs_attention', 'updated_at': run.get('finished_at') or run['created_at']})
    return result


def _time(value):
    if isinstance(value, (int, float)):
        return value
    try:
        return datetime.fromisoformat(str(value).replace('Z', '+00:00')).timestamp() * 1000
    except (TypeError, ValueError):
        return 0


def attention(service, owner):
    with service.lock, service.conversation_lock:
        records, failed = _conversations(service, owner)
        waiting = _waiting(service, owner)
    items = []
    for record in records:
        if record.get('archived') or not (record['id'] in waiting or record.get('unread') is True):
            continue
        state = waiting.get(record['id'])
        items.append({'id': record['id'], 'state': 'waiting' if state else 'unread',
                      'reason': state['reason'] if state else 'unread',
                      'updated_at': max(_time(record.get('updated_at')), _time(state['updated_at']) if state else 0)})
    items.sort(key=lambda item: (item['state'] != 'waiting', -item['updated_at'], item['id']))
    return {'owner': owner, 'items': items, 'unavailable': len(failed), 'coverage': ['local-conversations', 'local-schedule-runs']}


def install_routes(router, service, user, body, converted):
    import asyncio
    from fastapi import Request

    @router.get('/sidebar/attention')
    async def get_attention(request: Request):
        try:
            return await asyncio.to_thread(attention, service, user(request))
        except Exception as error:
            raise converted(error) from None

    @router.get('/sidebar/unreads')
    async def get_unreads(request: Request):
        try:
            return await asyncio.to_thread(unread_snapshot, service, user(request))
        except Exception as error:
            raise converted(error) from None

    @router.post('/sidebar/unreads/clear')
    async def clear(request: Request):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {'snapshot_id'}:
                raise ValueError('无效的未读请求')
            return await asyncio.to_thread(clear_unreads, service, owner, data['snapshot_id'])
        except Exception as error:
            raise converted(error) from None

    @router.post('/schedules/runs/read')
    async def read_run(request: Request):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {'id', 'read_state_revision'}:
                raise ValueError('无效的自动化已读请求')
            return await asyncio.to_thread(mark_run, service, owner, data['id'], data['read_state_revision'])
        except Exception as error:
            raise converted(error) from None
