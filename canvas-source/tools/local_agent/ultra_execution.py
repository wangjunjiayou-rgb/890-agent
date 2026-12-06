"""Contextual Ultra selection; only the private R16 owner grants execution."""
from functools import lru_cache
import json
from pathlib import Path
import threading
import time

UNAVAILABLE = '当前聊天的主动多智能体执行不可用，无法使用 Ultra；请核对配置或选择其他思考强度。'


@lru_cache(maxsize=8)
def _verify_installed(root, version, path, sha256, size, file_identity):
    from . import configuration_launcher as launcher
    release = dict(version=version, path=path, sha256=sha256, size=size)
    with launcher._executable(root, time.monotonic() + 20, threading.Event(), release):
        return True


def registered(record=None, *, root=None):
    from . import collaboration_release, configuration_launcher as launcher
    from .artifact_access import validate_local_artifact
    try:
        release = collaboration_release.for_identity(launcher.identity('scalar_catalog_v5', compatible_successor=True))
        if root is not None:
            info = validate_local_artifact(Path(root) / release['path']).stat()
            if info.st_size != release['size']:
                return False
            fingerprint = (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns)
            _verify_installed(root, **release, file_identity=fingerprint)
        if record is not None:
            from .collaboration_coordinator import enabled
            return enabled(record)
        return True
    except (OSError, ValueError, TimeoutError, launcher.LauncherError):
        return False


def source_allows(policy, documents):
    """Original system/user/profile/project intent, without host isolation flags."""
    from .collaboration_coordinator import source_allows as allows
    if not isinstance(policy, dict) or not isinstance(policy.get('_pure_system'), dict):
        return False
    system = policy['_pure_system']
    if 'config_text' not in system:
        return False
    source = [dict(content=system['config_text'] or '', enabled=True)]
    source.extend(dict(content=(item['current']['content'] if 'current' in item else item['content']),
                       enabled=item.get('enabled', True)) for item in documents)
    try:
        return allows(dict(documents=source))
    except (ValueError, TypeError, AttributeError):
        return False


def bundle_documents(record):
    """Caller must hold ConfigurationExecutionHost._inputs for this reference."""
    home = Path(record['reference']['code_home'])
    descriptor = json.loads((home / 'descriptor.json').read_bytes())
    names = ['config.toml']
    if record['profile'] is not None:
        names.append(record['profile'] + '.config.toml')
    return [dict(content=(home / name).read_text(encoding='utf-8'), enabled=True) for name in names] + [
        dict(content=item['content'], enabled=item['enabled']) for item in descriptor['project_layers']]


def fallback_modes(policy):
    """Display availability only; submission retains full native validation."""
    from . import configuration_requirements as requirements, configuration_requirements_reader as reader
    try:
        if 'requirements' not in policy:
            raw = policy['_pure_system']['requirements_raw']
            if reader._preflight(raw, {}):
                return []
            policy = requirements.normalize({'requirements': reader._four_projection(raw)})
        if policy.get('unsupported_fields'):
            return []
        modes = []
        for mode, reviewer in (('auto_review', 'auto_review'), ('request_approval', 'user')):
            if all(requirements.allowed(policy, key) is None or value in requirements.allowed(policy, key)
                   for key, value in (('sandbox_mode', 'workspace-write'), ('approval_policy', 'on-request'),
                                      ('approvals_reviewer', reviewer))):
                modes.append(mode)
        return modes
    except (KeyError, TypeError, ValueError, requirements.RequirementsUnavailable):
        return []


def fallback_mode(policy):
    modes = fallback_modes(policy)
    return modes[0] if modes else None


def new_permissions(policy, documents, values, reviewer, explicit_access_mode):
    from .suggestion_metadata import parse_toml
    if not isinstance(policy, dict) or 'config_text' not in policy.get('_pure_system', {}):
        return None
    profile_id = None
    for text in [policy['_pure_system']['config_text'] or '',
                 *[item['current']['content'] for item in documents if item.get('enabled', True)]]:
        value = parse_toml(text)
        if 'default_permissions' in value:
            profile_id = value['default_permissions']
    if profile_id is not None and (not isinstance(profile_id, str) or not profile_id.strip()):
        return None
    if explicit_access_mode is not None:
        profile_id = None
    mode = ('auto_review' if reviewer == 'auto_review' else 'request_approval'
            if values['approval_policy'] != 'never' else 'full_access'
            if values['sandbox_mode'] == 'danger-full-access' else 'workspace_write')
    modes = fallback_modes(policy)
    return dict(access_mode=mode, permission_profile_id=profile_id,
                fallback_mode=modes[0] if modes else None, fallback_modes=modes)


def captured_permissions(root, record):
    from . import configuration_native as native
    execution = record['execution_policy']
    mode = ('auto_review' if execution['approvalsReviewer'] == 'auto_review' else 'request_approval'
            if execution['approvalPolicy'] != 'never' else 'full_access'
            if execution['sandbox']['type'] == 'dangerFullAccess' else 'workspace_write')
    with native.capture(root, deadline=time.monotonic()+30, cancel_event=threading.Event()) as policy:
        modes = fallback_modes(policy)
    return dict(access_mode=mode, permission_profile_id=(execution['activePermissionProfile'] or {}).get('id'),
                fallback_mode=modes[0] if modes else None, fallback_modes=modes)
