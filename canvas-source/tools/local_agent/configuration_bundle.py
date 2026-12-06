"""Immutable private native inputs; callers supply already authorized captures.

This module does not authorize client paths, parse TOML, start a process, or
publish captures. The host owns owner_root and the per-conversation code_home.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path, PureWindowsPath
import re
import threading
from urllib.parse import urlsplit

from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant


_OWNER = '890-native-configuration-bundle-v1'
_MANIFEST = 'bundle-manifest.json'
_DESCRIPTOR = 'descriptor.json'
_LIMIT = 16 * 1024 * 1024
_CATALOG_LIMIT = 2 * 1024 * 1024
_LOCK = threading.RLock()
_SHA = re.compile(r'[0-9a-f]{64}')
_PROFILE = re.compile(r'[A-Za-z0-9_-]+')
CODE_MODE_HOST_RELEASE = {
    'version': '0.157.1',
    'relative_path': 'tools/local_agent/vendor/codex/0.157.1/windows-x64/bin/codex-code-mode-host.exe',
    'sha256': '5583872360541856fe6207eba0fb8486d9967083fbf4d40e2126ec9bb9c06ead',
    'bytes': 74631472,
}


class BundleError(ValueError):
    """Safe error without source text, credentials or native diagnostics."""


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False,
                      separators=(',', ':'), allow_nan=False).encode('utf-8')


def _sha(value):
    return hashlib.sha256(value).hexdigest()


def _path(value):
    if not isinstance(value, (str, Path)):
        raise BundleError('配置副本路径无效。')
    raw = str(value)
    path = Path(raw)
    if (not path.is_absolute() or not raw or len(raw) > 8192 or '\0' in raw
            or raw.startswith(('\\', '//')) or '..' in raw.replace('\\', '/').split('/')):
        raise BundleError('配置副本必须使用明确的本机绝对路径。')
    for part in path.parts[1:]:
        if ':' in part or part.endswith((' ', '.')) or PureWindowsPath(part).is_reserved():
            raise BundleError('配置副本路径无效。')
    return path


def _raw(value):
    if value is not None and (not isinstance(value, bytes) or len(value) > _LIMIT):
        raise BundleError('配置原文必须是有界的原始字节。')
    if value is not None:
        try:
            value.decode('utf-8-sig')
        except UnicodeDecodeError:
            raise BundleError('配置原文必须使用 UTF-8。') from None
    return value


@dataclass(frozen=True)
class BundleSpec:
    fingerprint: str
    _capture: bytes = field(repr=False)
    _base: bytes | None = field(repr=False)
    _profile: bytes | None = field(repr=False)
    _catalog: bytes | None = field(default=None, repr=False)


@dataclass(frozen=True)
class BundleReference:
    code_home: str
    fingerprint: str
    descriptor_sha256: str
    manifest_sha256: str

    def as_dict(self):
        """Identity only; no descriptor, TOML or credentials."""
        return dict(code_home=self.code_home, fingerprint=self.fingerprint,
                    descriptor_sha256=self.descriptor_sha256, manifest_sha256=self.manifest_sha256)


def _identity(capture, base, profile):
    return {
        'version': 2 if 'resource_mode' in capture else 1,
        **({key: capture[key] for key in ('resource_mode', 'host_provider', 'host_resources')}
           if 'resource_mode' in capture else {}),
        **({'hooks_user_toml': capture['hooks_user_toml']} if 'hooks_user_toml' in capture else {}),
        'cwd': capture['cwd'], 'user_source_dir': capture['user_source_dir'],
        'profile': capture['profile'], 'selection_identity': capture['selection_identity'],
        'launcher_identity': capture['launcher_identity'],
        'base': {'present': base is not None, 'sha256': _sha(base or b'')},
        'profile_file': {'present': profile is not None, 'sha256': _sha(profile or b'')}
                        if capture['profile'] is not None else None,
        'session_flags_sha256': _sha(_json(capture['session_flags'])),
        'project_layers': [{'dot_codex_folder': item['dot_codex_folder'], 'enabled': item['enabled'],
                            'sha256': _sha(item['content'].encode('utf-8'))}
                           for item in capture['project_layers']],
    }


def host_provider_identity(value):
    """Validate the trusted host identity shared by the descriptor and overlay."""
    if (not isinstance(value, dict) or set(value) != {'provider_id', 'base_url', 'env_key'}
            or value['provider_id'] != 'workbench'
            or value['env_key'] not in (None, 'WB_LOCAL_AGENT_API_KEY')):
        raise BundleError('原生资源模式或宿主平台身份无效。')
    address = value['base_url']
    try:
        if (not isinstance(address, str) or not address or len(address) > 4096
                or any(ord(char) < 32 or ord(char) == 127 for char in address)):
            raise ValueError()
        url = urlsplit(address)
        if (not url.hostname or url.username is not None or url.password is not None or url.query or url.fragment
                or not (url.scheme == 'https' or url.scheme == 'http' and url.hostname in ('localhost', '127.0.0.1', '::1'))):
            raise ValueError()
        url.port  # Reject malformed ports before native startup.
    except ValueError:
        raise BundleError('宿主平台地址无效。') from None
    return dict(value)


def code_mode_host_resource(runtime_root):
    """Describe the fixed shared host; the launcher authorizes and pins this root."""
    return dict(kind='code_mode_host', version=CODE_MODE_HOST_RELEASE['version'],
                path=str(_path(runtime_root) / CODE_MODE_HOST_RELEASE['relative_path']),
                sha256=CODE_MODE_HOST_RELEASE['sha256'], bytes=CODE_MODE_HOST_RELEASE['bytes'])


def _resource_runtime_root(resources):
    # Rebuild immutable data only. A manifest cannot authorize its own install
    # root: open_session compares this resource with its actual application root.
    if not isinstance(resources, list) or len(resources) != 2 or not isinstance(resources[1], dict):
        raise BundleError('共享工具执行组件身份无效。')
    path = _path(resources[1].get('path'))
    depth = len(Path(CODE_MODE_HOST_RELEASE['relative_path']).parts)
    if len(path.parents) < depth:
        raise BundleError('共享工具执行组件身份无效。')
    root = path.parents[depth - 1]
    if resources[1] != code_mode_host_resource(root):
        raise BundleError('共享工具执行组件身份无效。')
    return root


def model_catalog_resource(raw, *, resource_mode='scalar_catalog_v1'):
    """Derive safe identity from exact bytes; native validates full ModelInfo."""
    try:
        if not isinstance(raw, bytes) or not 1 <= len(raw) <= _CATALOG_LIMIT:
            raise ValueError()
        value = json.loads(raw.decode('utf-8'))
        if not isinstance(value, dict) or set(value) != {'models'}:
            raise ValueError()
        models = value['models']
        if (resource_mode not in ('scalar_catalog_v1', 'scalar_catalog_v2', 'scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5')
                or not isinstance(models, list) or not 1 <= len(models) <= 256
                or resource_mode == 'scalar_catalog_v1' and len(models) != 1
                or any(not isinstance(row, dict) for row in models)):
            raise ValueError()
        slugs = []
        for row in models:
            model = row.get('slug')
            if (not isinstance(model, str) or not 1 <= len(model.encode('utf-8')) <= 256
                    or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in model)
                    or row.get('auto_review_model_override') != model or model in slugs):
                raise ValueError()
            slugs.append(model)
        _json(value)  # Reject non-JSON numbers and invalid Unicode without rewriting bytes.
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise BundleError('宿主模型目录内容或身份无效。') from None
    identity = {'model': slugs[0]} if resource_mode == 'scalar_catalog_v1' else {'models': slugs}
    return dict(kind='model_catalog', relative_path='models.json', sha256=_sha(raw), bytes=len(raw), **identity)


def make_spec(*, cwd, user_source_dir, base_bytes, profile, profile_bytes,
              project_layers, session_flags, launcher_identity, selection_identity,
              resource_mode=None, host_provider=None, host_resources=None, model_catalog_bytes=None,
              runtime_root=None, hooks_user_toml=None):
    """Freeze trusted captures in memory. None means source-missing, not empty."""
    cwd, user_source_dir = _path(cwd), _path(user_source_dir)
    base_bytes, profile_bytes = _raw(base_bytes), _raw(profile_bytes)
    if (profile is not None and (not isinstance(profile, str) or not _PROFILE.fullmatch(profile))
            or profile is None and profile_bytes is not None):
        raise BundleError('配置档案选择无效。')
    if (not isinstance(selection_identity, str) or not selection_identity
            or len(selection_identity.encode('utf-8')) > 4096 or '\0' in selection_identity):
        raise BundleError('配置档案选择身份无效。')
    if (not isinstance(launcher_identity, dict) or set(launcher_identity) != {'version', 'sha256'}
            or not isinstance(launcher_identity['version'], str) or not launcher_identity['version']
            or len(launcher_identity['version']) > 128
            or not isinstance(launcher_identity['sha256'], str)
            or not _SHA.fullmatch(launcher_identity['sha256'])):
        raise BundleError('原生启动组件身份无效。')
    if (not isinstance(session_flags, list) or len(session_flags) > 256
            or any(not isinstance(item, str) or '\0' in item for item in session_flags)
            or not isinstance(project_layers, list) or len(project_layers) > 256):
        raise BundleError('配置层或会话覆盖格式无效。')
    checked, previous = [], None
    for item in project_layers:
        if (not isinstance(item, dict) or set(item) != {'dot_codex_folder', 'content', 'enabled'}
                or not isinstance(item['content'], str) or type(item['enabled']) is not bool):
            raise BundleError('项目配置层格式无效。')
        folder = _path(item['dot_codex_folder'])
        if (folder.name != '.codex' or not cwd.is_relative_to(folder.parent)
                or previous is not None and (folder == previous or not folder.parent.is_relative_to(previous.parent))):
            raise BundleError('项目配置层必须从授权根依次指向当前目录。')
        checked.append(dict(dot_codex_folder=str(folder), content=item['content'], enabled=item['enabled']))
        previous = folder
    capture = dict(cwd=str(cwd), user_source_dir=str(user_source_dir), profile=profile,
                   project_layers=checked, session_flags=list(session_flags),
                   launcher_identity=dict(launcher_identity), selection_identity=selection_identity)
    if runtime_root is not None and resource_mode not in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
        raise BundleError('共享工具执行组件需要明确的资源模式。')
    if any(value is not None for value in (resource_mode, host_provider, host_resources, model_catalog_bytes)):
        if resource_mode in ('scalar_catalog_v1', 'scalar_catalog_v2', 'scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
            if resource_mode in ('scalar_catalog_v2', 'scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5') and model_catalog_bytes is None:
                raise BundleError('宿主模型目录清单与原始字节不一致。')
            resources = [model_catalog_resource(model_catalog_bytes, resource_mode=resource_mode)] if model_catalog_bytes is not None else []
            if resource_mode in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
                runtime_root = _path(runtime_root)
                resources.append(code_mode_host_resource(runtime_root))
                capture['runtime_root'] = str(runtime_root)
            try:
                if host_resources is not None and (not isinstance(host_resources, list)
                        or _json(host_resources) != _json(resources)):
                    raise ValueError()
            except (ValueError, TypeError, UnicodeError, RecursionError):
                raise BundleError('宿主模型目录清单与原始字节不一致。') from None
        elif resource_mode == 'scalar_v1' and isinstance(host_resources, list) and not host_resources and model_catalog_bytes is None:
            resources = []
        else:
            raise BundleError('原生资源模式或宿主平台身份无效。')
        capture.update(resource_mode=resource_mode, host_provider=host_provider_identity(host_provider), host_resources=resources)
    if hooks_user_toml is not None:
        from .configuration_hooks import validate_admission
        if resource_mode != 'scalar_catalog_v5':
            raise BundleError('Hooks 需要明确的 V5 配置准入。')
        hooks = validate_admission(hooks_user_toml, base_bytes, profile_bytes, profile_selected=profile is not None,
            project_layers=checked, user_source_dir=user_source_dir)
        if hooks['source_revision'] != selection_identity:
            raise BundleError('Hooks 来源与已受理的配置版本不一致。')
        capture['hooks_user_toml'] = hooks
    try:
        encoded = _json(capture)
        identity = _identity(capture, base_bytes, profile_bytes)
    except (UnicodeError, ValueError, TypeError):
        raise BundleError('配置副本包含无效文本。') from None
    if len(encoded) > _LIMIT:
        raise BundleError('配置描述超过大小限制。')
    return BundleSpec(_sha(_json(identity)), encoded, base_bytes, profile_bytes, model_catalog_bytes)


def _inputs(spec, home):
    if not isinstance(spec, BundleSpec):
        raise BundleError('配置副本身份无效。')
    try:
        capture = json.loads(spec._capture)
        checked = make_spec(**capture, base_bytes=spec._base, profile_bytes=spec._profile, model_catalog_bytes=spec._catalog)
        if checked != spec:
            raise BundleError('配置副本内容已改变。')
    except BundleError:
        raise
    except (ValueError, TypeError, KeyError, AttributeError):
        raise BundleError('配置副本身份无效。') from None
    identity = _identity(capture, spec._base, spec._profile)
    if _sha(_json(identity)) != spec.fingerprint:
        raise BundleError('配置副本内容已改变。')
    files = {'config.toml': spec._base or b''}
    if capture['profile'] is not None:
        filename = capture['profile'] + '.config.toml'
        _path(home / filename)  # A legal profile name can still be a Windows device.
        files[filename] = spec._profile or b''
    if spec._catalog is not None:
        files['models.json'] = spec._catalog
    descriptor = {key: capture[key] for key in ('cwd', 'user_source_dir', 'profile', 'session_flags', 'project_layers')}
    if 'resource_mode' in capture:
        descriptor.update({key: capture[key] for key in ('resource_mode', 'host_provider', 'host_resources')})
    if 'hooks_user_toml' in capture:
        descriptor['hooks_user_toml'] = capture['hooks_user_toml']
    descriptor.update(version=identity['version'], code_home=str(home), base_sha256=identity['base']['sha256'],
                      profile_sha256=identity['profile_file']['sha256'] if identity['profile_file'] else None)
    files[_DESCRIPTOR] = _json(descriptor)
    if len(files[_DESCRIPTOR]) > _LIMIT:
        raise BundleError('配置描述超过大小限制。')
    manifest = dict(version=1, owner=_OWNER, code_home=str(home), fingerprint=spec.fingerprint,
                    identity=identity, files={name: {'size': len(data), 'sha256': _sha(data)} for name, data in files.items()})
    files[_MANIFEST] = _json(manifest)
    reference = BundleReference(str(home), spec.fingerprint, _sha(files[_DESCRIPTOR]), _sha(files[_MANIFEST]))
    return files, reference


@contextmanager
def _directories(owner_root, home, *, create=False):
    root, home = _path(owner_root), _path(home)
    if home == root or not home.is_relative_to(root):
        raise BundleError('配置副本不属于当前私有目录。')
    with ExitStack() as held:
        for directory in (*reversed(root.parents), root):
            held.enter_context(_directory_grant(directory))
        current = root
        for part in home.relative_to(root).parts:
            current = current / part
            if create and not current.exists():
                current.mkdir()
            held.enter_context(_directory_grant(current))
        yield home


def _hold_file(held, path, limit):
    identity = file_identity(path.lstat())
    stream = held.enter_context(open_registered_file(path, identity))
    raw = stream.read(limit + 1)
    if len(raw) > limit or file_identity(os.fstat(stream.fileno())) != identity:
        raise BundleError('配置副本文件已改变。')
    return raw


@contextmanager
def verify_bundle(owner_root, reference, *, _include_spec=False):
    """Pin all ancestor directories and immutable inputs for the caller's lifetime."""
    if (not isinstance(reference, BundleReference)
            or any(not isinstance(value, str) or not _SHA.fullmatch(value) for value in (
                reference.fingerprint, reference.descriptor_sha256, reference.manifest_sha256))):
        raise BundleError('配置副本引用无效。')
    try:
        with _directories(owner_root, reference.code_home) as home, ExitStack() as held:
            manifest_bytes = _hold_file(held, home / _MANIFEST, _LIMIT)
            if _sha(manifest_bytes) != reference.manifest_sha256:
                raise BundleError('配置副本清单已改变。')
            manifest = json.loads(manifest_bytes)
            if (set(manifest) != {'version', 'owner', 'code_home', 'fingerprint', 'identity', 'files'}
                    or manifest['version'] != 1 or manifest['owner'] != _OWNER
                    or manifest['code_home'] != str(home) or manifest['fingerprint'] != reference.fingerprint
                    or _sha(_json(manifest['identity'])) != reference.fingerprint):
                raise BundleError('配置副本归属无效。')
            name = manifest['identity']['profile']
            if name is not None and (not isinstance(name, str) or not _PROFILE.fullmatch(name)):
                raise BundleError('配置副本档案身份无效。')
            expected = {'config.toml', _DESCRIPTOR} | ({name + '.config.toml'} if name is not None else set())
            if (manifest['identity'].get('resource_mode') in ('scalar_catalog_v1', 'scalar_catalog_v2', 'scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5')
                    and manifest['identity'].get('host_resources')):
                expected.add('models.json')
            if set(manifest['files']) != expected:
                raise BundleError('配置副本输入集合无效。')
            inputs = {}
            for filename, record in manifest['files'].items():
                raw = _hold_file(held, home / filename, _CATALOG_LIMIT if filename == 'models.json' else _LIMIT)
                if record != {'size': len(raw), 'sha256': _sha(raw)}:
                    raise BundleError('配置副本输入已改变。')
                inputs[filename] = raw
            if _sha(inputs[_DESCRIPTOR]) != reference.descriptor_sha256:
                raise BundleError('配置副本描述已改变。')
            descriptor = json.loads(inputs[_DESCRIPTOR])
            identity = manifest['identity']
            capture = {key: descriptor[key] for key in ('cwd', 'user_source_dir', 'profile', 'project_layers', 'session_flags')}
            if descriptor.get('version') == 2:
                capture.update({key: descriptor[key] for key in ('resource_mode', 'host_provider', 'host_resources')})
                if capture['resource_mode'] in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
                    capture['runtime_root'] = _resource_runtime_root(capture['host_resources'])
            if 'hooks_user_toml' in descriptor:
                capture['hooks_user_toml'] = descriptor['hooks_user_toml']
            capture.update(selection_identity=identity['selection_identity'], launcher_identity=identity['launcher_identity'])
            rebuilt = make_spec(**capture, base_bytes=inputs['config.toml'] if identity['base']['present'] else None,
                profile_bytes=inputs[name + '.config.toml'] if name is not None and identity['profile_file']['present'] else None,
                model_catalog_bytes=inputs.get('models.json'))
            files, expected_reference = _inputs(rebuilt, home)
            if expected_reference != reference or files[_MANIFEST] != manifest_bytes or any(files[key] != raw for key, raw in inputs.items()):
                raise BundleError('配置副本描述与输入不一致。')
            yield rebuilt if _include_spec else reference
    except BundleError:
        raise
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        raise BundleError('无法验证私有配置副本。') from None


@contextmanager
def verified_spec(owner_root, reference):
    """Borrow immutable inputs while their original verification pins are held."""
    verified = verify_bundle(owner_root, reference, _include_spec=True)
    spec = verified.__enter__()
    try:
        yield spec
    finally:
        # Preserve the caller's authorization/CAS exception while releasing pins.
        verified.__exit__(None, None, None)


def materialize(owner_root, code_home, spec):
    """Create once, or verify exact same inputs. Never adopt an unmarked home.

    A partial failed write remains untrusted and is not automatically repaired.
    Extra native state files are allowed only after a complete matching manifest.
    """
    home = _path(code_home)
    files, reference = _inputs(spec, home)
    try:
        with _LOCK, _directories(owner_root, home, create=True):
            if (home / _MANIFEST).exists():
                with verify_bundle(owner_root, reference):
                    return reference
            if any(home.iterdir()):
                raise BundleError('不能采用已有的非空配置目录。')
            for name, raw in files.items():  # Commit the manifest last.
                with (home / name).open('xb') as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
            with verify_bundle(owner_root, reference):
                return reference
    except BundleError:
        raise
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        raise BundleError('无法创建私有配置副本。') from None
