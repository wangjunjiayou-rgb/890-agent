"""Private adapter over an admitted captured runtime; never a browser RPC proxy."""
from .runtime import LocalAgentRuntime
from . import dynamic_tool_state
from .side_conversation_capsule import SideConversationError, _key, native_id, PURPOSE_CONTRACTS
from .side_conversation_policy import BOUNDARY
from .configuration_bundle import _path


class SideConversationRuntime(LocalAgentRuntime):
    def __init__(self, settings, *, accepted_cwd, purpose='environment_assistant', **kwargs):
        captured = settings.captured_configuration
        if (purpose not in PURPOSE_CONTRACTS or captured is None or captured.side_conversation_factory is None
                or not captured.thread_history or settings.tool_access != 'native_tools'):
            raise SideConversationError()
        super().__init__(settings, **kwargs)
        # Captured bootstrap may retain an original bundle cwd after a worktree handoff.
        # The private side capsule and native guard admit this exact current target.
        self._side_cwd = _path(accepted_cwd)
        self._side_purpose = purpose
        self._side_ack = None
        self._side_child = None
        self._side_binding = None
        self._side_phase = 'unstarted'

    def start(self):
        result = super().start()
        ack = result.get('workbenchSideConversation')
        # Full immutable ACK comparison is performed by the launcher under the held capsule.
        if (type(ack) is not dict or set(ack) != {'version', 'capabilityId', 'descriptorSha256',
                'ownerInstanceId', 'generation', 'leaseId', 'sourceThreadId'}
                or ack['version'] != 1 or not native_id(ack['sourceThreadId'])):
            self.close()
            raise SideConversationError()
        self._side_ack, self._side_phase = dict(ack), 'ready'
        return result

    def fork_side(self):
        if self._side_phase != 'ready':
            raise SideConversationError()
        self._side_phase = 'fork_submitted'
        self._tools_unconfirmed = True
        rpc = self._rpc()
        result = rpc.request('thread/fork', {
            'threadId': self._side_ack['sourceThreadId'], 'cwd': str(self._side_cwd),
            'model': self.settings.model, 'ephemeral': True, 'excludeTurns': True,
            'threadSource': 'user' if self._side_purpose == 'user_side_chat' else 'local_environment_configuration'}, timeout=20)
        thread = result.get('thread') if isinstance(result, dict) else None
        if (not isinstance(thread, dict) or not native_id(thread.get('id'))
                or any(key not in result or result[key] != expected for key, expected in
                       self.settings.captured_configuration.execution_policy.items())
                or thread['id'] == self._side_ack['sourceThreadId']
                or thread.get('forkedFromId') != self._side_ack['sourceThreadId']
                or thread.get('ephemeral') is not True or thread.get('parentThreadId') is not None
                or thread.get('path') is not None or _key(thread.get('cwd')) != _key(self._side_cwd)
                or _key(result.get('cwd')) != _key(self._side_cwd)):
            raise SideConversationError()
        self._side_binding = (rpc, thread['id'], thread['forkedFromId'], _key(thread['cwd']))
        self._side_child, self._side_phase = thread['id'], 'child_bound'
        return result

    def confirm_tools(self, expected_tools):
        if self._side_phase != 'child_bound' or self._side_binding is None:
            raise SideConversationError()
        rpc, child, source, cwd = self._side_binding
        if (self._rpc() is not rpc or self._side_child != child
                or self._side_ack['sourceThreadId'] != source or _key(self._side_cwd) != cwd):
            raise SideConversationError()
        result = rpc.request('thread/read', {
            'threadId': child, 'includeTurns': False}, timeout=20)
        thread = result.get('thread') if isinstance(result, dict) else None
        # Ephemeral thread/read has no persisted fork metadata. The validated fork
        # on this same retained session remains the source authority.
        if (self._rpc() is not rpc or not isinstance(thread, dict) or thread.get('id') != child
                or thread.get('ephemeral') is not True or thread.get('path') is not None
                or thread.get('parentThreadId') is not None or _key(thread.get('cwd')) != cwd
                or thread.get('forkedFromId') not in (None, source)):
            raise SideConversationError()
        state = dynamic_tool_state.read_state(result, thread_id=child, expected_tools=expected_tools)
        if state['revision'] != 0:
            raise dynamic_tool_state.ToolsStateError()
        self._tools_unconfirmed = False
        return state

    def inject_boundary(self):
        if self._side_phase != 'child_bound' or self._tools_unconfirmed:
            raise SideConversationError()
        self._side_phase = 'boundary_submitted'
        result = self._rpc().request('thread/inject_items', {'threadId': self._side_child,
            'items': [{'type': 'message', 'role': 'user',
                       'content': [{'type': 'input_text', 'text': BOUNDARY}]}]}, timeout=20)
        if result != {}:
            raise SideConversationError()
        self._side_phase = 'boundary_confirmed'
        return result

    def start_side_turn(self, text):
        if self._side_phase != 'boundary_confirmed' or self._tools_unconfirmed or not isinstance(text, str) or not text.strip():
            raise SideConversationError()
        # Cwd, instructions and permissions remain those of the admitted fork.
        return self._rpc().request('turn/start', {'threadId': self._side_child,
            'input': [{'type': 'text', 'text': text}],
            'collaborationMode': {'mode': 'default', 'settings': {
                'model': self.settings.model, 'reasoning_effort': self.settings.reasoning_effort,
                'developer_instructions': None}}, 'effort': self.settings.reasoning_effort}, timeout=20)

    def start_queued_side_turn(self, items, message_id):
        from .queued_side_chat import valid_input
        phase = 'attached_ready' if self._side_purpose == 'attached_side_create' else 'boundary_confirmed'
        if (self._side_purpose not in ('attached_side_create','user_side_chat') or self._side_phase != phase
                or self._tools_unconfirmed or not valid_input(items, message_id)):
            raise SideConversationError()
        return self._rpc().request('turn/start', {'threadId': self._side_child, 'input': items,
            'clientUserMessageId': message_id, 'turnTrigger': 'queued_side_chat'}, timeout=20)

    def unsubscribe_side(self):
        if self._side_child is None:
            raise SideConversationError()
        self._side_phase = 'retiring'
        return self._rpc().request('thread/unsubscribe', {'threadId': self._side_child}, timeout=20)
