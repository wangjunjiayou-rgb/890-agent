"""Conversation-scoped read-only projection; never admits a collaboration run."""
import re
import threading
import time

from . import configuration_execution as execution
from .skill_catalog_context import capture_preflight
from .workspace import WorkspaceConflict


def read(service, owner, conversation_id):
    if not isinstance(conversation_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', conversation_id):
        raise ValueError('缺少有效的审查来源聊天。')
    conversation = service.n['load_conversation'](owner, conversation_id)
    if conversation.get('id') != conversation_id or conversation.get('archived'):
        raise WorkspaceConflict('审查来源聊天不可用。')
    result = dict(conversation_id=conversation_id, available=False, reason='runtime_unavailable')
    # A capability read must not construct a manager, native owner, or journal.
    manager = service.managers.get(owner)
    coordinator = getattr(manager, 'collaboration', None)
    if coordinator is None:
        return result
    from .collaboration_coordinator import enabled, source_allows
    state = coordinator.snapshot(conversation_id)
    if state.get('recovery_required') or state.get('observation_complete') is not True:
        return dict(result, reason='recovery_required')
    record, baseline = service._chat_configuration_state(owner, manager, conversation_id)
    if record is None:
        return dict(result, reason='configuration_missing')
    record = execution.validate_record(record)
    if record['source_context']['owner'] != owner or record['source_context']['conversation_id'] != conversation_id:
        raise WorkspaceConflict('审查配置不属于来源聊天。')
    result.update(configuration_revision=record['configuration_revision'],
                  bundle_fingerprint=record['reference']['fingerprint'], settings_revision=baseline['revision'])
    if not enabled(record):
        return dict(result, reason='capsule_unsupported')
    host = service.configuration_execution_host(owner)
    deadline, cancel = time.monotonic() + 30, threading.Event()
    context = capture_preflight(service, owner, record,
        lambda _reference: host._inputs(record, conversation_id, deadline, cancel, source_view=True))
    allowed = source_allows(context.snapshot)
    context.revalidate()
    latest, latest_baseline = service._chat_configuration_state(owner, manager, conversation_id)
    if latest != record or latest_baseline != baseline or coordinator.snapshot(conversation_id) != state:
        raise WorkspaceConflict('审查来源在读取期间已改变，请重新读取。')
    return dict(result, available=allowed, reason='available' if allowed else 'source_disabled')
