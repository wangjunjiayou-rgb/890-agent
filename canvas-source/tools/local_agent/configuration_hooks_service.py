"""Owner-scoped hooks inspection through the existing captured native launcher.

No thread, turn, model provider, generic RPC, or caller-selected filesystem path.
An opaque handle refers to a backend-generated inspection; edits always rebuild
the next capture, never a running native session.
"""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field
import os
from pathlib import Path
import threading
import time
import uuid

from . import configuration_bundle as bundle
from . import configuration_hooks as hooks
from .configuration_execution_release import RELEASE
from . import configuration_launcher as launcher
from . import configuration_overlay as overlay
from .configuration import Configuration
from .file_open_with import _directory_grant
from .artifact_access import open_registered_file
from .skill_catalog_host import _Call
from .workspace import WorkspaceConflict


@dataclass
class _Owner:
    lock: object = field(default_factory=threading.Lock)
    cancel: object = None
    call: object = None
    inspection: object = None
    token: object = None


class HooksSettings:
    def __init__(self, service):
        self.service = service
        self.configuration = Configuration(service)
        self._lock = threading.Lock()
        self._owners = {}
        self._closed = False

    def available(self):
        if self._closed or not RELEASE:
            return False
        try:
            selected = launcher._release_for(launcher.identity('scalar_catalog_v5', compatible_successor=True), compatible_successor=True)
            path = Path(self.service.root) / selected['path']
            return selected == RELEASE and path.stat().st_size == selected['size']
        except (OSError, launcher.LauncherError):
            return False

    @contextmanager
    def _owned(self, owner, cancel_event):
        self.service.directory(owner)
        with self._lock:
            if not self.available():
                raise launcher.LauncherError('unavailable')
            entry = self._owners.setdefault(owner, _Owner())
            if not entry.lock.acquire(blocking=False):
                raise WorkspaceConflict('Hooks 正在读取或保存，请稍后重试。')
            entry.cancel = cancel_event if cancel_event is not None else threading.Event()
        try:
            if entry.call is not None:
                entry.call.close()
                entry.call = None
            yield entry, time.monotonic() + 60
        finally:
            try:
                if entry.call is not None:
                    entry.call.close()
                    entry.call = None
            except Exception:
                # Keep the owner and its pins for a later close retry.
                raise launcher.LauncherError('cleanup') from None
            finally:
                with self._lock:
                    entry.cancel = None
                entry.lock.release()

    def _capture(self, owner, project_id):
        from . import configuration_layers as layers
        policy = self.configuration._requirements(owner)
        captured = self.configuration._capture(owner, project_id, policy)
        revision = layers.digest([captured['stamp'], policy['revision']])
        return self.configuration.capture_admission(owner, project_id, revision, policy=policy)

    def _inspect(self, owner, project_id, entry, deadline):
        launcher._check(deadline, entry.cancel)
        call = entry.call = _Call()
        # Reuse the catalog's owned process/pins/capsule cleanup lifecycle. It
        # verifies process exit and directory identity before recursive cleanup.
        owner_root = Path(self.service.directory(owner)).absolute()
        base = owner_root / 'hooks-inspections'
        for directory in (*reversed(base.parents), base):
            if not directory.exists():
                directory.mkdir()
            call.pins.enter_context(_directory_grant(directory))
        capsule = base / uuid.uuid4().hex
        capsule.mkdir()
        call.capsule = capsule
        stat = capsule.stat()
        call.capsule_identity = stat.st_dev, stat.st_ino
        call.pins.enter_context(_directory_grant(capsule))
        for child in ('home', 'appdata', 'localappdata', 'temp'):
            (capsule / child).mkdir()
        capture = self._capture(owner, project_id)
        # Metadata does not resolve the customer's provider or read its key.
        provider = {'provider_id': 'workbench', 'base_url': 'http://127.0.0.1:1/v1', 'env_key': None}
        flags = overlay.scalar_session_flags(provider, code_mode_host=True)
        flags.append('model="gpt-6-luna"')
        cwd = Path(capture.captured['cwd']) if capture.captured['cwd'] else owner_root
        identity = launcher.identity('scalar_catalog_v5', compatible_successor=True)
        candidate_sha256 = launcher._release_for(identity, compatible_successor=True)['sha256']
        spec = self.configuration.admission_bundle_spec(capture, cwd=cwd, session_flags=flags,
            launcher_identity=identity,
            resource_mode='scalar_catalog_v5', host_provider=provider,
            model_catalog_bytes=overlay.scalar_model_catalog_set(), runtime_root=self.service.root,
            hooks_purpose='list')
        reference = bundle.materialize(capsule, capsule / 'home', spec)

        @contextmanager
        def admit(reference_value):
            if reference_value != reference:
                raise WorkspaceConflict('Hooks 配置副本身份已改变。')
            launcher._check(deadline, entry.cancel)
            # Launcher cancellation may close its lease on the watcher thread.
            # Never retain Configuration.document's thread-owned RLocks here.
            with ExitStack() as pins:
                selection = capture.captured['profile'].get('selection')
                if selection is not None and selection['exists']:
                    pins.enter_context(open_registered_file(Path(selection['path']), selection['identity']))
                for source in [*capture.captured['documents'], *capture.captured.get('hooks_json', ())]:
                    if source['root'].exists():
                        pins.enter_context(_directory_grant(source['root']))
                    pins.enter_context(_selected_file(source))
                self.configuration.verify_admission(capture)
                yield
            # Fresh source/grant validation happens back on the owner thread,
            # after list and process cleanup, before publishing the inspection.

        env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ}
        env.update(HOME=str(capsule / 'home'), USERPROFILE=str(capsule / 'home'),
            CODEX_HOME=str(capsule / 'home'), APPDATA=str(capsule / 'appdata'),
            LOCALAPPDATA=str(capsule / 'localappdata'), TEMP=str(capsule / 'temp'), TMP=str(capsule / 'temp'))
        try:
            call.transport = launcher.open_session(self.service.root, capsule, reference,
                cwd=cwd, env=env, requirements_snapshot=capture.policy, admit_capsule=admit,
                deadline=deadline, cancel_event=entry.cancel, compatible_successor=True)
        except launcher.LauncherError as error:
            if error.cleanup_session is not None:
                call.transport = error.cleanup_session
            raise
        launcher._check(deadline, entry.cancel)
        response = call.transport.request('hooks/list', {'cwds': [str(cwd)]},
            timeout=max(.001, deadline - time.monotonic()))
        launcher._check(deadline, entry.cancel)
        inspection = hooks.inspection_from_native(capture, response,
            admission=hooks.admission_for_capture(capture, purpose='list', candidate_sha256=candidate_sha256, allow_mcp_tools=True, allow_plugin_mcp=True, allow_managed_mcp=True),
            cwd=str(cwd), candidate_sha256=candidate_sha256)
        # Only publish a result after verified process cleanup, not while the
        # metadata process or its owned file pins remain alive.
        call.close()
        entry.call = None
        self.configuration.verify_admission(capture)
        previous = entry.inspection
        if (previous is None or previous.capture.project_id != project_id or previous.capture.revision != capture.revision
                or previous.hooks != inspection.hooks or previous.warnings != inspection.warnings):
            entry.token = uuid.uuid4().hex
        entry.inspection = inspection
        return self._public(entry)

    def _public(self, entry):
        inspection = entry.inspection
        capture = inspection.capture
        from .ordinary_mcp_hooks import execute_purpose
        fields = ('key', 'source', 'eventName', 'handlerType', 'currentHash', 'trustStatus',
                  'isManaged', 'enabled', 'statusMessage', 'command', 'async', 'sourcePath',
                  'matcher', 'timeoutSec', 'server', 'tool', 'pluginId')
        rows = [{key: row[key] for key in fields if key in row} for row in inspection.hooks]
        return {'inspection_id': entry.token, 'revision': capture.revision, 'project_id': capture.project_id,
                'ordinary_mcp': execute_purpose(capture) == 'execute',
                'warnings': list(inspection.warnings), 'hooks': rows}

    def list(self, owner, project_id=None, *, cancel_event=None):
        self.configuration._context(project_id)
        with self._owned(owner, cancel_event) as (entry, deadline):
            return self._inspect(owner, project_id, entry, deadline)

    @staticmethod
    def _inspection(entry, owner, data):
        if (not isinstance(data.get('inspection_id'), str) or data['inspection_id'] != entry.token
                or entry.inspection is None):
            raise WorkspaceConflict('Hooks 列表已过期，请重新读取。')
        entry.inspection.verify(owner, data.get('revision'))
        return entry.inspection

    def write(self, owner, data, *, cancel_event=None):
        if not isinstance(data, dict) or set(data) != {'inspection_id', 'revision', 'edits'}:
            raise ValueError('Hooks 保存字段无效。')
        saved = None
        try:
            with self._owned(owner, cancel_event) as (entry, deadline):
                inspection = self._inspection(entry, owner, data)
                edits = hooks.checked_edits(inspection, owner, data['revision'], data['edits'])
                launcher._check(deadline, entry.cancel)
                saved = hooks.write_state(self.configuration, owner, inspection, revision=data['revision'], edits=edits,
                                                            deadline=deadline, cancel_event=entry.cancel)
                entry.inspection, entry.token = None, None
                # The durable write may succeed even if refresh fails. Do not
                # claim effective success or implicitly repeat the mutation.
                try:
                    fresh = self._inspect(owner, inspection.capture.project_id, entry, deadline)
                except Exception:
                    return {**saved, 'status': 'savedNeedsReload', 'message': '已保存，尚未确认有效状态，请重新读取。'}
                by_key = {row['key']: row for row in fresh['hooks']}
                overridden = [edit['key'] for edit in edits if not _effective(by_key.get(edit['key']), edit)]
                return {**fresh, **saved, 'status': 'okOverridden' if overridden else 'ok',
                        'requires_reload': False, 'overridden_keys': overridden}
        except launcher.LauncherError as error:
            if saved is None or error.stage != 'cleanup':
                raise
            # A failing finalizer must not erase a successful durable commit.
            # The retained owner still blocks new work until cleanup succeeds.
            return {**saved, 'status': 'savedNeedsReload', 'cleanup_pending': True,
                    'message': '已保存；原生列表会话清理尚未完成，有效状态待确认。请稍后重新读取，不要重复保存。'}

    def close(self):
        with self._lock:
            self._closed = True
            entries = list(self._owners.values())
            for entry in entries:
                if entry.cancel is not None:
                    entry.cancel.set()
        error = None
        for entry in entries:
            with entry.lock:
                entry.inspection, entry.token = None, None
                if entry.call is not None:
                    try:
                        entry.call.close()
                        entry.call = None
                    except Exception as failure:
                        error = failure
        if error is not None:
            raise error


@contextmanager
def _selected_file(selected):
    identity = selected['current']['identity']
    if identity is None:
        yield
    else:
        with open_registered_file(selected['path'], identity['identity']):
            yield


def _effective(row, edit):
    return (row is not None and ('enabled' not in edit or row['enabled'] is edit['enabled'])
            and ('trustedHash' not in edit or row['currentHash'] == edit['trustedHash']
                 and row['trustStatus'] == 'trusted'))
