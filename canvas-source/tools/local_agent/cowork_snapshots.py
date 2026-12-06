"""Durable, owner-authorized Cowork inputs. This module never creates a native thread."""
import base64
import binascii
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import PurePosixPath
import re

from .artifact_access import file_identity, open_registered_file
from .cowork_sources import CoworkPreview
from .session_import_sources import _directories, _GRANT, _json, _SHA
from .workspace import WorkspaceConflict


_FILE = re.compile(r'(?:input\.json|inputs/[0-9]{4}\.jsonl?|media/[0-9a-f]{64}\.bin)\Z')


def _check(cancel):
    if cancel is not None and cancel.is_set():
        raise InterruptedError('Cowork 快照操作已取消。')


def _converted(source):
    media, messages = {}, []
    for message in source['messages']:
        content = []
        for block in message['content']:
            if block['type'] == 'text':
                content.append(dict(block))
                continue
            header, separator, encoded = block['data_url'].partition(';base64,')
            if not separator or not header.startswith('data:image/'):
                raise ValueError('Cowork 图片格式无法核对。')
            try:
                raw = base64.b64decode(encoded, validate=True)
            except (ValueError, binascii.Error):
                raise ValueError('Cowork 图片内容无法核对。') from None
            digest = hashlib.sha256(raw).hexdigest()
            name = 'media/' + digest + '.bin'
            media[name] = raw
            content.append(dict(type='image', mime_type=header[5:], path=name, sha256=digest, size=len(raw)))
        messages.append(dict(role=message['role'], timestamp_ms=message['timestampMs'], content=content))
    document = dict(schema_version=1, provider='claude-cowork', source_id=source['source_id'],
                    source_revision=source['revision'], title=source['title'], workspace_kind=source['workspace_kind'],
                    source_project=source['source_project'], source_cwd=source['source_cwd'], messages=messages)
    return document, media


class CoworkSnapshots:
    def __init__(self, sources):
        self.sources = sources

    @contextmanager
    def _database(self, owner):
        with self.sources._database(owner) as value:
            value[1].execute('''CREATE TABLE IF NOT EXISTS cowork_snapshots (
                operation_id TEXT PRIMARY KEY, owner_scope TEXT NOT NULL, device TEXT NOT NULL,
                grant_id TEXT NOT NULL, source_id TEXT NOT NULL, revision TEXT NOT NULL,
                state TEXT NOT NULL, proof TEXT)''')
            value[1].commit()
            yield value

    def _operation(self, db, scope, operation_id, grant_id):
        if any(not isinstance(value, str) or not _GRANT.fullmatch(value) for value in (operation_id, grant_id)):
            raise ValueError('Cowork 快照操作标识无效。')
        row = db.execute('SELECT * FROM cowork_snapshots WHERE operation_id=?', (operation_id,)).fetchone()
        if row is None:
            raise KeyError(operation_id)
        if (row['owner_scope'] != scope or row['device'] != self.sources.device_id or row['grant_id'] != grant_id):
            raise PermissionError('Cowork 快照不属于当前用户、设备或授权。')
        return dict(row)

    def prepare(self, owner, operation_id, grant_id, source_id, revision, *, cancel_event=None):
        """Confirm exactly a detected revision, once. Existing success never rereads the source."""
        _check(cancel_event)
        if any(not isinstance(v, str) or not _GRANT.fullmatch(v) for v in (operation_id, grant_id)):
            raise ValueError('Cowork 快照操作标识无效。')
        if any(not isinstance(v, str) or not _SHA.fullmatch(v) for v in (source_id, revision)):
            raise ValueError('Cowork 来源或版本无效。')
        with self._database(owner) as (_, db, _, scope):
            db.execute('BEGIN IMMEDIATE')
            self.sources._grant(db, grant_id)
            prior = db.execute('SELECT 1 FROM cowork_snapshots WHERE operation_id=?', (operation_id,)).fetchone()
            if prior:
                row = self._operation(db, scope, operation_id, grant_id)
                if row['source_id'] != source_id or row['revision'] != revision:
                    raise WorkspaceConflict('此快照请求已用于另一份来源或内容。')
                db.commit()
            else:
                db.execute('INSERT INTO cowork_snapshots VALUES(?,?,?,?,?,?,?,NULL)',
                           (operation_id, scope, self.sources.device_id, grant_id, source_id, revision, 'creating'))
                db.commit()
        if prior:
            return self.recover(owner, operation_id, grant_id, cancel_event=cancel_event)

        # A crash before the final SQLite commit leaves an explicitly incomplete
        # record. Recovery never rebuilds that input from a changed source.
        with self.sources.pin_preview(owner, grant_id, source_id, revision, cancel_event=cancel_event,
                                      sealing_operation=operation_id) as source:
            document, media = _converted(source)
            with self._database(owner) as (base, db, held, scope):
                root = base / 'cowork-snapshots' / operation_id
                if root.exists() or root.is_symlink():
                    raise WorkspaceConflict('Cowork 快照目录已存在，未覆盖原文件。')
                chain = _directories(held, root, create=True)
                document['original_inputs'] = []
                payloads = {}
                for index, (proof, raw) in enumerate(zip(source['inputs'], source['raw_inputs'])):
                    name = 'inputs/' + format(index, '04d') + ('.jsonl' if proof.get('transcript') else '.json')
                    payloads[name] = raw
                    document['original_inputs'].append(dict(path=name, source=proof))
                payloads.update(media)
                payloads['input.json'] = _json(document).encode('utf-8')
                files = []
                for name, raw in sorted(payloads.items()):
                    _check(cancel_event)
                    path = root.joinpath(*PurePosixPath(name).parts)
                    _directories(held, path.parent, create=True)
                    with path.open('xb') as output:
                        output.write(raw)
                        output.flush()
                        os.fsync(output.fileno())
                    identity = file_identity(path.lstat())
                    handle = held.enter_context(open_registered_file(path, identity))
                    if handle.read() != raw:
                        raise WorkspaceConflict('Cowork 快照写入后未能核对。')
                    files.append(dict(path=name, identity=identity, sha256=hashlib.sha256(raw).hexdigest(), size=len(raw)))
                proof = dict(schema_version=1, operation_id=operation_id, owner_scope=scope,
                             device=self.sources.device_id, grant_id=grant_id, source_id=source_id,
                             revision=revision, root_identity=chain[-1][1], files=files,
                             message_count=len(document['messages']), media_count=len(media))
                _check(cancel_event)
                db.execute('BEGIN IMMEDIATE')
                self.sources._grant(db, grant_id)
                row = self._operation(db, scope, operation_id, grant_id)
                if row['state'] != 'creating':
                    raise WorkspaceConflict('Cowork 快照状态已变化。')
                db.execute("UPDATE cowork_snapshots SET state='prepared',proof=? WHERE operation_id=?", (_json(proof), operation_id))
                db.commit()
        return self.recover(owner, operation_id, grant_id, cancel_event=cancel_event)

    @contextmanager
    def pin_existing(self, owner, operation_id, grant_id, *, cancel_event=None):
        """Read-only original snapshot recovery: authorize roots, never reopen external files."""
        _check(cancel_event)
        with self._database(owner) as (base, db, held, scope):
            self.sources._grant(db, grant_id, held)
            row = self._operation(db, scope, operation_id, grant_id)
            if row['state'] != 'prepared' or row['proof'] is None:
                raise WorkspaceConflict('原快照尚未完整固定；请重新检测并明确确认新的操作。')
            proof = json.loads(row['proof'])
            binding = dict(schema_version=1, operation_id=operation_id, owner_scope=scope,
                           device=self.sources.device_id, grant_id=grant_id, source_id=row['source_id'], revision=row['revision'])
            if any(proof.get(k) != v for k, v in binding.items()):
                raise WorkspaceConflict('Cowork 快照归属发生变化。')
            root = base / 'cowork-snapshots' / operation_id
            if _directories(held, root)[-1][1] != proof['root_identity']:
                raise WorkspaceConflict('Cowork 快照目录发生变化。')
            contents = {}
            for item in proof['files']:
                _check(cancel_event)
                name = item['path']
                if not isinstance(name, str) or not _FILE.fullmatch(name) or name in contents:
                    raise WorkspaceConflict('Cowork 快照文件清单无效。')
                path = root.joinpath(*PurePosixPath(name).parts)
                _directories(held, path.parent)
                source = held.enter_context(open_registered_file(path, item['identity']))
                raw = source.read(item['size'] + 1)
                if len(raw) != item['size'] or hashlib.sha256(raw).hexdigest() != item['sha256']:
                    raise WorkspaceConflict('Cowork 原快照内容发生变化。')
                contents[name] = raw
            document = json.loads(contents['input.json'])
            if (document.get('schema_version') != 1 or document.get('provider') != 'claude-cowork'
                    or document.get('source_id') != row['source_id'] or document.get('source_revision') != row['revision']
                    or len(document['messages']) != proof['message_count']):
                raise WorkspaceConflict('Cowork 转换输入与原操作不一致。')
            for message in document['messages']:
                for block in message['content']:
                    if block['type'] == 'image':
                        raw = contents[block['path']]
                        if len(raw) != block['size'] or hashlib.sha256(raw).hexdigest() != block['sha256']:
                            raise WorkspaceConflict('Cowork 图片与消息引用不一致。')
            self.sources._grant(db, grant_id)
            _check(cancel_event)
            yield dict(proof=proof, root=str(root), input_path=str(root/'input.json'), document=document, contents=contents)
            self.sources._grant(db, grant_id)
            _check(cancel_event)

    def recover(self, owner, operation_id, grant_id, *, cancel_event=None):
        with self.pin_existing(owner, operation_id, grant_id, cancel_event=cancel_event) as exact:
            proof = exact['proof']
            return dict(state='prepared', **{key:proof[key] for key in
                        ('operation_id', 'source_id', 'revision', 'message_count', 'media_count')})


class CoworkSnapshotService(CoworkPreview):
    def __init__(self, sources):
        super().__init__(sources)
        self.snapshots = CoworkSnapshots(sources)

    def prepare(self, owner, operation_id, grant_id, source_id, revision, *, cancel_event=None):
        return self.run(self.snapshots.prepare, owner, operation_id, grant_id, source_id, revision, cancel_event=cancel_event)

    def recover(self, owner, operation_id, grant_id, *, cancel_event=None):
        return self.run(self.snapshots.recover, owner, operation_id, grant_id, cancel_event=cancel_event)
