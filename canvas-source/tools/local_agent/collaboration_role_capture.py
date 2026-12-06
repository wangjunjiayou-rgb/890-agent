"""Capture native agent-role inputs under actual admitted resource read grants.

Only inventory and bytes are collected here. The pinned native parser retains
role merge precedence, default roles, validation and warning semantics.
"""
from contextlib import ExitStack
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
from types import MappingProxyType

from . import configuration_bundle as bundle, configuration_layers as layers
from .artifact_access import open_registered_file
from .file_open_with import _directory_grant
from .skill_catalog_context import ChatCatalogContext
from . import configuration_requirements_reader as system_reader
from .suggestion_metadata import parse_toml
from .workspace import WorkspaceConflict


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()


@dataclass(frozen=True)
class RoleCapture:
    snapshot_bytes: bytes
    payloads: object
    _validate: object
    _origin_context: object = field(default=None, init=False, repr=False, compare=False)

    @property
    def snapshot(self):
        return json.loads(self.snapshot_bytes)

    def revalidate(self):
        self._validate()


def capture(context, reference, owner_root):
    if type(context) is not ChatCatalogContext or not isinstance(reference, bundle.BundleReference):
        raise WorkspaceConflict('角色资源缺少真实配置捕获。')
    owner_root = bundle._path(owner_root)

    def read():
        context.revalidate()
        value = context.snapshot
        if value['reference'] != reference.as_dict():
            raise WorkspaceConflict('角色资源与原配置引用不一致。')
        grants = [owner_root / 'desktop',
            *(Path(item['root']) for item in value['source_context']['grants']),
            Path(value['source_context']['workdir']),
            *(Path(item['path']) for item in value['workspace_roots']),
            *(Path(item['root']) for item in (value['execution_context'] or {}).get('grants', []))]
        files, directories, payloads, proofs, total = {}, {}, {}, {}, 0
        with ExitStack() as pins:
            # The same native KnownFolder namespace used by existing policy capture;
            # never a caller-selected path or the mutable ProgramData environment.
            system = pins.enter_context(system_reader.capture_pure_system())
            system_path = Path(system['directory']) / 'config.toml'
            system_stamp = system['source_stamp']['config']
            system_raw = None
            if system['config_text'] is not None:
                stream = pins.enter_context(open_registered_file(system_path, system_stamp['identity']))
                system_raw = stream.read(system_reader.SOURCE_LIMIT + 1)
                if (len(system_raw) > system_reader.SOURCE_LIMIT
                        or hashlib.sha256(system_raw).hexdigest() != system_stamp['sha256']):
                    raise WorkspaceConflict('系统角色配置在捕获期间发生变化。')
                payloads[system_stamp['sha256']] = system_raw
                total = len(system_raw)
            system_config = dict(path=str(system_path),
                sha256=system_stamp.get('sha256'), bytes=len(system_raw) if system_raw is not None else 0)
            grants.append(Path(system['directory']))
            documents = [dict(path=str(system_path), content=system['config_text'] or '', enabled=True),
                         *value['documents']]
            pinned = set()

            def admit(path):
                path = bundle._path(os.path.abspath(path))
                if not any(path.is_relative_to(root) for root in grants):
                    raise WorkspaceConflict('角色配置路径超出当前明确授权目录。')
                # Pin existing ancestors only; a missing inventory stays absent.
                for directory in (*reversed(path.parent.parents), path.parent):
                    node = layers._node(directory)
                    proofs[str(directory)] = node
                    if node is None:
                        break
                    if node['kind'] != 'directory':
                        raise WorkspaceConflict('角色配置祖先不是实际目录。')
                    if directory not in pinned:
                        pins.enter_context(_directory_grant(directory))
                        pinned.add(directory)
                return path

            def file(path):
                nonlocal total
                path = admit(path)
                if str(path) in files:
                    return str(path)
                node = layers._node(path)
                proofs[str(path)] = node
                if node is None:
                    return None
                if node['kind'] != 'file':
                    raise WorkspaceConflict('角色配置必须是独立普通文件。')
                with open_registered_file(path, node['identity']) as stream:
                    raw = stream.read(256 * 1024 + 1)
                raw.decode('utf-8')
                total += len(raw)
                if len(raw) > 256 * 1024 or total > 8 * 1024 * 1024 or len(files) >= 256:
                    raise WorkspaceConflict('角色配置超过捕获预算，未截断或放宽权限。')
                sha = hashlib.sha256(raw).hexdigest()
                files[str(path)] = dict(path=str(path), sha256=sha, bytes=len(raw))
                payloads[sha] = raw
                return str(path)

            for document in documents:
                if not document['enabled']:
                    continue
                folder = Path(document['path']).parent
                data = parse_toml(document['content'])
                agents = data.get('agents', {}) if isinstance(data, dict) else {}
                if isinstance(agents, dict):
                    for role in agents.values():
                        if isinstance(role, dict) and isinstance(role.get('config_file'), str):
                            path = Path(role['config_file'])
                            file(path if path.is_absolute() else folder / path)
                directory = admit(folder / 'agents')
                if str(directory) in directories:
                    continue
                if len(directories) >= 256:
                    raise WorkspaceConflict('角色目录超过捕获预算。')
                node = layers._node(directory)
                proofs[str(directory)] = node
                entries = []
                if node is not None:
                    if node['kind'] != 'directory':
                        raise WorkspaceConflict('角色目录不是实际目录。')
                    pins.enter_context(_directory_grant(directory))
                    names = sorted(item.name for item in directory.iterdir())
                    proofs[str(directory) + '/listing'] = names
                    if len(names) > 4096:
                        raise WorkspaceConflict('角色目录清单超过捕获预算。')
                    for name in names:
                        if Path(name).suffix == '.toml':
                            path = file(directory / name)
                            if path is not None:
                                entries.append(path)
                directories[str(directory)] = dict(path=str(directory), files=sorted(entries))
            with bundle.verify_bundle(Path(reference.code_home).parent, reference):
                catalog = (Path(reference.code_home) / 'models.json').read_bytes()
            # Close all content/listing observation windows before returning.
            for path, expected in proofs.items():
                if path.endswith('/listing'):
                    current = sorted(item.name for item in Path(path[:-8]).iterdir())
                else:
                    current = layers._node(Path(path))
                if current != expected:
                    raise WorkspaceConflict('角色配置在捕获期间发生变化。')
            context.revalidate()
            system_reader.verify_pure_system(system)
            snapshot = dict(schema_version=2, system_config=system_config,
                model_catalog_sha256=hashlib.sha256(catalog).hexdigest(),
                role_files=sorted(files.values(), key=lambda item: item['path']),
                role_directories=sorted(directories.values(), key=lambda item: item['path']))
            return _json(snapshot), payloads, _json(dict(paths=proofs, system=system['source_stamp']))

    raw, payloads, proof = read()
    def revalidate():
        actual = read()
        if actual != (raw, payloads, proof):
            raise WorkspaceConflict('角色配置来源或目录清单已改变。')
    revalidate()
    captured = RoleCapture(raw, MappingProxyType(payloads), revalidate)
    object.__setattr__(captured, '_origin_context', context)
    return captured
