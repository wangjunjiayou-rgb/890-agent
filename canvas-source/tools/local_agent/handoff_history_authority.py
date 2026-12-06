"""Private target lease for a server-journalled cross-workspace history fork.

The owner coordinator supplies all Git/journal/publication evidence. This layer
never accepts a browser path, creates a child, or grants a future model turn.
"""
from contextlib import ExitStack, contextmanager
import json
from pathlib import Path
import re

from . import configuration_execution as execution, configuration_layers as layers
from .conversation_workspaces import verify_workspace
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


def _copy(value):
    return json.loads(json.dumps(value, allow_nan=False))


class HandoffTarget:
    def __init__(self, service, owner, source_record, operation_id, child_id):
        self.service, self.owner = service, owner
        self.record = execution.validate_record(_copy(source_record))
        self.operation_id, self.child_id = operation_id, child_id
        self._active = False
        self._expected = None
        self._expected = self._current()

    def _current(self):
        try:
            value = _copy(self.service.handoffs().target_authority(
                self.owner, self.operation_id, self.child_id))
            if (not isinstance(value, dict) or set(value) != {
                    'owner', 'operation_id', 'source_conversation_id', 'target_conversation_id',
                    'source_configuration', 'workspace', 'execution_context', 'authority_revision'}
                    or value['owner'] != self.owner or value['operation_id'] != self.operation_id
                    or value['source_conversation_id'] != self.record['source_context']['conversation_id']
                    or value['target_conversation_id'] != self.child_id
                    or self.child_id == value['source_conversation_id']
                    or self.record['source_context']['owner'] != self.owner
                    or value['source_configuration'] != self.record
                    or not isinstance(value['authority_revision'], str)
                    or not re.fullmatch(r'[0-9a-f]{64}', value['authority_revision'])):
                raise WorkspaceConflict('移交历史目标与私有操作来源不一致。')
            verify_workspace(self.service, value['workspace'])
            layers.verify_execution_context(self.service, self.owner, value['execution_context'],
                self.child_id, value['workspace']['cwd'])
            if (value['execution_context']['project_id'] != value['workspace']['project_id']
                    or value['execution_context']['profile'] != self.record['profile']
                    or self._expected is not None and value != self._expected):
                raise WorkspaceConflict('移交历史目标授权已改变。')
            return value
        except WorkspaceConflict:
            raise
        except (ValueError, TypeError, KeyError, AttributeError, OSError):
            raise WorkspaceConflict('移交历史目标缺少有效的私有授权。') from None

    @contextmanager
    def lease(self):
        if self._active:
            raise WorkspaceConflict('移交历史目标已经在使用。')
        value = self._current()
        with ExitStack() as pins:
            roots = [Path(self.service.directory(self.owner)),
                     *(Path(item['path']) for item in value['workspace']['roots']),
                     *(Path(item['root']) for item in value['execution_context']['grants'])]
            seen = set()
            for root in roots:
                for path in (*reversed(root.parents), root):
                    if path not in seen:
                        pins.enter_context(_directory_grant(path))
                        seen.add(path)
            self._current()
            self._active = True
            try:
                yield
            finally:
                self._active = False

    def read(self, service, owner, record):
        if (not self._active or service is not self.service or owner != self.owner
                or record != self.record):
            raise WorkspaceConflict('移交历史目标缺少当前准入租约。')
        return self._current()

    def workspace(self):
        return self.read(self.service, self.owner, self.record)['workspace']
