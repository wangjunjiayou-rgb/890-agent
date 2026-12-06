"""Explicit owner/device grants and immutable-input Cowork preview.

No home discovery or import mutation is exposed here. Source project paths are
metadata, never authority to access a workspace. The host must bind a destination
separately before a future native import.
"""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import math
import ntpath
import os
from pathlib import PurePosixPath
import stat
import threading
import time
import uuid

from .artifact_access import file_identity, open_registered_file
from .cowork_messages import (MANIFEST_BYTES, TRANSCRIPT_BYTES, SESSION_BYTES, CoworkLimitError,
                              content_digest, merge, parse, timestamp)
from . import cowork_source_matching
from .file_open_with import _directory_grant
from .session_import_journal import SessionImportJournal
from .session_import_sources import SessionImportSources, _digest, _json, _SHA, _GRANT
from .workspace import WorkspaceConflict


_PROVIDER = 'claude-cowork'
_RESERVED = frozenset(('spaces.json', 'scheduled-tasks.json', 'artifacts.json', 'mcp.json',
    'mcp-servers.json', 'plugins.json', 'plugins-mcp-skills.json', 'skills.json', 'agents.json',
    'cowork_settings.json', 'cowork_account_settings.json', 'cowork-clientdata-cache.json',
    'cowork-gb-cache.json', 'remote-session-spaces.json'))


def _folders(value):
    return isinstance(value,list) and all(isinstance(item,str) or isinstance(item,dict)
        and isinstance(item.get('path'),str) for item in value)


def _manifest(value):
    """Validate the original optional known fields; unrelated cache data is not a chat."""
    if not isinstance(value, dict):return False
    if any(key in value and not isinstance(value[key], str) for key in ('sessionId','id')):return False
    if any(value.get(key) is not None and not isinstance(value[key], str)
           for key in ('spaceId','cliSessionId','cwd','title','scheduledTaskId')):return False
    def valid_time(item):
        if item is None or isinstance(item,str):return True
        if type(item) not in (int,float):return False
        try:return math.isfinite(item)
        except OverflowError:return False
    if any(not valid_time(value.get(key)) for key in ('createdAt','updatedAt','lastActivityAt')):return False
    if 'userSelectedFolders' in value:
        if not _folders(value['userSelectedFolders']):return False
    if 'fsDetectedFiles' in value:
        files=value['fsDetectedFiles']
        if not isinstance(files,list) or any(not (isinstance(item,dict)
                and isinstance(item.get('fileName'),str) and isinstance(item.get('hostPath'),str)
                and valid_time(item.get('timestamp'))) for item in files):return False
    return True


def _spaces(value):
    rows=value.get('spaces') if isinstance(value,dict) else value
    if not isinstance(rows,list):raise ValueError('无效的 Cowork 空间描述。')
    for row in rows:
        if (not isinstance(row,dict) or not isinstance(row.get('id'),str)
                or any(key in row and not isinstance(row[key],str) for key in ('instructions','name','title'))
                or any(key in row and not _folders(row[key]) for key in ('folders','userSelectedFolders'))):
            raise ValueError('无效的 Cowork 空间字段。')
    return rows


def windows_roots(profile, local_appdata=None, appdata=None):
    """Pure path construction for the host; does not probe any real directories."""
    if not isinstance(profile, str) or not ntpath.isabs(profile):
        raise ValueError('本机用户资料路径无效。')
    local = local_appdata if isinstance(local_appdata, str) and ntpath.isabs(local_appdata) else ntpath.join(profile, 'AppData', 'Local')
    roaming = appdata if isinstance(appdata, str) and ntpath.isabs(appdata) else ntpath.join(profile, 'AppData', 'Roaming')
    return [ntpath.join(local, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude'),
            ntpath.join(roaming, 'Claude')]


class _CoworkGrants(SessionImportSources):
    providers = frozenset((_PROVIDER,))


class _Reader:
    def __init__(self, roots, held, cancel):
        self.roots, self.held, self.cancel = roots, held, cancel
        self.deadline, self.entries = time.monotonic() + 10, 0
        self.manifests, self.manifest_bytes, self.transcript_bytes = 0, 0, 0
        self.pinned = set(roots.values())

    def check(self):
        if self.cancel is not None and self.cancel.is_set():
            raise InterruptedError('Cowork 聊天检查已取消。')
        if (time.monotonic() > self.deadline or self.entries > 20000 or self.manifests > 2000
                or self.manifest_bytes > 32 * 1024 * 1024 or self.transcript_bytes > 64 * 1024 * 1024):
            raise CoworkLimitError()

    def directory(self, root_id, relative):
        self.check()
        if relative.is_absolute():
            raise ValueError('Cowork 来源路径必须相对于授权目录。')
        root = self.roots[root_id]
        current = root
        for part in relative.parts:
            if part in ('', '.', '..') or ':' in part or '\\' in part:
                raise ValueError('Cowork 来源路径无效。')
            current = current / part
            if current not in self.pinned:
                self.held.enter_context(_directory_grant(current))
                self.pinned.add(current)
        return current

    def entries_at(self, root_id, relative, *, sort=True):
        try:
            directory = self.directory(root_id, relative)
        except FileNotFoundError:
            return []
        found = []
        with os.scandir(directory) as entries:
            for entry in entries:
                self.entries += 1
                self.check()
                info = entry.stat(follow_symlinks=False)
                # Never traverse junctions or symbolic links, including files.
                if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                    continue
                found.append((relative / entry.name, info))
        return sorted(found, key=lambda item:item[0].as_posix().casefold()) if sort else found

    def read(self, root_id, relative, maximum):
        self.check()
        if not relative.name or any(c in relative.name for c in ('\\', ':')):
            raise ValueError('Cowork 来源文件名无效。')
        path = self.directory(root_id, relative.parent) / relative.name
        identity = file_identity(path.lstat())
        if identity['st_size'] > maximum:
            raise CoworkLimitError()
        source = self.held.enter_context(open_registered_file(path, identity))
        raw = source.read(maximum + 1)
        if len(raw) > maximum:
            raise CoworkLimitError()
        if file_identity(os.fstat(source.fileno())) != identity or len(raw) != identity['st_size']:
            raise WorkspaceConflict('Cowork 来源在读取时发生变化，请重新检测。')
        if maximum == MANIFEST_BYTES:
            self.manifest_bytes += len(raw)
        else:
            self.transcript_bytes += len(raw)
        self.check()
        record = dict(root_id=root_id, relative_path=relative.as_posix(), identity=identity,
                      size=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        return raw, record

    def document(self, root_id, relative):
        self.manifests += 1
        raw, proof = self.read(root_id, relative, MANIFEST_BYTES)
        return json.loads(raw.decode('utf-8')), proof


class CoworkSources:
    def __init__(self, service, *, device_id):
        self.service, self.device_id = service, device_id
        self.grants = _CoworkGrants(service, device_id=device_id)

    @contextmanager
    def _database(self, owner):
        with self.grants._database(owner) as value:
            _, db, _, _ = value
            db.executescript('''
                CREATE TABLE IF NOT EXISTS cowork_grants (
                    grant_id TEXT PRIMARY KEY, group_key TEXT NOT NULL, roots TEXT NOT NULL, active INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS cowork_source_offers (
                    source_id TEXT NOT NULL, group_key TEXT NOT NULL, revision TEXT NOT NULL, record TEXT NOT NULL,
                    PRIMARY KEY(source_id, group_key));
            ''')
            yield value

    def authorize(self, owner, roots):
        """Host-only selected roots. There is deliberately no HTTP grant-by-path route."""
        if not isinstance(roots, (list, tuple)) or not 1 <= len(roots) <= 2:
            raise ValueError('请选择 Cowork 的本机缓存目录。')
        registered = [self.grants.authorize(owner, _PROVIDER, root) for root in roots]
        with self._database(owner) as (_, db, _, scope):
            rows = [self.grants._grant(db, item['grant_id']) for item in registered]
            if len({row['root_key'] for row in rows}) != len(rows):
                raise ValueError('Cowork 来源目录重复。')
            keys = sorted(row['root_key'] for row in rows)
            group = _digest(['cowork-roots-v1', scope, self.device_id, keys])
            members = _json([row['grant_id'] for row in rows])
            db.execute('BEGIN IMMEDIATE')
            old = db.execute('SELECT * FROM cowork_grants WHERE group_key=? AND active=1 AND roots=?', (group, members)).fetchone()
            grant = old['grant_id'] if old else uuid.uuid4().hex
            db.execute('INSERT OR REPLACE INTO cowork_grants VALUES(?,?,?,1)', (grant, group, members))
            db.commit()
            return dict(grant_id=grant, provider=_PROVIDER)

    def _grant(self, db, grant_id, held=None):
        if not isinstance(grant_id, str) or not _GRANT.fullmatch(grant_id):
            raise ValueError('Cowork 来源授权无效。')
        group = db.execute('SELECT * FROM cowork_grants WHERE grant_id=? AND active=1', (grant_id,)).fetchone()
        if group is None:
            raise PermissionError('Cowork 来源未授权或已撤销。')
        roots = {}
        for member in json.loads(group['roots']):
            row = self.grants._grant(db, member)
            if row['provider'] != _PROVIDER:
                raise PermissionError('Cowork 来源授权不匹配。')
            if held is not None:
                roots[row['root_key']] = self.grants._root(row, held)
        return dict(group), roots

    def revoke(self, owner, grant_id):
        with self._database(owner) as (_, db, _, _):
            db.execute('BEGIN IMMEDIATE')
            self._grant(db, grant_id)
            db.execute('UPDATE cowork_grants SET active=0 WHERE grant_id=?', (grant_id,))
            db.commit()

    def check_authorization(self, owner, grant_id):
        with self._database(owner) as (_, db, held, _):
            self._grant(db, grant_id, held)

    def _source_id(self, scope, identity):
        return _digest(['cowork-source-v2', scope, self.device_id, identity])

    def _history(self, owner, db, scope, *, sealing=None):
        journal = SessionImportJournal(self.service.manager(owner).ledger, self.device_id)
        query = """SELECT DISTINCT op.source_key, op.state
            FROM external_chat_operations op JOIN external_chat_batches b USING(device,request_id)
            WHERE op.device=? AND b.provider=? AND op.state IN
            ('published','ready','submitted','accepted','unknown','received','unpublished')"""
        params = (self.device_id, _PROVIDER)
        if sealing is not None:
            query += " AND NOT (op.state='ready' AND op.id=? AND b.grant_id=? AND op.source_key=? AND op.revision=?)"
            params += sealing
        with journal.ledger._transaction() as history:
            operations = history.execute(query, params).fetchall()
        published, pending = set(), set()
        legacy = operations and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cowork_sources'").fetchone()
        for key, state in operations:
            seen = published if state == 'published' else pending
            seen.add(key)
            if legacy:
                row = db.execute('SELECT group_key,record FROM cowork_sources WHERE source_id=?', (key,)).fetchone()
                if row:
                    identity = json.loads(row['record'])['source_identity']
                    if key == _digest(['cowork-source-v1', scope, self.device_id, row['group_key'], identity]):
                        seen.add(self._source_id(scope, identity))
        return published, pending

    def discover(self, owner, grant_id, *, cancel_event=None):
        with self._database(owner) as (_, db, held, scope):
            group, roots = self._grant(db, grant_id, held)
            reader = _Reader(roots, held, cancel_event)
            accounts = {}
            for root_id in roots:
                for account, info in reader.entries_at(root_id, PurePosixPath('local-agent-mode-sessions')):
                    if not stat.S_ISDIR(info.st_mode):
                        continue
                    for org, info in reader.entries_at(root_id, account):
                        if stat.S_ISDIR(info.st_mode):
                            key = (account.name.casefold(), org.name.casefold())
                            accounts.setdefault(key, []).append((root_id, org))
            candidates, unavailable = {}, 0
            for account, locations in accounts.items():
                spaces, space_proofs = {}, []
                manifests = []
                for root_id, org in locations:
                    try:
                        value, proof = reader.document(root_id, org / 'spaces.json')
                        for row in _spaces(value):
                            spaces.setdefault(row['id'], row)
                        space_proofs.append(proof)
                    except FileNotFoundError:
                        pass
                    except (ValueError, OSError):
                        unavailable += 1
                for source_order, (root_id, org) in enumerate(locations):
                    for directory in (org, org / 'agent'):
                        for relative, info in reader.entries_at(root_id, directory):
                            if not stat.S_ISREG(info.st_mode) or relative.suffix != '.json' or relative.name in _RESERVED:
                                continue
                            try:
                                manifest, proof = reader.document(root_id, relative)
                                if not _manifest(manifest):continue
                                session = manifest.get('sessionId', manifest.get('id', relative.stem))
                                manifests.append((source_order, relative.as_posix(), root_id, session, manifest, proof))
                            except json.JSONDecodeError:
                                continue
                            except (ValueError, OSError):
                                unavailable += 1
                merged = {}
                for _, name, root_id, session, manifest, proof in sorted(manifests, key=lambda row:row[:2]):
                    item = merged.setdefault(session, dict(inputs=list(space_proofs), locations=[], folders=[],
                        spaceId=None, title=None, cwd=None, activity=None))
                    for key in ('spaceId','title','cwd'):
                        if item[key] is None:item[key] = manifest.get(key)
                    if item['activity'] is None:
                        item['activity'] = timestamp(next((manifest[key] for key in ('lastActivityAt','updatedAt','createdAt')
                                                           if manifest.get(key) is not None), None))
                    item['folders'].extend(x if isinstance(x,str) else x['path'] for x in manifest.get('userSelectedFolders', []))
                    item['inputs'].append(proof)
                    item['locations'].append((root_id, PurePosixPath(name).with_suffix(''), manifest.get('cliSessionId')))
                targets = cowork_source_matching.targets(spaces, roots.values(), reader.check)
                unavailable += targets[2]
                for session, item in merged.items():
                    for kind, target in cowork_source_matching.routes(item, session, targets, roots):
                        identity = [account, session, [kind, target]]
                        source_id = self._source_id(scope, identity)
                        candidates[source_id] = dict(source_id=source_id, session_id=session,
                            source_project=target if kind=='project' else None,
                            workspace_kind='project' if kind=='project' else 'projectless', title=item['title'] or '',
                            inputs=list(item['inputs']),locations=item['locations'],activity=item['activity'],
                            source_cwd=item['cwd'],source_identity=identity,route_group=(account,session))
            published, pending = self._history(owner, db, scope)
            result, imported, old, pending_count, attempted = [], 0, 0, 0, 0
            cutoff = int(time.time() * 1000) - 30 * 86400000
            ordered = sorted(candidates.values(), key=lambda row:-(row['activity'] or 0))
            routed = set()
            for item in ordered:
                reader.check()
                route_group = item.pop('route_group')
                if route_group in routed:
                    continue
                if item['source_id'] in published:
                    imported += 1
                    continue
                routed.add(route_group)
                if item['source_id'] in pending:
                    pending_count += 1
                    continue
                if item['activity'] is not None and item['activity'] < cutoff:
                    old += 1
                    continue
                if len(result) == 50:
                    break
                attempted += 1
                if attempted > 500:
                    break
                try:
                    locations = item.pop('locations')
                    cli_ids = list(dict.fromkeys(cli for _, _, cli in locations if isinstance(cli, str) and cli))
                    storage_dirs = list(dict.fromkeys((root_id, storage) for root_id, storage, _ in locations))
                    matching = {cli + '.jsonl':[] for cli in cli_ids}
                    if cli_ids:
                        for root_id, storage in storage_dirs:
                            for suffix in ('transcripts', 'projects'):
                                stack = [iter(reader.entries_at(root_id, storage / '.claude' / suffix, sort=False))]
                                while stack:
                                    entry = next(stack[-1], None)
                                    if entry is None:
                                        stack.pop()
                                        continue
                                    path, info = entry
                                    if stat.S_ISDIR(info.st_mode):
                                        stack.append(iter(reader.entries_at(root_id, path, sort=False)))
                                    elif stat.S_ISREG(info.st_mode) and path.name in matching:
                                        matching[path.name].append((root_id, path))
                    # Stock collects every mirror first, then orders matches by the manifest
                    # CLI IDs. A match anywhere excludes audit fallback everywhere.
                    paths = [path for cli in cli_ids for path in matching[cli + '.jsonl']]
                    if not paths:
                        paths = [(root_id, storage / 'audit.jsonl') for root_id, storage in storage_dirs]
                    total, transcripts = 0, []
                    for root_id, path in dict.fromkeys(paths):
                        try:
                            raw, proof = reader.read(root_id, path, TRANSCRIPT_BYTES)
                        except FileNotFoundError:
                            continue
                        total += len(raw)
                        if total >= SESSION_BYTES:
                            raise CoworkLimitError()
                        transcripts.append(parse(raw))
                        item['inputs'].append(dict(proof, transcript=True))
                    messages = merge(transcripts)
                    if not messages:
                        raise ValueError('缺少可读取的聊天记录。')
                    inputs = {(_json(p['root_id']), p['relative_path']):p for p in item.pop('inputs')}
                    item.update(inputs=list(inputs.values()),
                                message_count=len(messages), content_sha256=content_digest(messages),
                                last_activity_ms=item.pop('activity'))
                    revision = _digest([item['source_id'], item['inputs']])
                    item['revision'] = revision
                    result.append(item)
                except (ValueError, OSError):
                    unavailable += 1
            reader.check()
            db.execute('BEGIN IMMEDIATE')
            self._grant(db, grant_id)  # A concurrent revoke wins before publication.
            for item in result:
                db.execute('INSERT OR REPLACE INTO cowork_source_offers VALUES(?,?,?,?)',
                           (item['source_id'], group['group_key'], item['revision'], _json(item)))
            db.commit()
            return dict(grant_id=grant_id, provider=_PROVIDER, items=[self.public(item) for item in result],
                        unavailable_count=unavailable, already_imported_count=imported, older_count=old, pending_count=pending_count)

    @staticmethod
    def public(item):
        # Source paths, source cwd and full message content stay private.
        return {key:item[key] for key in ('source_id', 'revision', 'title', 'workspace_kind', 'message_count', 'last_activity_ms')}

    def selection_metadata(self, owner, grant_id, items):
        """Host-only routing for an exact detected selection; never read source content."""
        if not isinstance(items,list) or not items:
            raise ValueError('请选择已检测到的 Cowork 聊天。')
        result = {}
        with self._database(owner) as (_, db, held, scope):
            group, _ = self._grant(db, grant_id, held)
            for item in items:
                if (not isinstance(item,dict) or set(item)!={'source_id','revision'}
                        or any(not isinstance(value,str) or not _SHA.fullmatch(value) for value in item.values())
                        or item['source_id'] in result):
                    raise ValueError('Cowork 聊天选择无效。')
                row = db.execute('SELECT revision,record FROM cowork_source_offers WHERE source_id=? AND group_key=?',
                                 (item['source_id'],group['group_key'])).fetchone()
                if row is None or row['revision']!=item['revision']:
                    raise WorkspaceConflict('Cowork 选择已变化，请重新检测。')
                record = json.loads(row['record'])
                if (record['source_id']!=item['source_id'] or record['revision']!=item['revision']
                        or self._source_id(scope,record['source_identity'])!=item['source_id']):
                    raise WorkspaceConflict('Cowork 来源身份登记已变化。')
                result[item['source_id']] = {key:record[key] for key in ('workspace_kind','source_project')}
            self._grant(db,grant_id)
        return result

    @contextmanager
    def pin_preview(self, owner, grant_id, source_id, revision, *, cancel_event=None, sealing_operation=None):
        if any(not isinstance(value, str) or not _SHA.fullmatch(value) for value in (source_id, revision)):
            raise ValueError('Cowork 来源或版本无效。')
        with self._database(owner) as (_, db, held, scope):
            group, roots = self._grant(db, grant_id, held)
            params = (source_id, group['group_key'])
            row = db.execute('SELECT * FROM cowork_source_offers WHERE source_id=? AND group_key=?', params).fetchone()
            legacy = False
            if row is None and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cowork_sources'").fetchone():
                row = db.execute('SELECT * FROM cowork_sources WHERE source_id=? AND group_key=?', params).fetchone()
                legacy = row is not None
            if row is None:
                raise PermissionError('所选聊天不属于当前已授权来源。')
            if row['revision'] != revision:
                raise WorkspaceConflict('Cowork 预览已更新，请重新检测。')
            item = json.loads(row['record'])
            identity = item['source_identity']
            expected = (_digest(['cowork-source-v1', scope, self.device_id, group['group_key'], identity])
                        if legacy else self._source_id(scope, identity))
            if source_id != expected or item['source_id'] != source_id:
                raise WorkspaceConflict('Cowork 来源身份登记已变化。')
            reader = _Reader(roots, held, cancel_event)
            transcripts, total, raw_inputs = [], 0, []
            for proof in item['inputs']:
                raw, actual = reader.read(proof['root_id'], PurePosixPath(proof['relative_path']),
                                          TRANSCRIPT_BYTES if proof.get('transcript') else MANIFEST_BYTES)
                if actual != {key:value for key, value in proof.items() if key != 'transcript'}:
                    raise WorkspaceConflict('Cowork 来源在检测后发生变化，请重新检测。')
                raw_inputs.append(raw)
                if proof.get('transcript'):
                    total += len(raw)
                    if total >= SESSION_BYTES:
                        raise CoworkLimitError()
                    transcripts.append(parse(raw))
            if _digest([source_id, item['inputs']]) != revision:
                raise WorkspaceConflict('Cowork 来源登记已变化。')
            messages = merge(transcripts)
            if content_digest(messages) != item['content_sha256']:
                raise WorkspaceConflict('Cowork 消息内容已变化。')
            self._grant(db, grant_id)
            sealing = (sealing_operation, grant_id, source_id, revision) if sealing_operation is not None else None
            published, pending = self._history(owner, db, scope, sealing=sealing)
            canonical = self._source_id(scope, identity)
            if canonical in published or canonical in pending:
                raise WorkspaceConflict('此 Cowork 聊天已经导入或仍待核对。')
            yield dict(item, owner_scope=scope, grant_id=grant_id, provider=_PROVIDER, messages=messages, raw_inputs=raw_inputs)
            reader.check()
            self._grant(db, grant_id)


class CoworkPreview:
    """Per-service admission fence. A stopped service cannot admit late workers."""
    def __init__(self, sources):
        self.sources, self.stop = sources, threading.Event()
        self.condition, self.active = threading.Condition(), 0

    def detect(self, owner, grant_id, *, cancel_event=None):
        return self.run(self.sources.discover, owner, grant_id, cancel_event=cancel_event)

    def run(self, function, *args, cancel_event=None):
        with self.condition:
            if self.stop.is_set():
                raise RuntimeError('Cowork 预览服务正在关闭。')
            self.active += 1
        class Cancel:
            def is_set(inner):
                return self.stop.is_set() or cancel_event is not None and cancel_event.is_set()
        try:
            return function(*args, cancel_event=Cancel())
        finally:
            with self.condition:
                self.active -= 1
                self.condition.notify_all()

    def close(self):
        with self.condition:
            self.stop.set()
            if not self.condition.wait_for(lambda:not self.active, timeout=30):
                raise RuntimeError('Cowork 预览读取尚未结束。')
