"""Read retained, owner-scoped collaboration observations without acquiring a native owner."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3

from .plugins import _plain
from .workspace import WorkspaceConflict


def _database(service, owner):
    path = _plain(Path(service.directory(owner)) / 'collaboration-owners.sqlite3')
    for suffix in ('-wal', '-shm', '-journal'):
        _plain(Path(str(path) + suffix))
    return path


def available(service, owner):
    if not callable(getattr(service, 'directory', None)):
        return False
    try:
        path = _database(service, owner)
        if path.is_file():
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)) as conn:
                return conn.execute('SELECT 1 FROM roots LIMIT 1').fetchone() is not None
    except (ValueError, OSError, sqlite3.Error):
        pass
    return False


def snapshot(service, owner, cid, child_id=None):
    service.n['load_conversation'](owner, cid)
    path = _database(service, owner)
    row = None
    if path.is_file():
        with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=1)) as conn:
            row = conn.execute('SELECT state,revision,data FROM roots WHERE cid=?', (cid,)).fetchone()
    if row is None:
        if child_id is not None:
            raise WorkspaceConflict('此子任务不属于当前聊天。')
        return dict(revision=0, state='not_started', root_thread_id=None, observation_complete=True,
                    recovery_required=False, children=[], requests=[])
    state, revision, raw = row
    data = json.loads(raw)
    uncertain = state != 'closed'
    children = [dict(child, recovery_required=uncertain, observation_complete=data['observation_complete'])
                for child in data['children'].values()]
    result = dict(revision=revision, state='recovery_required' if uncertain else 'closed',
                  root_thread_id=data['root_thread_id'], root_turn_id=data['root_turn_id'],
                  root_status=data['root_status'], observation_complete=data['observation_complete'],
                  recovery_required=uncertain, children=children, requests=data.get('requests', []),
                  message=data.get('message') if not uncertain else '原子代理连接状态待核实，以下是最后记录的状态。')
    if child_id is not None:
        child = next((child for child in children if child['id'] == child_id), None)
        if child is None:
            raise WorkspaceConflict('此子任务不属于当前聊天。')
        result['child'] = child
    return result
