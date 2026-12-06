"""Owned captured-config app-server launch; admission is a mandatory caller lease.

This trusted backend API does not capture resources, approve tools or start turns.
The caller must provide its complete admitted capsule and a private environment.
"""
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path, PureWindowsPath
import threading
import time

from . import configuration_bundle as bundle
from . import configuration_native as native
from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .configuration_execution_release import RELEASE as SKILLS_EXECUTION_RELEASE
from .file_open_with import _directory_grant
from .native_startup_clock import expiry, local_preparation
from .transport import RpcError, StdioJsonRpcTransport, TransportError, TransportStartError


RELEASE = {
    'version': '0.157.1',
    'path': 'tools/local_agent/vendor/configuration-launcher/0.157.1/windows-x64/workbench-app-server.exe',
    'sha256': '88df775bfc505b3526eab9f62dd17108c66204feda456720ef7624712c9b9c3b',
    'size': 203955200,
}

CATALOG_RELEASE = {
    'version': '0.157.1',
    'path': 'tools/local_agent/vendor/configuration-launcher/0.157.1-catalog-b527d5aa/windows-x64/workbench-app-server.exe',
    'sha256': 'b527d5aabe320bd605af8e9275a9ad9f6dd33bc05037771c115a1e0980497ef0',
    'size': 204611584,
}

# Backend registration only: (original version, original SHA256) -> verified
# compatible executable metadata. Inventory changes never alter bundle identity.
COMPATIBLE_EXECUTION_RELEASES = {
    (value['version'], value['sha256']): SKILLS_EXECUTION_RELEASE
    for value in (RELEASE, CATALOG_RELEASE)
}


class LauncherError(TransportError):
    def __init__(self, stage, *, cleanup_session=None):
        self.stage = stage
        # Private lifecycle authority only; never include it in error text or
        # persisted/public diagnostics. The caller must retain it for close().
        self.cleanup_session = cleanup_session
        message = {
            'memory': '本地助手初始化记忆失败，任务尚未开始执行。',
            'memory-model': '当前聊天的旧模型配置不支持记忆。请新建聊天，或在“个性化”中关闭记忆后继续。',
            'skills': '本地助手初始化技能失败，任务尚未开始执行。',
            'skills-timeout': '本地助手初始化技能超时，任务尚未开始执行。',
        }.get(stage, '原生配置启动未完成：' + stage)
        super().__init__(message)


def identity(resource_mode=None, *, compatible_successor=False):
    if type(compatible_successor) is not bool or resource_mode not in (
            None, 'scalar_v1', 'scalar_catalog_v1', 'scalar_catalog_v2', 'scalar_catalog_v3',
            'scalar_catalog_v4', 'scalar_catalog_v5'):
        raise LauncherError('identity')
    release = RELEASE if resource_mode is None else CATALOG_RELEASE
    result = {'version': release['version'], 'sha256': release['sha256']}
    if resource_mode not in (None, 'scalar_v1', 'scalar_catalog_v1'):
        if not compatible_successor:
            raise LauncherError('identity')
        _release_for(result, compatible_successor=True)
    return result  # Keep the admitted original identity in the immutable bundle.


def _release_for(value, *, compatible_successor=False):
    if type(compatible_successor) is not bool:
        raise LauncherError('identity')
    for release in (RELEASE, CATALOG_RELEASE):
        if value == {'version': release['version'], 'sha256': release['sha256']}:
            if not compatible_successor:
                return dict(release)
            registry = COMPATIBLE_EXECUTION_RELEASES
            successor = registry.get((release['version'], release['sha256'])) if isinstance(registry, dict) else None
            if (not isinstance(successor, dict) or set(successor) != {'version', 'path', 'sha256', 'size'}
                    or not isinstance(successor['version'], str) or not successor['version'].strip()
                    or any(char in successor['version'] for char in '\0\r\n')
                    or not isinstance(successor['sha256'], str) or len(successor['sha256']) != 64
                    or any(char not in '0123456789abcdef' for char in successor['sha256'])
                    or successor['sha256'] == release['sha256']
                    or type(successor['size']) is not int or successor['size'] <= 0
                    or not isinstance(successor['path'], str) or not successor['path'] or '\0' in successor['path']):
                raise LauncherError('identity')
            path = PureWindowsPath(successor['path'])
            if (path.anchor or not path.parts or '..' in path.parts
                    or path == PureWindowsPath(release['path'])):
                raise LauncherError('identity')
            return dict(successor)
    raise LauncherError('identity')


def _check(deadline, cancel):
    if cancel.is_set():
        raise LauncherError('cancelled')
    if time.monotonic() >= expiry(deadline):
        raise LauncherError('timeout')


class _AttachedSideFactory:
    """Backend-only selector for the separately qualified, durable side launcher."""
    def __init__(self, factory):
        if not callable(factory):
            raise LauncherError('side-conversation')
        self.factory = factory

    def __call__(self, *args, **kwargs):
        return self.factory(*args, **kwargs)


class _SessionImportFactory:
    """Selected only by the host's separate import-session lifecycle entrypoint."""
    def __init__(self, factory, *, provider=None):
        if not callable(factory) or provider not in (None, 'claude-cowork'):
            raise LauncherError('session-import')
        self.factory = factory
        self.provider = provider

    def __call__(self, *args, **kwargs):
        return self.factory(*args, **kwargs)


def _side_release_for(identity, *, attached=False):
    """A private side thread may inherit only a verified compatible parent runtime."""
    from . import owner_execution_release
    parent = _release_for(identity, compatible_successor=True)
    if attached:
        from .attached_side_release import RELEASE as side
    else:
        side = owner_execution_release.RELEASE
    if (side is None or parent['version'] != side['version']
            or parent['sha256'] != owner_execution_release.PARENT_SHA256):
        raise LauncherError('side-conversation')
    return dict(side)


@contextmanager
def _executable(root, deadline, cancel, release=None):
    if os.name != 'nt':
        raise LauncherError('platform')
    release = RELEASE if release is None else release
    path = validate_local_artifact(Path(root) / release['path'])
    with ExitStack() as pins:
        for directory in reversed(path.parents):
            _check(deadline, cancel)
            pins.enter_context(_directory_grant(directory))
        details = file_identity(path.stat())
        if details['st_size'] != release['size']:
            raise LauncherError('identity')
        stream = pins.enter_context(open_registered_file(path, details))
        digest = hashlib.sha256()
        while True:
            _check(deadline, cancel)
            block = stream.read(1024 * 1024)
            if not block:
                break
            digest.update(block)
        if digest.hexdigest() != release['sha256']:
            raise LauncherError('identity')
        yield path


class AttachedSideArchiveScopeError(ValueError):
    """The admitted launcher refused a multi-thread archive before modifying it."""


class LauncherSession:
    """Transport-compatible process owner; all source/exe/admission pins outlive it."""
    def __init__(self, transport, pins, skills=None, environment=None, collaboration=None, side_conversation=None, *, attached=False, session_import=None):
        self._transport = transport
        self._pins = pins
        self._skills = skills
        self._environment = environment
        self._collaboration = collaboration
        self._side_conversation = side_conversation
        self._session_import = session_import
        self._attached = attached
        self._close_lock = threading.Lock()
        self._closed = False
        self.initialize_result = None

    @property
    def pid(self):
        return self._transport.pid if self._transport is not None else None

    @property
    def returncode(self):
        return self._transport.returncode if self._transport is not None else 0

    @property
    def stderr_tail(self):
        # Native Core diagnostics can contain arbitrary configured strings.
        return ''

    def request(self, method, params=None, *, timeout=30):
        if self._session_import is not None:
            from .session_import_capsule import ALLOWED_RPC
            if method not in ALLOWED_RPC:
                raise LauncherError('session-import-method')
            self._session_import.validate_live()
        try:
            return self._transport.request(method, params, timeout=timeout)
        except RpcError as error:
            if method == 'thread/delete' and self._attached and self._side_conversation is not None and error.code == -32600 and error.data is None:
                from .attached_side_delete import AttachedSideDeleteReferenceError, AttachedSideDeleteScopeError
                if str(error) == 'attached side deletion scope is unconfirmed':
                    raise AttachedSideDeleteScopeError('原生侧聊及其子任务与确认的删除范围不一致。') from None
                message = str(error)
                if message.startswith('cannot delete thread ') and message.endswith(': forked history still references it'):
                    from .side_conversation_capsule import native_id
                    target = message.removeprefix('cannot delete thread ').removesuffix(': forked history still references it')
                    if native_id(target):
                        raise AttachedSideDeleteReferenceError('其他聊天仍引用这段原生历史。') from None
            if (method == 'thread/archive' and self._attached and self._side_conversation is not None and error.code == -32600
                    and error.data is None and str(error) == 'attached side archive would include spawned descendants'):
                raise AttachedSideArchiveScopeError('此侧聊含有关联的子任务，单独归档会影响这些子任务。') from None
            raise RpcError(error.code, '原生配置请求被拒绝。') from None
        except TransportError as error:
            raise type(error)('原生配置连接不可用。') from None

    def notify(self, method, params=None):
        if self._session_import is not None:
            if method != 'initialized':
                raise LauncherError('session-import-method')
            self._session_import.validate_live()
        return self._transport.notify(method, params)

    def respond(self, request_id, result=None, *, error=None):
        return self._transport.respond(request_id, result, error=error)

    def next_event(self, timeout=None):
        event = self._transport.next_event(timeout)
        if isinstance(event, dict) and event.get('method') == 'configWarning':
            # Fixed 0.157.1 ConfigWarningNotification has summary/details/path/
            # range; each can contain a raw config diagnostic. Keep the signal.
            return {'method': 'configWarning', 'params': {
                'summary': '原生配置包含警告，请检查已授权的配置文件。', 'details': None}}
        return event

    def capture_execution_policy(self, *, cwd, model, explicit_access_mode=None, timeout=20):
        """Resolve native execution permissions without a model turn.

        A disposable new thread resolves the captured configuration, whereas a
        resumed thread may retain a previous Plan override. The caller keeps
        this private result and closes the preflight session before discovery.
        """
        if not Path(cwd).is_absolute() or not isinstance(model, str) or not model.strip():
            raise LauncherError('execution-policy')
        params = {'cwd': str(cwd), 'model': model, 'ephemeral': True}
        if explicit_access_mode is not None:
            if explicit_access_mode not in ('workspace_write', 'request_approval', 'auto_review', 'full_access'):
                raise LauncherError('execution-policy')
            # Native ConfigOverrides selects the explicit legacy preset over a
            # configured named profile, while still enforcing managed policy.
            # Only the host preset is supplied; no client TOML/RPC is accepted.
            params.update(sandbox='danger-full-access' if explicit_access_mode == 'full_access' else 'workspace-write',
                approvalPolicy='on-request' if explicit_access_mode in ('request_approval', 'auto_review') else 'never',
                approvalsReviewer='auto_review' if explicit_access_mode == 'auto_review' else 'user',
                config={'sandbox_workspace_write.network_access': explicit_access_mode == 'full_access'})
        try:
            result = self.request('thread/start', params, timeout=timeout)
            policy = {key: deepcopy(result[key]) for key in
                      ('approvalPolicy', 'approvalsReviewer', 'sandbox', 'activePermissionProfile')}
            profile = policy['activePermissionProfile']
            if (not isinstance(policy['approvalPolicy'], (str, dict))
                    or policy['approvalsReviewer'] not in ('user', 'auto_review')
                    or not isinstance(policy['sandbox'], dict)
                    or not isinstance(policy['sandbox'].get('type'), str)
                    or profile is not None and (not isinstance(profile, dict)
                        or not isinstance(profile.get('id'), str) or not profile['id'])):
                raise ValueError()
            return policy
        except Exception:
            raise LauncherError('execution-policy') from None

    def close(self):
        with self._close_lock:
            if not self._closed:
                # A failed process cleanup must not release the protected inputs.
                try:
                    if self._transport is not None:
                        self._transport.close()
                        if self._transport.returncode is None:
                            raise LauncherError('cleanup')
                    if self._skills is not None:
                        self._skills.close()
                        self._skills = None
                    if self._environment is not None:
                        self._environment.close()
                        self._environment = None
                    if self._session_import is not None:
                        self._session_import.close()
                        self._session_import = None
                    self._pins.close()
                    if self._collaboration is not None:
                        self._collaboration.close()
                        self._collaboration = None
                    if self._side_conversation is not None:
                        self._side_conversation.close()
                        self._side_conversation = None
                except Exception:
                    raise LauncherError('cleanup') from None
                self._closed = True

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def open_session(root, owner_root, reference, *, cwd, env, requirements_snapshot,
                 admit_capsule, deadline, cancel_event=None,
                 transport_factory=StdioJsonRpcTransport, compatible_successor=False,
                 skills_factory=None, environment_factory=None, collaboration_factory=None, side_conversation_factory=None, memory_factory=None,
                 session_import_factory=None, verify_history_policy=None):
    """Pin, admit, initialize and verify complete policy before returning a session.

    admit_capsule(reference) must return a context manager. It performs the host's
    complete resource/permission admission in __enter__, before any process starts,
    and retains its resources until the native process has stopped in close().
    compatible_successor is an explicit trusted-backend opt-in; it never changes
    the captured bundle or accepts caller-supplied executable metadata.
    skills_factory builds private inputs for the selected executable after the
    original capsule admission. Its input and publisher leases outlive the process.
    """
    if type(expiry(deadline)) not in (int, float) or not math.isfinite(expiry(deadline)):
        raise LauncherError('request')
    cancel = cancel_event if cancel_event is not None else threading.Event()
    _check(deadline, cancel)
    if (not isinstance(requirements_snapshot, dict)
            or requirements_snapshot.get('native_helper_version') != 3
            or not callable(admit_capsule) or not isinstance(env, dict)
            or any(not isinstance(key, str) or not isinstance(value, str) or '\0' in key + value for key, value in env.items())
            or len({key.upper() for key in env}) != len(env)
            or memory_factory is not None and (not callable(memory_factory) or compatible_successor is not True
                or side_conversation_factory is not None)
            or skills_factory is not None and (not callable(skills_factory) or compatible_successor is not True)
            or environment_factory is not None and (not callable(environment_factory) or compatible_successor is not True)
            or collaboration_factory is not None and (not callable(collaboration_factory) or compatible_successor is not True)
            or side_conversation_factory is not None and (not callable(side_conversation_factory) or compatible_successor is not True)
            or collaboration_factory is not None and side_conversation_factory is not None
            or session_import_factory is not None and (type(session_import_factory) is not _SessionImportFactory
                or compatible_successor is not True or any(value is not None for value in
                    (skills_factory, environment_factory, collaboration_factory, side_conversation_factory, memory_factory)))
            or 'CODEX_APP_SERVER_TEST_USER_CONFIG_FILE' in {key.upper() for key in env}):
        raise LauncherError('request')
    policy = deepcopy(requirements_snapshot)
    environment = dict(env)
    pins, session, watcher, skills, environment_capsule, collaboration_capsule = ExitStack(), None, None, None, None, None
    side_conversation_capsule = None
    session_import_capsule = None
    finished = threading.Event()
    stage = 'inputs'
    try:
        pins.enter_context(bundle.verify_bundle(owner_root, reference))
        home = Path(reference.code_home)
        # verify_bundle holds the exact verified files against write/delete.
        manifest = json.loads((home / 'bundle-manifest.json').read_bytes())
        descriptor = json.loads((home / 'descriptor.json').read_bytes())
        if session_import_factory is not None and descriptor.get('resource_mode') != 'scalar_catalog_v5':
            raise LauncherError('session-import')
        original = manifest['identity']['launcher_identity']
        if session_import_factory is not None:
            if session_import_factory.provider == 'claude-cowork':
                from .cowork_import_release import for_identity
            else:
                from .session_import_release import for_identity
            release = for_identity(original)
        elif collaboration_factory is not None:
            from .collaboration_release import for_identity
            release = for_identity(original)
        elif side_conversation_factory is not None:
            release = _side_release_for(original, attached=True) if type(side_conversation_factory) is _AttachedSideFactory else _side_release_for(original)
        else:
            release = _release_for(original, compatible_successor=compatible_successor)
        executable = pins.enter_context(_executable(root, deadline, cancel, release))
        if descriptor.get('resource_mode') in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
            expected_host = bundle.code_mode_host_resource(root)
            resources = descriptor['host_resources']
            if (resources != manifest['identity']['host_resources']
                    or [item for item in resources if item.get('kind') == 'code_mode_host'] != [expected_host]):
                raise LauncherError('identity')
            host_release = bundle.CODE_MODE_HOST_RELEASE
            pins.enter_context(_executable(root, deadline, cancel, {
                'path': host_release['relative_path'], 'size': host_release['bytes'],
                'sha256': host_release['sha256'], 'version': host_release['version']}))
        if (not Path(cwd).is_absolute() or Path(descriptor['cwd']) != Path(cwd)
                or next((value for key, value in environment.items() if key.upper() == 'CODEX_HOME'), None) != str(home)):
            raise LauncherError('identity')
        _check(deadline, cancel)
        stage = 'admission'
        pins.enter_context(admit_capsule(reference))
        native.verify_policy(root, policy, deadline=deadline, cancel_event=cancel)
        _check(deadline, cancel)
        stage = 'bootstrap'
        command = [str(executable), '--workbench-descriptor', str(home / 'descriptor.json'),
                   '--descriptor-sha256', reference.descriptor_sha256]
        skills_ack = None
        if skills_factory is not None:
            from .skill_execution_capsule import SkillsExecutionCapsule, SkillsExecutionError
            stage = 'skills'
            try:
                skills = skills_factory(reference, dict(release))
            except SkillsExecutionError as error:
                skills = error.cleanup_capsule
                raise
            if type(skills) is not SkillsExecutionCapsule:
                skills = None
                raise LauncherError('skills')
            arguments, skills_ack = skills.launch_inputs(reference, release['sha256'])
            command.extend(arguments)
            _check(deadline, cancel)
        environment_ack = None
        if environment_factory is not None:
            from .environment_execution_capsule import EnvironmentExecutionCapsule, EnvironmentExecutionError
            stage = 'environment'
            try:
                environment_capsule = environment_factory(reference, dict(release))
            except EnvironmentExecutionError as error:
                environment_capsule = error.cleanup_capsule
                raise
            if environment_capsule is not None:
                if type(environment_capsule) is not EnvironmentExecutionCapsule:
                    environment_capsule = None
                    raise LauncherError('environment')
                arguments, environment_ack = environment_capsule.launch_inputs(reference, release['sha256'])
                command.extend(arguments)
            _check(deadline, cancel)
        collaboration_ack = None
        if collaboration_factory is not None:
            from .collaboration_execution_capsule import CollaborationExecutionCapsule, CollaborationExecutionError
            stage = 'collaboration'
            try:
                collaboration_capsule = collaboration_factory(reference, dict(release),
                    skills_ack=deepcopy(skills_ack), environment_ack=deepcopy(environment_ack))
            except CollaborationExecutionError as error:
                collaboration_capsule = error.cleanup_capsule
                raise
            if type(collaboration_capsule) is not CollaborationExecutionCapsule:
                collaboration_capsule = None
                raise LauncherError('collaboration')
            arguments, collaboration_ack = collaboration_capsule.launch_inputs(reference, release['sha256'])
            command.extend(arguments)
            _check(deadline, cancel)
        side_conversation_ack = None
        if side_conversation_factory is not None:
            from .side_conversation_capsule import SideConversationCapsule, SideConversationError
            stage = 'side-conversation'
            try:
                side_conversation_capsule = side_conversation_factory(reference, dict(release),
                    skills_ack=deepcopy(skills_ack), environment_ack=deepcopy(environment_ack))
            except SideConversationError as error:
                side_conversation_capsule = error.cleanup_capsule
                raise
            if type(side_conversation_capsule) is not SideConversationCapsule:
                side_conversation_capsule = None
                raise LauncherError('side-conversation')
            arguments, side_conversation_ack = side_conversation_capsule.launch_inputs(reference, release['sha256'])
            command.extend(arguments)
            _check(deadline, cancel)
        memory_ack = None
        if memory_factory is not None:
            stage = 'memory'
            from .memory_resource import MemoryLaunchGrant, available
            if not available(release):
                raise LauncherError('memory-release')
            grant = memory_factory(reference, dict(release))
            if grant is not None:
                if type(grant) is not MemoryLaunchGrant:
                    raise LauncherError('memory')
                arguments, memory_ack = pins.enter_context(grant.launch_inputs(reference, release['sha256']))
                command.extend(arguments)
                _check(deadline, cancel)
        session_import_ack = None
        if session_import_factory is not None:
            from .session_import_capsule import SessionImportCapsule, SessionImportError
            from .session_import_sources import SourceRevisionChanged
            stage = 'session-import'
            try:
                session_import_capsule = session_import_factory(reference, dict(release))
            except SourceRevisionChanged:
                raise LauncherError('session-import-source-changed') from None
            except SessionImportError as error:
                session_import_capsule = error.cleanup_capsule
                raise
            if type(session_import_capsule) is not SessionImportCapsule:
                session_import_capsule = None
                raise LauncherError('session-import')
            arguments, session_import_ack = session_import_capsule.launch_inputs(reference, release['sha256'])
            command.extend(arguments)
            _check(deadline, cancel)
        stage = 'bootstrap'
        try:
            with local_preparation(deadline):
                transport = transport_factory(command, cwd=str(cwd), env=environment,
                                              stderr_limit=0)
        except TransportStartError as error:
            if error.cleanup_transport is not None:
                session = LauncherSession(error.cleanup_transport, pins, skills, environment_capsule, collaboration_capsule, side_conversation_capsule,
                                          session_import=session_import_capsule)
            raise
        session = LauncherSession(transport, pins, skills, environment_capsule, collaboration_capsule, side_conversation_capsule,
            attached=type(side_conversation_factory) is _AttachedSideFactory, session_import=session_import_capsule)

        def cancel_startup():
            while not finished.wait(.025):
                if cancel.is_set() or time.monotonic() >= expiry(deadline):
                    try:
                        session.close()
                    except Exception:
                        # The calling startup path retries cleanup and emits a
                        # fixed failure. Never print native or lease diagnostics.
                        pass
                    return

        watcher = threading.Thread(target=cancel_startup, name='configuration-launcher-startup', daemon=True)
        watcher.start()
        _check(deadline, cancel)
        result = session.request('initialize', {
            'clientInfo': {'name': '890_local_agent', 'version': '0.1.0'},
            'capabilities': {'experimentalApi': True}}, timeout=max(.001, expiry(deadline) - time.monotonic()))
        if (not isinstance(result, dict) or f"/{release['version']} " not in result.get('userAgent', '')
                or Path(result.get('codexHome', '')) != home):
            raise LauncherError('identity')
        if (skills_ack is not None and result.get('workbenchSkillsExecution') != skills_ack
                or skills_ack is None and result.get('workbenchSkillsExecution') is not None):
            raise LauncherError('skills')
        if (environment_ack is not None and result.get('workbenchEnvironment') != environment_ack
                or environment_ack is None and result.get('workbenchEnvironment') is not None):
            raise LauncherError('environment')
        if (collaboration_ack is not None and result.get('workbenchCollaboration') != collaboration_ack
                or collaboration_ack is None and result.get('workbenchCollaboration') is not None):
            raise LauncherError('collaboration')
        if (side_conversation_ack is not None and result.get('workbenchSideConversation') != side_conversation_ack
                or side_conversation_ack is None and result.get('workbenchSideConversation') is not None):
            raise LauncherError('side-conversation')
        if result.get('workbenchMemory') != memory_ack:
            raise LauncherError('memory')
        if result.get('workbenchSessionImport') != session_import_ack:
            raise LauncherError('session-import')
        session.notify('initialized', {})
        _check(deadline, cancel)
        stage = 'requirements'
        response = session.request('configRequirements/read', {}, timeout=max(.001, expiry(deadline) - time.monotonic()))
        native.verify_runtime(root, policy, response, deadline=deadline, cancel_event=cancel)
        if verify_history_policy is not None:
            _check(deadline, cancel)
            verify_history_policy(session)
        _check(deadline, cancel)
        if session.returncode is not None:
            raise LauncherError('bootstrap')
        finished.set()
        watcher.join()
        # The watcher may have begun closing just before finished was set.
        # Do not hand a cancelled/closed bootstrap to the runtime as success.
        _check(deadline, cancel)
        if session.returncode is not None:
            raise LauncherError('bootstrap')
        session.initialize_result = {'version': release['version'], 'codexHome': str(home)}
        if memory_ack is not None:
            session.initialize_result['workbenchMemory'] = memory_ack
        if session_import_ack is not None:
            session.initialize_result['workbenchSessionImport'] = session_import_ack
        if skills_ack is not None:
            session.initialize_result['workbenchSkillsExecution'] = skills_ack
        if environment_ack is not None:
            session.initialize_result['workbenchEnvironment'] = environment_ack
        if collaboration_ack is not None:
            session.initialize_result['workbenchCollaboration'] = collaboration_ack
        if side_conversation_ack is not None:
            session.initialize_result['workbenchSideConversation'] = side_conversation_ack
        if session_import_factory is None and descriptor.get('resource_mode') in ('scalar_catalog_v4', 'scalar_catalog_v5'):
            session.initialize_result['dynamicToolsResume'] = True
        if session_import_factory is None and descriptor.get('resource_mode') == 'scalar_catalog_v5':
            session.initialize_result['threadHistory'] = True
        return session
    except BaseException as error:
        skills_timed_out = stage == 'skills' and not cancel.is_set() and (
            getattr(error, 'stage', None) == 'timeout' or time.monotonic() >= expiry(deadline))
        finished.set()
        try:
            if session is None and (skills is not None or environment_capsule is not None or collaboration_capsule is not None
                                    or side_conversation_capsule is not None or session_import_capsule is not None):
                session = LauncherSession(None, pins, skills, environment_capsule, collaboration_capsule, side_conversation_capsule,
                                          session_import=session_import_capsule)
            if session is not None:
                session.close()
            else:
                pins.close()
        except Exception:
            if watcher is not None and watcher.ident is not None and watcher is not threading.current_thread():
                watcher.join()
            raise LauncherError('cleanup', cleanup_session=session) from None
        if watcher is not None and watcher.ident is not None and watcher is not threading.current_thread():
            watcher.join()
        if skills_timed_out and isinstance(error, Exception) and not getattr(error, 'cleanup_session', None):
            raise LauncherError('skills-timeout') from None
        if isinstance(error, LauncherError):
            raise
        if not isinstance(error, Exception):
            raise
        raise LauncherError(stage) from None
