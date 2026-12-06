"""Private installed-plugin skill receipts; directory grants are not installation."""
import hashlib
import json
from pathlib import Path, PurePosixPath
import re

from .plugins import _NATIVE_MANIFESTS


ADAPTER = '0.157.1 host skill adapter; native plugins remain separately controlled'
_HASH = re.compile(r'[0-9a-f]{64}')


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def _require(value):
    if not value:
        raise ValueError('插件安装准入证据不完整或与当前技能捕获不一致。')


def _object(pairs):
    result = {}
    for key, value in pairs:
        _require(key not in result)
        result[key] = value
    return result


def _document(text, proof, *, optional=False):
    if text is None:
        _require(optional and proof['exists'] is False and proof['sha256'] is None)
        return None
    _require(isinstance(text, str) and proof['exists'] is True and _sha(text.encode('utf-8')) == proof['sha256'])
    value = json.loads(text, object_pairs_hook=_object)
    _require(isinstance(value, dict))
    return value


def _relative(value):
    _require(isinstance(value, str) and value and '\\' not in value and ':' not in value)
    path = PurePosixPath(value)
    _require(not path.is_absolute() and str(path) == value and all(part not in ('.', '..') for part in path.parts))
    return value


def formats(source, owner):
    """Check complete owner state before deriving only its enabled package formats."""
    try:
        _require(source['schema_version'] == 1 and source['owner'] == owner)
        value = dict(source)
        fingerprint = value.pop('fingerprint')
        _require(fingerprint == _sha(_json(value)))
        documents = source['documents']
        _require(set(documents) == {'registry', 'catalog', 'manifests'})
        registry = _document(documents['registry'], source['registry'], optional=True)
        registry = registry if registry is not None else {'schema_version': 1, 'installed': {}}
        catalog = _document(documents['catalog'], source['catalog'])
        _require(registry['schema_version'] == 1 and isinstance(registry['installed'], dict)
                 and catalog['schema_version'] == 1 and isinstance(catalog['plugins'], list))
        entries = {entry['id']: entry for entry in catalog['plugins']}
        rows = {row['id']: row for row in source['plugins']}
        _require(len(entries) == len(catalog['plugins']) and len(rows) == len(source['plugins'])
                 and set(rows) == set(registry['installed']))
        manifests, result = {}, {}
        for plugin_id, installed in registry['installed'].items():
            _require(isinstance(plugin_id, str) and plugin_id and isinstance(installed, dict)
                     and type(installed.get('enabled')) is bool
                     and isinstance(installed.get('version'), str) and bool(installed['version']))
            row = rows[plugin_id]
            _require(row['installed'] is True and row['enabled'] is installed['enabled']
                     and row['version'] == installed['version'] and type(row['valid']) is bool
                     and row['included'] is (row['enabled'] and row['valid'])
                     and row['error'] != 'invalid_installation')
            if not row['valid']:
                _require(not row['enabled'])
                continue
            package = row['package']
            manifest = _document(documents['manifests'][plugin_id], package['manifest'])
            manifests[plugin_id] = manifest
            files, root = manifest['files'], Path(package['root'])
            _require(root.is_absolute() and package['manifest']['path'] == str(root / 'manifest.json')
                     and manifest['id'] == plugin_id and manifest['version'] == installed['version']
                     and isinstance(files, dict) and files == package['files'])
            relative = _relative(entries[plugin_id]['versions'][installed['version']])
            _require(root == Path(source['catalog']['path']).parent / relative)
            _require(len({name.casefold() for name in files}) == len(files))
            for name, digest in files.items():
                _relative(name)
                _require(isinstance(digest, str) and _HASH.fullmatch(digest))
            _require(package['sha256'] == _sha(_json({'manifest': package['manifest']['sha256'], 'files': files})))
            skills = manifest['skills']
            _require(isinstance(skills, list) and len({item['id'] for item in skills}) == len(skills))
            expected = []
            for item in skills:
                relative = _relative(item['path'])
                _require(isinstance(item['id'], str) and item['id'] and isinstance(item['name'], str) and item['name']
                         and relative in files and Path(relative).name.casefold() == 'skill.md')
                expected.append({**item, 'relative_path': relative, 'path': str(root / relative), 'sha256': files[relative]})
            _require(_json(expected) == _json(row['skills']))
            if not row['enabled']:
                continue
            _require(row['error'] is None)
            native = row['native']
            if native['manifests']:
                _require(native['status'] == 'requires_native_parser' and native['reason'] == 'native_parse_required')
                for item in native['manifests']:
                    relative = item['relative_path']
                    _require(relative in _NATIVE_MANIFESTS and item['path'] == str(root / relative)
                             and item['sha256'] == files[relative] == _sha(item['content'].encode('utf-8')))
                result[plugin_id] = 'native_manifest'
            else:
                _require(native['status'] == 'incomplete' and native['reason'] == 'native_mapping_missing'
                         and not set(files).intersection(_NATIVE_MANIFESTS)
                         and manifest.get('runtime_compatibility') == ADAPTER)
                result[plugin_id] = '890_host_adapter'
        _require(set(documents['manifests']) == set(manifests))
        return result
    except (KeyError, TypeError, AttributeError, UnicodeError, json.JSONDecodeError):
        raise ValueError('插件安装准入证据不完整或与当前技能捕获不一致。') from None


def _source_packages(raw, snapshot, owner):
    """Shared source validation; the caller separately binds its authority envelope."""
    roots = [root for root in snapshot['roots'] if root['category'] == 'plugins' or root.get('plugin') is not None]
    _require(type(raw) is bytes)
    source = json.loads(raw, object_pairs_hook=_object)
    enabled = formats(source, owner)
    _require(source['fingerprint'] == snapshot['plugin_revision'])
    rows = {row['id']: row for row in source['plugins']}
    packages, seen, admitted = [], set(), set()
    for root in roots:
        plugin = root.get('plugin')
        _require(root['category'] == 'plugins' and isinstance(plugin, dict))
        plugin_id = plugin['plugin_id']
        _require(plugin_id in enabled and root['id'] not in seen)
        package = rows[plugin_id]['package']
        _require(root['authority'] == dict(kind='verified_plugin', id=plugin_id, revision=package['sha256'])
                 and root['logical_path'] == root['canonical_path'] == package['root']
                 and root['presence'] == 'present'
                 and root['identity'] == dict(zip(('device', 'file_id'), package['identity']))
                 and root['discovery_mode'] == 'native_manifest'
                 and plugin == dict(plugin_id=plugin_id, remote_plugin_id=None, namespace=None,
                                    plugin_root=package['root'], package_revision=package['sha256']))
        seen.add(root['id'])
        admitted.add(plugin_id)
        packages.append(dict(root_id=root['id'], plugin_id=plugin_id, format=enabled[plugin_id]))
    _require(admitted == set(enabled))
    for context in snapshot['contexts']:
        _require(seen.issubset(context['ordered_root_ids']))
    source.pop('fingerprint')
    source_json = _json(source).decode('utf-8')
    return source_json, packages


def receipt(capture, snapshot, *, owner, owner_scope, candidate_sha256, configuration_descriptor_sha256):
    """Bind complete source evidence to every original package root, before hydration."""
    _require('plugin_admission' not in snapshot)
    if capture._plugin_admission_bytes is None:
        _require(not any(root['category'] == 'plugins' or root.get('plugin') is not None for root in snapshot['roots']))
        return None
    source_json, packages = _source_packages(capture._plugin_admission_bytes, snapshot, owner)
    return _json(dict(schema_version=1, kind='owner_plugin_admission', owner_scope=owner_scope,
        candidate_sha256=candidate_sha256, configuration_descriptor_sha256=configuration_descriptor_sha256,
        plugin_revision=snapshot['plugin_revision'], source_json=source_json, packages=packages))


def metadata_receipt(capture, snapshot, *, owner):
    """A public catalog proof cannot grant execution or replace an attempt receipt."""
    _require('plugin_metadata' not in snapshot and 'plugin_admission' not in snapshot)
    if capture._plugin_metadata_bytes is None:
        return None  # Preserve the old metadata-only, unproven native catalog.
    _require(snapshot == capture.snapshot)
    source_json, packages = _source_packages(capture._plugin_metadata_bytes, snapshot, owner)
    return _json(dict(schema_version=1, kind='owner_plugin_metadata', owner_scope=snapshot['scope']['owner_scope'],
        candidate_sha256=snapshot['candidate_sha256'], snapshot_sha256=capture.snapshot_sha256,
        plugin_revision=snapshot['plugin_revision'], source_json=source_json, packages=packages))
