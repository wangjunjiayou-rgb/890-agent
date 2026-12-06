"""Private captured-configuration preparation before host resource discovery.

The service owns journals/idempotency and supplies the prior immutable record and
latest accepted (or first prepared) settings. This module never writes chats or
starts a model turn. Native launch repeats the same lifetime admission lease.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import threading
import time

from . import configuration_admission as admission
from . import configuration_bundle as bundle
from . import configuration_execution as execution
from . import ultra_execution as ultra
from . import configuration_launcher as launcher
from . import configuration_layers as layers
from . import configuration_native as native
from . import configuration_overlay as overlay
from . import configuration_requirements as requirements
from .configuration import Configuration, access_mode as snapshot_access_mode, preset, validate_model
from .file_open_with import _directory_grant
from .native_startup_clock import StartupBudget, expiry
from .runtime import CHAT_MENU_MODELS, CapturedConfiguration, _KEY_ENV, _NETWORK_ENV, _PLATFORM_ENV
from .workspace import WorkspaceConflict


_MODES = {'workspace_write', 'request_approval', 'auto_review', 'full_access'}
_DIRECT_MODELS = {'gpt-5.5', 'gpt-5.4'}
_SECONDS = 30
_EXECUTION_STARTUP_SECONDS = 60
_ATTACHED_SIDE_KINDS = ('attached_side_create', 'attached_side_resume')
_SIDE_KINDS = ('environment_assistant', 'user_side_chat') + _ATTACHED_SIDE_KINDS


def _compression_setting(flags):
    values = [value.partition('=')[2].strip() for value in flags
              if value.partition('=')[0].strip() == 'features.local_thread_store_compression']
    if len(values) != 1 or values[0] not in ('true', 'false'):
        raise WorkspaceConflict('聊天配置副本缺少有效的原生存储压缩设置。')
    return values[0] == 'true'


class ConfigurationExecutionHost:
    def __init__(self, service, owner, manager, *, ordinary_mcp_hooks=False):
        self.service, self.owner, self.manager = service, owner, manager
        if type(ordinary_mcp_hooks) is not bool:
            raise ValueError('Invalid ordinary Hook configuration')
        self._ordinary_mcp_hooks = ordinary_mcp_hooks
        self._embedded_skill_export = None
        self.configuration = Configuration(service)
        self._sessions = []
        self._session_homes = {}
        self._home_locks = {}
        self._closed = False
        self._lock = threading.RLock()

    @staticmethod
    def _check(deadline, cancel):
        if cancel.is_set():
            raise launcher.LauncherError('cancelled')
        if time.monotonic() >= expiry(deadline):
            raise launcher.LauncherError('timeout')

    def _retain(self, session, home):
        with self._lock:
            if all(item is not session for item in self._sessions):
                self._sessions.append(session)
                self._session_homes[id(session)] = home

    def _require_open(self):
        with self._lock:
            if self._closed:
                raise launcher.LauncherError('cancelled')

    @contextmanager
    def _preflight_home(self, home, deadline, cancel):
        with self._lock:
            self._require_open()
            lock = self._home_locks.setdefault(home, threading.Lock())
        while not lock.acquire(timeout=.05):
            self._check(deadline, cancel)
            self._require_open()
        try:
            self._check(deadline, cancel)
            self._require_open()
            with self._lock:
                retained = [session for session in self._sessions if self._session_homes[id(session)] == home]
            for session in retained:
                self._close(session)
            yield
        finally:
            lock.release()

    def _close(self, session):
        try:
            session.close()
        except Exception:
            raise launcher.LauncherError('cleanup') from None
        with self._lock:
            self._sessions = [item for item in self._sessions if item is not session]
            self._session_homes.pop(id(session), None)

    def close(self):
        """Stop new preflights, then retry retained sessions after active owners."""
        with self._lock:
            self._closed = True
            homes = list(self._home_locks.items())
        failed = False
        for home, lock in homes:
            with lock:
                with self._lock:
                    sessions = [session for session in self._sessions if self._session_homes[id(session)] == home]
                for session in sessions:
                    try:
                        self._close(session)
                    except launcher.LauncherError:
                        failed = True
        if failed:
            raise launcher.LauncherError('cleanup')

    def close_record_preflights(self, record):
        """Retry only this captured home's cleanup, even after host shutdown."""
        record = execution.validate_record(record)
        cid = record['source_context']['conversation_id']
        home = Path(record['reference']['code_home'])
        if (record['source_context']['owner'] != self.owner
                or home != self._home(cid, record['reference']['fingerprint'])):
            raise WorkspaceConflict('预检清理不属于当前聊天的原生运行目录。')
        with self._lock:
            lock = self._home_locks.get(home)
        if lock is not None:
            with lock:
                with self._lock:
                    sessions = [session for session in self._sessions if self._session_homes[id(session)] == home]
                for session in sessions:
                    self._close(session)

    @staticmethod
    def _effort(effort):
        if effort == 'ultra' and not ultra.registered():
            raise ValueError(ultra.UNAVAILABLE)

    @staticmethod
    def _model(model, resource_mode):
        if resource_mode not in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5') and model is not None and model not in _DIRECT_MODELS:
            raise ValueError('此模型需要的代码执行宿主尚未接入，请选择 GPT-5.5 或 GPT-5.4。')

    @classmethod
    def _catalog(cls, raw, selection, *, resource_mode):
        cls._effort(selection['reasoning_effort'])
        cls._model(selection['model'], resource_mode)
        bundle.model_catalog_resource(raw, resource_mode=resource_mode)
        rows = json.loads(raw)['models']
        row = next((row for row in rows if row['slug'] == selection['model']), None)
        effort = selection['reasoning_effort']
        if (row is None or effort is not None and effort not in {
                item.get('effort') for item in row.get('supported_reasoning_levels', [])
                if isinstance(item, dict)}):
            raise ValueError('当前固定模型目录不支持所选模型或思考强度。')

    @staticmethod
    def _model_web_search(model, descriptor):
        if model not in ('claude-haiku-5-5', 'claude-sonnet-5-5'):
            return
        flags = [flag.partition('=')[2] for flag in descriptor['session_flags']
                 if flag.partition('=')[0].strip() == 'web_search']
        try:
            disabled = len(flags) == 1 and json.loads(flags[0]) == 'disabled'
        except (ValueError, TypeError):
            disabled = False
        if not disabled:
            raise WorkspaceConflict('此聊天的配置未固定关闭该模型不支持的联网搜索，请新建聊天使用此模型。')

    def _resource_mode(self, descriptor):
        """Only a verified original capsule can grant code-host capabilities."""
        mode = descriptor.get('resource_mode')
        if mode not in ('scalar_catalog_v2', 'scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5'):
            raise WorkspaceConflict('配置副本资源模式不受支持。')
        if mode in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5') and [item for item in descriptor['host_resources']
                if item.get('kind') == 'code_mode_host'] != [bundle.code_mode_host_resource(self.service.root)]:
            raise WorkspaceConflict('配置副本的代码执行宿主不属于当前安装目录。')
        expected = {'agents.enabled': False, 'features.multi_agent': False, 'features.multi_agent_v2': False,
                    'features.code_mode_host': mode in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5')}
        for key, value in expected.items():
            flags = [flag.partition('=')[2] for flag in descriptor['session_flags']
                     if flag.partition('=')[0].strip() == key]
            try:
                valid = len(flags) == 1 and json.loads(flags[0]) is value
            except (ValueError, TypeError):
                valid = False
            if not valid:
                raise WorkspaceConflict('配置副本的固定执行能力覆盖不一致。')
        return mode

    @staticmethod
    def _provider_identity(resolved, selected_model):
        if (not isinstance(resolved, dict) or resolved.get('model') != selected_model
                or not isinstance(resolved.get('api_key'), str) or not resolved['api_key'].strip()
                or '\0' in resolved['api_key']):
            raise ValueError('模型平台未返回已选择的模型或有效凭据。')
        return bundle.host_provider_identity({'provider_id': 'workbench',
            'base_url': resolved.get('base_url'), 'env_key': _KEY_ENV})

    @staticmethod
    def _environment(home, resolved):
        result = {key: value for key, value in os.environ.items()
                  if key.upper() in _PLATFORM_ENV | _NETWORK_ENV}
        result.update(CODEX_HOME=str(home), **{_KEY_ENV: resolved['api_key']})
        from .model_proxy import transport_environment
        return transport_environment(result, resolved['base_url'])

    @contextmanager
    def _parent(self, home):
        """Create only the host-derived local parent beneath pinned ancestors."""
        with ExitStack() as pins:
            for directory in (*reversed(home.parent.parents), home.parent):
                if not directory.exists():
                    directory.mkdir()
                pins.enter_context(_directory_grant(directory))
            yield home.parent

    def _home(self, conversation_id, fingerprint):
        return Path(self.manager._runtime_home(conversation_id, 'captured:' + fingerprint))

    def frozen_compression(self, conversation_id, record):
        reference = execution.reference(record)
        home = self._home(conversation_id, reference.fingerprint)
        if Path(reference.code_home) != home:
            raise WorkspaceConflict('配置副本不属于当前聊天的本机执行目录。')
        with bundle.verified_spec(home.parent, reference) as spec:
            return _compression_setting(json.loads(spec._capture)['session_flags'])

    @contextmanager
    def _inputs(self, record, conversation_id, deadline, cancel, *, compression=None, source_view=False,
                build_view=False):
        """Authorize and pin original source roots; never re-read their TOML."""
        self._check(deadline, cancel)
        context = record['source_context']
        from .managed_worktree_restoration import resolve_origin
        context, restoration = resolve_origin(self.service, self.owner, record, conversation_id)
        reference = bundle.BundleReference(**record['reference'])
        home = self._home(conversation_id, reference.fingerprint)
        if Path(reference.code_home) != home:
            raise WorkspaceConflict('配置副本不属于当前聊天的本机执行目录。')
        roots = [Path(self.service.directory(self.owner)), Path(record['runtime_base']),
                 *(Path(item['root']) for item in context['grants'])]
        with ExitStack() as pins:
            seen = set()
            for root in roots:
                for directory in (*reversed(root.parents), root):
                    if directory not in seen:
                        self._check(deadline, cancel)
                        pins.enter_context(_directory_grant(directory))
                        seen.add(directory)
            recheck = None
            if build_view:
                if not source_view:
                    raise WorkspaceConflict('技能准备来源视图缺少读取接点。')
                from .managed_worktree_restoration import _pin_origin_registration
                recheck = pins.enter_context(_pin_origin_registration(self.service, self.owner, record, restoration))
            verified_context, verified_restoration = resolve_origin(self.service, self.owner, record, conversation_id)
            if (verified_context, verified_restoration) != (context, restoration):
                raise WorkspaceConflict('恢复来源在配置准入期间改变。')
            verified = bundle.verify_bundle(home.parent, reference)
            verified.__enter__()
            # Verification errors are already sanitized on entry. Preserve the
            # caller's later CAS/authorization conflict instead of converting it
            # to a generic bundle error while releasing the lifetime pins.
            pins.callback(verified.__exit__, None, None, None)
            descriptor = json.loads((home / 'descriptor.json').read_bytes())
            manifest = json.loads((home / 'bundle-manifest.json').read_bytes())
            expected_provider = {'provider_id': 'workbench', 'base_url': record['base_url'], 'env_key': _KEY_ENV}
            source = Path(self.service.directory(self.owner)) / 'desktop'
            resource_mode = self._resource_mode(descriptor)
            if (descriptor['cwd'] != record['runtime_base']
                    or descriptor['user_source_dir'] != str(source)
                    or descriptor['profile'] != record['profile']
                    or context.get('profile') != record['profile']
                    or manifest['identity']['selection_identity'] != record['configuration_revision']
                    or descriptor['host_provider'] != expected_provider):
                raise WorkspaceConflict('配置副本来源或平台身份与准备记录不一致。')
            if compression is not None and _compression_setting(descriptor['session_flags']) is not compression:
                raise WorkspaceConflict('已有聊天的原生存储压缩设置已固定，请新建聊天更改。')
            # A missing original desktop stays missing; immutable bytes live in
            # the capsule. When present, pin it against replacement as well.
            if source.exists():
                pins.enter_context(_directory_grant(source))
            self._catalog((home / 'models.json').read_bytes(), record['selection'], resource_mode=resource_mode)
            self._model_web_search(record['selection']['model'], descriptor)
            if source_view:
                # Only the synchronous preflight metadata reader borrows this
                # already rechecked source. Every new admission repeats both checks.
                from .managed_worktree_restoration import _admitted_origin
                with _admitted_origin(self.service, self.owner, record, context, restoration, recheck) as view:
                    yield view
            else:
                yield resource_mode

    def _lease(self, record, conversation_id, policy, deadline, cancel):
        @contextmanager
        def admit(reference):
            if reference.as_dict() != record['reference']:
                raise WorkspaceConflict('原生启动引用与已准备的配置不一致。')
            with self._inputs(record, conversation_id, deadline, cancel):
                with native.capture(self.service.root, deadline=deadline, cancel_event=cancel) as captured:
                    if not native._same_capture(captured, policy):
                        raise WorkspaceConflict('安装策略已变化，请重新准备执行。')
                    native.verify_policy(self.service.root, policy, deadline=deadline, cancel_event=cancel)
                    self._check(deadline, cancel)
                    yield
        return admit

    def _preflight(self, record, resolved, policy, deadline, cancel):
        conversation_id = record['source_context']['conversation_id']
        reference = bundle.BundleReference(**record['reference'])
        home = Path(reference.code_home)
        lease = self._lease(record, conversation_id, policy, deadline, cancel)
        env = self._environment(home, resolved)
        with self._preflight_home(home, deadline, cancel):
            self._check(deadline, cancel)
            self._require_open()
            skills_factory = self._skills_factory(record, deadline, cancel, home_lock_owned=True)
            try:
                session = launcher.open_session(self.service.root, home.parent, reference,
                    cwd=Path(record['runtime_base']), env=env, requirements_snapshot=policy,
                    admit_capsule=lease, deadline=deadline, cancel_event=cancel,
                    **({'skills_factory': skills_factory, 'compatible_successor': True}
                       if skills_factory is not None else {}))
            except launcher.LauncherError as error:
                if getattr(error, 'cleanup_session', None) is not None:
                    self._retain(error.cleanup_session, home)
                raise
            self._retain(session, home)
            try:
                self._require_open()
                self._check(deadline, cancel)
                result = session.capture_execution_policy(cwd=Path(record['runtime_base']),
                    model=record['selection']['model'], explicit_access_mode=record['explicit_access_mode'],
                    timeout=max(.001, expiry(deadline) - time.monotonic()))
                self._check(deadline, cancel)
                self._require_open()
            finally:
                self._close(session)
            self._require_open()
        return result, env, lease

    def _skills_factory(self, record, deadline, cancel, *, attempt=None, home_lock_owned=False, handoff=None, owner_target=None):
        """Only a registered successor can consume a private skills capability."""
        registry = launcher.COMPATIBLE_EXECUTION_RELEASES
        if not isinstance(registry, dict):
            raise launcher.LauncherError('identity')
        if not registry:
            return None
        record = json.loads(json.dumps(record, allow_nan=False))
        conversation_id = record['source_context']['conversation_id']
        home = Path(record['reference']['code_home'])
        with self._inputs(record, conversation_id, deadline, cancel):
            identity = json.loads((home / 'bundle-manifest.json').read_bytes())['identity']['launcher_identity']
            if (identity['version'], identity['sha256']) not in registry:
                return None
            side_conversation = owner_target is not None and owner_target.kind in _SIDE_KINDS
            collaboration = attempt is not None and record['selection']['reasoning_effort'] == 'ultra'
            def execution_release():
                if side_conversation and owner_target.kind in _ATTACHED_SIDE_KINDS:
                    return launcher._side_release_for(identity, attached=True)
                if collaboration:
                    from .collaboration_release import for_identity
                    return for_identity(identity)
                return (launcher._side_release_for(identity) if side_conversation
                        else launcher._release_for(identity, compatible_successor=True))
            release = execution_release()
        attempt = json.loads(json.dumps(attempt, allow_nan=False)) if attempt is not None else None
        if sum(value is not None for value in (attempt, handoff, owner_target)) > 1:
            raise WorkspaceConflict('移交历史不能代替已派发任务授权。')
        if attempt is not None and attempt[1]['captured_configuration'] != record:
            raise WorkspaceConflict('技能执行捕获与已验证的任务配置不一致。')

        def build(reference, selected_release, *, parent_lease=None):
            from . import skill_catalog_capture as capture
            from . import skill_execution_capsule as capsule
            from . import system_skill_resource_host as exporter
            from . import system_skill_resources as resources

            self._require_open()
            self._check(deadline, cancel)
            if (reference.as_dict() != record['reference'] or selected_release != release
                    or execution_release() != release or not (side_conversation or collaboration) and exporter.RELEASE != release):
                raise WorkspaceConflict('技能执行版本或原配置引用与已准入记录不一致。')
            if parent_lease is not None and (attempt is None or owner_target is not None or handoff is not None):
                raise WorkspaceConflict('父会话进程租约不属于此技能执行。')
            with self._inputs(record, conversation_id, deadline, cancel,
                              source_view=True, build_view=True) as view:
                @contextmanager
                def admit_inputs(requested_reference):
                    if requested_reference.as_dict() != record['reference']:
                        raise WorkspaceConflict('技能预检引用与原配置副本不一致。')
                    self._check(deadline, cancel)
                    yield view

                if owner_target is not None:
                    captured = capture.capture_owner_execution(self.service, self.owner, record=record,
                        target=owner_target, admit_inputs=admit_inputs, candidate_sha256=release['sha256'])
                    cwd = owner_target.accepted_cwd
                elif handoff is not None:
                    captured = capture.capture_handoff(self.service, self.owner, record=record,
                        target=handoff, admit_inputs=admit_inputs, candidate_sha256=release['sha256'])
                    cwd = handoff.workspace()['cwd']
                elif attempt is None:
                    captured = capture.capture_preflight(self.service, self.owner, record=record,
                        admit_inputs=admit_inputs, candidate_sha256=release['sha256'])
                    cwd = record['runtime_base']
                else:
                    task, metadata = attempt
                    captured = capture.capture_attempt(self.service, self.owner, task=task, metadata=metadata,
                        candidate_sha256=release['sha256'], admitted_origin=view)
                    cwd = task['workdir']
                self._check(deadline, cancel)
                # Only compiled-in bytes are reusable. Each launch still pins the executable,
                # validates the published tree, and builds its own live skill configuration.
                ordinary = not (side_conversation or collaboration)
                exported = self._embedded_skill_export if ordinary else None
                if exported is None or exported.candidate_sha256 != release['sha256']:
                    resource_host = exporter.SystemSkillResourceHost(self.service)
                    try:
                        exported = resource_host.export(self.owner, deadline=deadline, cancel_event=cancel,
                            **({'attached_side': True} if side_conversation and owner_target.kind in _ATTACHED_SIDE_KINDS
                               else {'side_conversation': True} if side_conversation
                               else {'collaboration': True} if collaboration else {}))
                    except exporter.SystemResourceHostError as error:
                        if error.cleanup_session is not None:
                            self._retain(resource_host, home)
                        raise
                payload, expected = exporter.verified_payload(exported, self.service, self.owner)
                if (expected['expected_candidate_sha256'] != release['sha256'] or execution_release() != release
                        or not (side_conversation or collaboration) and exporter.RELEASE != release):
                    raise WorkspaceConflict('系统技能资源与执行版本不一致。')
                self._require_open()
                self._check(deadline, cancel)
                published = resources.publish(self.service, self.owner, payload, startup_budget=deadline, **expected)
                if ordinary:
                    self._embedded_skill_export = exported
                # prepare takes ownership even when building or cleaning the capsule fails.
                return capsule.prepare(self.service, self.owner, captured, reference=reference,
                    candidate_sha256=release['sha256'], accepted_cwd=cwd, published=published, startup_budget=deadline,
                    owner_lease=(parent_lease if parent_lease is not None else
                                 owner_target._process_lease if owner_target is not None
                                 and owner_target.kind in _SIDE_KINDS else None))

        if home_lock_owned:
            return build  # Only _preflight already owns the non-reentrant home lock.

        def factory(reference, selected_release, *, parent_lease=None):
            with self._preflight_home(home, deadline, cancel):
                return build(reference, selected_release, parent_lease=parent_lease)
        return factory

    def _memory_factory(self, record, deadline, cancel):
        from .memory_resource import MemoryLaunchGrant, OwnerMemory, available
        if not available():
            return None
        conversation_id = record['source_context']['conversation_id']
        identity = 'captured:' + record['reference']['fingerprint']

        def factory(reference, selected_release):
            self._require_open()
            self._check(deadline, cancel)
            with self._inputs(record, conversation_id, deadline, cancel) as resource_mode:
                if resource_mode != 'scalar_catalog_v5' or reference.as_dict() != record['reference']:
                    raise WorkspaceConflict('记忆来源与已准入聊天不一致。')
                home_id = conversation_id
                binding = self.manager.ledger.get_conversation_fork(conversation_id)
                if binding and binding['captured_configuration']['reference'] == record['reference']:
                    home_id = binding['home_conversation_id']
                if Path(reference.code_home) != self.manager._runtime_home(conversation_id, identity):
                    raise WorkspaceConflict('记忆执行目录不属于当前聊天。')
                resource = OwnerMemory(self.manager.state_dir)
                catalog = json.loads((Path(reference.code_home) / 'models.json').read_bytes())['models']
                if resource.MODEL not in {item['slug'] for item in catalog}:
                    if resource.read()['enabled']:
                        raise launcher.LauncherError('memory-model')
                    return None
                return MemoryLaunchGrant(resource, home_id, identity,
                    reference, selected_release['sha256'])
        return factory

    def _environment_factory(self, record, deadline, cancel, *, attempt=None, handoff=None):
        # Policy/history sessions have no task or tools. Only a real dispatch
        # admits the current destination tree's own successful setup.
        if attempt is None or handoff is not None:
            return None
        current = self.service.n['load_conversation'](self.owner, attempt[0]['conversation_id'])
        binding = current.get('managed_worktree_binding')
        if binding is None:
            return None
        if self.service.worktrees()._record(self.owner, binding['worktree_id']).get('environment') is None:
            return None
        frozen = json.loads(json.dumps(record, allow_nan=False))
        attempt = json.loads(json.dumps(attempt, allow_nan=False))
        cid = frozen['source_context']['conversation_id']

        def build(reference, release, *, parent_lease=None):
            from . import environment_execution_capsule as environment
            from . import skill_catalog_context as context
            self._require_open()
            self._check(deadline, cancel)
            if reference.as_dict() != frozen['reference']:
                raise WorkspaceConflict('初始化环境引用与已准备配置不一致。')
            with self._inputs(frozen, cid, deadline, cancel, source_view=True) as origin:
                # capture_attempt already reads and revalidates this dispatch
                # synchronously. No intervening action needs a third identical read.
                context.capture_attempt(self.service, self.owner,
                    attempt[0], attempt[1], admitted_origin=origin)
                cwd = attempt[0]['workdir']
                actual_cid = attempt[0]['conversation_id']
                return environment.prepare(self.service, self.owner, actual_cid, cwd,
                    reference=reference, candidate_sha256=release['sha256'], owner_lease=parent_lease)
        return build

    def prepare(self, conversation_id, project_id, workdir, provider, intent, *,
                permission_source='configuration', access_mode='workspace_write', compression=False,
                previous=None, baseline=None, cancel_event=None, policy=None, workspace_target=None):
        """Prepare a new durable decision; caller journals it before discovery."""
        intent = admission.parse_intent(intent)
        if (intent is None or permission_source not in ('configuration', 'explicit')
                or access_mode not in _MODES or type(compression) is not bool
                or not isinstance(provider, str) or not provider.strip()):
            raise ValueError('完整配置请求缺少有效来源或执行选择。')
        self._effort(intent.get('reasoning_effort'))
        cancel = cancel_event if cancel_event is not None else threading.Event()
        deadline = StartupBudget(_SECONDS)
        self._check(deadline, cancel)
        if workspace_target is not None:
            from .automation_workspace import AutomationTarget
            if not isinstance(workspace_target, AutomationTarget):
                raise WorkspaceConflict('自动化目标证明无效。')
            workspace_target.verify(conversation_id, project_id, workdir)
        if previous is None:
            policy = native.read_policy(self.service.root, deadline=deadline, cancel_event=cancel) if policy is None else policy
            if workspace_target is None:
                captured = self.configuration.capture_admission(self.owner, project_id,
                    intent['chat_defaults_revision'], policy=policy,
                    explicit_access_mode=access_mode if permission_source == 'explicit' else None)
            else:
                captured = workspace_target.capture
                self.configuration.verify_admission(captured)
                if (captured.revision != intent['chat_defaults_revision'] or not native._same_capture(captured.policy, policy)
                        or captured.explicit_access_mode != (access_mode if permission_source == 'explicit' else None)):
                    raise WorkspaceConflict('自动化首发配置或安装要求已改变。')
            default_model, default_effort = admission.new_chat_defaults(provider, captured.defaults['values'], intent.get('model'))
            self._effort(intent.get('reasoning_effort') if intent['reasoning_effort_source'] == 'explicit' else default_effort)
            requested_model = intent.get('model') if intent['model_source'] == 'explicit' else default_model
            resolved = self.service.provider(provider, requested_model)
            selection = admission.resolve(intent, configuration_model=default_model,
                configuration_effort=default_effort, fallback_model=resolved.get('model'),
                expected_revision=captured.revision)
            if selection['reasoning_effort'] == 'ultra' and not ultra.source_allows(policy, captured.captured['documents']):
                raise ValueError(ultra.UNAVAILABLE)
            host_provider = self._provider_identity(resolved, selection['model'])
            catalog = overlay.scalar_model_catalog_set()
            self._catalog(catalog, selection, resource_mode='scalar_catalog_v5')
            snapshot = self.configuration.resolve_admission(captured, selection['model'])
            flags = overlay.scalar_session_flags(host_provider, local_thread_store_compression=compression,
                                                 code_mode_host=True)
            flags.append('model=' + json.dumps(selection['model'], ensure_ascii=False))
            flags.append('web_search=' + json.dumps(snapshot['values']['web_search']))
            if captured.explicit_access_mode is not None:
                flags.extend(self.configuration._explicit_permissions(captured.explicit_access_mode).splitlines())
            from .ordinary_mcp_hooks import execute_purpose
            hooks_purpose = execute_purpose(captured) if self._ordinary_mcp_hooks else None
            spec = self.configuration.admission_bundle_spec(captured, cwd=Path(workdir), session_flags=flags,
                launcher_identity=launcher.identity('scalar_catalog_v5', compatible_successor=True), resource_mode='scalar_catalog_v5',
                host_provider=host_provider, model_catalog_bytes=catalog, runtime_root=self.service.root,
                workspace_target=workspace_target, hooks_purpose=hooks_purpose)
            source = layers.execution_context(self.service, self.owner, conversation_id, workdir,
                project_id, grants=[] if workspace_target is not None else captured.captured['grants'], profile=captured.defaults['profile'])
            home = self._home(conversation_id, spec.fingerprint)
            with self._parent(home) as owner_root:
                reference = bundle.materialize(owner_root, home, spec)
            record = {'version': 1, 'reference': reference.as_dict(), 'runtime_base': source['workdir'],
                'selection': selection, 'configuration_revision': captured.revision,
                'profile': captured.defaults['profile'], 'provider': provider, 'base_url': resolved['base_url'],
                'execution_policy': None, 'explicit_access_mode': captured.explicit_access_mode,
                'source_context': source, 'resolved_configuration': snapshot}
        else:
            record = execution.validate_record(previous)
            if provider != record['provider']:
                raise WorkspaceConflict('已有聊天的平台身份已固定，请新建聊天更换平台。')
            settings = (admission.public_prepared_settings(baseline) if isinstance(baseline, dict)
                        and baseline.get('state') == 'prepared' else admission.public_settings(baseline))
            if any(settings[key] != record[other] for key, other in (
                    ('configuration_revision', 'configuration_revision'), ('profile', 'profile'))
                    ) or settings['bundle_fingerprint'] != record['reference']['fingerprint']:
                raise WorkspaceConflict('聊天设置与原配置副本不一致。')
            selection = admission.resolve(intent, configuration_model=settings['model'],
                configuration_effort=settings['reasoning_effort'], fallback_model=settings['model'],
                expected_revision=settings['revision'])
            record['selection'] = selection
            self._require_ultra(record, deadline, cancel, policy=policy)
            self._effort(selection['reasoning_effort'])
            with self._inputs(record, conversation_id, deadline, cancel, compression=compression):
                pass
            from .model_proxy import captured_provider
            resolved = captured_provider(self.service.provider(provider, selection['model']), record['base_url'])
            host_provider = self._provider_identity(resolved, selection['model'])
            if host_provider['base_url'] != record['base_url']:
                raise WorkspaceConflict('已有聊天的平台地址已改变，请恢复平台或新建聊天。')
            if permission_source == 'explicit':
                record['resolved_configuration'] = preset(record['resolved_configuration'], access_mode)
                record['explicit_access_mode'] = access_mode
            policy = native.read_policy(self.service.root, deadline=deadline, cancel_event=cancel) if policy is None else policy
        snapshot = record['resolved_configuration']
        validate_model(snapshot, record['selection']['model'])
        requirements.validate_execution(policy, snapshot, snapshot_access_mode(snapshot), 'execute')
        result, _, _ = self._preflight(record, resolved, policy, deadline, cancel)
        record['execution_policy'] = result
        return execution.validate_record(record)

    def prepare_derived(self, conversation_id, project_id, workdir, provider, intent, *,
                        source_conversation_id, previous, baseline, policy=None, cancel_event=None):
        """Fresh native admission from verified inputs, with no source history."""
        intent = admission.parse_intent(intent)
        record = execution.validate_record(previous)
        settings = (admission.public_prepared_settings(baseline) if isinstance(baseline, dict)
                    and baseline.get('state') == 'prepared' else admission.public_settings(baseline))
        if (intent is None or not conversation_id or conversation_id == source_conversation_id
                or record['source_context']['conversation_id'] != source_conversation_id
                or provider != record['provider'] or str(Path(workdir).resolve()) != record['runtime_base']
                or project_id != record['source_context']['project_id']
                or settings['configuration_revision'] != record['configuration_revision']
                or settings['profile'] != record['profile']
                or settings['bundle_fingerprint'] != record['reference']['fingerprint']):
            raise WorkspaceConflict('审阅来源配置或工作区身份不一致。')
        selection = admission.resolve(intent, configuration_model=settings['model'],
            configuration_effort=settings['reasoning_effort'], fallback_model=settings['model'],
            expected_revision=settings['revision'])
        if any(selection[key] != settings[key] for key in ('model', 'reasoning_effort')):
            raise WorkspaceConflict('独立审阅必须沿用来源聊天已确认的模型设置。')
        self._effort(selection['reasoning_effort'])
        cancel = cancel_event if cancel_event is not None else threading.Event()
        deadline = StartupBudget(_SECONDS)
        self._check(deadline, cancel)
        reference = bundle.BundleReference(**record['reference'])
        with self._inputs(record, source_conversation_id, deadline, cancel, source_view=True) as origin:
            context, _ = origin.read(self.service, self.owner, record)
            layers.verify_grants(self.service, self.owner, context)
            with bundle.verified_spec(Path(reference.code_home).parent, reference) as spec:
                compression = _compression_setting(json.loads(spec._capture)['session_flags'])
                source = layers.execution_context(self.service, self.owner, conversation_id, workdir,
                    project_id, grants=context['grants'], profile=record['profile'])
                home = self._home(conversation_id, spec.fingerprint)
                if home == Path(reference.code_home):
                    raise WorkspaceConflict('独立审阅必须使用新的原生运行目录。')
                with self._parent(home) as owner_root:
                    derived = bundle.materialize(owner_root, home, spec)
        record.update(reference=derived.as_dict(), source_context=source, selection=selection)
        resolved = self.service.provider(provider, selection['model'])
        if self._provider_identity(resolved, selection['model'])['base_url'] != record['base_url']:
            raise WorkspaceConflict('来源聊天的平台地址已改变，请先恢复平台。')
        policy = native.read_policy(self.service.root, deadline=deadline, cancel_event=cancel) if policy is None else policy
        snapshot = record['resolved_configuration']
        validate_model(snapshot, selection['model'])
        requirements.validate_execution(policy, snapshot, snapshot_access_mode(snapshot), 'execute')
        self._check(deadline, cancel)
        record['execution_policy'], _, _ = self._preflight(record, resolved, policy, deadline, cancel)
        return execution.validate_record(record), compression

    def resolve(self, task, meta, resolved_provider, cancel_event, *, worker_policy_on_open=False):
        """Fresh per-attempt authority, before any tool/plugin/MCP discovery."""
        record = execution.validate_record(meta['captured_configuration'])
        self._effort(record['selection']['reasoning_effort'])
        if (task['provider'] != record['provider'] or task['model'] != record['selection']['model']
                or meta.get('reasoning_effort') != record['selection']['reasoning_effort']
                or Path(meta['runtime_home']) != Path(record['reference']['code_home'])):
            raise WorkspaceConflict('任务与已准备的完整配置身份不一致。')
        return self._authority(record, task['conversation_id'], resolved_provider, cancel_event,
                               mode=task['mode'], compression=meta.get('local_thread_store_compression', False),
                               attempt=json.loads(json.dumps([task, meta], allow_nan=False)),
                               worker_policy_on_open=worker_policy_on_open)

    def revalidate(self, record, *, cancel_event=None, policy=None):
        """Retry the same durable decision without consulting current defaults."""
        record = execution.validate_record(record)
        self._effort(record['selection']['reasoning_effort'])
        self._authority(record, record['source_context']['conversation_id'], None,
                        cancel_event, policy=policy)

    def thread_history_supported(self, record):
        record = execution.validate_record(record)
        with self._inputs(record, record['source_context']['conversation_id'],
                          time.monotonic() + _SECONDS, threading.Event()) as mode:
            return mode == 'scalar_catalog_v5'

    def owner_execution_authority(self, record, target, cancel_event=None):
        """Admit the existing source bundle plus a real private owner operation."""
        from .owner_execution import OwnerExecutionTarget
        if type(target) is not OwnerExecutionTarget:
            raise WorkspaceConflict('操作缺少私有执行目标。')
        record = execution.validate_record(record)
        target.read(self.service, self.owner, record)
        return self._authority(record, record['source_context']['conversation_id'], None,
                               cancel_event, owner_target=target)

    def _owner_environment_factory(self, record, target, deadline, cancel):
        def build(reference, release):
            from . import environment_execution_capsule as environment
            self._require_open()
            self._check(deadline, cancel)
            target.read(self.service, self.owner, record)
            if reference.as_dict() != record['reference']:
                raise WorkspaceConflict('操作初始化环境引用已改变。')
            return environment.prepare(self.service, self.owner, target.conversation_id,
                target.accepted_cwd, reference=reference, candidate_sha256=release['sha256'],
                owner_lease=target._process_lease if target.kind in _SIDE_KINDS else None)
        return build

    def history_authority(self, record, *, cancel_event=None, check_policy_on_open=False):
        """Admit an existing history owner without creating a task or model turn."""
        record = execution.validate_record(record)
        self._effort(record['selection']['reasoning_effort'])
        if not self.thread_history_supported(record):
            raise ValueError('此聊天使用的原生组件尚未启用聊天分叉。')
        authority = self._authority(record, record['source_context']['conversation_id'], None, cancel_event,
                                    check_history_policy_on_open=check_policy_on_open)
        if not authority.thread_history:
            raise ValueError('此聊天使用的原生组件尚未启用聊天分叉。')
        return authority

    def handoff_history_authority(self, record, operation_id, child_id):
        """Original launch home/policy plus a fresh, private history target lease."""
        from .handoff_history_authority import HandoffTarget
        record = execution.validate_record(record)
        self._effort(record['selection']['reasoning_effort'])
        if not self.thread_history_supported(record):
            raise ValueError('此聊天使用的原生组件尚未启用聊天移交。')
        target = HandoffTarget(self.service, self.owner, record, operation_id, child_id)
        return self._authority(record, record['source_context']['conversation_id'], None, None,
                               handoff=target)

    def _ultra_available(self, record, deadline, cancel, *, policy=None):
        if not ultra.registered(record, root=self.service.root):
            return False
        cid = record['source_context']['conversation_id']
        with self._inputs(record, cid, deadline, cancel):
            documents = ultra.bundle_documents(record)
            if policy is None:
                with native.capture(self.service.root, deadline=deadline, cancel_event=cancel) as policy:
                    return ultra.source_allows(policy, documents)
            return ultra.source_allows(policy, documents)

    def _require_ultra(self, record, deadline, cancel, *, policy=None):
        if record['selection']['reasoning_effort'] == 'ultra':
            self._check(deadline, cancel)
            if not self._ultra_available(record, deadline, cancel, policy=policy):
                raise ValueError(ultra.UNAVAILABLE)
            self._check(deadline, cancel)

    def catalog(self, record=None, *, configuration_state=None):
        """Display projection only; no provider or child process is started."""
        if record is None:
            raw = overlay.scalar_model_catalog_set()
            resource_mode = 'scalar_catalog_v4'
            available = (ultra.registered(root=self.service.root) and isinstance(configuration_state, dict)
                and configuration_state.get('collaboration_source_allowed') is True)
        else:
            record = execution.validate_record(record)
            with self._inputs(record, record['source_context']['conversation_id'],
                              time.monotonic() + _SECONDS, threading.Event()) as resource_mode:
                raw = (Path(record['reference']['code_home']) / 'models.json').read_bytes()
            available = self._ultra_available(record, time.monotonic() + _SECONDS, threading.Event())
        rows = json.loads(raw)['models']
        return [{'id': row['slug'], 'label': CHAT_MENU_MODELS.get(row['slug'], row['display_name']),
                 'visibility': row['visibility'] if row['slug'] in CHAT_MENU_MODELS else 'hide',
                 'reasoning_efforts': [item['effort'] for item in row['supported_reasoning_levels'] if item['effort'] != 'ultra' or available],
                 'default_reasoning_effort': row['default_reasoning_level']} for row in rows
                if resource_mode in ('scalar_catalog_v3', 'scalar_catalog_v4', 'scalar_catalog_v5') or row['slug'] in _DIRECT_MODELS]

    def _authority(self, record, conversation_id, resolved_provider, cancel_event, *,
                   policy=None, mode='execute', compression=None, attempt=None, handoff=None, owner_target=None,
                   check_history_policy_on_open=False, worker_policy_on_open=False):
        cancel = cancel_event if cancel_event is not None else threading.Event()
        side_start = owner_target is not None and owner_target.kind in _SIDE_KINDS
        deadline = StartupBudget(_EXECUTION_STARTUP_SECONDS if attempt is not None or side_start else _SECONDS)
        with self._inputs(record, conversation_id, deadline, cancel, compression=compression) as resource_mode:
            from .ordinary_mcp_hooks import verified_authority
            descriptor = json.loads((Path(record['reference']['code_home']) / 'descriptor.json').read_bytes())
            authority = verified_authority(descriptor, self._ordinary_mcp_hooks)
        if owner_target is not None:
            owner_target.read(self.service, self.owner, record)
            if resource_mode != 'scalar_catalog_v5' or attempt is not None or handoff is not None:
                raise WorkspaceConflict('操作缺少原生历史与资源执行能力。')
        if resolved_provider is None:
            resolved_provider = self.service.provider(record['provider'], record['selection']['model'])
        from .model_proxy import captured_provider
        resolved_provider = captured_provider(resolved_provider, record['base_url'])
        selected = self._provider_identity(resolved_provider, record['selection']['model'])
        if selected['base_url'] != record['base_url']:
            raise WorkspaceConflict('已准备的平台地址已改变，请恢复平台后重试。')
        policy = native.read_policy(self.service.root, deadline=deadline, cancel_event=cancel) if policy is None else policy
        self._require_ultra(record, deadline, cancel, policy=policy)
        snapshot = record['resolved_configuration']
        validate_model(snapshot, record['selection']['model'])
        requirements.validate_execution(policy, snapshot, snapshot_access_mode(snapshot), mode)
        verify_history_policy = None
        if check_history_policy_on_open or (worker_policy_on_open and resource_mode == 'scalar_catalog_v5'
                and authority is None and record['selection']['reasoning_effort'] != 'ultra'):
            # Probe the live session before the caller may discover tools or use thread history.
            result = record['execution_policy']
            env = self._environment(Path(record['reference']['code_home']), resolved_provider)
            lease = self._lease(record, conversation_id, policy, deadline, cancel)
            def verify_history_policy(session):
                observed = session.capture_execution_policy(cwd=Path(record['runtime_base']),
                    model=record['selection']['model'], explicit_access_mode=record['explicit_access_mode'],
                    timeout=max(.001, expiry(deadline) - time.monotonic()))
                if observed != result:
                    raise launcher.LauncherError('execution-policy')
        else:
            result, env, lease = self._preflight(record, resolved_provider, policy, deadline, cancel)
            if result != record['execution_policy']:
                raise WorkspaceConflict('原生完整执行权限已变化，请重新准备消息。')
        if handoff is not None:
            if resource_mode != 'scalar_catalog_v5' or attempt is not None:
                raise WorkspaceConflict('移交历史缺少原生历史能力。')
            source_lease = lease

            @contextmanager
            def lease(reference):
                with source_lease(reference), handoff.lease():
                    yield

        skills_factory = self._skills_factory(record, deadline, cancel, attempt=attempt, handoff=handoff, owner_target=owner_target)
        if (handoff is not None or owner_target is not None) and skills_factory is None:
            raise WorkspaceConflict('移交历史缺少目标技能执行准入。')
        from .hook_mcp import HookMcpTargetBinding
        target_binding = (HookMcpTargetBinding.from_owner_target(authority, owner_target, self.service, self.owner, record)
            if owner_target is not None and authority is not None else None)
        return CapturedConfiguration(root=self.service.root, hook_mcp_authority=authority, hook_mcp_target=target_binding,
            owner_root=Path(record['reference']['code_home']).parent,
            reference=bundle.BundleReference(**record['reference']), execution_policy=result,
            requirements_snapshot=policy, admit_capsule=lease, env=env, deadline=deadline,
            verify_history_policy=verify_history_policy,
            dynamic_tools_resume=resource_mode in ('scalar_catalog_v4', 'scalar_catalog_v5'),
            thread_history=resource_mode == 'scalar_catalog_v5',
            skills_factory=skills_factory,
            environment_factory=(self._owner_environment_factory(record, owner_target, deadline, cancel)
                if owner_target is not None else self._environment_factory(record, deadline, cancel, attempt=attempt, handoff=handoff)),
            memory_factory=(self._memory_factory(record, deadline, cancel)
                if resource_mode == 'scalar_catalog_v5' and owner_target is None and handoff is None and attempt is not None else None),
            history_workspace=(owner_target.workspace if owner_target is not None else
                handoff.workspace if handoff is not None else None))
