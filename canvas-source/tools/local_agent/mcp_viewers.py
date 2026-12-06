"""MCP Apps opened by an explicit file or URL selection in the workbench."""
from copy import deepcopy
import re
import threading
import time
import uuid

from .mcp_apps import MAX_REGISTRATIONS, TTL, _digest, app_visible
from .mcp_resources import _client, _directory, _reference_identity, _scope, _verify_source
from .mcp_viewer_file_write import write_file, write_payload, fingerprint as write_fingerprint
from .workspace import ProjectWorkspace
from .mcp_viewer_sources import conversation_project, current_target, declarations, read_file, select_file, select_url, source_revision


class McpViewers:
    def __init__(self, apps):
        self.apps = apps
        self.service = apps.service
        self.lock = threading.RLock()
        self.sessions = {}
        self.opens = {}
        self.generation = uuid.uuid4().hex
        self.workspace = ProjectWorkspace(self.service)

    def _verify(self, session):
        if session['cancel'].is_set() or self.apps.closed:
            raise ValueError('查看器已关闭，请重新打开。')
        if current_target(self.service, session['owner'], session['server_id']) != session['target_identity']:
            raise ValueError('查看器连接目标已改变。')
        _verify_source(self.service, session['owner'], session['scope'], session['directory'],
                       session['server_id'], session['identity'])
        if conversation_project(self.service, session['owner'], session['scope']) != session['chat_project']:
            raise ValueError('查看器所在聊天的项目已改变。')
        if session.get('origin'):
            from .viewer_preferences import get_origin_grant
            if get_origin_grant(self.service, session['owner'], session['origin']) != session['grant']:
                raise ValueError('此来源的查看器授权已改变。')

    def open(self, owner, data, parent_origin):
        fields = {'scope', 'server_id', 'tool_name', 'source_revision', 'view_id', 'target'}
        if not isinstance(data, dict) or set(data) != fields:
            raise ValueError('查看器打开请求无效。')
        scope = _scope(data['scope'])
        sid, name, revision, view, target = (data[k] for k in ('server_id', 'tool_name', 'source_revision', 'view_id', 'target'))
        if (not isinstance(sid, str) or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}', sid)
                or not isinstance(name, str) or not 1 <= len(name) <= 128 or not isinstance(target, dict)
                or not isinstance(revision, str) or not re.fullmatch('[a-f0-9]{64}', revision)
                or not isinstance(view, str) or not 8 <= len(view) <= 128):
            raise ValueError('查看器选择无效。')
        key, fingerprint = (owner, view), _digest([parent_origin, data])
        self.revoke(expired=True)
        with self.lock:
            if self.apps.closed:
                raise ValueError('查看器服务已关闭。')
            previous = self.opens.get(key)
            if previous:
                if previous['fingerprint'] != fingerprint:
                    raise ValueError('此视图已用于其他内容。')
                existing = self.sessions.get(previous['id'])
                if existing is None or existing.get('public') is None:
                    raise ValueError('该打开请求已受理，请查看现有视图。')
            else:
                if len(self.sessions) >= MAX_REGISTRATIONS or len(self.opens) >= 1024:
                    raise ValueError('打开的查看器过多，请关闭未使用的视图。')
                existing = None
                rid = uuid.uuid4().hex
                self.opens[key] = dict(id=rid, fingerprint=fingerprint, expires=time.monotonic()+TTL)
                session = dict(id=rid, key=key, owner=owner, scope=scope, server_id=sid, requests={},
                               file_lock=threading.RLock(), cancel=threading.Event(), expires=time.monotonic()+TTL, client=None)
                self.sessions[rid] = session
        if existing:
            self._verify(existing)
            return deepcopy(existing['public'])
        client = None
        try:
            session['chat_project'] = conversation_project(self.service, owner, scope)
            session['target_identity'] = current_target(self.service, owner, sid)
            directory = _directory(self.service, owner, scope)
            client = _client(self.service, owner, sid, directory[0])
            client._apps_enabled = True
            with self.lock:
                if session['cancel'].is_set():
                    raise ValueError('查看器已关闭。')
                session.update(client=client, directory=directory, identity=_reference_identity(owner, scope, directory, client))
            tools = client.list_tools(session['cancel'])
            views = [v for tool in tools if (v := declarations(client, tool))]
            viewer = next((v for v in views if v['tool_name'] == name), None)
            current_revision = source_revision(session['identity'], self.generation, views, session['chat_project'],
                                               session['target_identity'])
            if viewer is None or current_revision != revision:
                raise ValueError('查看器或连接已更新，请重新选择。')
            if target.get('type') == 'file':
                arguments, session['file'] = select_file(self.service, owner, scope, target, viewer)
            elif target.get('type') == 'deepLink':
                from .viewer_preferences import get_origin_grant
                arguments, session['origin'] = select_url(self.service, target, viewer)
                grant = get_origin_grant(self.service, owner, session['origin'])
                if not grant or grant[0] != sid:
                    raise ValueError('此来源还未授权给所选查看器。')
                session['grant'] = grant
            else:
                raise ValueError('查看器目标类型无效。')
            self._verify(session)
            sandbox = self.apps._server()
            with self.lock:
                if session['cancel'].is_set():
                    raise ValueError('查看器已关闭。')
                proxy = sandbox.register(rid, parent_origin)
            result = client.call_tool(name, arguments, session['cancel'], before_submit=lambda: self._verify(session),
                                      host_metadata=session.get('file', {}).get('host_metadata'))
            self._verify(session)
            envelope = dict(registration_id=rid, proxy_url=proxy, server_id=sid, title=viewer['title'],
                            resource_uri=viewer['resource_uri'], input=arguments, result=result,
                            display_modes=['inline', 'fullscreen', 'pip'])
            if 'file' in session:
                envelope['file_writable'] = True
            with self.lock:
                if session['cancel'].is_set():
                    raise ValueError('查看器已关闭。')
                session['public'] = envelope
            return deepcopy(envelope)
        except BaseException:
            self.close(owner, rid)
            if client is not None and session['client'] is None:
                client.close()
            raise

    def _current(self, owner, rid):
        with self.lock:
            row = self.sessions.get(rid)
            if not row or row['owner'] != owner or not row.get('public') or row['expires'] <= time.monotonic():
                raise ValueError('查看器会话已失效。')
        try:
            self._verify(row)
        except Exception:
            self.close(owner, rid)
            raise
        return row

    def touch(self, owner, rid):
        row = self._current(owner, rid)
        with self.lock:
            if row['cancel'].is_set():
                raise ValueError('查看器已关闭。')
            self.opens[row['key']]['expires'] = row['expires'] = time.monotonic()+TTL
        return {'alive':True}

    def rpc(self, owner, rid, data):
        if not isinstance(data, dict) or set(data) - {'id', 'method', 'params', 'approval'}:
            raise ValueError('查看器请求格式无效。')
        method, params, key = data.get('method'), data.get('params', {}), data.get('id')
        if (not isinstance(key, str) or not 1 <= len(key) <= 128 or not isinstance(params, dict)
                or ('approval' in data and type(data['approval']) is not bool)
                or method not in ('resources/read', 'resources/list', 'tools/list', 'tools/call', 'openai/resources/write')):
            raise ValueError('查看器请求格式无效。')
        row = self._current(owner, rid)
        client = row['client']
        cancel = row['cancel']
        allowed = [tool for tool in client.ready_tools() if app_visible(tool)]
        fields = set(params) - {'_meta'}
        raw = None
        if method == 'openai/resources/write':
            if 'file' not in row or 'approval' in data:
                raise ValueError('该查看器没有获准的本地文件写通道。')
            raw = write_payload(params)
        elif method == 'resources/read':
            if fields != {'uri'} or not isinstance(params['uri'], str):
                raise ValueError('查看器资源无效。')
        elif method == 'tools/call':
            if (fields - {'arguments', 'name'} or not any(tool['name'] == params.get('name') for tool in allowed)
                    or not isinstance(params.get('arguments', {}), dict)):
                raise ValueError('查看器工具选择无效。')
        elif fields:
            raise ValueError('查看器目录请求无效。')
        fingerprint = (_digest([method, write_fingerprint(params)]) if raw is not None else _digest([method, params]))
        with self.lock:
            record = row['requests'].get(key)
            if record:
                if record['fingerprint'] != fingerprint:
                    raise ValueError('请求身份已用于其他参数。')
                if record['state'] == 'done':
                    return deepcopy(record['response'])
                if record['state'] == 'running':
                    raise ValueError('此请求正在执行。')
            else:
                if 'approval' in data or len(row['requests']) >= 1024:
                    raise ValueError('查看器请求无效或已达上限。')
                record = row['requests'][key] = dict(fingerprint=fingerprint, state='new')
            if method == 'tools/call':
                if 'approval' not in data:
                    record['state'] = 'review'
                    return {'approval_required':True, 'approval':{'server':row['server_id'], 'tool':params['name'],
                            'parameters':client.redact(params.get('arguments', {}))}}
                if record['state'] != 'review':
                    raise ValueError('此请求尚未进入确认。')
                if not data['approval']:
                    response = {'result':{'isError':True, 'content':[{'type':'text','text':'用户取消了操作。'}]}}
                    record.update(state='done', response=response)
                    return response
            record.update(state='running', write=raw is not None)
        try:
            if method == 'openai/resources/write':
                with row['file_lock']:
                    self._verify(row)
                    result = write_file(self.workspace, row['file'], params, raw, lambda: self._verify(row))
                    with self.lock:
                        record.update(state='done', response={'result':deepcopy(result)})
                return {'result':result}
            if method == 'tools/list':
                result = {'tools':client.redact(allowed)}
            elif method == 'tools/call':
                result = client.call_tool(params['name'], params.get('arguments', {}), cancel,
                                          before_submit=lambda: self._verify(row))
            elif method == 'resources/list':
                result = {'resources':client.list_resources(cancel)}
            elif params['uri'] == row['public']['resource_uri']:
                result = client.read_app_resource(params['uri'], cancel)
                self.apps._server().set_resource(rid, result['contents'][0])
            elif params['uri'].startswith('codex-resource://'):
                if 'file' not in row:
                    raise ValueError('该查看器没有获准的本地文件。')
                with row['file_lock']:
                    result = read_file(self.service, row['file'], params, workspace=self.workspace)
            else:
                result = client.read_resource(params['uri'], cancel)
            self._current(owner, rid)
        except Exception:
            with self.lock:
                record.update(state='readable' if method == 'resources/read' else 'done',
                              response={'error':{'message':'查看器请求未完成。'}})
            raise
        # File bytes and HTML may be large. Only tool calls require storing a
        # result for at-most-once delivery; read requests may be safely repeated.
        with self.lock:
            if method == 'tools/call':
                record.update(state='done', response={'result':deepcopy(result)})
            else:
                record['state'] = 'readable'
        return {'result': result}

    def file_writable(self, owner, rid):
        return 'file' in self._current(owner, rid)

    def busy_tasks(self):
        with self.lock:
            return [{'id': 'viewer-write:' + rid + ':' + key, 'type': 'local-file-write',
                     'label': '正在保存查看器文件'} for rid, row in self.sessions.items()
                    for key, request in row['requests'].items()
                    if request.get('write') and request['state'] == 'running']

    def close(self, owner, rid):
        with self.lock:
            row = self.sessions.get(rid)
            if not row:
                return {'closed':True}
            if row['owner'] != owner:
                raise ValueError('查看器不属于当前用户。')
            row['cancel'].set()
        # A close cancels queued work, then waits for any already admitted
        # exact-file writer and its receipt before releasing the session.
        with row['file_lock']:
            with self.lock:
                self.sessions.pop(rid, None)
                self.opens[row['key']]['expires'] = time.monotonic()+TTL
        if self.apps.sandbox:
            self.apps.sandbox.revoke(rid)
        if row['client']:
            row['client'].close()
        return {'closed':True}

    def revoke(self, owner=None, server_id=None, *, expired=False):
        now = time.monotonic()
        with self.lock:
            rows = [(r['owner'], rid) for rid, r in self.sessions.items()
                    if (owner is None or r['owner'] == owner) and (server_id is None or r['server_id'] == server_id)
                    and (not expired or r['expires'] <= now)]
            for key, item in list(self.opens.items()):
                if item['id'] not in self.sessions and item['expires'] <= now:
                    del self.opens[key]
        for who, rid in rows:
            self.close(who, rid)
