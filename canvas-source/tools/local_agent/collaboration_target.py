"""Real dispatched-task authority retained independently of its parent turn."""
from contextlib import ExitStack
from copy import deepcopy
import threading
from uuid import uuid4

from . import configuration_execution as execution
from . import collaboration_role_capture
from . import owner_execution
from .file_open_with import _directory_grant
from .owner_process_lease import store
from .skill_catalog_context import capture_attempt
from .workspace import WorkspaceConflict
from pathlib import Path


class CollaborationTarget(owner_execution.OwnerExecutionTarget):
    def __init__(self, service, owner, task, metadata, *, collaboration_enabled=True):
        self.service, self.owner = service, owner
        self.conversation_id = task['conversation_id']
        self.operation_id, self.owner_instance_id = uuid4().hex, owner_execution._INSTANCE
        self.collaboration_enabled = collaboration_enabled
        self.lease_id, self.generation, self.kind = uuid4().hex, 1, 'parent_session'
        self._lock, self._closed = threading.RLock(), False
        self._pins, self._reservation = ExitStack(), ExitStack()
        self._leases, self._brokers, self._runtime = 0, set(), None
        self._runtime_closed, self._process_lease = True, None
        self._definitions = []
        self._definitions_bound = False
        self.manager = service.manager(owner)
        self.source_task = deepcopy(task)
        self.record = execution.validate_record(metadata['captured_configuration'])
        self.reference = execution.reference(self.record)
        self.source_thread_id = task.get('thread_id')
        try:
            self._reservation.enter_context(self.manager.reserve_parent_session(
                self.conversation_id, self.operation_id))
            self.context = capture_attempt(service, owner, task, metadata)
            snapshot = self.context.snapshot
            self.accepted_cwd = snapshot['cwd']
            for root in [Path(service.directory(owner)),
                         *(Path(item['path']) for item in snapshot['workspace_roots'])]:
                for path in (*reversed(root.parents), root):
                    self._pins.enter_context(_directory_grant(path))
            self.roles = (collaboration_role_capture.capture(self.context, self.reference,
                Path(service.directory(owner))) if collaboration_enabled else None)
            self._expected = self._current()
            self._process_lease = store(service.directory(owner)).reserve(self.conversation_id,
                self.operation_id, self.owner_instance_id, self.lease_id, kind=self.kind)
        except BaseException:
            self._pins.close()
            self._reservation.close()
            self._closed = True
            raise

    def _current(self):
        if self.service.managers.get(self.owner) is not self.manager:
            raise WorkspaceConflict('父会话执行管理器已改变。')
        self.context.revalidate()
        snapshot = self.context.snapshot
        return dict(workspace=dict(cwd=snapshot['cwd'], roots=snapshot['workspace_roots'],
                                   project_id=snapshot['project_id']),
                    source=dict(record=deepcopy(self.record), definitions=deepcopy(self._definitions),
                                snapshot=snapshot, source_task=deepcopy(self.source_task)))

    def session_idle(self, idle, *, accepts_followup=False):
        self.manager.parent_session_idle(self.conversation_id, self.operation_id, idle, accepts_followup=accepts_followup)

    def definitions(self, value):
        from .dynamic_tool_state import normalize_tools, tools_equal
        value = normalize_tools(value)
        with self._lock:
            if self._definitions_bound and not tools_equal(value, self._definitions):
                raise WorkspaceConflict('活跃协作子任务仍使用原工具清单，请结束协作后再变更工具。')
            self._definitions = deepcopy(value)
            self._definitions_bound = True

    def validate_attachment(self, task, metadata):
        """A new real parent task must have the same authority, not a fake child row."""
        other = capture_attempt(self.service, self.owner, task, metadata)
        first, current = self.context.snapshot, other.snapshot
        incoming = execution.validate_record(metadata['captured_configuration'])
        retained = deepcopy(self.record)
        # Host admission already validated the latest accepted settings cursor.
        # It advances between parent turns without changing execution authority.
        for record in (incoming, retained):
            record['selection'].pop('chat_defaults_revision')
        if (incoming != retained
                or task['mode'] != self.source_task['mode']
                or any(current[key] != first[key] for key in (
                    'cwd', 'workspace_roots', 'execution_context', 'profile',
                    'documents', 'session_flags', 'reference'))):
            raise WorkspaceConflict('协作子任务仍在使用原配置、模型或工作区，请结束协作后再变更。')
        self.validate()
        if self.roles is not None:
            self.roles.revalidate()

    def _operation_authority_from_workspace(self, workspace):
        value = super()._operation_authority_from_workspace(workspace)
        value['mode'] = 'plan' if self.source_task['mode'] == 'plan' else 'execute'
        return value
