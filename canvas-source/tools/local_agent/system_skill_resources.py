"""Publish verified export bytes, not skill discovery or execution authority.

The caller must obtain expected identities from its trusted native host. A JSON
result alone cannot prove which executable produced it. The native/host enforces
the complete JSONL envelope limit; this helper also bounds the decoded result.
"""
from contextlib import ExitStack
import base64
import binascii
import copy
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import struct
import threading
import uuid

from .artifact_access import file_identity, local_io_path, open_registered_file, validate_local_artifact
from .file_open_with import _directory_grant, _directory_identity
from .native_startup_clock import local_preparation
from .skill_roots import SkillRoots


MAX_FILES = 1024
MAX_BYTES = 2 * 1024 * 1024
MAX_RESULT_BYTES = 4 * 1024 * 1024
_HASH = re.compile(r'[0-9a-f]{64}\Z')
_LOCK = threading.RLock()  # Cooperative in-process publishers; rename also refuses external winners.


class SystemResourceError(ValueError):
    pass


def _fail():
    raise SystemResourceError('系统技能资源内容或身份无效。')


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _hash(value):
    return isinstance(value, str) and _HASH.fullmatch(value) is not None


def _relative(value):
    if (not isinstance(value, str) or not value or '\\' in value
            or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in value)):
        _fail()
    parts = value.split('/')
    if any(not part or part in ('.', '..') or any(char in part for char in ':<>"|?*')
           or part.endswith((' ', '.')) or PureWindowsPath(part).is_reserved() for part in parts):
        _fail()
    value.encode('utf-8')  # Reject surrogate code points before filesystem work.
    return parts


def _export(value, owner_scope, candidate_sha256, capability_id):
    fields = {'schema_version', 'resource_kind', 'capability_id', 'owner_scope', 'candidate_sha256',
              'tree_sha256', 'file_count', 'total_bytes', 'files'}
    if (not _hash(owner_scope) or not _hash(candidate_sha256)
            or not isinstance(capability_id, str) or not 1 <= len(capability_id.encode('utf-8')) <= 128
            or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in capability_id)
            or type(value) is not dict or set(value) != fields
            or type(value['schema_version']) is not int or value['schema_version'] != 1
            or value['resource_kind'] != 'embedded_system' or value['owner_scope'] != owner_scope
            or value['candidate_sha256'] != candidate_sha256 or value['capability_id'] != capability_id
            or not _hash(value['tree_sha256']) or type(value['file_count']) is not int
            or not 0 <= value['file_count'] <= MAX_FILES or type(value['total_bytes']) is not int
            or not 0 <= value['total_bytes'] <= MAX_BYTES or type(value['files']) is not list
            or len(value['files']) != value['file_count'] or len(_json(value)) > MAX_RESULT_BYTES):
        _fail()
    result, manifest, nodes, previous, total = {}, [], {}, None, 0
    for row in value['files']:
        if (type(row) is not dict or set(row) != {'path', 'size', 'sha256', 'bytes_base64'}
                or type(row['size']) is not int or not 0 <= row['size'] <= MAX_BYTES
                or not _hash(row['sha256']) or not isinstance(row['bytes_base64'], str)):
            _fail()
        parts = _relative(row['path'])
        encoded = row['path'].encode('utf-8')
        if previous is not None and previous >= encoded:
            _fail()
        previous = encoded
        for index in range(1, len(parts) + 1):
            name = '/'.join(parts[:index])
            key = name.casefold()
            node = (name, 'file' if index == len(parts) else 'directory')
            if key in nodes and nodes[key] != node:
                _fail()
            nodes[key] = node
        try:
            raw = base64.b64decode(row['bytes_base64'], validate=True)
        except (ValueError, binascii.Error):
            _fail()
        if (base64.b64encode(raw).decode('ascii') != row['bytes_base64']
                or len(raw) != row['size'] or _sha(raw) != row['sha256']):
            _fail()
        total += len(raw)
        if total > MAX_BYTES:
            _fail()
        result[row['path']] = raw
        manifest.append({key: row[key] for key in ('path', 'size', 'sha256')})
    digest = hashlib.sha256(b'890-embedded-system-v1\0' + struct.pack('>IQ', len(manifest), total))
    for row in manifest:
        path = row['path'].encode('utf-8')
        digest.update(struct.pack('>I', len(path)) + path + struct.pack('>Q', row['size']) + bytes.fromhex(row['sha256']))
    if total != value['total_bytes'] or digest.hexdigest() != value['tree_sha256']:
        _fail()
    return result, dict(schema_version=1, kind='system_skill_resource_tree', owner_scope=owner_scope,
        candidate_sha256=candidate_sha256, tree_sha256=value['tree_sha256'], file_count=len(manifest),
        total_bytes=total, files=manifest)


def _write(path, raw):
    with local_io_path(path).open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def _read(pins, path, limit):
    checked = validate_local_artifact(path)
    identity = file_identity(local_io_path(checked).stat())
    stream = pins.enter_context(open_registered_file(checked, identity))
    raw = stream.read(limit + 1)
    if len(raw) > limit:
        _fail()
    return raw, identity


def _directories(files):
    names = {'files'}
    for name in files:
        parts = ('files/' + name).split('/')
        names.update('/'.join(parts[:i]) for i in range(1, len(parts)))
    return sorted(names, key=lambda name: (name.count('/'), name.encode('utf-8')))


def _inventory(path, files):
    """List only expected directories; never recurse into an unexpected link."""
    dirs = _directories(files)
    expected = {'receipt.json', *dirs, *('files/' + name for name in files)}
    actual = set()
    for name in ['', *dirs]:
        with os.scandir(local_io_path(path / name)) as entries:
            actual.update((name + '/' if name else '') + entry.name for entry in entries)
    if actual != expected:
        _fail()


def _verify(path, files, expected, pins, *, identity=None):
    current = pins.enter_context(_directory_grant(path))
    if identity is not None and current != identity:
        _fail()
    for name in _directories(files):
        pins.enter_context(_directory_grant(path / name))
    raw, _ = _read(pins, path / 'receipt.json', MAX_RESULT_BYTES)
    receipt = json.loads(raw)
    if (type(receipt) is not dict or set(receipt) != set(expected) | {'identity', 'file_identities'}
            or any(receipt.get(key) != value for key, value in expected.items())
            or receipt['identity'] != list(current) or type(receipt['file_identities']) is not dict
            or set(receipt['file_identities']) != set(files) or _json(receipt) != raw):
        _fail()
    for name, content in files.items():
        actual, details = _read(pins, path / 'files' / name, len(content))
        if actual != content or details != receipt['file_identities'][name]:
            _fail()
    _inventory(path, files)
    return receipt


def _rename(source, target):
    # This publisher relies on Windows rename's no-overwrite contract. os.rename
    # on POSIX can replace an empty directory, so do not silently fall back there.
    if os.name != 'nt':
        raise SystemResourceError('系统技能资源发布需要 Windows 原子目录重命名。')
    os.rename(local_io_path(source), local_io_path(target))


def _cleanup(stage, identity):
    try:
        current = _directory_identity(stage)
    except FileNotFoundError:
        return
    if current != identity:
        _fail()  # Never remove a replacement or another operation's directory.
    shutil.rmtree(local_io_path(stage, recursive=True))


class PublishedResources:
    """Pins exact files until close; directory pins are not a read-only ACL."""
    def __init__(self, path, receipt, pins):
        self.files_root = path / 'files'
        self._receipt, self._pins = receipt, pins

    @property
    def receipt(self):
        return copy.deepcopy(self._receipt)

    def close(self):
        self._pins.close()  # Published resources persist after this lease ends.

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def publish(service, owner, export_result, *, expected_owner_scope, expected_candidate_sha256, expected_capability_id,
            startup_budget=None):
    """Only backend-owned arguments are valid; no release/provenance is inferred."""
    directory, owner_scope = SkillRoots(service)._owner(owner)
    if owner_scope != expected_owner_scope:
        _fail()
    try:
        files, expected = _export(export_result, owner_scope, expected_candidate_sha256, expected_capability_id)
    except (ValueError, TypeError, KeyError, UnicodeError, OverflowError):
        _fail()
    with _LOCK, local_preparation(startup_budget):
        pins, staging_pins = ExitStack(), ExitStack()
        stage, stage_identity = None, None
        try:
            parent = directory / 'system-skill-resources' / expected_candidate_sha256
            for path in (*reversed(parent.parents), parent):
                try:
                    local_io_path(path).lstat()
                except FileNotFoundError:
                    local_io_path(path).mkdir()  # An intervening create is a conflict, not adopted ownership.
                pins.enter_context(_directory_grant(path))
            target = parent / expected['tree_sha256']
            try:
                local_io_path(target).lstat()
            except FileNotFoundError:
                stage = parent / ('.staging-' + uuid.uuid4().hex)
                local_io_path(stage).mkdir()
                stage_identity = staging_pins.enter_context(_directory_grant(stage))
                for name in _directories(files):
                    path = stage / name
                    local_io_path(path).mkdir()
                    staging_pins.enter_context(_directory_grant(path))
                identities = {}
                for name, raw in files.items():
                    path = stage / 'files' / name
                    _write(path, raw)
                    identities[name] = file_identity(local_io_path(path).stat())
                receipt = dict(expected, identity=list(stage_identity), file_identities=identities)
                _write(stage / 'receipt.json', _json(receipt))
                _verify(stage, files, expected, staging_pins, identity=stage_identity)
                staging_pins.close()  # Windows child pins would deny the rename.
                try:
                    _rename(stage, target)
                except OSError:
                    # A winning publisher or lost rename ACK is recoverable only
                    # by validating the complete deterministic destination.
                    local_io_path(target).lstat()
                own_rename = not local_io_path(stage).exists()
                receipt = _verify(target, files, expected, pins,
                    identity=stage_identity if own_rename else None)
                _cleanup(stage, stage_identity)
                stage = None
            else:
                receipt = _verify(target, files, expected, pins)
            return PublishedResources(target, receipt, pins.pop_all())
        finally:
            staging_pins.close()
            try:
                if stage is not None:
                    _cleanup(stage, stage_identity)
            finally:
                pins.close()
