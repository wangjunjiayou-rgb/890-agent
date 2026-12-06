"""Own metadata-only catalog calls and cleanup separately from model managers."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass, field, replace
import json
import os
from pathlib import Path
import threading
import time

from . import skill_catalog_host as native
from .skill_catalog_capture import capture, capture_preflight
from .workspace import WorkspaceConflict


@dataclass
class _Owner:
    host: object
    lock: object = field(default_factory=threading.Lock)
    cancel: object = None


def _reference_access(value, captured, *, owner=None):
    """Describe saved reference resources, never grant model/tool execution."""
    snapshot = captured.snapshot
    roots = {root['id']: root for root in snapshot['roots']}
    key = lambda path: os.path.normcase(str(Path(path)))
    files, plugin_files = set(), set()
    for node in snapshot['nodes']:
        if node['kind'] != 'file' or node['payload_sha256'] not in captured.payloads:
            continue
        path = key(node['canonical_path'])
        files.add(path)
        if roots[node['root_id']]['authority']['kind'] == 'verified_plugin':
            plugin_files.add(path)
    embedded = [Path(root['canonical_path']) for root in roots.values()
                if root['authority']['kind'] == 'embedded_system']
    records = [skill for row in value['data'] for skill in row['skills']]
    referenceable_plugins = set()
    if owner is not None:
        native._fresh(captured)
        from .skill_plugin_admission import metadata_receipt
        raw = metadata_receipt(captured, snapshot, owner=owner)
        if raw is not None:
            metadata = json.loads(raw)
            source = json.loads(metadata['source_json'])
            referenceable_plugins = {key(skill['path']) for skill in records if skill['pluginId'] is not None
                and skill['enabled'] and native._plugin_reference(skill, snapshot, captured.payloads, metadata, source)}
    plugin_files.update(key(skill['path']) for skill in records if skill['pluginId'] is not None)
    entries = []
    for path in dict.fromkeys(skill['path'] for skill in records):
        normalized = key(path)
        if normalized in plugin_files and normalized not in referenceable_plugins:
            reason = 'plugin_admission_unproven'
        elif any(Path(path).is_relative_to(root) for root in embedded):
            reason = 'embedded_not_materialized'
        elif normalized not in files:
            reason = 'not_captured'
        else:
            reason = None
        entries.append(dict(path=path, state='metadata_only' if reason else 'referenceable', reason_code=reason))
    absence_roots = []
    if value.get('complete') is True and value.get('authoritative') is True:
        for context in value['discovery']:
            for root_id in context['ordered_root_ids']:
                # Host-validated derived plugin IDs have no physical root here.
                if root_id not in roots:
                    continue
                root = roots[root_id]
                if root['authority']['kind'] in ('embedded_system', 'verified_plugin'):
                    continue
                for path in (root['logical_path'], root['canonical_path']):
                    if path not in absence_roots:
                        absence_roots.append(path)
    return dict(schema_version=1, catalog_revision=value['catalog_revision'], entries=entries,
                absence_roots=absence_roots)


class SkillCatalogService:
    def __init__(self, service, *, host_factory=native.SkillCatalogHost):
        self.service, self.host_factory = service, host_factory
        self._owners = {}
        self._lock = threading.Lock()
        self._closed = False

    def available(self):
        with self._lock:
            if self._closed:
                return False
        return self.host_factory(self.service).available()

    def list(self, owner, *, project_id=None, conversation_id=None, cancel_event=None):
        return self._list(owner, project_id=project_id, conversation_id=conversation_id, cancel_event=cancel_event)

    def list_for_submission(self, owner, record, *, project_id=None, conversation_id=None):
        """Private submission input; the public retained-chat proof stays strict."""
        from .configuration_execution import validate_record
        frozen = validate_record(json.loads(json.dumps(record, allow_nan=False)))
        source = frozen['source_context']
        if source['owner'] != owner or source['conversation_id'] != conversation_id:
            raise WorkspaceConflict('技能提交配置不属于当前聊天。')
        return self._list(owner, project_id=project_id, conversation_id=conversation_id, prepared_record=frozen)

    def _submission_capture(self, owner, record, *, candidate_sha256, project_id, conversation_id, limits,
                            deadline, cancel):
        from .configuration_execution import validate_record
        from .skill_catalog_context import _private_json
        with self.service.lock:
            manager = self.service.managers.get(owner)
            host = self.service.configuration_execution_hosts.get(owner)
            if manager is None or host is None:
                raise WorkspaceConflict('技能提交缺少已准备的执行宿主。')
            ledger = manager.ledger
            # Pending/queued tasks and published forks use their existing scope too.
            retained = bool(ledger.list_tasks(conversation_id) or ledger.get_conversation_fork(conversation_id))
        if retained:
            return capture(self.service, owner, candidate_sha256=candidate_sha256,
                project_id=project_id, conversation_id=conversation_id, plugin_metadata=True, limits=limits)
        with self.service.lock:
            public_project_id = project_id
            conversation = self.service.n['load_conversation'](owner, conversation_id)
            managed_project = (self.service._project_for_start(self.service.project_store(owner), conversation, project_id)
                               if conversation.get('managed_worktree_binding') is not None else None)
            if managed_project is not None:
                project_id = managed_project['id']
            if record['source_context']['project_id'] != project_id:
                raise WorkspaceConflict('首次技能提交配置不属于当前项目。')
            seed_path = self.service._chat_configuration_path(owner, conversation_id)
            with ExitStack() as pins:
                seed = _private_json(pins, seed_path)
            first = validate_record(seed['record'])
            if (seed.get('conversation_id') != conversation_id or any(first[key] != record[key] for key in
                    ('reference', 'runtime_base', 'profile', 'source_context', 'configuration_revision'))):
                raise WorkspaceConflict('技能提交与原始配置准备记录不一致。')

        def verify(pins):
            with self.service.lock:
                if managed_project is not None:
                    current = self.service.n['load_conversation'](owner, conversation_id)
                    if self.service._project_for_start(self.service.project_store(owner), current, public_project_id) != managed_project:
                        raise WorkspaceConflict('首次技能提交的托管工作树绑定已改变。')
                if (self.service.managers.get(owner) is not manager
                        or self.service.configuration_execution_hosts.get(owner) is not host
                        or ledger.list_tasks(conversation_id) or ledger.get_conversation_fork(conversation_id)
                        or _private_json(pins, seed_path) != seed):
                    raise WorkspaceConflict('首次技能提交的配置或聊天执行状态已改变。')

        @contextmanager
        def admit_inputs(reference):
            if reference.as_dict() != record['reference']:
                raise WorkspaceConflict('技能提交引用与已准备配置不一致。')
            with ExitStack() as pins:
                verify(pins)
                with host._inputs(record, conversation_id, deadline, cancel):
                    yield
                verify(pins)

        captured = capture_preflight(self.service, owner, record=record, admit_inputs=admit_inputs,
            candidate_sha256=candidate_sha256, limits=limits)
        # Reuse verified source bytes, but expose only the metadata receipt kind.
        return replace(captured, _plugin_metadata_bytes=captured._plugin_admission_bytes,
            _plugin_admission_bytes=None, _execution_root_ids=None)

    def _list(self, owner, *, project_id=None, conversation_id=None, cancel_event=None, prepared_record=None):
        # Resolve the owner even if the candidate is unavailable; no client path.
        self.service.directory(owner)
        for value in (project_id, conversation_id):
            if value is not None and (not isinstance(value, str) or not value or len(value) > 160):
                raise ValueError('技能目录上下文身份无效。')
        if not self.available():
            raise native.CatalogHostError('unavailable')
        cancel = cancel_event if cancel_event is not None else threading.Event()
        with self._lock:
            if self._closed:
                raise native.CatalogHostError('cancelled')
            entry = self._owners.get(owner)
            if entry is None:
                entry = self._owners[owner] = _Owner(self.host_factory(self.service))
            if not entry.lock.acquire(blocking=False):
                raise native.CatalogHostError('busy')
            entry.cancel = cancel
        deadline = time.monotonic() + 30
        try:
            native._check(deadline, cancel)
            identity = entry.host.identity()
            with entry.host.prepare(owner):
                native._check(deadline, cancel)
                options = dict(candidate_sha256=identity['sha256'], project_id=project_id,
                    conversation_id=conversation_id,
                    limits={'deadline_ms': max(1, min(30000, int((deadline - time.monotonic()) * 1000)))})
                captured = (capture(self.service, owner, plugin_metadata=True, **options)
                    if prepared_record is None else self._submission_capture(owner, prepared_record,
                        deadline=deadline, cancel=cancel, **options))
                native._check(deadline, cancel)
                value = entry.host.list(owner, captured, deadline=deadline, cancel_event=cancel)
                return {**value, 'reference_access': _reference_access(value, captured, owner=owner)}
        finally:
            with self._lock:
                entry.cancel = None
            entry.lock.release()

    def close(self):
        with self._lock:
            self._closed = True
            entries = list(self._owners.values())
            for entry in entries:
                if entry.cancel is not None:
                    entry.cancel.set()
        error = None
        for entry in entries:
            # Wait through prepare's finally, not merely through the last RPC.
            with entry.lock:
                try:
                    entry.host.close()
                except Exception as failure:
                    error = failure
        if error is not None:
            raise error
