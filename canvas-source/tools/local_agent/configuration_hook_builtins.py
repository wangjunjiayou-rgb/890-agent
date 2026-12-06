"""Exact shipped builtin declarations, independent of ready resource grants.

No Hook parser or transport lives here. Native v9 validates the captured bytes,
pins their files and applies its existing builtin allowlist and feature policy.
"""
from copy import deepcopy
import hashlib
from pathlib import Path
import re

from .builtin_browser_hooks import _MANIFESTS, manifest_inventory

_HASH = re.compile(r'[0-9a-f]{64}\Z')
_FIELDS = {'version', 'kind', 'protocol', 'owner_scope', 'source_revision',
           'candidate_sha256', 'manifests'}
_SOURCE_FIELDS = {'plugin_id', 'source_path', 'content', 'content_sha256'}


def validate_receipt(receipt, admission):
    if (type(receipt) is not dict or set(receipt) != _FIELDS
            or type(receipt['version']) is not int or receipt['version'] != 1
            or receipt['kind'] != 'owner_builtin_browser_mcp_hooks'
            or receipt['protocol'] != '890-owned-browser-v1'
            or admission.get('version') != 9 or type(admission.get('version')) is not int
            or 'mcp_tools' not in admission
            or any(not isinstance(receipt[key], str) or not _HASH.fullmatch(receipt[key])
                   for key in ('owner_scope', 'source_revision', 'candidate_sha256'))
            or any(receipt[key] != admission.get(key) for key in ('owner_scope', 'source_revision'))
            or type(receipt['manifests']) is not list or not 1 <= len(receipt['manifests']) <= 3):
        raise ValueError('Invalid independent builtin browser Hook receipt')
    seen = set()
    for row in receipt['manifests']:
        if type(row) is not dict or set(row) != _SOURCE_FIELDS:
            raise ValueError('Invalid captured builtin source fields')
        identity = row['plugin_id']
        if not isinstance(identity, str) or identity not in _MANIFESTS or identity in seen:
            raise ValueError('Unknown or duplicate builtin source identity')
        seen.add(identity)
        path = row['source_path']
        if (not isinstance(path, str) or '\0' in path or not Path(path).is_absolute()
                or '..' in Path(path).parts or path.startswith(('\\\\', '//'))
                or tuple(Path(path).parts[-5:]) != ('tools', 'local_agent', 'builtin_hooks',
                    identity.split('@')[0], 'plugin.json')
                or not isinstance(row['content'], str)
                or row['content_sha256'] != _MANIFESTS[identity]
                or hashlib.sha256(row['content'].encode('utf8')).hexdigest() != _MANIFESTS[identity]):
            raise ValueError('Builtin declaration does not match its exact shipped source')
    return deepcopy(receipt)


def receipt(admission, candidate_sha256):
    sources = manifest_inventory()
    value = dict(version=1, kind='owner_builtin_browser_mcp_hooks', protocol='890-owned-browser-v1',
        owner_scope=admission['owner_scope'], source_revision=admission['source_revision'],
        candidate_sha256=candidate_sha256,
        manifests=[dict(plugin_id=row['plugin_id'], source_path=row['manifest_path'],
            content=row['content'], content_sha256=row['sha256']) for row in sources])
    return validate_receipt(value, admission)


def permits(hook, admission):
    """Call only for rows from native's separate workbenchBuiltinHooks list."""
    value = validate_receipt(admission.get('builtin_mcp'), admission)
    return any(hook.get('pluginId') == row['plugin_id']
        and hook.get('sourcePath') == row['source_path'] for row in value['manifests'])
