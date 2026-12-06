"""Owner-deduplicated automatic cleanup, using only the W02 archive gate."""
import asyncio
from contextlib import closing
from copy import deepcopy
from datetime import datetime
import hashlib
import json
from pathlib import Path
import sqlite3
import threading
import time
import uuid

from tools.workspace_state import atomic_json
from .ledger import LedgerConflictError
from .projects import project_workspace_paths


HOUR_MS = 3600000


class PlanChanged(Exception):
    pass


def candidates(records, keep_count):
    available = [row for row in records if not row['protected']]
    available.sort(key=lambda row: (row['owned'], row['activity'], row['path']))
    return available[:max(0, len(available) - keep_count)]


def _hash(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(',', ':')).encode()).hexdigest()


class ManagedWorktreeCleanup:
    def __init__(self, trees, clock=None):
        self.trees, self.service = trees, trees.service
        self.clock = clock or (lambda: int(time.time() * 1000))
        self.lock = threading.RLock()
        self.owners, self.running = set(), set()
        self.stopping = False
        self.task = self.loop = self.wake = None

    def _path(self, owner):
        return self.service.directory(owner) / 'worktree-cleanup.json'

    def _read(self, owner):
        path = self._path(owner)
        if not path.exists():
            return dict(version=1, owner=owner, generation=0, completed=0, state='idle', due_at=None,
                        child=None, results=[], error=None, triggers={})
        value = json.loads(path.read_text(encoding='utf-8'))
        if (not isinstance(value, dict) or type(value.get('version')) is not int or value['version'] != 1 or value.get('owner') != owner
                or type(value.get('generation')) is not int or type(value.get('completed')) is not int
                or not 0 <= value['completed'] <= value['generation']
                or value.get('state') not in ('idle', 'queued', 'running', 'needs_attention')
                or not isinstance(value.get('results'), list)
                or value.get('child') is not None and not isinstance(value['child'], dict)
                or 'child' not in value or 'due_at' not in value
                or value['due_at'] is not None and (type(value['due_at']) is not int or value['due_at'] < 0)):
            raise LedgerConflictError('自动工作树清理记录无效，未删除任何目录。')
        value.setdefault('triggers', {})
        if not isinstance(value['triggers'], dict) or any(not isinstance(key, str) or type(revision) is not int
                or not 1 <= revision <= value['generation'] for key, revision in value['triggers'].items()):
            raise LedgerConflictError('自动清理触发记录无效。')
        return value

    def _save(self, owner, value):
        atomic_json(self._path(owner), value)

    def status(self, owner):
        with self.lock:
            try:
                record = self._read(owner)
            except (OSError, ValueError, LedgerConflictError):
                return dict(state='needs_attention', pending=True, error='自动清理记录无法读取，未执行任何清理。')
            return {key: record[key] for key in ('state', 'error')} | {
                'pending': record['generation'] > record['completed'] or record['child'] is not None}

    def request(self, owner, *, trigger=None):
        with self.lock:
            if self.stopping:
                return
            record = self._read(owner)
            if trigger is not None and trigger in record['triggers']:
                self.owners.add(owner)
                return
            record['generation'] += 1
            if trigger is not None:
                record['triggers'][trigger] = record['generation']
            record['due_at'] = None
            if record['state'] != 'running' and (record['state'] != 'needs_attention' or record['child'] is None):
                record['state'] = 'queued'
            self._save(owner, record)
            self.owners.add(owner)
        if self.loop and self.wake:
            self.loop.call_soon_threadsafe(self.wake.set)

    def _history(self, owner, cid):
        """Observe already accepted turns; never construct or recover a manager."""
        path = self.service.directory(owner) / 'tasks.sqlite'
        if not path.exists():
            return []
        with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
            rows = db.execute('SELECT t.id,t.status,m.payload FROM tasks t LEFT JOIN task_metadata m ON m.task_id=t.id '
                              'WHERE t.conversation_id=? ORDER BY t.id', (cid,)).fetchall()
        return [(identity, status, json.loads(payload or '{}')) for identity, status, payload in rows]

    def _observations(self, owner, registry):
        observations = {}
        for row in registry['worktrees'].values():
            for cid in row['attached_chat_ids']:
                if cid in observations:
                    continue
                chat = self.service.n['load_conversation'](owner, cid)
                if chat.get('id') != cid or type(chat.get('pinned', False)) is not bool:
                    raise LedgerConflictError('聊天固定状态无法确认，整批自动清理已保留。')
                path = Path(self.service.n['conversation_path'](owner, cid))
                activity = path.stat().st_mtime_ns // 1000000
                updated = chat.get('updated_at')
                if isinstance(updated, (int, float)) and not isinstance(updated, bool):
                    activity = max(activity, int(updated * 1000 if updated < 1e11 else updated))
                elif isinstance(updated, str):
                    activity = max(activity, int(datetime.fromisoformat(updated.replace('Z', '+00:00')).timestamp() * 1000))
                history = self._history(owner, cid)
                accepted = any(isinstance(meta, dict) and (
                    isinstance(meta.get('accepted_summary'), dict) and bool(meta['accepted_summary'])
                    or isinstance(meta.get('turn_submission'), dict) and meta['turn_submission'].get('state') == 'accepted')
                    for _, _, meta in history)
                observations[cid] = dict(pinned=chat.get('pinned', False), activity=activity,
                    attachments=chat.get('managed_worktree_ids'), binding=chat.get('managed_worktree_binding'),
                    accepted=accepted, history=history)
        return observations

    def plan(self, owner, settings):
        with self.trees.lock:
            registry = deepcopy(self.trees._read(owner))
        observed = self._observations(owner, registry)
        projects = self.service.project_store(owner).list()
        registered = [Path(path) for project in projects for path in project_workspace_paths(project)]
        records, due, potential = [], [], 0
        now = self.clock()
        for row in registry['worktrees'].values():
            if row['status'] != 'ready' or self.trees._base(owner, row) != Path(settings['allocation']['base']):
                continue
            flags = self.trees.lifecycle()._flags(owner, row, check_tree=True)
            owned = bool(row['attached_chat_ids'])
            created = row.get('created_at_ms')
            permanent = any(value for flag, value in flags.items() if flag not in ('active', 'pending')) or any(
                path.is_relative_to(Path(row['root'])) for path in registered)
            protected = permanent or any(flags.values())
            retry_at = now + 30000 if flags.get('active') or flags.get('pending') else None
            if owned:
                chats = [observed[cid] for cid in row['attached_chat_ids']]
                # Manual W02 archive still permits an empty ready chat. Only the
                # automatic consumer protects the unfinished first-send window.
                if any(not chat['accepted'] for chat in chats):
                    protected = True
                    retry_at = now + 30000
                activity = max(chat['activity'] for chat in chats)
            else:
                permanent |= type(created) is not int or created > now
                protected |= permanent or now - created < HOUR_MS
                activity = created if type(created) is int else 0
                if type(created) is int and created <= now < created + HOUR_MS:
                    retry_at = min(retry_at, created + HOUR_MS) if retry_at is not None else created + HOUR_MS
            if not permanent:
                potential += 1
                if retry_at is not None:
                    due.append(retry_at)
            records.append(dict(id=row['id'], revision=row['revision'], path=row['root'],
                                owned=owned, activity=activity, protected=protected))
        selected = candidates(records, settings['values']['keep_count'])
        fingerprint = _hash({'rows': registry['worktrees'], 'observed': observed, 'projects': projects})
        return selected, (min(due) if due and potential > settings['values']['keep_count'] else None), fingerprint

    def _child(self, owner, child):
        identity, body = child['worktree_id'], child['request']
        try:
            result = self.trees.operation(owner, body['operation_id'])
        except KeyError:
            # The durable queue owns the exact original body. W02 creates its
            # own receipt before effects; an absent receipt uses that same key.
            settings = self.trees.settings().snapshot(owner)
            if (not settings['values']['auto_cleanup_enabled'] or self.stopping
                    or child.get('settings_revision') != settings['revision']):
                raise PlanChanged()
            selected, _, fingerprint = self.plan(owner, settings)
            if (child.get('plan_fingerprint') != fingerprint or not selected
                    or selected[0]['id'] != identity or selected[0]['revision'] != body['revision']):
                raise PlanChanged()
            return self.trees.lifecycle().archive(owner, identity, body)
        operation = result['operation']
        if operation['kind'] != 'archive' or operation['worktree_id'] != identity:
            raise LedgerConflictError('自动清理子操作的归属不一致。')
        if operation['retry_action'] == 'retry_same_operation':
            return self.trees.lifecycle().archive(owner, identity, body)
        return result

    def run_pending(self, owner):
        with self.lock:
            if self.stopping or owner in self.running:
                return
            record = self._read(owner)
            if (record['state'] == 'needs_attention' and record['child'] is None or record['generation'] <= record['completed']
                    and record['child'] is None or record['due_at'] and record['due_at'] > self.clock()):
                return
            self.running.add(owner)
            generation = record['generation']
            record.update(state='running', due_at=None, error=None)
            self._save(owner, record)
        try:
            settings = self.trees.settings().snapshot(owner)
            due = None
            while not self.stopping:
                if self.trees.settings().snapshot(owner)['revision'] != settings['revision']:
                    break
                with self.lock:
                    child = deepcopy(self._read(owner)['child'])
                due = None
                if child is None:
                    if not settings['values']['auto_cleanup_enabled']:
                        break
                    selected, due, fingerprint = self.plan(owner, settings)
                    if not selected:
                        break
                    selected_again, _, checked = self.plan(owner, settings)
                    if fingerprint != checked or selected != selected_again:
                        self.request(owner)
                        break
                    if self.trees.settings().snapshot(owner)['revision'] != settings['revision'] or self.stopping:
                        break
                    item = selected[0]
                    child = dict(worktree_id=item['id'], request=dict(revision=item['revision'],
                        operation_id='auto-archive-' + uuid.uuid4().hex), settings_revision=settings['revision'],
                        plan_fingerprint=fingerprint)
                    with self.lock:
                        record = self._read(owner)
                        record['child'] = child
                        self._save(owner, record)
                result = self._child(owner, child)
                operation = result['operation']
                with self.lock:
                    record = self._read(owner)
                    if operation['state'] != 'archived' or operation.get('cleanup_state') != 'complete':
                        retry = operation['state'] == 'archived' and operation.get('retry_action') == 'retry_same_operation'
                        record.update(state='queued' if retry else 'needs_attention',
                            due_at=self.clock() + 30000 if retry else None,
                            error='自动归档尚未完成，请核对原工作树操作。')
                        self._save(owner, record)
                        return
                    record['results'].append(dict(worktree_id=child['worktree_id'], operation_id=operation['id']))
                    record['child'] = None
                    self._save(owner, record)
            else:
                due = None
            with self.lock:
                record = self._read(owner)
                if due is not None:
                    # This generation is still waiting for its temporary
                    # protection to clear; polling does not create a request.
                    record.update(state='queued', due_at=due)
                else:
                    record['completed'] = generation if not record['child'] else record['completed']
                    record['state'] = 'queued' if record['generation'] > record['completed'] else 'idle'
                self._save(owner, record)
        except PlanChanged:
            # Only an absent W02 operation can take this path. A previously
            # accepted/unknown archive is never discarded or given a new key.
            with self.lock:
                record = self._read(owner)
                record['results'].append(dict(worktree_id=record['child']['worktree_id'],
                    operation_id=record['child']['request']['operation_id'], state='not_submitted'))
                record.update(child=None, state='queued', error=None)
                self._save(owner, record)
        except Exception:
            with self.lock:
                record = self._read(owner)
                record.update(state='needs_attention', error='自动清理无法确认安全状态，工作树与原操作已保留。')
                self._save(owner, record)
        finally:
            with self.lock:
                self.running.discard(owner)

    async def start(self, owner=None):
        if self.task is not None:
            return
        self.stopping = False
        self.loop, self.wake = asyncio.get_running_loop(), asyncio.Event()
        if owner:
            try:
                self.request(owner)
            except (OSError, ValueError, LedgerConflictError):
                self.owners.add(owner)
        self.task = asyncio.create_task(self._run())

    async def _run(self):
        while not self.stopping:
            with self.lock:
                owners = tuple(self.owners)
            for owner in owners:
                if self.stopping:
                    break
                try:
                    await asyncio.to_thread(self.run_pending, owner)
                except (OSError, ValueError, LedgerConflictError):
                    # Preserve malformed/unreadable queue bytes. One owner's
                    # stopped cleanup must not terminate the service worker.
                    pass
            try:
                await asyncio.wait_for(self.wake.wait(), timeout=30)
            except asyncio.TimeoutError:
                pass
            self.wake.clear()

    async def close(self):
        self.stopping = True
        if self.wake:
            self.wake.set()
        if self.task:
            await self.task
        self.task = self.loop = self.wake = None
