"""Private captured Hook grants. No transport, connection, model tools, or approvals."""
from copy import deepcopy
import hashlib
import json
import math
import os
from pathlib import Path
import re
import threading
import time

from .mcp import McpError, MAX_ARGUMENT_BYTES

_HASH = re.compile(r'[0-9a-f]{64}')
_TRUST = re.compile(r'sha256:[0-9a-f]{64}')
_EVENTS = {'preToolUse', 'permissionRequest', 'postToolUse', 'preCompact', 'postCompact',
           'sessionStart', 'userPromptSubmit', 'subagentStart', 'subagentStop', 'stop', 'interrupt'}
_FIELDS = {'ownerScope', 'sourceRevision', 'threadId', 'turnId', 'handlerKey', 'currentHash',
           'source', 'sourcePath', 'pluginId', 'eventName', 'eventRunId', 'server', 'tool', 'input', 'metadata',
           'deadlineUnixMs', 'timeoutMs'}


def _json(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf8')


def _path(value):
    if not isinstance(value, str) or not value or not Path(value).is_absolute():
        raise ValueError('Invalid captured Hook source path')
    return os.path.normcase(os.path.normpath(value))


class HookCancellation:
    def __init__(self, *events):
        self._events = tuple(event for event in events if event is not None)

    def is_set(self):
        return any(event.is_set() for event in self._events)


class HookMcpAuthority:
    """Constructed only while ConfigurationExecutionHost holds verified capsule pins.

    The private admission field is a separate gate. A Command/plugin receipt or
    model definition never creates this authority. The v6 capture writer/native
    validator are a later segment; existing captures return no MCP authority.
    """
    @classmethod
    def from_verified_descriptor(cls, descriptor):
        admission = descriptor.get('hooks_user_toml')
        if not isinstance(admission, dict) or admission.get('mcp_tools') is None:
            return None
        receipt = admission['mcp_tools']
        if (type(admission.get('version')) is not int or admission['version'] not in (6, 7, 8, 9) or admission.get('purpose') != 'execute'
                or not isinstance(receipt, dict) or set(receipt) != {'version', 'kind', 'owner_scope', 'source_revision'}
                or type(receipt['version']) is not int or receipt['version'] != 1 or receipt['kind'] != 'owner_ready_mcp_hooks'
                or any(not isinstance(admission.get(key), str) or not _HASH.fullmatch(admission[key])
                       or receipt[key] != admission[key] for key in ('owner_scope', 'source_revision'))):
            raise ValueError('Invalid private MCP Hook capture authority')
        plugin_mcp = admission.get('plugin_mcp')
        if (admission['version'] == 7 and plugin_mcp is None or admission['version'] == 6 and plugin_mcp is not None):
            raise ValueError('Invalid Plugin MCP Hook purpose')
        if plugin_mcp is not None:
            from .configuration_hook_plugins import validate_mcp_receipt
            validate_mcp_receipt(plugin_mcp, admission)
        if (admission['version'] == 8 and admission.get('managed_mcp') is None
                or admission['version'] < 8 and admission.get('managed_mcp') is not None):
            raise ValueError('Invalid managed MCP Hook purpose')
        managed_source = None
        if admission.get('managed_mcp') is not None:
            from .configuration_hooks import managed_mcp_source
            managed_source = _path(managed_mcp_source(admission))
        if (admission['version'] == 9) != (admission.get('builtin_mcp') is not None):
            raise ValueError('Invalid builtin MCP Hook purpose')
        if admission.get('builtin_mcp') is not None:
            from .configuration_hook_builtins import validate_receipt
            validate_receipt(admission['builtin_mcp'], admission)
        result = cls()
        result.managed_source = managed_source
        result.admission = deepcopy(admission)
        result.owner_scope, result.source_revision = admission['owner_scope'], admission['source_revision']
        result.cwd = _path(descriptor['cwd'])
        user = Path(descriptor['user_source_dir'])
        result.sources = {_path(str(user / 'config.toml')): 'user'}
        profile = descriptor.get('profile')
        if profile is not None:
            result.sources[_path(str(user / (profile + '.config.toml')))] = 'user'
        enabled_dirs = {_path(str(user)): 'user'}
        for source in admission.get('project_sources', []):
            if source['enabled']:
                result.sources[_path(source['source_path'])] = 'project'
                enabled_dirs[_path(str(Path(source['source_path']).parent))] = 'project'
        for source in admission.get('json_sources', []):
            folder = _path(str(Path(source['source_path']).parent))
            if source['exists'] and folder in enabled_dirs:
                result.sources[_path(source['source_path'])] = enabled_dirs[folder]
        return result

    def bind(self, broker, response, *, thread_id, operation_id, target_binding=None, runtime=None, builtin_only=False):
        return HookMcpGrant(self, broker, response, thread_id=thread_id, operation_id=operation_id,
                            target_binding=target_binding, runtime=runtime, builtin_only=builtin_only)


class HookMcpTargetBinding:
    """Live private side target; never serialized into a source descriptor."""
    @classmethod
    def from_owner_target(cls, authority, target, service, owner, record):
        from .owner_execution import OwnerExecutionTarget
        from .side_conversation_policy import USER_SIDE_PURPOSES
        if type(authority) is not HookMcpAuthority or type(target) is not OwnerExecutionTarget or target.kind not in USER_SIDE_PURPOSES | {'environment_assistant'}:
            raise ValueError('Invalid private side Hook target')
        value = cls()
        value.authority, value.target, value.service, value.owner = authority, target, service, owner
        value.purpose = target.kind
        value.source_identity = deepcopy(vars(authority))
        value.record = deepcopy(record)
        with target.lease():
            value.revision = target.read(service, owner, value.record)['authority_revision']
            value.cwd = _path(target.accepted_cwd)
            value.identity = (target.operation_id, target.owner_instance_id, target.generation, target.lease_id, target.source_thread_id)
        return value

    def validate(self, broker, runtime, thread_id, *, cleanup_deadline=None):
        from .side_conversation_policy import ATTACHED_SIDE_PURPOSES
        target = self.target
        phases = ('child_bound', 'attached_ready') if self.purpose in ATTACHED_SIDE_PURPOSES else ('child_bound', 'boundary_confirmed')
        if (broker.target is not target or target._runtime is not runtime or runtime._closed
                or target.kind != self.purpose or runtime._side_purpose != self.purpose
                or runtime.settings.captured_configuration.hook_mcp_target is not self
                or runtime.settings.captured_configuration.hook_mcp_authority is not self.authority
                or vars(self.authority) != self.source_identity
                or runtime._side_child != thread_id or runtime._side_phase not in phases
                or _path(str(runtime._side_cwd)) != self.cwd
                or (target.operation_id, target.owner_instance_id, target.generation, target.lease_id, target.source_thread_id) != self.identity
                or _path(target.accepted_cwd) != self.cwd):
            raise ValueError('Private side Hook target changed or retired')
        if cleanup_deadline is not None:
            broker._validate_builtin_owner(cleanup_deadline)
        ack = runtime._side_ack
        if (not isinstance(ack, dict) or tuple(ack.get(key) for key in ('ownerInstanceId','generation','leaseId','sourceThreadId')) != self.identity[1:]
                or cleanup_deadline is None and target.read(self.service, self.owner, self.record)['authority_revision'] != self.revision):
            raise ValueError('Private side Hook source or lease changed')
        return self.cwd


class HookMcpGrant:
    def __init__(self, authority, broker, response, *, thread_id, operation_id, target_binding=None, runtime=None, builtin_only=False):
        if type(authority) is not HookMcpAuthority or not all(isinstance(v, str) and v for v in (thread_id, operation_id)):
            raise ValueError('Invalid private MCP Hook binding')
        if (not isinstance(response, dict) or set(response) != {'data'} or not isinstance(response['data'], list)
                or len(response['data']) != 1):
            raise ValueError('Invalid native Hook catalog')
        expected_cwd = authority.cwd
        if target_binding is not None:
            if (type(target_binding) is not HookMcpTargetBinding or target_binding.authority is not authority
                    or target_binding.identity[0] != operation_id):
                raise ValueError('Invalid private side Hook binding')
            expected_cwd = target_binding.validate(broker, runtime, thread_id)
        self._target_binding, self._runtime = target_binding, runtime
        entry = response['data'][0]
        if (not isinstance(entry, dict) or _path(entry.get('cwd')) != expected_cwd or entry.get('errors')
                or not isinstance(entry.get('hooks'), list)):
            raise ValueError('Native Hook catalog does not belong to this capture')
        clients = [] if builtin_only else broker.hook_catalog()
        self._builtin_only = builtin_only
        self._authority, self._broker = authority, broker
        self._authority_identity = deepcopy(vars(authority))
        self.thread_id, self.operation_id = thread_id, operation_id
        self._entries, self._seen, self._closed = {}, set(), False
        self._builtin_keys = set()
        self._lock = threading.Lock()
        seen = set()
        for hook in entry['hooks']:
            if not isinstance(hook, dict):
                raise ValueError('Invalid native Hook entry')
            if hook.get('handlerType') != 'mcpTool':
                continue
            managed = hook.get('source') == 'system'
            plugin = hook.get('source') == 'plugin'
            if plugin and authority.admission.get('plugin_mcp') is None:
                continue
            if hook.get('source') not in ('user', 'project', 'plugin', 'system') or hook.get('enabled') is not True:
                continue
            if hook.get('trustStatus') != ('managed' if managed else 'trusted'):
                continue
            if managed:
                source_allowed = authority.managed_source is not None and hook.get('pluginId') is None and _path(hook.get('sourcePath')) == authority.managed_source
            elif plugin:
                from .configuration_hook_plugins import permits_mcp
                source_allowed = permits_mcp(hook, authority.admission)
            else:
                source_allowed = hook.get('pluginId') is None and hook.get('source') == authority.sources.get(_path(hook.get('sourcePath')))
            if (hook.get('isManaged') is not managed or not source_allowed
                    or hook.get('eventName') not in _EVENTS or not isinstance(hook.get('key'), str) or not hook['key']
                    or not isinstance(hook.get('currentHash'), str) or not _TRUST.fullmatch(hook['currentHash'])
                    or type(hook.get('timeoutSec')) is not int or hook['timeoutSec'] < 1
                    or hook['eventName'] == 'interrupt' and hook['timeoutSec'] > 3):
                raise ValueError('Native MCP Hook source or identity is invalid')
            if hook['key'] in seen:
                raise ValueError('Ambiguous native MCP Hook identity')
            seen.add(hook['key'])
            matches = [(client, identity, tool) for client, identity, tools in clients
                       if client.server_id == hook.get('server') for tool in tools if tool['name'] == hook.get('tool')]
            if not matches:
                continue  # Unready/absent servers stay unready; this path never connects.
            if len(matches) != 1:
                raise ValueError('Ambiguous ready MCP tool')
            client, identity, tool = matches[0]
            self._entries[hook['key']] = (deepcopy(hook), client, identity, _json(tool['inputSchema']))
        builtin_rows = entry.get('workbenchBuiltinHooks')
        if builtin_rows is not None:
            from .configuration_hook_builtins import permits
            if authority.admission.get('builtin_mcp') is None or type(builtin_rows) is not list:
                raise ValueError('Unexpected private builtin Hook catalog')
            for hook in builtin_rows:
                if (type(hook) is not dict or hook.get('source') != 'plugin'
                        or hook.get('handlerType') != 'mcpTool' or hook.get('enabled') is not True
                        or hook.get('isManaged') is not False or hook.get('trustStatus') != 'trusted'
                        or hook.get('eventName') not in ('stop', 'subagentStop', 'interrupt')
                        or hook.get('timeoutSec') != (1 if hook.get('eventName') == 'interrupt' else 600)
                        or type(hook.get('timeoutSec')) is not int
                        or not isinstance(hook.get('key'), str) or not hook['key'] or hook['key'] in seen
                        or not isinstance(hook.get('currentHash'), str) or not _TRUST.fullmatch(hook['currentHash'])
                        or hook.get('tool') != 'turn_ended'
                        or hook.get('server') != ('cua_repl' if hook.get('pluginId') == 'unified-computer-use@openai-bundled' else 'node_repl')
                        or not permits(hook, authority.admission)):
                    raise ValueError('Invalid native builtin browser declaration')
                seen.add(hook['key']); self._builtin_keys.add(hook['key'])
                # Native source authority is fixed now; actual resource readiness
                # is checked later, after this turn may have used the Browser tool.
                self._entries[hook['key']] = (deepcopy(hook), None, None, None)

    def is_builtin_cleanup(self, request, turn_id):
        if (type(request) is not dict or set(request) != _FIELDS | {'builtin'}
                or request.get('builtin') is not True or not isinstance(turn_id, str) or not turn_id
                or request.get('threadId') != self.thread_id or request.get('turnId') != turn_id
                or request.get('ownerScope') != self._authority.owner_scope
                or request.get('sourceRevision') != self._authority.source_revision
                or request.get('handlerKey') not in self._builtin_keys):
            return False
        hook = self._entries[request['handlerKey']][0]
        return all(request.get(key) == value for key, value in {
            'currentHash':hook['currentHash'], 'source':hook['source'], 'sourcePath':hook['sourcePath'],
            'pluginId':hook['pluginId'], 'eventName':hook['eventName'], 'server':hook['server'],
            'tool':hook['tool'], 'timeoutMs':hook['timeoutSec'] * 1000}.items())

    def close(self, *, deadline=None):
        from .builtin_browser_hooks import cleanup_lock
        with cleanup_lock(self._lock, deadline):
            self._closed = True

    def _execute_builtin(self, value, *, operation_id, turn_id, cancel_event, validate, deadline):
        from .builtin_browser_hooks import cleanup_lock, cleanup_remaining
        # This endpoint only retires an already-owned local resource. It must
        # never enter ordinary MCP transport, workspace authorization or the
        # external-effect journal; those paths retain their existing rules.
        cleanup_remaining(deadline)
        if not self.is_builtin_cleanup(value, turn_id) or vars(self._authority) != self._authority_identity:
            raise McpError('Builtin cleanup does not match its captured native declaration')
        if self._target_binding is not None:
            self._target_binding.validate(self._broker, self._runtime, self.thread_id, cleanup_deadline=deadline)
        if len(_json(value['input'])) > MAX_ARGUMENT_BYTES or len(_json(value['metadata'])) > MAX_ARGUMENT_BYTES:
            raise McpError('MCP Hook input or metadata is too large')
        hook = self._entries[value['handlerKey']][0]
        key = (value['eventRunId'], value['handlerKey'])
        if (not isinstance(key[0], str) or not key[0] or not isinstance(value['input'], dict)
                or not isinstance(value['metadata'], dict)):
            raise McpError('Invalid builtin cleanup input or event identity')

        def current():
            cleanup_remaining(deadline)
            validate()
            with cleanup_lock(self._lock, deadline):
                if (self._closed or operation_id != self.operation_id or cancel_event.is_set()
                        or time.time() * 1000 >= value['deadlineUnixMs']):
                    raise McpError('Builtin cleanup owner or deadline expired')
        current()
        catalog = self._broker.builtin_hook_catalog(self.thread_id, turn_id, self._authority.admission,
            deadline=deadline, validate=current)
        matches = [(client, identity, tool) for client, identity, tools in catalog
            if client.source['plugin_id'] == hook['pluginId'] and client.server_id == hook['server']
            for tool in tools if tool['name'] == hook['tool']]
        if len(matches) != 1:
            raise McpError('Builtin cleanup has no exact ready registration')
        client, identity, tool = matches[0]
        schema = _json(tool['inputSchema'])
        with cleanup_lock(self._lock, deadline):
            if self._closed or key in self._seen:
                raise McpError('Builtin cleanup event was retired or already accepted')
            self._seen.add(key)

        def before_submit():
            current()
            ready = [tool for tool in client.ready_tools(deadline=deadline, validate=current)
                     if tool['name'] == value['tool']]
            if (client.hook_configuration_identity() != identity or len(ready) != 1
                    or _json(ready[0]['inputSchema']) != schema):
                raise McpError('Builtin cleanup resource changed before release')
            cleanup_remaining(deadline)
        metadata = {**value['metadata'], 'threadId': self.thread_id}
        result = self._broker.call_builtin_hook(client, value['tool'], value['input'], metadata=metadata,
            timeout=cleanup_remaining(deadline), cancel_event=cancel_event, before_submit=before_submit,
            deadline=deadline, validate=current)
        current()
        if (not isinstance(result, dict) or not isinstance(result.get('content', []), list)
                or result.get('isError') is not None and type(result['isError']) is not bool):
            raise McpError('Builtin cleanup result is invalid')
        return {'content': result.get('content', []), 'isError': result.get('isError')}

    def execute(self, request, *, operation_id, turn_id, cancel_event, validate, reserve, finish, builtin_deadline=None):
        if type(request) is dict and request.get('builtin') is True:
            value = json.loads(_json(request))
            # Direct private callers still expire before touching owner state.
            # Runtime callers supply the earlier deadline captured at ingress.
            if (type(value.get('timeoutMs')) is not int or type(value.get('deadlineUnixMs')) is not int):
                raise McpError('Invalid builtin cleanup deadline')
            remaining = min(value['timeoutMs'] / 1000, (value['deadlineUnixMs'] - time.time() * 1000) / 1000)
            deadline = time.monotonic() + remaining
            if builtin_deadline is not None:
                deadline = min(deadline, builtin_deadline)
            return self._execute_builtin(value, operation_id=operation_id, turn_id=turn_id,
                cancel_event=cancel_event, validate=validate, deadline=deadline)
        if not all(callable(fn) for fn in (validate, reserve, finish)):
            raise ValueError('MCP Hook lacks its owner lifecycle and journal')
        if self._target_binding is not None:
            owner_validate = validate
            def validate():
                self._target_binding.validate(self._broker, self._runtime, self.thread_id)
                owner_validate()
        value = json.loads(_json(request))
        validate()
        with self._lock:
            if self._closed or operation_id != self.operation_id or cancel_event.is_set():
                raise McpError('MCP Hook owner is no longer active')
        builtin = self.is_builtin_cleanup(value, turn_id)
        if (not isinstance(value, dict) or set(value) != (_FIELDS | {'builtin'} if builtin else _FIELDS)
                or value['ownerScope'] != self._authority.owner_scope
                or value['sourceRevision'] != self._authority.source_revision
                or value['threadId'] != self.thread_id or value['turnId'] not in (None, turn_id)
                or not isinstance(value['handlerKey'], str)
                or not isinstance(value['eventRunId'], str) or not value['eventRunId']
                or not isinstance(value['input'], dict) or not isinstance(value['metadata'], dict)
                or type(value['timeoutMs']) is not int or type(value['deadlineUnixMs']) is not int):
            raise McpError('MCP Hook request does not match the captured owner')
        if len(_json(value['input'])) > MAX_ARGUMENT_BYTES or len(_json(value['metadata'])) > MAX_ARGUMENT_BYTES:
            raise McpError('MCP Hook input or metadata is too large')
        selected = self._entries.get(value['handlerKey'])
        if selected is None:
            raise McpError('MCP Hook has no trusted ready tool grant; no connection was started')
        hook, client, identity, schema = selected
        if (value['handlerKey'] in self._builtin_keys) != builtin:
            raise McpError('Builtin browser declaration requires its private native marker')
        if builtin:
            catalog = self._broker.builtin_hook_catalog(self.thread_id, turn_id, self._authority.admission)
            matches = [(candidate, digest, tool) for candidate, digest, tools in catalog
                if candidate.source['plugin_id'] == hook['pluginId'] and candidate.server_id == hook['server']
                for tool in tools if tool['name'] == hook['tool']]
            if len(matches) != 1:
                raise McpError('Builtin browser turn has no exact ready resource registration')
            client, identity, tool = matches[0]; schema = _json(tool['inputSchema'])
        expected = {'currentHash': hook['currentHash'], 'source': hook['source'], 'sourcePath': hook['sourcePath'],
                    'pluginId': hook.get('pluginId'),
                    'eventName': hook['eventName'], 'server': hook['server'], 'tool': hook['tool'],
                    'timeoutMs': hook['timeoutSec'] * 1000}
        if any(value[key] != item for key, item in expected.items()):
            raise McpError('MCP Hook handler or budget changed')
        key = (value['eventRunId'], value['handlerKey'])
        remaining = min(value['timeoutMs'] / 1000, (value['deadlineUnixMs'] - time.time() * 1000) / 1000)
        if not math.isfinite(remaining) or remaining <= 0:
            raise McpError('MCP Hook expired before submission')
        deadline = time.monotonic() + remaining
        catalog = (self._broker.builtin_hook_catalog(self.thread_id, turn_id, self._authority.admission)
                   if builtin else self._broker.hook_catalog())
        current = [(candidate, digest, tool) for candidate, digest, tools in catalog
                   if candidate is client for tool in tools if tool['name'] == value['tool']]
        if len(current) != 1 or current[0][1] != identity or _json(current[0][2]['inputSchema']) != schema:
            raise McpError('MCP Hook ready client or tool schema changed')
        reservation = {'operation_id': operation_id, 'event_run_id': key[0], 'handler_key': key[1],
                       'owner_scope': value['ownerScope'], 'source_revision': value['sourceRevision'],
                       'thread_id': self.thread_id, 'current_hash': value['currentHash'],
                       'server': value['server'], 'tool': value['tool'], 'input_sha256': hashlib.sha256(_json(value['input'])).hexdigest()}
        validate()
        with self._lock:
            if self._closed or cancel_event.is_set() or time.monotonic() >= deadline:
                raise McpError('MCP Hook expired or canceled before reservation')
            if key in self._seen:
                raise McpError('MCP Hook event was already accepted; it was not repeated')
            self._seen.add(key)
        # No grant/client mutex is held while acquiring the owner's journal lock.
        reserve(deepcopy(reservation))  # Durable before submission; may reject prior unknown work.
        def before_submit():
            validate()
            ready = [tool for tool in client.ready_tools() if tool['name'] == value['tool']]
            if (client.hook_configuration_identity() != identity or len(ready) != 1
                    or _json(ready[0]['inputSchema']) != schema):
                raise McpError('MCP Hook client or schema changed before transport submission')
            with self._lock:
                if (self._closed or cancel_event.is_set() or time.monotonic() >= deadline
                        or time.time() * 1000 >= value['deadlineUnixMs']):
                    raise McpError('MCP Hook expired or canceled before transport submission')
        dispatch_started = False
        try:
            before_submit()
            remaining = min(deadline - time.monotonic(), (value['deadlineUnixMs'] - time.time() * 1000) / 1000)
            if remaining <= 0 or cancel_event.is_set():
                raise McpError('MCP Hook expired or canceled before submission')
            metadata = value['metadata']
            metadata['threadId'] = self.thread_id
            dispatch_started = True
            caller = self._broker.call_builtin_hook if builtin else self._broker.call_hook
            result = caller(client, value['tool'], value['input'], metadata=metadata,
                                           timeout=remaining, cancel_event=cancel_event, before_submit=before_submit)
            try:
                validate()
                with self._lock:
                    if (self._closed or cancel_event.is_set() or time.monotonic() >= deadline
                            or time.time() * 1000 >= value['deadlineUnixMs']):
                        raise ValueError('MCP Hook owner or deadline expired')
            except Exception:
                raise McpError('MCP Hook result arrived after its owner or deadline expired', outcome_unknown=True) from None
            if (not isinstance(result, dict) or not isinstance(result.get('content', []), list)
                    or result.get('isError') is not None and type(result['isError']) is not bool):
                raise McpError('MCP Hook result is invalid', outcome_unknown=True)
        except Exception as error:
            known_unsent = (not dispatch_started or isinstance(error, McpError)
                            and not error.outcome_unknown)
            finish({**deepcopy(reservation), 'known_unsent': known_unsent}, 'failed' if known_unsent else 'unknown')
            raise
        finish({**deepcopy(reservation), 'known_unsent': False}, 'failed' if result.get('isError') is True else 'completed')
        return {'content': result.get('content', []), 'isError': result.get('isError')}
