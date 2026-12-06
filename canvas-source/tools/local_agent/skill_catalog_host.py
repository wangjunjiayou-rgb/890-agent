"""Private V7 metadata host. No HTTP, execution RPC, model, or release fallback."""
from contextlib import ExitStack, contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import threading
import time
import uuid

from . import configuration_profile as profiles
from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .configuration_execution_release import RELEASE as SKILLS_EXECUTION_RELEASE
from .configuration_launcher import _executable
from .file_open_with import _directory_grant
from .native_startup_clock import local_preparation
from .skill_catalog_capture import CatalogCapture, CATEGORIES, LIMITS
from .skill_roots import SkillRoots
from .transport import StdioJsonRpcTransport, TransportStartError
from .workspace import WorkspaceConflict


# Only a reviewed backend release may populate this manifest. No caller path/hash.
RELEASE = SKILLS_EXECUTION_RELEASE
_HASH = re.compile(r'[0-9a-f]{64}\Z')


class CatalogHostError(RuntimeError):
    def __init__(self, stage, *, cleanup_session=None):
        self.stage = stage
        self.cleanup_session = cleanup_session  # Private lifecycle handle, never serialized.
        super().__init__('技能目录读取未完成：' + stage)


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(raw):
    return hashlib.sha256(raw).hexdigest()


def identity():
    release = RELEASE
    if (not isinstance(release, dict) or set(release) != {'version', 'path', 'sha256', 'size'}
            or not isinstance(release['version'], str) or not release['version']
            or not isinstance(release['path'], str) or not release['path']
            or not isinstance(release['sha256'], str) or not _HASH.fullmatch(release['sha256'])
            or type(release['size']) is not int or release['size'] <= 0):
        raise CatalogHostError('unavailable')
    return {'version': release['version'], 'sha256': release['sha256']}


def _check(deadline, cancel):
    if cancel.is_set():
        raise CatalogHostError('cancelled')
    if time.monotonic() >= deadline:
        raise CatalogHostError('timeout')


def _fresh(capture):
    try:
        if capture.revalidate() is False:
            raise ValueError()
    except Exception:
        raise WorkspaceConflict('技能目录内容或授权已改变，请重新读取。') from None


def _inputs(service, owner, capture):
    release = dict(RELEASE) if identity() else None
    return release, *_capture_inputs(service, owner, capture, release['sha256'])


def _capture_inputs(service, owner, capture, candidate_sha256):
    """Validate captured metadata against a backend-selected native candidate."""
    if not isinstance(candidate_sha256, str) or not _HASH.fullmatch(candidate_sha256):
        raise CatalogHostError('capture')
    if type(capture) is not CatalogCapture or type(capture.snapshot_bytes) is not bytes:
        raise CatalogHostError('capture')
    snapshot = json.loads(capture.snapshot_bytes, object_pairs_hook=profiles._pairs)
    scope = snapshot['scope']
    _, owner_scope = SkillRoots(service)._owner(owner)
    if (scope.get('owner_scope') != owner_scope or snapshot.get('schema_version') != 1
            or snapshot.get('kind') != 'skills_resource_snapshot'
            or snapshot.get('candidate_sha256') != candidate_sha256
            or type(snapshot.get('capture_complete')) is not bool
            or not isinstance(scope.get('cwds'), list) or not 1 <= len(scope['cwds']) <= 64
            or len(set(scope['cwds'])) != len(scope['cwds'])):
        raise CatalogHostError('capture')
    for cwd in scope['cwds']:
        profiles._directory(cwd)
    inventory = dict(snapshot)
    if inventory.pop('inventory_revision', None) != _sha(_json(inventory)):
        raise CatalogHostError('capture')
    limits = dict(capture.limits)
    if (set(limits) != set(LIMITS) or any(type(value) is not int or not 0 < value <= LIMITS[key]
            for key, value in limits.items()) or limits['max_result_bytes'] < 4096
            or len(snapshot['roots']) > limits['max_roots'] or len(snapshot['nodes']) > limits['max_nodes']
            or len(capture.snapshot_bytes) > LIMITS['max_metadata_bytes']):
        raise CatalogHostError('capture')
    payloads = dict(capture.payloads)
    required = {row['rules_payload_sha256'] for row in snapshot['contexts']}
    required.update(node['payload_sha256'] for node in snapshot['nodes'] if node['payload_sha256'] is not None)
    if (set(payloads) != required or sum(len(raw) for raw in payloads.values()) > limits['max_metadata_bytes']
            or any(not isinstance(key, str) or not _HASH.fullmatch(key) or type(raw) is not bytes
                   or _sha(raw) != key for key, raw in payloads.items())):
        raise CatalogHostError('capture')
    if any(node['payload_bytes'] != len(payloads[node['payload_sha256']])
           for node in snapshot['nodes'] if node['payload_sha256'] is not None):
        raise CatalogHostError('capture')
    return snapshot, limits, payloads


def _pin_file(pins, path, raw, *, startup_budget=None):
    with local_preparation(startup_budget), path.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    path = validate_local_artifact(path)
    stream = pins.enter_context(open_registered_file(path, file_identity(path.stat())))
    if stream.read() != raw:
        raise CatalogHostError('capsule')


class _Call:
    def __init__(self):
        self.pins = ExitStack()
        self.transport = None
        self.capsule = None
        self.capsule_identity = None
        self.closed = False
        self.lock = threading.Lock()

    def close(self):
        with self.lock:
            if self.closed:
                return
            if self.transport is not None:
                self.transport.close()  # Must verify the process group before releasing any pin.
                if self.transport.returncode is None:
                    raise CatalogHostError('cleanup', cleanup_session=self)
            self.pins.close()
            if self.capsule is not None:
                details = self.capsule.lstat()
                if ((details.st_dev, details.st_ino) != self.capsule_identity
                        or self.capsule.is_symlink() or getattr(details, 'st_file_attributes', 0) & 0x400):
                    raise CatalogHostError('cleanup', cleanup_session=self)
                shutil.rmtree(self.capsule)
                self.capsule = None
            self.closed = True


def _capsule(call, base, raw_snapshot, snapshot, limits, payloads, plugin_metadata=None):
    home = base / uuid.uuid4().hex
    home.mkdir()
    call.capsule = home
    info = home.stat()
    call.capsule_identity = info.st_dev, info.st_ino
    call.pins.enter_context(_directory_grant(home))
    for name in ('payloads', 'home', 'appdata', 'localappdata', 'temp'):
        path = home / name
        path.mkdir()
        call.pins.enter_context(_directory_grant(path))
    _pin_file(call.pins, home / 'snapshot.json', raw_snapshot)
    for digest, raw in payloads.items():
        _pin_file(call.pins, home / 'payloads' / digest, raw)
    descriptor = dict(schema_version=1, mode='scalar_catalog_v7', purpose='skills_catalog',
        capability_id=uuid.uuid4().hex, scope=snapshot['scope'], snapshot_path=str(home / 'snapshot.json'),
        snapshot_sha256=_sha(raw_snapshot), candidate_sha256=snapshot['candidate_sha256'], limits=limits)
    if plugin_metadata is not None:
        if len(plugin_metadata) > LIMITS['max_metadata_bytes']:
            raise CatalogHostError('capture')
        _pin_file(call.pins, home / 'plugins.json', plugin_metadata)
        descriptor['plugin_metadata'] = {'receipt_sha256': _sha(plugin_metadata)}
    raw = _json(descriptor)
    _pin_file(call.pins, home / 'descriptor.json', raw)
    return descriptor, _sha(raw)


def _environment(home):
    # Do not inherit HOME, provider credentials, proxies, PATH, or Codex settings.
    # The fixed metadata-only native entrypoint is the no-network authority;
    # environment isolation alone is not an OS firewall.
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ}
    env.update(HOME=str(home / 'home'), USERPROFILE=str(home / 'home'), CODEX_HOME=str(home / 'home'),
        APPDATA=str(home / 'appdata'), LOCALAPPDATA=str(home / 'localappdata'),
        TEMP=str(home / 'temp'), TMP=str(home / 'temp'))
    return env


def _discovery(value, snapshot):
    """Check native selection provenance/order without reinterpreting its rules."""
    roots = {root['id']: root for root in snapshot['roots']}
    contexts = {row['cwd']: row for row in snapshot['contexts']}
    plugins = {row['cwd']: row['root_ids'] for row in value['coverage'] if row['category'] == 'plugins'}
    if len(value['discovery']) != len(snapshot['scope']['cwds']):
        raise CatalogHostError('result')
    for row, cwd in zip(value['discovery'], snapshot['scope']['cwds']):
        if (not isinstance(row, dict) or set(row) != {'cwd', 'ordered_root_ids'} or row['cwd'] != cwd
                or not isinstance(row['ordered_root_ids'], list)
                or any(not isinstance(key, str) for key in row['ordered_root_ids'])
                or len(set(row['ordered_root_ids'])) != len(row['ordered_root_ids'])):
            raise CatalogHostError('result')
        ordered, repo, expanded_plugins = [], [], False
        for key in contexts[cwd]['ordered_root_ids']:
            category = roots[key]['category']
            if category == 'repo_agents':
                repo.append(key)
            elif category == 'plugins':
                if not expanded_plugins:
                    ordered.extend(plugins[cwd])
                    expanded_plugins = True
            else:
                ordered.append(key)
        # Native appends repo roots from the selected ancestor toward cwd.
        ordered.extend(sorted(repo, key=lambda key: len(Path(roots[key]['logical_path']).parts)))
        positions = {key: index for index, key in enumerate(ordered)}
        previous = -1
        for key in row['ordered_root_ids']:
            if key not in positions or positions[key] <= previous:
                raise CatalogHostError('result')
            previous = positions[key]
            if key in repo:
                path = Path(roots[key]['logical_path'])
                if path.parts[-2:] != ('.agents', 'skills') or not Path(cwd).is_relative_to(path.parent.parent):
                    raise CatalogHostError('result')


def _result(value, snapshot, descriptor, plugin_metadata=None, payloads=None):
    plugin_source = json.loads(plugin_metadata['source_json']) if plugin_metadata is not None else None
    fields = {'schema_version', 'status', 'scope', 'catalog_revision', 'complete', 'authoritative', 'data', 'coverage', 'discovery', 'errors'}
    if (not isinstance(value, dict) or set(value) != fields or type(value['schema_version']) is not int
            or value['schema_version'] != 1 or _json(value['scope']) != _json(snapshot['scope'])
            or value['catalog_revision'] != _sha((descriptor['snapshot_sha256'] + ':' + descriptor['candidate_sha256']).encode())
            or type(value['complete']) is not bool or type(value['authoritative']) is not bool
            or value['authoritative'] != value['complete']
            or value['status'] != ('ready' if value['complete'] else 'partial')
            or not all(isinstance(value[key], list) for key in ('data', 'coverage', 'discovery', 'errors'))
            or len(_json(value)) > descriptor['limits']['max_result_bytes']):
        raise CatalogHostError('result')
    expected = {(row['cwd'], row['category']): row for row in snapshot['coverage']}
    seen = set()
    for row in value['coverage']:
        if not isinstance(row, dict) or set(row) != {'cwd', 'category', 'status', 'root_ids', 'evidence_revision', 'reason'}:
            raise CatalogHostError('result')
        key = row['cwd'], row['category']
        if (key in seen or key not in expected or row['category'] not in CATEGORIES
                or not isinstance(row['root_ids'], list) or len(set(row['root_ids'])) != len(row['root_ids'])):
            raise CatalogHostError('result')
        seen.add(key)
        original = expected[key]
        if any(row[field] != original[field] for field in row if field != 'root_ids'):
            raise CatalogHostError('result')
        if row['category'] == 'plugins':
            formats = {item['root_id']: item['format'] for item in plugin_metadata['packages']} if plugin_metadata else None
            def expected_plugin(identity, parent):
                if formats is None:
                    return re.fullmatch(re.escape(parent) + r':native-[0-9]+', identity)
                if formats.get(parent) == '890_host_adapter':
                    return identity == parent
                return formats.get(parent) == 'native_manifest' and re.fullmatch(
                    re.escape('plugin-skill-' + parent) + r':native-[0-9]+', identity)
            if any(not isinstance(identity, str) or not any(expected_plugin(identity, parent)
                   for parent in original['root_ids']) for identity in row['root_ids']):
                raise CatalogHostError('result')
        elif row['root_ids'] != original['root_ids']:
            raise CatalogHostError('result')
    if seen != set(expected) or len(expected) != len(snapshot['scope']['cwds']) * len(CATEGORIES):
        raise CatalogHostError('result')
    _discovery(value, snapshot)
    for error in value['errors']:
        if (not isinstance(error, dict) or set(error) != {'code', 'stage', 'root_id', 'path', 'message', 'affects_completeness'}
                or type(error['affects_completeness']) is not bool
                or any(not isinstance(error[key], str) for key in ('code', 'stage', 'message'))):
            raise CatalogHostError('result')
    files = {os.path.normcase(str(Path(node['canonical_path']))) for node in snapshot['nodes'] if node['kind'] == 'file'}
    systems = [Path(root['canonical_path']) for root in snapshot['roots'] if root['category'] == 'system']
    plugins = {root['plugin']['plugin_id'] for root in snapshot['roots'] if root.get('plugin') is not None}
    cwds = []
    for row in value['data']:
        if (not isinstance(row, dict) or set(row) != {'cwd', 'skills', 'errors'} or row['cwd'] not in snapshot['scope']['cwds']
                or row['cwd'] in cwds or not isinstance(row['skills'], list) or not isinstance(row['errors'], list)):
            raise CatalogHostError('result')
        cwds.append(row['cwd'])
        for skill in row['skills']:
            required = {'name', 'description', 'path', 'scope', 'enabled', 'pluginId'}
            if (not isinstance(skill, dict) or not required <= skill.keys()
                    or not skill.keys() <= required | {'shortDescription', 'interface', 'dependencies'}
                    or any(not isinstance(skill[key], str) for key in ('name', 'description', 'path'))
                    or type(skill['enabled']) is not bool or skill['scope'] not in ('user', 'repo', 'system', 'admin')
                    or skill['pluginId'] is not None and skill['pluginId'] not in plugins
                    or 'shortDescription' in skill and not isinstance(skill['shortDescription'], str)):
                raise CatalogHostError('result')
            if 'interface' in skill:
                interface = skill['interface']
                if (not isinstance(interface, dict) or set(interface) != {'displayName', 'shortDescription', 'iconSmall', 'iconLarge',
                        'iconSmallUrl', 'iconLargeUrl', 'brandColor', 'defaultPrompt'}
                        or any(part is not None and not isinstance(part, str) for part in interface.values())):
                    raise CatalogHostError('result')
            if 'dependencies' in skill:
                dependencies = skill['dependencies']
                if not isinstance(dependencies, dict) or set(dependencies) != {'tools'} or not isinstance(dependencies['tools'], list):
                    raise CatalogHostError('result')
                for tool in dependencies['tools']:
                    if (not isinstance(tool, dict) or not {'type', 'value'} <= tool.keys()
                            or not tool.keys() <= {'type', 'value', 'description', 'transport', 'command', 'url'}
                            or any(not isinstance(part, str) for part in tool.values())):
                        raise CatalogHostError('result')
            path = profiles._directory(skill['path'])
            if os.path.normcase(str(path)) not in files and not any(path.is_relative_to(root) for root in systems):
                raise CatalogHostError('result')
            if skill['pluginId'] is not None and plugin_metadata is not None:
                if not _plugin_reference(skill, snapshot, payloads, plugin_metadata, plugin_source):
                    raise CatalogHostError('result')
        if any(not isinstance(error, dict) or set(error) != {'path', 'message'}
               or any(not isinstance(part, str) for part in error.values()) for error in row['errors']):
            raise CatalogHostError('result')
    if value['complete'] and (not snapshot['capture_complete'] or cwds != snapshot['scope']['cwds']
            or any(row['status'] == 'blocked' for row in value['coverage'])
            or any(error['affects_completeness'] for error in value['errors'])
            or any(row['errors'] for row in value['data'])
            or any(error['affects_completeness'] for error in snapshot['errors'])):
        raise CatalogHostError('result')
    return value  # Partial stays explicitly partial; never synthesize negative evidence.


def _plugin_reference(skill, snapshot, payloads, metadata, source):
    """Check a native-selected physical document; do not parse SKILL names in Python."""
    package = next((row for row in metadata['packages'] if row['plugin_id'] == skill['pluginId']), None)
    if package is None:
        return False
    root = next(row for row in snapshot['roots'] if row['id'] == package['root_id'])
    installed = next(row for row in source['plugins'] if row['id'] == skill['pluginId'])
    path = Path(skill['path'])
    key = lambda value: os.path.normcase(str(Path(value)))
    node = next((row for row in snapshot['nodes'] if row['kind'] == 'file'
                 and key(row['canonical_path']) == key(path)), None)
    if (not installed['included'] or not installed['enabled'] or not installed['valid'] or node is None
            or path.name.casefold() != 'skill.md' or not path.is_relative_to(Path(root['canonical_path']))
            or not Path(node['logical_path']).is_relative_to(Path(root['logical_path']))
            or not isinstance(skill['name'], str) or ':' not in skill['name'] or not skill['name'].rsplit(':', 1)[-1]):
        return False
    files = installed['package']['files']
    relative = path.relative_to(Path(root['canonical_path'])).as_posix()
    logical = Path(node['logical_path']).relative_to(Path(root['logical_path'])).as_posix()
    expected = files.get(relative)
    if (expected is None or files.get(logical) != expected or node['payload_sha256'] != expected
            or payloads.get(expected) is None or _sha(payloads[expected]) != expected):
        return False
    if package['format'] == '890_host_adapter':
        return (skill['name'].startswith(skill['pluginId'] + ':')
                and any(key(item['path']) == key(path) for item in installed['skills']))
    return package['format'] == 'native_manifest'


class SkillCatalogHost:
    def __init__(self, service, *, transport_factory=StdioJsonRpcTransport):
        self.service, self.transport_factory = service, transport_factory
        self._lock = threading.Lock()
        self._pending = None
        self._prepared = None

    @staticmethod
    def identity():
        return identity()

    def available(self):
        """Read-only candidate preflight; list still hashes and pins the binary."""
        try:
            identity()
            if os.name != 'nt' or getattr(self.service, 'root', None) is None:
                return False
            path = validate_local_artifact(Path(self.service.root) / RELEASE['path'])
            return path.stat().st_size == RELEASE['size']
        except (CatalogHostError, OSError, ValueError):
            return False

    @contextmanager
    def prepare(self, owner):
        """Create/pin the private runtime root before capturing absence proofs."""
        with self._lock:
            if self._pending is not None:
                raise CatalogHostError('cleanup', cleanup_session=self._pending)
            if self._prepared is not None:
                raise CatalogHostError('busy')
            pins = ExitStack()
            try:
                base = profiles._directory(self.service.directory(owner)) / 'skill-catalog-capsules'
                for path in (*reversed(base.parents), base):
                    try:
                        path.lstat()
                    except FileNotFoundError:
                        path.mkdir()  # Reject an intervening create instead of adopting it.
                    pins.enter_context(_directory_grant(path))
                self._prepared = dict(owner=owner, base=base, pins=pins, active=True)
            except Exception:
                pins.close()
                raise CatalogHostError('prepare') from None
        try:
            yield self
        finally:
            with self._lock:
                self._prepared['active'] = False
            self.close()

    def close(self):
        with self._lock:
            if self._pending is not None:
                try:
                    self._pending.close()
                except Exception:
                    raise CatalogHostError('cleanup', cleanup_session=self._pending) from None
                self._pending = None
            if self._prepared is not None and not self._prepared['active']:
                self._prepared['pins'].close()
                self._prepared = None

    def list(self, owner, capture, *, deadline=None, cancel_event=None):
        if not self._lock.acquire(blocking=False):
            raise CatalogHostError('busy')
        call, watcher = None, None
        finished = threading.Event()
        try:
            if self._pending is not None:
                raise CatalogHostError('cleanup', cleanup_session=self._pending)
            if (self._prepared is None or not self._prepared['active'] or self._prepared['owner'] != owner
                    or self._prepared['base'] != profiles._directory(self.service.directory(owner)) / 'skill-catalog-capsules'):
                raise CatalogHostError('lease')
            deadline = time.monotonic() + 30 if deadline is None else deadline
            if type(deadline) not in (int, float) or not math.isfinite(deadline):
                raise CatalogHostError('request')
            cancel = cancel_event if cancel_event is not None else threading.Event()
            _check(deadline, cancel)
            release, snapshot, limits, payloads = _inputs(self.service, owner, capture)
            from .skill_plugin_admission import metadata_receipt
            plugin_raw = metadata_receipt(capture, snapshot, owner=owner)
            plugin_metadata = json.loads(plugin_raw) if plugin_raw is not None else None
            deadline = min(deadline, time.monotonic() + limits['deadline_ms'] / 1000)
            _fresh(capture)
            _check(deadline, cancel)
            call = _Call()
            self._pending = call
            executable = call.pins.enter_context(_executable(self.service.root, deadline, cancel, release))
            descriptor, digest = _capsule(call, self._prepared['base'], capture.snapshot_bytes, snapshot, limits, payloads, plugin_raw)
            _check(deadline, cancel)
            try:
                call.transport = self.transport_factory([str(executable), '--workbench-descriptor', str(call.capsule / 'descriptor.json'),
                    '--descriptor-sha256', digest], cwd=str(call.capsule), env=_environment(call.capsule), stderr_limit=0)
            except TransportStartError as error:
                call.transport = error.cleanup_transport
                raise CatalogHostError('startup') from None
            def watch():
                while not finished.wait(.025):
                    if cancel.is_set() or time.monotonic() >= deadline:
                        try:
                            call.close()
                        except Exception:
                            pass
                        return
            watcher = threading.Thread(target=watch, name='skills-catalog-deadline', daemon=True)
            watcher.start()
            result = call.transport.request('initialize', {'clientInfo': {'name': '890_skills_catalog', 'version': '1'},
                'capabilities': {'experimentalApi': True}}, timeout=max(.001, deadline - time.monotonic()))
            proof = dict(version=2, capabilityId=descriptor['capability_id'], snapshotSha256=descriptor['snapshot_sha256'],
                candidateSha256=release['sha256'], scope=snapshot['scope'])
            if (not isinstance(result, dict) or result.get('userAgent') != '890-native-skills-catalog-v7'
                    or result.get('capabilities', {}).get('skillsCatalog') is not True or _json(result.get('skillsCatalog')) != _json(proof)):
                raise CatalogHostError('identity')
            _check(deadline, cancel)
            call.transport.notify('initialized', {})
            value = call.transport.request('skills/list', {'cwds': snapshot['scope']['cwds'], 'forceReload': False},
                timeout=max(.001, deadline - time.monotonic()))
            _check(deadline, cancel)
            value = _result(value, snapshot, descriptor, plugin_metadata, payloads)
            finished.set()
            call.close()
            self._pending = None
            _fresh(capture)  # No process/capsule pins or capture locks; the private root lease stays held.
            _check(deadline, cancel)
            return value
        except (CatalogHostError, WorkspaceConflict):
            raise
        except Exception:
            raise CatalogHostError('read') from None
        finally:
            finished.set()
            try:
                if watcher is not None:
                    watcher.join(timeout=1)
                if call is not None:
                    try:
                        call.close()
                    except Exception:
                        raise CatalogHostError('cleanup', cleanup_session=call) from None
                    self._pending = None
            finally:
                self._lock.release()
