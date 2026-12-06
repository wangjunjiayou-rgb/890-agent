"""Read-only planning and receipt verification for a single registered attached child."""
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import sqlite3
import stat

from .artifact_access import validate_local_artifact
from .attached_side_readback import _native_path
from .configuration_bundle import BundleReference, _path
from .side_conversation_capsule import checked_rollout, native_id, _key


class AttachedSideDeleteScopeError(ValueError):
    """The delete target could not be verified before the native write."""


class AttachedSideDeleteReferenceError(AttachedSideDeleteScopeError):
    """Another surviving history needs a rollout in this plan."""


def _reject():
    raise AttachedSideDeleteScopeError('无法确认侧聊及其子任务的范围，请重新读取。')


def _identity(path):
    stat = path.stat()
    if not stat.st_ino or stat.st_nlink != 1:
        _reject()
    return [stat.st_dev, stat.st_ino]


def _pin(value):
    return (type(value) is list and len(value) == 2
            and all(type(v) is int and 0 <= v < 2**64 for v in value) and value[1] > 0)


def validate_plan(reference, source, child, rollout_path, plan):
    """Also usable for recovery after a verified native process has removed its history."""
    if (not native_id(source) or not native_id(child) or source == child
            or type(plan) is not dict or set(plan) != {'database_identity', 'members'}
            or not _pin(plan['database_identity']) or type(plan['members']) is not list
            or not 1 <= len(plan['members']) <= 256):
        _reject()
    home = _path(reference.code_home)
    seen = {source}
    for index, member in enumerate(plan['members']):
        if (type(member) is not dict or set(member) != {'thread_id','parent_thread_id','archived','rollout_path','identity'}
                or not native_id(member['thread_id']) or member['thread_id'] in seen
                or not native_id(member['parent_thread_id']) or member['parent_thread_id'] not in seen or type(member['archived']) is not bool
                or not isinstance(member['rollout_path'], str) or not _pin(member['identity'])):
            _reject()
        current = _path(member['rollout_path'])
        root = home / ('archived_sessions' if member['archived'] else 'sessions')
        if (not current.is_relative_to(root) or member['archived'] and current.parent != root
                or not current.name.startswith('rollout-') or not current.name.endswith('-' + member['thread_id'] + '.jsonl')):
            _reject()
        if index == 0:
            if member['thread_id'] != child or current != _path(rollout_path) or member['parent_thread_id'] != source:
                _reject()
        elif member['parent_thread_id'] == source:
            _reject()
        seen.add(member['thread_id'])


def expected_delete_receipt(binding, plan):
    if binding['host_id'] != 'local':
        _reject()
    validate_plan(BundleReference(**binding['reference']), binding['parent_thread_id'],
                  binding['child_thread_id'],binding['rollout_path'], plan)
    return dict(thread_id=binding['child_thread_id'], deleted=True,
                deleted_thread_ids=[m['thread_id'] for m in plan['members']])


@contextmanager
def _state(reference):
    database = validate_local_artifact(_path(reference.code_home)/'state_5.sqlite')
    identity = _identity(database)
    for suffix in ('-wal', '-shm', '-journal'):
        candidate = Path(str(database) + suffix)
        if candidate.exists() or candidate.is_symlink():
            validate_local_artifact(candidate)
    with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
        db.execute('BEGIN')
        yield db, identity
        if _identity(database) != identity:
            _reject()


def _spawn_parent(meta):
    source = meta['source']
    if type(source) is dict:
        spawn = source.get('subagent', {}).get('thread_spawn', {})
        if type(spawn) is dict:
            return spawn.get('parent_thread_id')
    return None


def _history_files(reference):
    def fail(error):
        raise error
    def linked(path):
        info = path.lstat()
        return stat.S_ISLNK(info.st_mode) or bool(getattr(info,'st_file_attributes',0) & 0x400)
    for name in ('sessions','archived_sessions'):
        base = _path(reference.code_home)/name
        if name == 'archived_sessions' and not os.path.lexists(base):
            continue
        if not base.is_dir() or linked(base):
            _reject()
        for folder, directories, files in os.walk(base,onerror=fail):
            if any(linked(Path(folder)/d) for d in directories):
                _reject()
            for filename in files:
                plain = filename.removesuffix('.zst')
                if plain.startswith('rollout-') and plain.endswith('.jsonl') and native_id(plain[:-6][-36:]):
                    yield Path(folder)/filename


def _header(path, expected_identity=None):
    # A visible idle chat can still hold its rollout open for append. Verify the
    # first line through the same file identity without closing its writer.
    path = validate_local_artifact(path)
    pin = _identity(path)
    if expected_identity is not None and pin != expected_identity:
        _reject()
    with path.open('rb') as handle:
        opened = os.fstat(handle.fileno())
        if not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1 or [opened.st_dev,opened.st_ino] != pin:
            _reject()
        line = handle.readline(4 * 1024 * 1024)
        if not line.endswith(b'\n') or _identity(validate_local_artifact(path)) != pin:
            _reject()
        return json.loads(line)


def _check_references(ref, members, retiring_thread_ids):
    allowed = {m['thread_id'] for m in members}
    earlier = set(retiring_thread_ids)
    if any(not native_id(id) for id in earlier):
        _reject()
    targets = {Path(m['rollout_path']) for m in members}
    found = set()
    for path in _history_files(ref):
        # The model for this workbench keeps local thread compression off. An
        # unreadable/compressed history cannot positively establish absence.
        if path.suffix != '.jsonl':
            _reject()
        header = _header(path)
        meta = header['payload']
        if header['type'] != 'session_meta' or not native_id(meta['id']):
            _reject()
        if meta['id'] in allowed:
            if path not in targets:
                _reject()
            found.add(path)
        parent = meta.get('history_base')
        if parent is None:
            continue
        if type(parent) is not dict or not native_id(parent.get('thread_id')):
            _reject()
        if parent['thread_id'] in allowed and meta['id'] not in allowed | earlier:
            raise AttachedSideDeleteReferenceError('其他聊天仍引用这段原生历史。')
    if targets != found:
        _reject()


def _inspect(binding, archived, retiring_thread_ids):
    try:
        if binding['host_id'] != 'local' or type(archived) is not bool:
            _reject()
        ref = BundleReference(**binding['reference'])
        child = binding['child_thread_id']
        source = binding['parent_thread_id']
        if not native_id(child) or not native_id(source) or child == source:
            _reject()
        pending, seen, members = [(child,source)], {source}, []
        with _state(ref) as (db, database_identity):
            if not db.execute('SELECT 1 FROM threads WHERE id=?',(source,)).fetchone():
                _reject()
            for thread, parent in pending:
                if not native_id(thread) or thread in seen:
                    _reject()
                seen.add(thread)
                row = db.execute('SELECT rollout_path, archived, cwd, thread_source FROM threads WHERE id=?', (thread,)).fetchone()
                if not row or row[1] not in (0,1) or _key(_native_path(row[2])) != _key(binding['accepted_cwd']):
                    _reject()
                is_archived = bool(row[1])
                path = checked_rollout(ref, thread, _native_path(row[0]), archived=is_archived)
                details = path.stat()
                if not details.st_ino or details.st_nlink != 1 or path.with_suffix('.jsonl.zst').exists():
                    _reject()
                header = _header(path, [details.st_dev,details.st_ino])
                meta = header['payload']
                if (header['type'] != 'session_meta' or meta['id'] != thread
                        or _key(_native_path(meta['cwd'])) != _key(binding['accepted_cwd'])):
                    _reject()
                if thread == child:
                    if (row[3] != 'user' or meta.get('thread_source') != 'user' or meta.get('parent_thread_id') is not None or _spawn_parent(meta)
                            or meta.get('forked_from_id') != source or is_archived != archived
                            or path != _path(binding['rollout_path'])
                            or db.execute('SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=?',(child,)).fetchone()):
                        _reject()
                elif _spawn_parent(meta) != parent or meta.get('parent_thread_id') != parent:
                    _reject()
                members.append(dict(thread_id=thread, parent_thread_id=parent, archived=is_archived,
                                    rollout_path=str(path),identity=[details.st_dev,details.st_ino]))
                children = db.execute('SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id=? '
                                      'ORDER BY child_thread_id LIMIT 257', (thread,)).fetchall()
                if len(pending) + len(children) > 256:
                    _reject()
                pending.extend((entry[0], thread) for entry in children)
            if retiring_thread_ids is not None:
                _check_references(ref,members,retiring_thread_ids)
        result = dict(database_identity=database_identity, members=members)
        expected_delete_receipt(binding, result)
        return result
    except AttachedSideDeleteReferenceError:
        raise
    except (OSError, sqlite3.Error, TypeError, KeyError, AttributeError, ValueError) as err:
        raise AttachedSideDeleteScopeError('无法确认侧聊及其子任务的范围，请重新读取。') from err


def discover_delete(binding, *, archived):
    """Read native membership only so the directory can find all attached descendants."""
    return _inspect(binding, archived, None)


def inspect_delete(binding, *, archived, retiring_thread_ids=()):
    """Check the same membership and all history dependencies for a trusted leaf-first order."""
    if not isinstance(retiring_thread_ids,(tuple,list,set,frozenset)):
        _reject()
    return _inspect(binding,archived,retiring_thread_ids)


def observe_delete(binding, plan):
    """No mutation or replay. A missing database, an incomplete deletion, or a changed identity yields no receipt."""
    try:
        receipt = expected_delete_receipt(binding, plan)
        ref = BundleReference(**binding['reference'])
        ids = set(receipt['deleted_thread_ids'])
        with _state(ref) as (db, identity):
            if (identity != plan['database_identity'] or not db.execute('SELECT 1 FROM threads WHERE id=?',
                    (binding['parent_thread_id'],)).fetchone()):
                return None
            for thread in ids:
                if (db.execute('SELECT 1 FROM threads WHERE id=?',(thread,)).fetchone()
                        or db.execute('SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=? OR parent_thread_id=?',
                                      (thread,thread)).fetchone()):
                    return None
            if any(m['archived'] for m in plan['members']) and not (_path(ref.code_home)/'archived_sessions').is_dir():
                return None
            for path in _history_files(ref):
                thread = path.name.removesuffix('.zst').removesuffix('.jsonl')[-36:]
                if thread in ids:
                    return None
        return receipt
    except (OSError, sqlite3.Error, TypeError, KeyError, AttributeError, ValueError):
        return None
