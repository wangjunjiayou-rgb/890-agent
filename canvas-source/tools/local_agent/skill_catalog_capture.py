"""Owner-authorized immutable input capture for the metadata-only V7 catalog.

This module neither launches native code nor interprets skill/plugin TOML or YAML.
"""
from __future__ import annotations

from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time
from types import MappingProxyType

from . import configuration_layers as layers
from . import configuration_profile as profiles
from . import skill_catalog_context
from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant
from .plugins import _NATIVE_MANIFESTS
from .skill_roots import SkillRoots
from .workspace import WorkspaceConflict
from .conversation_workspaces import local_record, project_workspace


LIMITS = dict(max_roots=512, max_nodes=20000, max_metadata_bytes=16 * 1024 * 1024,
              max_result_bytes=4 * 1024 * 1024, deadline_ms=30000)
CATEGORIES = ('project_codex', 'repo_agents', 'user_legacy', 'user_agents', 'system', 'admin', 'plugins', 'extra')


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _identity(info):
    return dict(device=str(info.st_dev), file_id=str(info.st_ino))


def _stamp(info):
    return (info.st_dev, info.st_ino, info.st_mode, None if stat.S_ISDIR(info.st_mode) else info.st_size,
            None if stat.S_ISDIR(info.st_mode) else info.st_mtime_ns,
            info.st_nlink, getattr(info, 'st_file_attributes', 0), getattr(info, 'st_reparse_tag', 0))


@dataclass(frozen=True)
class CatalogCapture:
    snapshot_bytes: bytes
    payloads: object
    limits: object
    _verify: object
    _execution_root_ids: tuple[str, ...] | None = None
    _plugin_admission_bytes: bytes | None = None
    _plugin_metadata_bytes: bytes | None = None

    @property
    def snapshot_json(self):
        return self.snapshot_bytes

    def revalidate(self):
        self._verify()

    @property
    def snapshot(self):
        return json.loads(self.snapshot_bytes)

    @property
    def snapshot_sha256(self):
        return _sha(self.snapshot_bytes)


class _Incomplete(Exception):
    def __init__(self, code):
        self.code = code


class _Inventory:
    def __init__(self, limits, stack):
        self.limits, self.stack = limits, stack
        self.deadline = time.monotonic() + limits['deadline_ms'] / 1000
        self.nodes, self.payloads, self.proofs, self.listings, self.file_payloads = {}, {}, {}, {}, {}
        self.absent, self.allowed, self.pinned, self.errors = set(), [], set(), []
        self.root_paths, self.plugin_files = {}, {}
        self.expanded = set()
        self.total = 0

    def check(self):
        if time.monotonic() >= self.deadline:
            raise _Incomplete('TRAVERSAL_LIMIT')

    def error(self, code, root_id=None):
        value = dict(code=code, stage='capture', root_id=root_id, path=None,
                     message='技能目录捕获不完整：' + code, affects_completeness=True)
        if value not in self.errors:
            self.errors.append(value)

    def pin(self, path):
        # This pins identities, not contents, of ancestors of a granted path.
        # No directory listing or metadata-file probe is allowed by pin alone.
        for directory in (*reversed(path.parents), path):
            if directory in self.pinned:
                continue
            try:
                details = directory.lstat()
            except FileNotFoundError:
                self.proofs[directory] = None
                break
            self.stack.enter_context(_directory_grant(directory))
            self.pinned.add(directory)
            self.proofs[directory] = _stamp(details)

    def grant(self, path):
        path = profiles._directory(path)
        self.pin(path)
        if path not in self.allowed:
            self.allowed.append(path)
        return path

    def authorized(self, path):
        return any(path.is_relative_to(root) for root in self.allowed)

    def resolve(self, path, seen=()):
        self.check()
        if not self.authorized(path):
            raise _Incomplete('LINK_OUTSIDE_GRANTS')
        if path in seen or len(seen) > 64:
            raise _Incomplete('UNSUPPORTED_LINK')
        anchor = max((root for root in self.allowed if path.is_relative_to(root)), key=lambda value: len(value.parts))
        chain = []
        for current in (anchor, *(anchor.joinpath(*path.relative_to(anchor).parts[:i]) for i in range(1, len(path.relative_to(anchor).parts) + 1))):
            try:
                info = current.lstat()
            except FileNotFoundError:
                self.proofs[current] = None
                self.absent.add(str(path))
                raise
            self.proofs.setdefault(current, _stamp(info))
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                if os.name == 'nt' and getattr(info, 'st_reparse_tag', 0) not in (0xA000000C, 0xA0000003):
                    raise _Incomplete('UNSUPPORTED_LINK')
                raw = os.readlink(current)
                if raw.startswith('\\\\?\\'):
                    raw = raw[4:]
                target = Path(os.path.abspath(current.parent / raw))
                target = profiles._directory(target)
                if not self.authorized(target):
                    raise _Incomplete('LINK_OUTSIDE_GRANTS')
                resolved, tail = self.resolve(target / path.relative_to(current), (*seen, path))
                chain.append([str(current), list(_stamp(info)), str(target)])
                return resolved, chain + tail
        self.pin(path if stat.S_ISDIR(info.st_mode) else path.parent)
        return path, chain

    def payload(self, raw):
        self.check()
        digest = _sha(raw)
        if digest not in self.payloads:
            if self.total + len(raw) > self.limits['max_metadata_bytes']:
                raise _Incomplete('TRAVERSAL_LIMIT')
            self.payloads[digest] = raw
            self.total += len(raw)
        return digest

    def node(self, logical, root_id, *, recurse=True, plugin=False, visited=(), metadata=True):
        self.check()
        existing = self.nodes.get(str(logical))
        if existing and (not recurse or existing['kind'] != 'directory' or str(logical) in self.expanded):
            return
        if existing is None and len(self.nodes) >= self.limits['max_nodes']:
            raise _Incomplete('TRAVERSAL_LIMIT')
        if not logical.is_relative_to(self.root_paths[root_id]):
            root_id = max((key for key, path in self.root_paths.items() if logical.is_relative_to(path)), key=lambda key: len(self.root_paths[key].parts))
        canonical, chain = self.resolve(logical)
        info = canonical.lstat()
        is_link = bool(chain) and logical != canonical
        kind = 'directory' if stat.S_ISDIR(info.st_mode) else 'file' if stat.S_ISREG(info.st_mode) else None
        if kind is None:
            raise _Incomplete('UNSUPPORTED_RESOURCE')
        record = dict(logical_path=str(logical), canonical_path=str(canonical), kind='symlink' if is_link else kind,
                      identity=_identity(logical.lstat()) if is_link else _identity(info), root_id=root_id,
                      children=[], payload_sha256=None, payload_bytes=None, link_target=str(canonical) if is_link else None,
                      link_chain_revision=_sha(_json(chain)) if is_link else None)
        self.nodes[str(logical)] = record
        if is_link:
            # The native filesystem follows the captured target node, never disk.
            self.node(canonical, root_id, recurse=recurse, plugin=plugin, visited=visited, metadata=metadata)
            return
        if kind == 'file':
            skill_metadata = logical.name.casefold() == 'skill.md' or (logical.name.casefold() == 'openai.yaml' and logical.parent.name.casefold() == 'agents') or logical.name == 'plugin.json'
            if metadata and skill_metadata:
                if info.st_nlink != 1:
                    raise _Incomplete('UNSUPPORTED_LINK')
                package = next((path for path in self.plugin_files if canonical.is_relative_to(path)), None)
                if package is not None and canonical.relative_to(package).as_posix() not in self.plugin_files[package]:
                    raise _Incomplete('UNSUPPORTED_RESOURCE')
                stream = self.stack.enter_context(open_registered_file(canonical, file_identity(info)))
                raw = stream.read(self.limits['max_metadata_bytes'] + 1)
                if _stamp(canonical.lstat()) != _stamp(info):
                    raise WorkspaceConflict('技能元数据在读取期间已改变。')
                record.update(payload_sha256=self.payload(raw), payload_bytes=len(raw))
                self.file_payloads[canonical] = (file_identity(info), record['payload_sha256'])
            return
        children = sorted(canonical.iterdir(), key=lambda path: (path.name.casefold(), path.name))
        record['children'] = [child.name for child in children]
        self.listings[canonical] = record['children']
        identity = (info.st_dev, info.st_ino)
        if identity in visited or not recurse:
            return
        self.expanded.add(str(logical))
        for child in children:
            # Native recursive discovery ignores hidden folders. Plugin manifests
            # may explicitly select them, so package inventories are exhaustive.
            if not plugin and child.name.startswith('.'):
                continue
            try:
                self.node(child, root_id, plugin=plugin, visited=(*visited, identity), metadata=metadata)
            except FileNotFoundError:
                raise WorkspaceConflict('技能目录在枚举期间已改变。') from None

    def probe_manifests(self, directory, root_id, mapping_mode):
        while self.authorized(directory):
            try:
                self.node(directory, root_id, recurse=False)
            except FileNotFoundError:
                pass
            for relative in _NATIVE_MANIFESTS:
                path = directory / relative
                try:
                    self.node(path, root_id, recurse=False)
                except FileNotFoundError:
                    self.absent.add(str(path))
            directory = directory.parent
        if mapping_mode == 'desktop_import':
            self.error('UNAUTHORIZED_ROOT', root_id)

    def probe_markers(self, directory, root_id):
        # Native parses the original CLI flags and chooses marker paths. Capture
        # only bounded stat facts here, never arbitrary repository file content.
        # Missing optional nodes remain unknown to SnapshotFS, not NotFound.
        try:
            self.node(directory, root_id, recurse=False, metadata=False)
            canonical, _ = self.resolve(directory)
            for child in canonical.iterdir():
                info = child.lstat()
                if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                    continue  # Unknown marker links need a later exact probe plan.
                self.node(directory / child.name, root_id, recurse=False, metadata=False)
        except (_Incomplete, OSError, ValueError) as error:
            if isinstance(error, WorkspaceConflict):
                raise

    def verify(self):
        for path, expected in self.proofs.items():
            try:
                current = _stamp(path.lstat())
            except FileNotFoundError:
                current = None
            if current != expected:
                raise WorkspaceConflict('技能目录身份或内容在捕获期间已改变。')
        for path, names in self.listings.items():
            if sorted((item.name for item in path.iterdir()), key=lambda value: (value.casefold(), value)) != names:
                raise WorkspaceConflict('技能目录清单在捕获期间已改变。')
        for path, (identity, digest) in self.file_payloads.items():
            with open_registered_file(path, identity) as stream:
                if _sha(stream.read(self.limits['max_metadata_bytes'] + 1)) != digest:
                    raise WorkspaceConflict('技能元数据内容已改变。')


def _requests(service, owner, project_id, conversation_id):
    for value in (project_id, conversation_id):
        if value is not None and (not isinstance(value, str) or not value or len(value) > 160):
            raise ValueError('技能目录上下文身份无效。')
    store = service.project_store(owner)
    if conversation_id:
        conversation = service.n['load_conversation'](owner, conversation_id)
        managed = (service._project_for_start(store, conversation, project_id)
                   if conversation.get('managed_worktree_binding') else None)
        if managed is not None:
            project_id = managed['id']
        configuration_path = getattr(service, '_chat_configuration_path', None)
        if callable(configuration_path) and configuration_path(owner, conversation_id).is_file():
            retained = skill_catalog_context.capture(service, owner, conversation_id, project_id=project_id)
            return [], 'conversation', retained
        conversation = service.n['load_conversation'](owner, conversation_id)
        if conversation.get('id') != conversation_id:
            raise WorkspaceConflict('聊天技能目录身份不匹配。')
        local_record(conversation)
        current = conversation.get('local_workspace')
        if current:
            retained = skill_catalog_context.capture(service, owner, conversation_id, project_id=project_id)
            return [], 'conversation', retained
        project = managed or service._project_for_start(store, conversation, project_id)
        project_id = (project or {}).get('id')
        if project_id is None:
            raise ValueError('无项目聊天的技能目录上下文尚未接入。')
    records = [store.get(project_id)] if project_id else store.list()
    if len(records) > 64:
        raise ValueError('技能目录最多支持 64 个工作目录；当前所有者范围未被截断。')
    keys = [os.path.normcase(str(Path(service.workdir(record['path'])).resolve())) for record in records]
    if len(keys) != len(set(keys)):
        raise ValueError('技能目录工作区包含重复的规范目录，请先核对注册。')
    for record in records:
        local_record(record)
    return records, 'conversation' if conversation_id else 'project' if project_id else 'owner', None


def _permissions(context, proof, label):
    result = []
    for item in context['grants']:
        result.append(dict(path=item['root'], authority=dict(kind='project', id=item['project_id'], revision=_sha(_json(item)))))
    if not any(item['path'] == context['workdir'] for item in result):
        result.append(dict(path=context['workdir'], authority=dict(kind='execution_context',
            id=_sha(_json([label, proof, context])), revision=_sha(_json([proof, context])))))
    return result


def _retained_config(retained):
    value = retained.snapshot
    permissions = _permissions(value['source_context'], value['proof'], 'source')
    execution = value['execution_context']
    current = _permissions(execution, value['proof'], 'execution') if execution else []
    for item in value['workspace_roots']:
        if not any(permission['path'] == item['path'] for permission in current):
            current.append(dict(path=item['path'], authority=dict(kind='execution_context',
                id=_sha(_json([value['conversation_id'], value['proof'], item])),
                revision=_sha(_json([value['owner'], value['proof'], item])))))
    for item in current:
        if item not in permissions:
            permissions.append(item)
    documents = [dict(id='user' if item['source'] == 'user' else 'project', path=Path(item['path']),
        current={'content': item['content']}, enabled=item['enabled']) for item in value['documents']]
    stamp = {key: value[key] for key in ('reference', 'configuration_revision', 'documents', 'session_flags', 'runtime_base')}
    return dict(documents=documents, stamp=stamp, cwd=value['cwd'], permissions=permissions,
        repository_paths=[item['path'] for item in current], session_flags=value['session_flags'],
        session_base_dir=value['runtime_base'], profile={'revision': _sha(_json([value['profile'],
            [item for item in value['documents'] if item['source'] == 'user']]))})


def _fresh_config(service, owner, record):
    config = layers.capture(service, owner, record['id'] if record else None)
    config['permissions'] = [dict(path=item['root'], authority=dict(kind='project',
        id=item['project_id'], revision=_sha(_json(item)))) for item in config['grants']]
    if record:
        workspace = project_workspace(service, owner, record)
        for item in workspace['roots']:
            if not any(permission['path'] == item['path'] for permission in config['permissions']):
                config['permissions'].append(dict(path=item['path'], authority=dict(kind='project',
                    id=record['id'], revision=_sha(_json([record, item])))))
    config.update(repository_paths=[item['path'] for item in config['permissions']], session_flags=[],
                  session_base_dir=config['cwd'] or str(Path(service.directory(owner)) / 'catalog-workspace'))
    return config


def _permission(config, path):
    matches = [item for item in config['permissions'] if Path(path).is_relative_to(item['path'])]
    if not matches:
        raise WorkspaceConflict('技能目录来源超出已证明的执行或项目授权。')
    return max(matches, key=lambda item: len(Path(item['path']).parts))['authority']


def _repository_directories(config):
    if not config['cwd']:
        return []
    current = Path(config['cwd'])
    directories = []
    while any(current.is_relative_to(path) for path in config['repository_paths']):
        directories.append(current)
        if current == current.parent:
            break
        current = current.parent
    return list(reversed(directories))


def capture(service, owner, *, candidate_sha256, project_id=None, conversation_id=None, limits=None,
            plugin_metadata=False):
    return _capture(service, owner, candidate_sha256=candidate_sha256, project_id=project_id,
                    conversation_id=conversation_id, limits=limits, plugin_metadata=plugin_metadata)


def capture_attempt(service, owner, *, task, metadata, candidate_sha256, limits=None, admitted_origin=None):
    """Private execution input; public catalog selection is deliberately bypassed."""
    context = skill_catalog_context.capture_attempt(service, owner, task, metadata, admitted_origin=admitted_origin)
    return _capture(service, owner, candidate_sha256=candidate_sha256,
                    conversation_id=context.snapshot['conversation_id'], limits=limits, attempt_context=context)


def capture_preflight(service, owner, *, record, admit_inputs, candidate_sha256, limits=None):
    """Private zero-turn input from the host's still-admitted original bundle."""
    context = skill_catalog_context.capture_preflight(service, owner, record, admit_inputs)
    return _capture(service, owner, candidate_sha256=candidate_sha256,
                    conversation_id=context.snapshot['conversation_id'], limits=limits, attempt_context=context)


def capture_handoff(service, owner, *, record, target, admit_inputs, candidate_sha256, limits=None):
    """Private target metadata; ordinary public and task captures are unchanged."""
    context = skill_catalog_context.capture_handoff(service, owner, record, target, admit_inputs)
    return _capture(service, owner, candidate_sha256=candidate_sha256,
                    conversation_id=context.snapshot['conversation_id'], limits=limits, attempt_context=context)


def _capture(service, owner, *, candidate_sha256, project_id=None, conversation_id=None, limits=None,
             attempt_context=None, plugin_metadata=False):
    if type(plugin_metadata) is not bool or plugin_metadata and attempt_context is not None:
        raise ValueError('技能目录元数据模式无效。')
    if not isinstance(candidate_sha256, str) or not re.fullmatch(r'[0-9a-f]{64}', candidate_sha256):
        raise ValueError('技能目录原生版本身份无效。')
    bounds = dict(LIMITS)
    if limits is not None:
        if not isinstance(limits, dict) or set(limits) - bounds.keys() or any(type(value) is not int or value <= 0 or value > LIMITS[key] for key, value in limits.items()):
            raise ValueError('技能目录捕获预算无效。')
        bounds.update(limits)
    if bounds['max_result_bytes'] < 4096:
        raise ValueError('技能目录结果预算至少需要 4096 字节。')
    owner_dir = profiles._directory(service.directory(owner))
    roots_store = SkillRoots(service)
    registry = roots_store.snapshot(owner)
    plugins = service.plugins(owner).metadata_snapshot()
    plugin_formats = None
    if attempt_context is not None or plugin_metadata:
        from .skill_plugin_admission import formats
        plugin_formats = formats(plugins, owner)
    records, view, retained = (([], 'conversation', attempt_context) if attempt_context is not None
                              else _requests(service, owner, project_id, conversation_id))
    captured = [(None, _retained_config(retained))] if retained else [(record, _fresh_config(service, owner, record)) for record in records]
    if not captured:
        captured = [(None, _fresh_config(service, owner, None))]
    cwds = list(dict.fromkeys(item['cwd'] or str(owner_dir / 'catalog-workspace') for _, item in captured))
    scope = dict(owner_scope=registry['registry']['owner_scope'], view=view,
                 project_id=retained.snapshot['project_id'] if retained else project_id if view != 'conversation' else records[0]['id'], conversation_id=conversation_id,
                 cwds=cwds, config_revision=_sha(_json([item['stamp'] for _, item in captured])),
                 profile_revision=_sha(_json([item['profile']['revision'] for _, item in captured])),
                 registry_revision=registry['registry']['revision'], workspace_revision=_sha(_json(retained.snapshot if retained else records)),
                 mapping_mode=registry['registry']['mapping_mode'])
    roots, contexts, coverage = {}, [], []
    execution_root_ids = []
    with ExitStack() as stack:
        inventory = _Inventory(bounds, stack)
        def grant(path, kind, source_id, revision, category='extra'):
            path = inventory.grant(path)
            key = 'authority-' + _sha(_json([str(path), kind, source_id]))[:24]
            if len(roots) >= bounds['max_roots']:
                raise ValueError('技能目录授权根超过捕获预算。')
            try:
                info = path.lstat()
            except FileNotFoundError:
                info = None
            ancestor = path.parent
            while not ancestor.exists():
                ancestor = ancestor.parent
            roots[key] = dict(id=key, logical_path=str(path), canonical_path=str(path), scope='repo' if category in ('project_codex', 'repo_agents') else 'user',
                category=category, authority=dict(kind=kind, id=source_id, revision=revision), presence='present' if info else 'absent',
                identity=_identity(info) if info else None, absent_ancestor=None if info else dict(path=str(ancestor), identity=_identity(ancestor.lstat()), missing_suffix=str(path.relative_to(ancestor))),
                directory_links='follow_authorized', discovery_mode='recursive', plugin=None)
            if key not in execution_root_ids:
                execution_root_ids.append(key)
            inventory.root_paths[key] = path
            if info:
                try:
                    inventory.node(path, key, recurse=False)
                except _Incomplete as error:
                    inventory.error(error.code, key)
            return key
        for category in ('user_legacy', 'user_agents'):
            if not any(binding['role'] == category for binding in registry['bindings']):
                grant(Path(registry['managed_roots'][category]), 'owned_state', category, registry['revision'], category)
        for _, config in captured:
            for permission in config['permissions']:
                authority = permission['authority']
                grant(Path(permission['path']), authority['kind'], authority['id'], authority['revision'], 'project_codex')
        for binding in registry['bindings']:
            if binding['enabled'] and binding['available']:
                grant(Path(binding['canonical_path']), 'owner_binding', binding['id'], registry['revision'])
        for plugin in plugins['plugins']:
            if plugin['included'] and plugin['valid']:
                package = plugin['package']
                grant(Path(package['root']), 'verified_plugin', plugin['id'], package['sha256'], 'plugins')
                permission = next(item for item in roots.values() if item['authority']['kind'] == 'verified_plugin' and item['authority']['id'] == plugin['id'])
                permission.update(discovery_mode='native_manifest', plugin=dict(plugin_id=plugin['id'], remote_plugin_id=None,
                    namespace=None, plugin_root=package['root'], package_revision=package['sha256']))
                inventory.plugin_files[Path(package['root'])] = package['files']

        def add(path, category, native_scope, authority, *, plugin=None, embedded=False):
            path = Path(path)
            root_id = category + '-' + _sha(_json(str(path)))[:24]
            existing = next((item for item in roots.values() if item['logical_path'] == str(path) and item['category'] == category and item['authority'] == authority), None)
            if existing:
                root_id = existing['id']
            if root_id in scanned:
                return root_id
            if existing is None and len(roots) >= bounds['max_roots']:
                raise _Incomplete('TRAVERSAL_LIMIT')
            root = dict(id=root_id, logical_path=str(path), canonical_path=str(path), scope=native_scope,
                        category=category, authority=authority, presence='present', identity=None,
                        absent_ancestor=None, directory_links='ignore' if embedded else 'follow_authorized',
                        discovery_mode='native_manifest' if plugin else 'recursive', plugin=plugin)
            if embedded:
                root['identity'] = dict(device='0', file_id='0')
            else:
                try:
                    canonical, _ = inventory.resolve(path)
                    if not canonical.is_dir():
                        raise _Incomplete('UNSUPPORTED_RESOURCE')
                    root.update(canonical_path=str(canonical), identity=_identity(canonical.lstat()))
                except FileNotFoundError:
                    ancestor = path.parent
                    while not ancestor.exists():
                        ancestor = ancestor.parent
                    inventory.pin(ancestor)
                    root.update(presence='absent', absent_ancestor=dict(path=str(ancestor), identity=_identity(ancestor.lstat()), missing_suffix=str(path.relative_to(ancestor))))
                    inventory.absent.add(str(path))
            roots[root_id] = root
            inventory.root_paths[root_id] = path
            scanned.add(root_id)
            if not embedded:
                try:
                    if root['presence'] == 'present':
                        inventory.node(path, root_id, plugin=bool(plugin))
                    inventory.probe_manifests(path, root_id, scope['mapping_mode'])
                except (_Incomplete, OSError, ValueError) as error:
                    if isinstance(error, WorkspaceConflict):
                        raise
                    inventory.error(error.code if isinstance(error, _Incomplete) else 'SOURCE_READ_FAILED', root_id)
            return root_id

        scanned = set()
        for record, config in captured:
            cwd = config['cwd'] or cwds[0]
            by_category = {name: [] for name in CATEGORIES}
            blocked = set()
            ordered = []

            def include(path, category, native_scope, authority, **kwargs):
                try:
                    root_id = add(path, category, native_scope, authority, **kwargs)
                    by_category[category].append(root_id)
                    ordered.append(root_id)
                    if any(error['root_id'] == root_id for error in inventory.errors):
                        blocked.add(category)
                except (_Incomplete, OSError, ValueError) as error:
                    if isinstance(error, WorkspaceConflict):
                        raise
                    inventory.error(error.code if isinstance(error, _Incomplete) else 'SOURCE_READ_FAILED')
                    blocked.add(category)

            config_revision = _sha(_json(config['stamp']))
            for document in reversed(config['documents']):
                if document['id'] not in ('user', 'user-base') and document.get('enabled', True):
                    include(document['path'].parent / 'skills', 'project_codex', 'repo', _permission(config, document['path']))
            for category in ('user_legacy', 'user_agents'):
                binding = next((item for item in registry['bindings'] if item['role'] == category), None)
                if binding and (not binding['enabled'] or not binding['available']):
                    blocked.add(category)
                    inventory.error('UNRESOLVED_BINDING')
                else:
                    path = binding['canonical_path'] if binding else registry['managed_roots'][category]
                    include(path, category, 'user', dict(kind='owner_binding' if binding else 'owned_state',
                        id=binding['id'] if binding else category, revision=registry['revision']))
            include(owner_dir / 'catalog-system/skills/.system', 'system', 'system',
                    dict(kind='embedded_system', id='candidate-system-skills', revision=candidate_sha256), embedded=True)
            if any(plugin['error'] == 'invalid_installation' for plugin in plugins['plugins']):
                blocked.add('plugins')
                inventory.error('INVALID_METADATA')
            for plugin in plugins['plugins']:
                if not plugin['enabled']:
                    continue
                if not plugin['included'] or (plugin['native']['status'] != 'requires_native_parser'
                        and (plugin_formats is None or plugin['id'] not in plugin_formats)):
                    blocked.add('plugins')
                    inventory.error('UNSUPPORTED_RESOURCE')
                    continue
                package = plugin['package']
                include(package['root'], 'plugins', 'user', dict(kind='verified_plugin', id=plugin['id'], revision=package['sha256']),
                        plugin=dict(plugin_id=plugin['id'], remote_plugin_id=None, namespace=None,
                                    plugin_root=package['root'], package_revision=package['sha256']))
            for binding in registry['bindings']:
                if binding['role'] != 'extra' or not binding['enabled']:
                    continue
                if not binding['available']:
                    blocked.add('extra')
                    inventory.error('UNRESOLVED_BINDING')
                else:
                    include(binding['canonical_path'], 'extra', 'user', dict(kind='owner_binding', id=binding['id'], revision=registry['revision']))
            for directory in _repository_directories(config):
                include(directory / '.agents/skills', 'repo_agents', 'repo', _permission(config, directory))
            if config.get('marker_error'):
                # Fresh projection discovery already had to stop at an invalid
                # owner rule. Frozen chats instead pass their exact rules to native.
                blocked.add('project_codex')
                inventory.error('INVALID_METADATA')
            if scope['mapping_mode'] == 'desktop_import':
                blocked.add('admin')
                inventory.error('UNRESOLVED_BINDING')
            rules = dict(schema_version=2, layers=[dict(source='user' if document['id'] in ('user', 'user-base') else 'project',
                toml=document['current']['content'], base_dir=str(document['path'].parent))
                for document in config['documents'] if document.get('enabled', True)],
                session_flags=config['session_flags'], session_base_dir=config['session_base_dir'], home_dir=None, restriction_product=None)
            try:
                rules_hash = inventory.payload(_json(rules))
            except _Incomplete:
                # Without rules there is no valid wire context; do not invent it.
                raise ValueError('技能目录配置输入超过捕获预算。') from None
            contexts.append(dict(cwd=cwd, ordered_root_ids=list(dict.fromkeys(ordered)), captured_config_revision=config_revision, rules_payload_sha256=rules_hash))
            for category, ids in by_category.items():
                status = 'blocked' if category in blocked else 'absent' if ids and all(roots[key]['presence'] == 'absent' for key in ids) else 'covered' if ids else 'excluded'
                coverage.append(dict(cwd=cwd, category=category, status=status, root_ids=list(dict.fromkeys(ids)), evidence_revision=config_revision,
                    reason='owner-effective authorized scope; external host paths excluded' if not ids and status == 'excluded' else 'captured owner grants and exact metadata inventory' if status != 'blocked' else 'required metadata or authority is incomplete'))
        # Probe only authorized ancestors and their direct children after the
        # required skill inventory. Incomplete optional marker facts are surfaced
        # by native if its actual parsed rule needs them, never guessed absent.
        for _, config in captured:
            for directory in _repository_directories(config):
                root_id = max((key for key, path in inventory.root_paths.items() if directory.is_relative_to(path)),
                              key=lambda key: len(inventory.root_paths[key].parts))
                inventory.probe_markers(directory, root_id)

        def revalidate():
            inventory.verify()
            if retained:
                retained.revalidate()
            else:
                for record, config in captured:
                    layers.verify(service, owner, record['id'] if record else None, config)
            if roots_store.snapshot(owner) != registry or service.plugins(owner).metadata_snapshot()['fingerprint'] != plugins['fingerprint']:
                raise WorkspaceConflict('技能目录授权或插件包在捕获期间已改变。')
            if not retained:
                current_records, current_view, current_retained = _requests(service, owner, project_id, conversation_id)
                if current_records != records or current_view != view or current_retained is not None:
                    raise WorkspaceConflict('技能目录工作区在捕获期间已改变。')
        revalidate()
        # Partial discovery is representable, but a declared present root still
        # needs its directory identity in the frozen filesystem. A budget that
        # cannot hold that minimum must not produce an invalid native snapshot.
        for root in roots.values():
            if root['presence'] != 'present' or root['authority']['kind'] == 'embedded_system':
                continue
            logical = inventory.nodes.get(root['logical_path'])
            canonical = inventory.nodes.get(root['canonical_path'])
            if logical is None or canonical is None or canonical['kind'] != 'directory' or canonical['identity'] != root['identity']:
                raise ValueError('技能目录根目录身份未完整捕获；请增加预算或修复目录读取失败。')
        for node in inventory.nodes.values():
            if node['kind'] == 'symlink':
                target = inventory.nodes.get(node['link_target'])
                if target is None or target['canonical_path'] != node['canonical_path']:
                    raise ValueError('技能目录链接目标未完整捕获；请增加预算或修复目录读取失败。')
        value = dict(schema_version=1, kind='skills_resource_snapshot', scope=scope, candidate_sha256=candidate_sha256,
                     plugin_revision=plugins['fingerprint'], roots=list(roots.values()), contexts=contexts,
                     nodes=list(inventory.nodes.values()), absent_paths=sorted(inventory.absent), coverage=coverage,
                     errors=inventory.errors, capture_complete=not inventory.errors)
        value['inventory_revision'] = _sha(_json(value))
        return CatalogCapture(_json(value), MappingProxyType(dict(inventory.payloads)), MappingProxyType(bounds),
                              revalidate, tuple(execution_root_ids),
                              _json(plugins) if attempt_context is not None else None,
                              _json(plugins) if plugin_metadata else None)


def capture_owner_execution(service, owner, *, record, target, admit_inputs, candidate_sha256, limits=None):
    context = skill_catalog_context.capture_owner_execution(service, owner, record, target, admit_inputs)
    return _capture(service, owner, candidate_sha256=candidate_sha256,
                    conversation_id=context.snapshot['conversation_id'], limits=limits, attempt_context=context)
