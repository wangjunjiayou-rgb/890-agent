"""Owner skill locations. Directory selection grants metadata access, not execution."""
from __future__ import annotations

from contextlib import ExitStack
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import time
import uuid

from . import configuration_profile as profiles
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


ROLES = frozenset(('user_agents', 'user_legacy', 'extra', 'link_target'))
_LOCK = threading.RLock()
_LIMIT = 512 * 1024
_MAX_BINDINGS = 512
_SELECTION_SECONDS = 600


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
        separators=(',', ':'), allow_nan=False).encode('utf-8')).hexdigest()


def _role(value):
    if not isinstance(value, str) or value not in ROLES:
        raise ValueError('请选择有效的技能目录用途。')
    return value


def _path(value):
    path = profiles._directory(value)
    if str(path) != os.path.normpath(str(path)):
        raise ValueError('技能目录路径无效。')
    return path


class SkillRoots:
    def __init__(self, service):
        self.service = service
        self._selections = {}

    def _owner(self, owner):
        directory = _path(self.service.directory(owner))
        return directory, _digest(['owner-skill-roots-v1', owner, os.path.normcase(str(directory))])

    def _defaults(self, directory):
        return {'user_legacy': str(directory / 'desktop/skills'),
                'user_agents': str(directory / 'skill-home/.agents/skills')}

    def _allowed(self, path):
        # Private owner state and shared runtime/cache roots cannot become a
        # user-selected scan root, even when a broad ancestor was selected.
        for forbidden in (Path(self.service.state), Path(self.service.root) / 'artifacts',
                          Path(self.service.root) / 'tools/local_agent/vendor'):
            if path.is_relative_to(forbidden) or forbidden.is_relative_to(path):
                raise ValueError('请选择个人技能目录，不能使用工作台私有数据或运行缓存目录。')

    def _grant(self, value, stack):
        path = _path(value)
        self._allowed(path)
        chain = []
        for ancestor in (*reversed(path.parents), path):
            identity = stack.enter_context(_directory_grant(ancestor))
            chain.append([os.path.normcase(str(ancestor)), [str(item) for item in identity]])
        return {'path': str(path), 'identity': chain[-1][1], 'chain': chain}

    def _validate(self, value, owner_scope):
        try:
            if (not isinstance(value, dict) or set(value) != {'schema_version', 'kind', 'owner_scope',
                    'revision', 'mapping_mode', 'bindings'} or type(value['schema_version']) is not int
                    or value['schema_version'] != 1 or value['kind'] != 'owner_skill_roots'
                    or value['owner_scope'] != owner_scope or type(value['revision']) is not int
                    or value['revision'] < 0 or value['mapping_mode'] not in ('owner_effective', 'desktop_import')
                    or not isinstance(value['bindings'], list) or len(value['bindings']) > _MAX_BINDINGS):
                raise ValueError()
            seen, single = set(), set()
            for binding in value['bindings']:
                if (not isinstance(binding, dict) or set(binding) != {'id', 'role', 'logical_path',
                        'canonical_path', 'identity', 'provenance', 'enabled'}
                        or not isinstance(binding['id'], str) or not re.fullmatch(r'[0-9a-f]{32}', binding['id'])
                        or binding['id'] in seen or type(binding['enabled']) is not bool):
                    raise ValueError()
                seen.add(binding['id'])
                role = _role(binding['role'])
                if role in ('user_agents', 'user_legacy'):
                    if role in single:
                        raise ValueError()
                    single.add(role)
                path = _path(binding['canonical_path'])
                self._allowed(path)
                if binding['logical_path'] != str(path):
                    raise ValueError()
                identity, provenance = binding['identity'], binding['provenance']
                if (not isinstance(identity, list) or len(identity) != 2
                        or any(not isinstance(item, str) or not re.fullmatch(r'0|[1-9][0-9]*', item) for item in identity)
                        or not isinstance(provenance, dict) or set(provenance) != {'kind', 'source_id'}
                        or provenance['kind'] not in ('selected_directory', 'registered_project')
                        or not isinstance(provenance['source_id'], str) or not 1 <= len(provenance['source_id']) <= 160):
                    raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise ValueError('技能目录登记格式或所属用户无效。') from None
        return value

    def _capture(self, owner, *, include_proofs=False):
        directory, owner_scope = self._owner(owner)
        with profiles._scope(directory) as (desktop, chain), ExitStack() as files:
            source = profiles._file(desktop / 'skill-roots.json', files, _LIMIT)
            if source['exists']:
                try:
                    value = json.loads(source['raw'].decode('utf-8-sig'), object_pairs_hook=profiles._pairs)
                except (ValueError, UnicodeError):
                    raise ValueError('技能目录登记格式无效。') from None
                registry = self._validate(value, owner_scope)
            else:
                registry = dict(schema_version=1, kind='owner_skill_roots', owner_scope=owner_scope,
                                revision=0, mapping_mode='owner_effective', bindings=[])
            bindings, proofs = [], []
            for binding in registry['bindings']:
                error, proof = None, None
                try:
                    with ExitStack() as roots:
                        if binding['provenance']['kind'] == 'registered_project':
                            try:
                                project = self.service.project_store(owner).get(binding['provenance']['source_id'])
                                project_path = _path(project['path'])
                                if not Path(binding['canonical_path']).is_relative_to(project_path):
                                    raise KeyError()
                                project_identity = roots.enter_context(_directory_grant(project_path))
                            except (KeyError, OSError, ValueError):
                                raise WorkspaceConflict('project_revoked') from None
                        else:
                            project_identity = None
                        proof = self._grant(binding['canonical_path'], roots)
                        if proof['identity'] != binding['identity']:
                            raise ValueError()
                        proof['project_identity'] = list(project_identity) if project_identity is not None else None
                except WorkspaceConflict as exception:
                    error = 'project_revoked' if str(exception) == 'project_revoked' else 'root_changed'
                except (OSError, ValueError):
                    error = 'root_changed'
                bindings.append({**copy.deepcopy(binding), 'available': error is None, 'error': error})
                proofs.append({'id': binding['id'], 'proof': proof, 'error': error})
            with profiles._scope(directory) as (_, after):
                if after != chain or not source['exists'] and (desktop / 'skill-roots.json').exists():
                    raise WorkspaceConflict('技能目录登记已改变，请重新读取。')
            revision = _digest({'registry': registry, 'directories': chain,
                                'source': profiles._file_stamp(source), 'proofs': proofs})
            result = {'registry': registry, 'revision': revision, 'bindings': bindings,
                      'managed_roots': self._defaults(directory)}
            if include_proofs:
                return result, {'directories': chain, 'source': profiles._file_stamp(source)}
            return result

    def snapshot(self, owner):
        with _LOCK:
            return self._capture(owner)

    def select(self, owner, role, picker):
        role = _role(role)
        directory, owner_scope = self._owner(owner)
        selected = picker(self._defaults(directory).get(role, str(directory / 'desktop/skills')))
        if not selected:
            return {'selection_id': None, 'path': ''}
        with _LOCK, ExitStack() as roots:
            grant = self._grant(selected, roots)
            now = time.monotonic()
            self._selections = {key: value for key, value in self._selections.items() if value['expires'] > now}
            selection_id = uuid.uuid4().hex
            self._selections[selection_id] = dict(owner_scope=owner_scope, role=role,
                grant=grant, expires=now + _SELECTION_SECONDS)
            return {'selection_id': selection_id, 'path': grant['path']}

    def _current(self, owner, expected_revision, *, include_proofs=False):
        if not isinstance(expected_revision, str) or not re.fullmatch(r'[0-9a-f]{64}', expected_revision):
            raise WorkspaceConflict('技能目录版本无效，请重新读取。')
        current, proofs = self._capture(owner, include_proofs=True)
        if current['revision'] != expected_revision:
            raise WorkspaceConflict('技能目录或其授权已改变，请重新读取。')
        return (current, proofs) if include_proofs else current

    def _save(self, owner, registry, expected_revision):
        directory, owner_scope = self._owner(owner)
        self._validate(registry, owner_scope)
        _, proofs = self._current(owner, expected_revision, include_proofs=True)
        with profiles._scope(directory) as (desktop, before):
            with ExitStack() as files:
                source = profiles._file(desktop / 'skill-roots.json', files, _LIMIT)
            if before != proofs['directories'] or profiles._file_stamp(source) != proofs['source']:
                raise WorkspaceConflict('技能目录登记位置已改变，请重新读取。')
            with ExitStack() as created:
                try:
                    for raw, identity in before:
                        if identity is None:
                            path = Path(raw)
                            path.mkdir()
                            created.enter_context(_directory_grant(path))
                    with profiles._scope(directory):
                        destination = desktop / 'skill-roots.json'
                        temporary = desktop / ('skill-roots.' + uuid.uuid4().hex + '.tmp')
                        try:
                            with temporary.open('xb') as stream:
                                stream.write((json.dumps(registry, ensure_ascii=False) + '\n').encode('utf-8'))
                                stream.flush()
                                os.fsync(stream.fileno())
                            with ExitStack() as files:
                                latest = profiles._file(destination, files, _LIMIT)
                            if profiles._file_stamp(latest) != profiles._file_stamp(source):
                                raise WorkspaceConflict('技能目录登记已改变，请重新读取。')
                            if source['exists']:
                                os.replace(temporary, destination)
                            elif os.name == 'nt':
                                os.rename(temporary, destination)
                            else:
                                os.link(temporary, destination)
                                temporary.unlink()
                        finally:
                            temporary.unlink(missing_ok=True)
                except FileExistsError:
                    raise WorkspaceConflict('技能目录登记位置已改变，请重新读取。') from None
        return self._capture(owner)

    def _bind(self, owner, role, grant, provenance, current):
        registry = copy.deepcopy(current['registry'])
        old = registry['bindings']
        old = [item for item in old if not (item['role'] == role and
            (role in ('user_agents', 'user_legacy') or os.path.normcase(item['canonical_path']) == os.path.normcase(grant['path'])))]
        old.append(dict(id=uuid.uuid4().hex, role=role, logical_path=grant['path'], canonical_path=grant['path'],
                        identity=grant['identity'], provenance=provenance, enabled=True))
        registry.update(bindings=old, revision=registry['revision'] + 1)
        return self._save(owner, registry, current['revision'])

    def bind(self, owner, selection_id, expected_revision):
        with _LOCK, ExitStack() as roots:
            _, owner_scope = self._owner(owner)
            selection = self._selections.get(selection_id) if isinstance(selection_id, str) else None
            if not selection or selection['owner_scope'] != owner_scope or selection['expires'] <= time.monotonic():
                raise WorkspaceConflict('目录选择已失效，请重新选择。')
            current = self._current(owner, expected_revision)
            try:
                grant = self._grant(selection['grant']['path'], roots)
                if grant != selection['grant']:
                    raise ValueError()
            except (OSError, ValueError):
                raise WorkspaceConflict('已选择的目录发生改变，请重新选择。') from None
            result = self._bind(owner, selection['role'], grant,
                {'kind': 'selected_directory', 'source_id': selection_id}, current)
            del self._selections[selection_id]
            return result

    def bind_project(self, owner, role, project_id, relative_path, expected_revision):
        role = _role(role)
        if (not isinstance(relative_path, str) or not relative_path or '\\' in relative_path
                or Path(relative_path).is_absolute() or any(part in ('', '.', '..') for part in relative_path.split('/'))):
            raise ValueError('请选择已注册项目内的相对技能目录。')
        with _LOCK, ExitStack() as roots:
            current = self._current(owner, expected_revision)
            store = self.service.project_store(owner)
            with store._lock:
                project = store.get(project_id)
                root = _path(project['path'])
                roots.enter_context(_directory_grant(root))
                path = root / relative_path
                if not path.is_relative_to(root):
                    raise ValueError('技能目录超出项目范围。')
                grant = self._grant(path, roots)
                return self._bind(owner, role, grant,
                    {'kind': 'registered_project', 'source_id': project_id}, current)

    def remove(self, owner, binding_id, expected_revision):
        with _LOCK:
            current = self._current(owner, expected_revision)
            registry = copy.deepcopy(current['registry'])
            if not any(item['id'] == binding_id for item in registry['bindings']):
                raise KeyError(binding_id)
            registry['bindings'] = [item for item in registry['bindings'] if item['id'] != binding_id]
            registry['revision'] += 1
            return self._save(owner, registry, current['revision'])
