"""Host-authorized session files and pinned, stable native input snapshots.

No default home discovery, native invocation, transcript translation, or project
authorization happens here. Only the host calls authorize() with a user-approved
provider projects directory. Device identity is supplied by the host's existing
scheduler.device_identity(); tests supply an isolated device identity.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import hashlib
import heapq
import json
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import stat
import time
import uuid

from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .configuration_profile import _directory
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


_PROVIDERS = frozenset(('claude-code', 'cursor'))
_SHA = re.compile(r'[0-9a-f]{64}\Z')
_GRANT = re.compile(r'[0-9a-f]{32}\Z')


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _digest(value):
    return hashlib.sha256(_json(value).encode('utf-8')).hexdigest()


def _norm(path):
    return os.path.normcase(os.path.normpath(str(path)))


def _directories(stack, path, *, create=False):
    path = _directory(path)
    chain = []
    for parent in (*reversed(path.parents), path):
        if create:
            try:
                parent.lstat()
            except FileNotFoundError:
                try:
                    parent.mkdir()
                except FileExistsError:
                    pass
        identity = stack.enter_context(_directory_grant(parent))
        chain.append([_norm(parent), [str(part) for part in identity]])
    return chain


def _relative(value, provider):
    if not isinstance(value, str) or '\\' in value or ':' in value:
        raise ValueError('导入来源的相对路径无效。')
    path = PurePosixPath(value)
    if path.is_absolute() or path.as_posix() != value or any(part in ('', '.', '..') for part in value.split('/')):
        raise ValueError('导入来源的相对路径无效。')
    parts = path.parts
    valid = (len(parts) == 2 if provider == 'claude-code' else
             len(parts) >= 3 and parts[1] == 'agent-transcripts' and 'subagents' not in parts[2:-1])
    if not valid or path.suffix != '.jsonl':
        raise ValueError('导入来源不符合所选应用的聊天目录格式。')
    return path


def _capture(path, stack, sink=None):
    _directories(stack, path.parent)
    identity = file_identity(path.lstat())
    source = stack.enter_context(open_registered_file(path, identity))
    digest, size = hashlib.sha256(), 0
    while chunk := source.read(1024 * 1024):
        digest.update(chunk)
        size += len(chunk)
        if sink is not None:
            sink.write(chunk)
    if file_identity(os.fstat(source.fileno())) != identity or size != identity['st_size']:
        raise WorkspaceConflict('导入来源在读取期间发生变化，请重新检测。')
    return {'identity': identity, 'size': size, 'sha256': digest.hexdigest()}


class SourceRevisionChanged(WorkspaceConflict):
    """The authorized source changed between detection and confirmation."""


class SessionImportSources:
    providers = _PROVIDERS

    def __init__(self, service, *, device_id):
        if not isinstance(device_id, str) or not _GRANT.fullmatch(device_id):
            raise ValueError('会话导入需要有效的本机设备标识。')
        self.service, self.device_id = service, device_id

    @contextmanager
    def _database(self, owner):
        directory = _directory(self.service.directory(owner))
        owner_scope = _digest(['session-import-owner-v1', owner, _norm(directory)])
        base = directory / 'desktop/session-import-sources'
        with ExitStack() as held:
            _directories(held, base, create=True)
            path = base / 'sources.sqlite3'
            for candidate in (path, *[Path(str(path) + suffix) for suffix in ('-journal', '-wal', '-shm')]):
                if candidate.exists() or candidate.is_symlink():
                    validate_local_artifact(candidate)
            db = sqlite3.connect(path, timeout=5)
            db.row_factory = sqlite3.Row
            try:
                db.executescript('''
                    PRAGMA synchronous=FULL;
                    CREATE TABLE IF NOT EXISTS owner (scope TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS roots (
                        root_key TEXT PRIMARY KEY, provider TEXT NOT NULL, path TEXT NOT NULL,
                        device TEXT NOT NULL, chain TEXT NOT NULL, grant_id TEXT NOT NULL UNIQUE,
                        active INTEGER NOT NULL);
                    CREATE TABLE IF NOT EXISTS sources (
                        source_id TEXT PRIMARY KEY, root_key TEXT NOT NULL, relative_path TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS preview_observations (
                        source_id TEXT PRIMARY KEY, revision TEXT NOT NULL, sha256 TEXT NOT NULL);
                ''')
                db.execute('BEGIN IMMEDIATE')
                prior = db.execute('SELECT scope FROM owner').fetchall()
                if not prior:
                    db.execute('INSERT INTO owner VALUES (?)', (owner_scope,))
                elif len(prior) != 1 or prior[0]['scope'] != owner_scope:
                    raise ValueError('导入来源登记不属于当前用户。')
                db.commit()
                yield base, db, held, owner_scope
            finally:
                db.close()

    def authorize(self, owner, provider, projects_root):
        """Host-only explicit grant; never expose an arbitrary-path HTTP route."""
        if provider not in self.providers:
            raise ValueError('仅支持 Claude Code 或 Cursor 聊天来源。')
        root = _directory(projects_root)
        for forbidden in (Path(self.service.state), Path(self.service.root) / 'artifacts',
                          Path(self.service.root) / 'tools/local_agent/vendor'):
            if root.is_relative_to(forbidden) or forbidden.is_relative_to(root):
                raise ValueError('不能将工作台私有数据或运行目录登记为聊天来源。')
        with ExitStack() as source_hold:
            chain = _directories(source_hold, root)
            with self._database(owner) as (_, db, _, scope):
                root_key = _digest(['session-import-root-v1', scope, self.device_id, provider, _norm(root), chain[-1][1]])
                db.execute('BEGIN IMMEDIATE')
                old = db.execute('SELECT * FROM roots WHERE root_key=?', (root_key,)).fetchone()
                grant_id = old['grant_id'] if old and old['active'] and old['chain'] == _json(chain) else uuid.uuid4().hex
                db.execute('INSERT OR REPLACE INTO roots VALUES (?,?,?,?,?,?,1)',
                           (root_key, provider, str(root), self.device_id, _json(chain), grant_id))
                db.commit()
                return {'grant_id': grant_id, 'provider': provider, 'path': str(root), 'owner_scope': scope}

    def revoke(self, owner, grant_id):
        with self._database(owner) as (_, db, _, _):
            db.execute('BEGIN IMMEDIATE')
            self._grant(db, grant_id)
            db.execute('UPDATE roots SET active=0 WHERE grant_id=?', (grant_id,))
            db.commit()

    def check_authorization(self, owner, grant_id):
        """Check current authority for history/admission without scanning sources."""
        with self._database(owner) as (_, db, _, scope), ExitStack() as held:
            grant = self._grant(db, grant_id)
            root = self._root(grant, held)
            return {'owner_scope': scope, 'grant_id': grant_id, 'provider': grant['provider'], 'path': str(root)}

    def _grant(self, db, grant_id):
        if not isinstance(grant_id, str) or not _GRANT.fullmatch(grant_id):
            raise ValueError('聊天来源授权无效。')
        row = db.execute('SELECT * FROM roots WHERE grant_id=? AND active=1 AND device=?',
                         (grant_id, self.device_id)).fetchone()
        if row is None:
            raise PermissionError('聊天来源尚未授权，或授权已经撤销。')
        return dict(row)

    def _root(self, grant, held):
        root = _directory(grant['path'])
        if _directories(held, root) != json.loads(grant['chain']):
            raise WorkspaceConflict('已授权的聊天来源目录发生变化，请重新选择。')
        return root

    def discover(self, owner, grant_id):
        """Return file candidates; the admitted native parser decides eligibility."""
        return self._discover(owner, grant_id)

    def discover_recent(self, owner, grant_id, journal):
        """Ordinary settings: metadata first, 30 days / 50 candidates, current owner only."""
        if journal.ledger is not self.service.manager(owner).ledger:
            raise PermissionError('导入历史不属于当前用户。')
        return self._discover(owner, grant_id, history=journal.history())

    def _discover(self, owner, grant_id, *, history=None):
        with self._database(owner) as (_, db, _, scope), ExitStack() as held:
            grant = self._grant(db, grant_id)
            root = self._root(grant, held)
            paths, unavailable = [], []
            pinned_directories = {root}
            published, pending, observed = {}, set(), {}
            skipped, pending_count = 0, 0
            if history is not None:
                for batch in history:  # Journal returns newest batches first.
                    if batch['provider'] != grant['provider']:
                        continue
                    for operation in reversed(batch['operations']):
                        key = operation['source_key']
                        if operation['state'] in ('ready','submitted','accepted','unknown','received','unpublished'):
                            pending.add(key)
                        elif operation['state'] == 'published' and key not in published:
                            content_hash = (operation.get('preparation') or {}).get('source_sha256')
                            if isinstance(content_hash,str) and _SHA.fullmatch(content_hash):
                                published[key] = (operation['revision'],content_hash)
                observed = {row['source_id']:(row['revision'],row['sha256'])
                            for row in db.execute('SELECT * FROM preview_observations')}

            def entries(directory):
                try:
                    with ExitStack() as pins:
                        if history is None:
                            _directories(pins, directory)
                        else:
                            # The granted root and ancestors are already held.
                            # Retain each discovered child once, including its
                            # parents, instead of reopening the whole chain for
                            # every Cursor transcript directory.
                            current = root
                            for part in directory.relative_to(root).parts:
                                current = current / part
                                if current not in pinned_directories:
                                    held.enter_context(_directory_grant(current))
                                    pinned_directories.add(current)
                        with os.scandir(directory) as rows:
                            found = []
                            for row in rows:
                                info = row.stat(follow_symlinks=False)
                                if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                                    unavailable.append(row.name)
                                else:
                                    found.append((Path(row.path), info))
                            return found
                except (OSError, ValueError):
                    unavailable.append(directory.name)
                    return []

            for project, info in entries(root):
                if not stat.S_ISDIR(info.st_mode):
                    continue
                if grant['provider'] == 'claude-code':
                    paths.extend((path,info) for path,info in entries(project)
                                 if stat.S_ISREG(info.st_mode) and path.suffix == '.jsonl')
                else:
                    transcripts = project / 'agent-transcripts'
                    if not transcripts.exists() and not transcripts.is_symlink():
                        continue
                    directories = [transcripts]
                    while directories:
                        for path, info in entries(directories.pop()):
                            if stat.S_ISDIR(info.st_mode) and path.name != 'subagents':
                                directories.append(path)
                            elif stat.S_ISREG(info.st_mode) and path.suffix == '.jsonl':
                                paths.append((path,info))
            candidates = []
            cutoff = int(time.time()) - 30*24*60*60
            for path, info in paths:
                # Windows DirEntry.stat may omit the volume/file identity. Match
                # the lstat identity used by the actual protected-file capture.
                try:
                    info = path.lstat()
                    if not stat.S_ISREG(info.st_mode) or getattr(info,'st_file_attributes',0) & 0x400:
                        raise ValueError('聊天来源不是普通文件。')
                except (OSError,ValueError):
                    unavailable.append(path.name)
                    continue
                relative = path.relative_to(root).as_posix()
                _relative(relative, grant['provider'])
                source_id = _digest(['session-import-source-v1', grant['root_key'], _norm(relative)])
                if history is not None:
                    if info.st_mtime_ns < 0 or info.st_mtime_ns > 2**63-1 or info.st_mtime_ns//1_000_000_000 < cutoff:
                        continue
                    if source_id in pending:
                        pending_count += 1
                        continue
                    prior = published.get(source_id)
                    if prior is not None:
                        revision = _digest([source_id,dict(identity=file_identity(info),size=info.st_size,sha256=prior[1])])
                        if revision == prior[0] or observed.get(source_id) == (revision,prior[1]):
                            skipped += 1
                            continue
                candidates.append((path,relative,source_id,info.st_mtime_ns))
            if history is not None:
                # Native recent heap keeps greatest mtimes, then lexically smallest
                # paths at equal timestamps. Empty/invalid files still take a slot.
                candidates = heapq.nsmallest(50,candidates,key=lambda row:(-row[3],str(row[0])))
            else:
                candidates.sort(key=lambda row:_norm(row[0]))
            items = []
            refreshed = []
            for path, relative, source_id, _ in candidates:
                try:
                    with ExitStack() as pin:
                        capture = _capture(path, pin)
                except (OSError, ValueError):
                    unavailable.append(relative)
                    continue
                revision = _digest([source_id,capture])
                prior = published.get(source_id)
                if prior is not None and capture['sha256'] == prior[1]:
                    # Native refresh_current_source remembers a new mtime for
                    # identical imported bytes. Keep only that observation here;
                    # the published receipt and stable native input stay intact.
                    refreshed.append((source_id,revision,prior[1]))
                    skipped += 1
                    continue
                items.append({'source_id': source_id, 'provider': grant['provider'], 'relative_path': relative,
                              'revision': revision, **capture})
            # A concurrent revoke must win over this discovery, even after IO.
            db.execute('BEGIN IMMEDIATE')
            self._grant(db, grant_id)
            db.executemany('INSERT OR REPLACE INTO preview_observations VALUES (?,?,?)',refreshed)
            for item in items:
                db.execute('INSERT OR REPLACE INTO sources VALUES (?,?,?)',
                           (item['source_id'], grant['root_key'], item['relative_path']))
            db.commit()
            result = {'owner_scope': scope, 'grant_id': grant_id, 'items': items, 'unavailable_count': len(unavailable)}
            if history is not None:
                result.update(pending_count=pending_count,already_imported_count=skipped)
            return result

    @contextmanager
    def pin_preview(self, owner, grant_id, source_id, revision):
        """Hold the exact authorized original for read-only parsing, without copying its text."""
        with self.preview_scope(owner,grant_id) as capture:
            yield capture(source_id,revision)

    @contextmanager
    def preview_scope(self, owner, grant_id):
        """Pin one authorized root and retain each requested source through the batch."""
        with self._database(owner) as (base, db, held, scope):
            grant = self._grant(db, grant_id)
            root = self._root(grant, held)
            def capture(source_id, revision):
                if any(not isinstance(value,str) or not _SHA.fullmatch(value) for value in (source_id,revision)):
                    raise ValueError('聊天来源或版本标识无效。')
                row=db.execute('SELECT * FROM sources WHERE source_id=? AND root_key=?',
                               (source_id,grant['root_key'])).fetchone()
                if row is None:
                    raise PermissionError('所选聊天不属于当前用户的已授权来源。')
                relative=_relative(row['relative_path'],grant['provider'])
                if _digest(['session-import-source-v1',grant['root_key'],_norm(relative)])!=source_id:
                    raise ValueError('聊天来源登记已改变。')
                path=root.joinpath(*relative.parts)
                exact=_capture(path,held)
                if _digest([source_id,exact])!=revision:
                    raise WorkspaceConflict('聊天来源在检测后发生变化，请重新检测。')
                return {'owner_scope':scope,'grant_id':grant_id,'source_id':source_id,
                        'provider':grant['provider'],'revision':revision,'path':str(path),**exact,
                        'source_key':str(base/'snapshots'/source_id/'session.jsonl')}
            yield capture

    @contextmanager
    def pin_existing_snapshot(self, owner, grant_id, source_id, revision, proof):
        """Read a submitted operation's exact snapshot; never refresh it from the source."""
        if any(not isinstance(value, str) or not _SHA.fullmatch(value) for value in (source_id, revision)):
            raise ValueError('聊天来源或版本标识无效。')
        with self._database(owner) as (base, db, held, scope):
            grant = self._grant(db, grant_id)
            self._root(grant, held)
            row = db.execute('SELECT * FROM sources WHERE source_id=? AND root_key=?',
                             (source_id, grant['root_key'])).fetchone()
            if row is None:
                raise PermissionError('所选聊天不属于当前用户的已授权来源。')
            relative = _relative(row['relative_path'], grant['provider'])
            if (_digest(['session-import-source-v1', grant['root_key'], _norm(relative)]) != source_id
                    or proof['source_id'] != source_id or proof['source_revision'] != revision
                    or proof['grant_id'] != grant_id or proof['provider_id'] != grant['provider']):
                raise WorkspaceConflict('原导入快照的来源归属已变化。')
            destination = base / 'snapshots' / source_id
            snapshot = destination / 'session.jsonl'
            parent_chain = _directories(held, destination)
            parent = {'path': str(destination), 'identity': [int(value) for value in parent_chain[-1][1]]}
            exact = _capture(snapshot, held)
            if proof['snapshot_parent'] != parent or proof['snapshot'] != {'path':str(snapshot), **exact}:
                raise WorkspaceConflict('原导入快照已变化，未读取原生回执。')
            yield {'schema_version':1, 'owner_scope':scope, 'grant_id':grant_id,
                   'source_id':source_id, 'source_key':source_id, 'provider':grant['provider'],
                   'revision':revision, 'relative_path':row['relative_path'],
                   'path':str(snapshot), **exact, 'parent':parent}

    @contextmanager
    def pin_snapshot(self, owner, grant_id, source_id, revision):
        """Yield one stable immutable .jsonl input; retain this context through native exit.

        source_id is independent of file bytes/inode and grant generation. Changed
        bytes require a fresh discovery revision. A live snapshot cannot be replaced
        on Windows; another operation must wait/retry after its owning process exits.
        """
        if any(not isinstance(value, str) or not _SHA.fullmatch(value) for value in (source_id, revision)):
            raise ValueError('聊天来源或版本标识无效。')
        with self._database(owner) as (base, db, held, scope):
            db.execute('BEGIN IMMEDIATE')
            grant = self._grant(db, grant_id)
            row = db.execute('SELECT * FROM sources WHERE source_id=? AND root_key=?',
                             (source_id, grant['root_key'])).fetchone()
            if row is None:
                raise PermissionError('所选聊天不属于当前用户的已授权来源。')
            with ExitStack() as source_hold:
                root = self._root(grant, source_hold)
                relative = _relative(row['relative_path'], grant['provider'])
                expected_id = _digest(['session-import-source-v1', grant['root_key'], _norm(relative)])
                if expected_id != source_id:
                    raise ValueError('聊天来源登记已改变。')
                destination = base / 'snapshots' / source_id
                parent_chain = _directories(held, destination, create=True)
                snapshot = destination / 'session.jsonl'
                temporary = destination / (uuid.uuid4().hex + '.tmp')
                try:
                    with temporary.open('xb') as output:
                        capture = _capture(root.joinpath(*relative.parts), source_hold, output)
                        output.flush()
                        os.fsync(output.fileno())
                    if _digest([source_id, capture]) != revision:
                        raise SourceRevisionChanged('聊天来源在确认后发生变化，请重新检测并选择。')
                    same = False
                    if snapshot.exists() or snapshot.is_symlink():
                        with ExitStack() as previous:
                            same = _capture(snapshot, previous)['sha256'] == capture['sha256']
                    if not same:
                        os.replace(temporary, snapshot)
                    exact = _capture(snapshot, held)
                    if exact['sha256'] != capture['sha256'] or exact['size'] != capture['size']:
                        raise WorkspaceConflict('聊天快照发生变化，未启动导入。')
                finally:
                    temporary.unlink(missing_ok=True)
            db.commit()
            yield {'schema_version': 1, 'owner_scope': scope, 'grant_id': grant_id,
                   'source_id': source_id, 'source_key': source_id, 'provider': grant['provider'],
                   'revision': revision, 'relative_path': row['relative_path'],
                   'path': str(snapshot), **exact,
                   'parent': {'path': str(destination), 'identity': [int(value) for value in parent_chain[-1][1]]}}
