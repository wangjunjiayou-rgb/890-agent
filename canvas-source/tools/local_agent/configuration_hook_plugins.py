"""Owner PluginStore evidence with separate Command/MCP purposes; no Hook JSON parser."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re

from .plugins import _NATIVE_MANIFESTS, _directory_identity, _metadata_file, _plain
from .skill_plugin_admission import formats
from .workspace import WorkspaceConflict

_HASH = re.compile(r'[0-9a-f]{64}\Z')
_LIMIT = 256 * 1024


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _sha(value):
    return hashlib.sha256(value.encode('utf8')).hexdigest()


def _require(value):
    if not value:
        raise ValueError('插件 Hooks 来源证明不完整或已改变，请重新读取配置。')


def _directory(path):
    path = _plain(path)
    try:
        path.stat()
    except FileNotFoundError:
        ancestor = path.parent
        while True:
            try:
                ancestor.stat()
                break
            except FileNotFoundError:
                ancestor = ancestor.parent
        return dict(path=str(path), exists=False, identity=None,
            absence=dict(ancestor=str(ancestor), identity=_directory_identity(ancestor),
                         missing=list(path.relative_to(ancestor).parts)))
    return dict(path=str(path), exists=True, identity=_directory_identity(path))


def _file(root, relative, files, *, manifest=False):
    proof, raw = _metadata_file(root / relative, optional=True)
    if raw is None:
        _require(relative not in files)
    else:
        _require(len(raw) <= _LIMIT and files.get(relative) == proof['sha256'])
        if manifest:
            proof = {**proof, 'content': raw.decode('utf8')}
    return proof


def capture(service, owner):
    """Read the existing complete owner inventory and exact native source slots."""
    store = service.plugins(owner)
    source = store.metadata_snapshot()
    enabled = formats(source, owner)
    owner_root = Path(source['registry']['path']).parent
    _require(owner_root == Path(service.directory(owner)).absolute()
             and Path(source['registry']['path']) == owner_root / 'plugins.json')
    packages = []
    for row in source['plugins']:
        if not row['enabled']:
            continue
        plugin_id = row['id']
        _require(plugin_id not in ('.', '..') and Path(plugin_id).name == plugin_id
                 and not any(char in plugin_id for char in ('/', '\\', ':', '\0')))
        root, files = Path(row['package']['root']), row['package']['files']
        packages.append(dict(plugin_id=plugin_id, format=enabled[plugin_id],
            manifests=[_file(root, name, files, manifest=True) for name in _NATIVE_MANIFESTS],
            default_hooks=_file(root, 'hooks/hooks.json', files),
            data_root=_directory(owner_root / 'plugin-data' / plugin_id)))
    # A concurrent install/update cannot publish a mixed registry/package capture.
    if store.metadata_snapshot() != source:
        raise WorkspaceConflict('插件安装或文件在捕获期间已改变，请重新读取配置。')
    for row, package in zip((row for row in source['plugins'] if row['enabled']), packages):
        root, files = Path(row['package']['root']), row['package']['files']
        _require(package['manifests'] == [_file(root, name, files, manifest=True) for name in _NATIVE_MANIFESTS]
                 and package['default_hooks'] == _file(root, 'hooks/hooks.json', files)
                 and package['data_root'] == _directory(owner_root / 'plugin-data' / row['id']))
    source = deepcopy(source)
    revision = source.pop('fingerprint')
    source_json = _json(source)
    _require(revision == _sha(source_json))
    snapshot = dict(source_json=source_json, plugin_revision=revision, packages=packages)
    snapshot['fingerprint'] = _sha(_json(snapshot))
    validate_snapshot(snapshot, owner)
    return snapshot


def validate_snapshot(snapshot, owner):
    """Validate captured inventory/proof structure without opening or parsing Hooks."""
    _require(type(snapshot) is dict and set(snapshot) == {'source_json', 'plugin_revision', 'packages', 'fingerprint'})
    _require(isinstance(snapshot['source_json'], str) and len(snapshot['source_json'].encode('utf8')) <= 16 * 1024 * 1024
             and snapshot['plugin_revision'] == _sha(snapshot['source_json']))
    source = json.loads(snapshot['source_json'])
    _require(_json(source) == snapshot['source_json'] and 'fingerprint' not in source)
    source['fingerprint'] = snapshot['plugin_revision']
    enabled = formats(source, owner)
    body = {key: value for key, value in snapshot.items() if key != 'fingerprint'}
    _require(snapshot['fingerprint'] == _sha(_json(body)))
    rows = [row for row in source['plugins'] if row['enabled']]
    packages = snapshot['packages']
    _require(type(packages) is list and len(packages) == len(rows) <= 256)
    registry = Path(source['registry']['path'])
    _require(registry.is_absolute() and registry.name == 'plugins.json' and registry.parent.name == owner)
    for row, package in zip(rows, packages):
        _require(type(package) is dict and set(package) == {'plugin_id', 'format', 'manifests', 'default_hooks', 'data_root'}
                 and package['plugin_id'] == row['id'] and package['format'] == enabled[row['id']])
        root, files = Path(row['package']['root']), row['package']['files']
        _require(type(package['manifests']) is list and len(package['manifests']) == len(_NATIVE_MANIFESTS))
        for name, proof in [*zip(_NATIVE_MANIFESTS, package['manifests']), ('hooks/hooks.json', package['default_hooks'])]:
            _require(type(proof) is dict and proof['path'] == str(root / name) and type(proof['exists']) is bool)
            if proof['exists']:
                _require(files.get(name) == proof['sha256'] and type(proof['bytes']) is int and 0 <= proof['bytes'] <= _LIMIT
                         and isinstance(proof['identity'], list) and isinstance(proof['parent_identity'], list))
                if name in _NATIVE_MANIFESTS:
                    _require(isinstance(proof['content'], str) and _sha(proof['content']) == proof['sha256'])
            else:
                _require(name not in files and proof['identity'] is None and proof['sha256'] is None
                         and proof['absence']['missing'] and 'content' not in proof)
        data = package['data_root']
        _require(data['path'] == str(registry.parent / 'plugin-data' / row['id']) and type(data['exists']) is bool)
        _require(isinstance(data['identity'], list) if data['exists'] else
                 data['identity'] is None and bool(data['absence']['missing']))
    return source


def receipt(snapshot, *, owner, owner_scope, source_revision, candidate_sha256):
    validate_snapshot(snapshot, owner)
    _require(isinstance(candidate_sha256, str) and _HASH.fullmatch(candidate_sha256))
    return dict(version=1, kind='owner_plugin_command_hooks', owner_scope=owner_scope,
        source_revision=source_revision, candidate_sha256=candidate_sha256,
        plugin_revision=snapshot['plugin_revision'], source_json=snapshot['source_json'],
        packages=deepcopy(snapshot['packages']))


def validate_receipt(value, parent):
    _require(type(value) is dict and set(value) == {'version', 'kind', 'owner_scope', 'source_revision',
        'candidate_sha256', 'plugin_revision', 'source_json', 'packages'})
    _require(type(value['version']) is int and value['version'] == 1 and value['kind'] == 'owner_plugin_command_hooks'
             and value['owner_scope'] == parent['owner_scope'] and value['source_revision'] == parent['source_revision']
             and isinstance(value['candidate_sha256'], str) and _HASH.fullmatch(value['candidate_sha256']))
    source = json.loads(value['source_json'])
    from .configuration_hooks import owner_scope
    _require(owner_scope(source['owner']) == parent['owner_scope'])
    snapshot = {key: value[key] for key in ('plugin_revision', 'source_json', 'packages')}
    snapshot['fingerprint'] = _sha(_json(snapshot))
    validate_snapshot(snapshot, source['owner'])


def mcp_receipt(snapshot, *, owner, owner_scope, source_revision, candidate_sha256):
    value = receipt(snapshot, owner=owner, owner_scope=owner_scope,
        source_revision=source_revision, candidate_sha256=candidate_sha256)
    value['kind'] = 'owner_plugin_mcp_hooks'
    return value


def validate_mcp_receipt(value, parent):
    _require(type(value) is dict and value.get('kind') == 'owner_plugin_mcp_hooks')
    evidence = {**value, 'kind': 'owner_plugin_command_hooks'}
    commands = parent.get('plugin_commands')
    _require(commands is None or commands == evidence)
    try:
        validate_receipt(evidence, parent)
    except (KeyError, TypeError, AttributeError, json.JSONDecodeError):
        raise ValueError('插件 MCP Hooks 来源证明无效。') from None


def permits_mcp(hook, admission):
    value = admission.get('plugin_mcp')
    if admission.get('version') not in (7, 8, 9) or value is None:
        return False
    validate_mcp_receipt(value, admission)
    return _permits_package(hook, value)


def native_packages(snapshot):
    return any(package['format'] == 'native_manifest' for package in snapshot['packages'])


def permits(hook, admission):
    """Native rows must match this exact package ID and hash-listed source file."""
    return _permits_package(hook, admission.get('plugin_commands'))


def _permits_package(hook, value):
    if value is None or hook.get('source') != 'plugin' or hook.get('isManaged') is not False:
        return False
    source = json.loads(value['source_json'])
    rows = {row['id']: row for row in source['plugins'] if row['enabled']}
    for package in value['packages']:
        plugin_id = package['plugin_id']
        if package['format'] != 'native_manifest' or hook.get('pluginId') != plugin_id + '@890-owner':
            continue
        row = rows[plugin_id]
        root, files = Path(row['package']['root']), row['package']['files']
        # Includes manifest-inline definitions and default/explicit file definitions.
        return hook.get('sourcePath') in {str(root / name) for name in files}
    return False
