"""A new attached child or one directory-authorized cold resume, on its own private transport."""
from copy import deepcopy
from dataclasses import replace
import json
import os
from pathlib import Path

from . import dynamic_tool_state
from .side_conversation_capsule import SideConversationError, checked_rollout, native_id, _key
from .side_conversation_runtime import SideConversationRuntime
from .configuration_launcher import _AttachedSideFactory, AttachedSideArchiveScopeError
from .artifact_access import file_identity, open_registered_file


class AttachedSideRuntime(SideConversationRuntime):
    def __init__(self, settings, *, accepted_cwd, purpose, confirm_attachment=None, attachment=None, **kw):
        if purpose == 'attached_side_create':
            if not callable(confirm_attachment) or attachment is not None:
                raise SideConversationError()
        elif purpose == 'attached_side_resume':
            if (confirm_attachment is not None or type(attachment) is not dict
                    or set(attachment) not in ({'child_id','rollout_path'}, {'child_id','rollout_path','delete_plan'}) or not native_id(attachment['child_id'])):
                raise SideConversationError()
        else:
            raise SideConversationError()
        captured = settings.captured_configuration
        if captured is None or not callable(captured.side_conversation_factory):
            raise SideConversationError()
        settings = replace(settings, captured_configuration=replace(captured,
            side_conversation_factory=_AttachedSideFactory(captured.side_conversation_factory)))
        super().__init__(settings, accepted_cwd=accepted_cwd, purpose=purpose, **kw)
        self._attachment = deepcopy(attachment)
        self._record_attachment = confirm_attachment
        self._opening_result = None

    def _verify_thread(self, result, *, identity=None, receipt=False, restored_path=False):
        thread = result.get('thread') if type(result) is dict else None
        if (type(thread) is not dict or not native_id(thread.get('id'))
                or (identity is not None and thread['id'] != identity)
                or thread['id'] == self._side_ack['sourceThreadId']
                or thread.get('forkedFromId') != self._side_ack['sourceThreadId']
                or thread.get('ephemeral') is not False or 'parentThreadId' not in thread
                or thread['parentThreadId'] is not None or thread.get('threadSource') != 'user'
                or _key(thread.get('cwd')) != _key(self._side_cwd)):
            raise SideConversationError()
        settings = self.settings.captured_configuration
        checked_rollout(settings.reference, thread['id'], thread['path'])
        if self._attachment is not None:
            previous = Path(self._attachment['rollout_path'])
            if restored_path:
                if previous.exists() or Path(thread['path']).name != previous.name:
                    raise SideConversationError()
            elif _key(thread['path']) != _key(previous):
                raise SideConversationError()
        if receipt and (_key(result.get('cwd')) != _key(self._side_cwd)
                or any(key not in result or result[key] != value for key,value in settings.execution_policy.items())):
            raise SideConversationError()
        return thread

    def fork_side(self):
        if self._side_phase != 'ready' or self._side_purpose != 'attached_side_create':
            raise SideConversationError()
        self._side_phase = 'fork_submitted'
        self._tools_unconfirmed = True
        result = self._rpc().request('thread/fork', {'threadId':self._side_ack['sourceThreadId'],
            'cwd':str(self._side_cwd), 'threadSource':'user', 'ephemeral':False, 'excludeTurns':True}, timeout=20)
        thread = self._verify_thread(result, receipt=True)
        self._attachment = {'child_id':thread['id'], 'rollout_path':thread['path']}
        self._side_child, self._side_phase = thread['id'], 'child_bound'
        self._opening_result = deepcopy(result)
        return result

    def confirm_tools(self, expected_tools):
        if self._side_phase != 'child_bound':
            raise SideConversationError()
        result = self._rpc().request('thread/read',{'threadId':self._side_child, 'includeTurns':False},timeout=20)
        self._verify_thread(result, identity=self._side_child)
        tools = dynamic_tool_state.read_state(result, thread_id=self._side_child, expected_tools=expected_tools)
        if tools['revision'] != 0:
            raise SideConversationError()
        self._tools_unconfirmed = False
        return tools

    def inject_boundary(self):
        if self._side_purpose != 'attached_side_create':
            raise SideConversationError()
        result = super().inject_boundary()
        self._side_phase = 'publishing_attachment'
        self._record_attachment(deepcopy(self._opening_result))
        self._side_phase = 'attached_ready'
        return result

    def resume_side(self, expected_tools):
        if self._side_purpose != 'attached_side_resume' or self._side_phase != 'ready':
            raise SideConversationError()
        self._side_phase = 'resume_submitted'
        self._tools_unconfirmed = True
        child = self._attachment['child_id']
        result = self._rpc().request('thread/resume', {'threadId':child,'excludeTurns':True},timeout=20)
        self._verify_thread(result, identity=child, receipt=True)
        tools = dynamic_tool_state.read_state(result, thread_id=child, expected_tools=expected_tools)
        self._side_child, self._side_phase = child, 'child_bound'
        if self.confirm_tools(expected_tools) != tools:
            raise SideConversationError()
        self._side_phase = 'attached_ready'
        return result

    def start_side_turn(self, text):
        if self._side_phase != 'attached_ready' or self._tools_unconfirmed or not isinstance(text,str) or not text.strip():
            raise SideConversationError()
        return self._rpc().request('turn/start', {'threadId':self._side_child, 'input':[{'type':'text','text':text}]},timeout=20)

    def delete_side(self, *, on_dispatch):
        if (self._side_purpose != 'attached_side_resume' or self._side_phase != 'ready'
                or 'delete_plan' not in self._attachment or not callable(on_dispatch)):
            raise SideConversationError()
        from .attached_side_delete import inspect_delete, observe_delete
        settings = self.settings.captured_configuration
        child = self._attachment['child_id']
        binding = dict(host_id='local', child_thread_id=child, parent_thread_id=self._side_ack['sourceThreadId'],
                       reference=settings.reference.as_dict(), accepted_cwd=str(self._side_cwd),
                       rollout_path=self._attachment['rollout_path'])
        plan = self._attachment['delete_plan']
        if inspect_delete(binding,archived=plan['members'][0]['archived']) != plan:
            from .attached_side_delete import AttachedSideDeleteScopeError
            raise AttachedSideDeleteScopeError('侧聊或其子任务自确认后已改变。')
        rpc = self._rpc()
        on_dispatch()
        self._side_phase = 'delete_submitted'
        if rpc.request('thread/delete',{'threadId':child},timeout=30) != {}:
            raise SideConversationError()
        receipt = observe_delete(binding,plan)
        if receipt is None:
            raise SideConversationError()
        self._side_phase = 'deleted'
        return receipt

    def rename_side(self, name, *, on_dispatch=None):
        if (self._side_phase != 'attached_ready' or self._tools_unconfirmed
                or not isinstance(name, str) or not name.strip()):
            raise SideConversationError()
        child = self._side_child
        name = name.strip()
        rpc = self._rpc()
        if on_dispatch is not None:
            on_dispatch()
        self._side_phase = 'rename_submitted'
        if rpc.request('thread/name/set', {'threadId':child, 'name':name}, timeout=20) != {}:
            raise SideConversationError()
        current = self._rpc().request('thread/read', {'threadId':child, 'includeTurns':False}, timeout=20)
        if self._verify_thread(current, identity=child).get('name') != name:
            raise SideConversationError()
        self._side_phase = 'attached_ready'
        return {'thread_id':child, 'name':name}

    def archive_side(self, *, on_dispatch=None):
        if self._side_phase != 'attached_ready' or self._tools_unconfirmed:
            raise SideConversationError()
        child = self._side_child
        ref = self.settings.captured_configuration.reference
        previous = checked_rollout(ref, child, self._attachment['rollout_path'])
        original = previous.stat()
        rpc = self._rpc()
        if on_dispatch is not None:
            on_dispatch()
        self._side_phase = 'archive_submitted'
        if rpc.request('thread/archive', {'threadId':child}, timeout=20) != {}:
            raise SideConversationError()
        archived = checked_rollout(ref, child, Path(ref.code_home)/'archived_sessions'/previous.name, archived=True)
        current = archived.stat()
        if previous.exists() or (original.st_dev, original.st_ino) != (current.st_dev, current.st_ino):
            raise SideConversationError()
        with open_registered_file(archived, file_identity(current)) as stream:
            first = json.loads(stream.readline())
        if (first.get('type') != 'session_meta' or first['payload'].get('id') != child
                or first['payload'].get('forked_from_id') != self._side_ack['sourceThreadId']):
            raise SideConversationError()
        self._side_phase = 'archived'
        return {'thread_id':child, 'archived':True, 'rollout_path':str(archived)}

    def unarchive_side(self, *, on_dispatch=None):
        if self._side_purpose != 'attached_side_resume' or self._side_phase != 'ready':
            raise SideConversationError()
        child = self._attachment['child_id']
        source = checked_rollout(self.settings.captured_configuration.reference, child, self._attachment['rollout_path'], archived=True)
        original = source.stat()
        rpc = self._rpc()
        if on_dispatch is not None:
            on_dispatch()
        self._side_phase = 'unarchive_submitted'
        response = rpc.request('thread/unarchive', {'threadId':child}, timeout=20)
        thread = self._verify_thread(response, identity=child, restored_path=True)
        current = Path(thread['path']).stat()
        if (original.st_dev, original.st_ino) != (current.st_dev, current.st_ino):
            raise SideConversationError()
        self._side_phase = 'unarchived'
        return {'thread_id':child, 'archived':False, 'rollout_path':thread['path']}

    def read_side_messages(self):
        """Read this child's actual completed items, excluding inherited root-turn events."""
        if self._side_phase != 'attached_ready' or self._tools_unconfirmed:
            raise SideConversationError()
        reply = self._rpc().request('thread/read', {'threadId':self._side_child, 'includeTurns':False}, timeout=20)
        thread = self._verify_thread(reply, identity=self._side_child)
        ref = self.settings.captured_configuration.reference
        path = checked_rollout(ref, self._side_child, thread['path'])
        identity = file_identity(path.stat())
        if not identity['st_size']:
            raise SideConversationError()
        messages = {}
        completed = set()
        known_turns = set()
        with path.open('rb') as stream:
            if file_identity(os.fstat(stream.fileno())) != identity:
                raise SideConversationError()
            for index, raw in enumerate(stream):
                try:
                    entry = json.loads(raw)
                except ValueError:
                    raise SideConversationError() from None
                payload = entry.get('payload') or {}
                if index == 0 and (entry.get('type') != 'session_meta' or payload.get('id') != self._side_child
                        or payload.get('forked_from_id') != self._side_ack['sourceThreadId']):
                    raise SideConversationError()
                if entry.get('type') != 'event_msg':
                    continue
                turn = payload.get('turn_id')
                if payload.get('type') == 'task_complete' and turn in known_turns:
                    completed.add(turn)
                if (payload.get('type') != 'item_completed' or payload.get('thread_id') != self._side_child
                        or not native_id(turn)):
                    continue
                known_turns.add(turn)
                item = payload.get('item') or {}
                role = {'UserMessage':'user', 'AgentMessage':'assistant'}.get(item.get('type'))
                if not role:
                    continue
                ident = item.get('id')
                if not isinstance(ident,str) or not ident:
                    raise SideConversationError()
                content = '\n'.join(v['text'] for v in item.get('content',[])
                    if v.get('type') in ('Text','text') and isinstance(v.get('text'),str))
                if content:
                    messages[(turn,ident)] = {'id':ident, 'turn_id':turn, 'role':role,'content':content}
                    if role == 'user' and isinstance(item.get('client_id'),str):
                        messages[(turn,ident)]['client_user_message_id'] = item['client_id']
            if (file_identity(os.fstat(stream.fileno())) != identity
                    or file_identity(checked_rollout(ref, self._side_child, thread['path']).stat()) != identity):
                raise SideConversationError()
        return [v for (t,_),v in messages.items() if t in completed]
