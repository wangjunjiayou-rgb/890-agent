"""Ordinary destination configuration for an unpublished imported conversation."""
from pathlib import Path
import re
import threading

from . import configuration_execution as execution, configuration_layers as layers
from .configuration import Configuration
from .configuration_launcher import LauncherError
from .runtime import LocalAgentRuntime, RuntimeSettings
from .workspace import WorkspaceConflict


def _new_destination(service, owner, conversation_id, project_id):
    if not isinstance(conversation_id, str) or not re.fullmatch('[0-9a-f]{32}', conversation_id):
        raise ValueError('会话导入的目标聊天身份无效。')
    manager = service.manager(owner)
    with manager._lock, service.conversation_lock:
        manager._guard(conversation_id)
        if (Path(service.n['conversation_path'](owner, conversation_id)).exists()
                or service._chat_configuration_path(owner, conversation_id).exists()
                or manager.list_tasks(conversation_id)):
            raise WorkspaceConflict('导入目标已存在聊天或执行记录。')
        project = service._project_for_start(service.project_store(owner), {'id': conversation_id}, project_id)
        cwd = service._conversation_workdir({'id': conversation_id}, project)
        info = cwd.stat()
        return {'project_id': (project or {}).get('id'), 'cwd': str(cwd), 'identity': [info.st_dev, info.st_ino]}


def prepare_context(service, owner, conversation_id, *, provider, project_id=None, intent=None,
                    compression=False, cancel_event=None):
    """Return a normal captured record without publishing a chat or importing data.

    The operation journal owns the new ID. Destination cwd is obtained from an
    owner-registered project or the normal projectless default, never source JSONL.
    """
    destination = _new_destination(service, owner, conversation_id, project_id)
    if intent is None:
        defaults = Configuration(service).read(owner, destination['project_id'])['chat_defaults']
        intent = {'model_source': 'configuration', 'reasoning_effort_source': 'configuration',
                  'chat_defaults_revision': defaults['revision']}
    host = service.configuration_execution_host(owner)
    record = execution.validate_record(host.prepare(conversation_id, destination['project_id'],
        destination['cwd'], provider, intent, compression=compression, cancel_event=cancel_event))
    if _new_destination(service, owner, conversation_id, project_id) != destination:
        raise WorkspaceConflict('导入目标目录或项目授权在准备期间改变。')
    return record


def destination_binding(service, owner, record):
    """Fresh normal-start local_project snapshot for the controller's publication CAS."""
    record = execution.validate_record(record)
    context = record['source_context']
    if context['owner'] != owner:
        raise WorkspaceConflict('导入目标配置不属于当前用户。')
    layers.verify_execution_context(service, owner, context, context['conversation_id'], record['runtime_base'])
    layers.verify_grants(service, owner, context)
    project = service._project_for_start(service.project_store(owner), {'id': context['conversation_id']}, context['project_id'])
    if str(service._conversation_workdir({'id': context['conversation_id']}, project)) != record['runtime_base']:
        raise WorkspaceConflict('导入目标目录或项目授权已改变。')
    return project


class ImportHistoryReader:
    """Read methods only; the exact captured home stays behind a manager fence."""
    def __init__(self, reservation):
        self._reservation, self._runtime = reservation, None
        self._lock, self._closed = threading.RLock(), False
        self._preflight_cleanup = None

    def _active(self):
        if self._closed or self._runtime is None:
            raise LauncherError('session-import-history-closed')
        return self._runtime

    def read_thread(self, thread_id):
        with self._lock:
            runtime = self._active()
        return runtime.read_thread(thread_id)

    def list_thread_turns(self, thread_id, *, cursor=None, limit=None, sort_direction=None, items_view=None):
        with self._lock:
            runtime = self._active()
        return runtime.list_thread_turns(thread_id, cursor=cursor, limit=limit,
                                         sort_direction=sort_direction, items_view=items_view)

    def close(self):
        with self._lock:
            if self._closed:
                return
            try:
                if self._runtime is not None:
                    self._runtime.close()
                if self._preflight_cleanup is not None:
                    self._preflight_cleanup()
                self._reservation.__exit__(None, None, None)
            except Exception:
                raise LauncherError('cleanup', cleanup_session=self) from None
            self._closed = True

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def open_history_reader(service, owner, record):
    """Open independently after the import session closed; no model methods exposed."""
    record = execution.validate_record(record)
    if record['source_context']['owner'] != owner:
        raise WorkspaceConflict('导入历史配置不属于当前用户。')
    host = service.configuration_execution_host(owner)
    if Path(record['reference']['code_home']) != host._home(record['source_context']['conversation_id'], record['reference']['fingerprint']):
        raise WorkspaceConflict('导入历史配置不属于当前聊天的原生目录。')
    manager = service.manager(owner)
    reservation = manager.reserve_history(record['source_context']['conversation_id'])
    reservation.__enter__()
    reader = ImportHistoryReader(reservation)
    reader._preflight_cleanup = lambda: host.close_record_preflights(record)
    try:
        authority = host.history_authority(record)
        reader._runtime = LocalAgentRuntime(RuntimeSettings(exe=manager.runtime_exe,
            code_home=Path(record['reference']['code_home']), cwd=Path(record['runtime_base']),
            model=record['selection']['model'], reasoning_effort=record['selection']['reasoning_effort'],
            base_url='', api_key='', tool_access='native_tools', captured_configuration=authority))
        reader._runtime.start()
        return reader
    except BaseException:
        reader.close()
        raise
