"""Viewer declarations and the project file granted by one user-initiated open."""
import base64
from contextlib import closing
import hashlib
import json
import mimetypes
import os
from pathlib import Path, PurePosixPath
import subprocess
from urllib.parse import urlsplit
import uuid

from .mcp_apps import app_visible, resource_uri
from .mcp_resources import _client, _directory, _reference_identity, _scope, _verify_source
from .mcp_store import McpRevisionConflict, McpStore
from .workspace import ProjectWorkspace


def declarations(client, tool):
    meta = tool.get('_meta')
    if not isinstance(meta, dict):
        return None
    extension = meta.get('openai/ui')
    uri = resource_uri(tool)
    if not isinstance(extension, dict) or not uri or not app_visible(tool):
        return None
    entries = extension.get('entrypoints')
    if not isinstance(entries, list):
        return None
    name = tool['name']
    if client.redact([name, uri]) != [name, uri]:
        return None
    suffixes, patterns = [], []
    for entry in entries:
        if not isinstance(entry, dict):
            return None
        kind = entry.get('type')
        if kind in ('thread', 'global'):
            continue
        if kind not in ('file', 'deepLink'):
            return None
        key = 'extensions' if kind == 'file' else 'patterns'
        values = entry.get(key)
        if set(entry) != {'type', key} or not isinstance(values, list):
            return None
        for value in values:
            if not isinstance(value, str) or any(ord(c) < 32 for c in value):
                return None
            if kind == 'file':
                value = value.strip().lower()
                if not value.startswith('.'):
                    return None
                value = '.' + value.lstrip('.')
                dest = suffixes
            else:
                if not value.lower().startswith(('http://', 'https://')):
                    return None
                dest = patterns
            if value != '.' and value not in dest and client.redact(value) == value:
                dest.append(value)
    if not suffixes and not patterns:
        return None
    return dict(server_id=client.server_id, tool_name=name, title=client.redact(tool.get('title') or name),
                resource_uri=uri, extensions=suffixes, patterns=patterns)


def discover(service, owner, server_id, data, generation):
    if not isinstance(data, dict) or set(data) != {'revision', 'scope'}:
        raise ValueError('查看器目录请求无效。')
    scope = _scope(data['scope'])
    service.directory(owner)
    store = McpStore(service.state, owner)
    with store.viewer_targets() as (revision, targets):
        target_identity = targets.get(server_id)
    if revision != data['revision']:
        raise McpRevisionConflict('连接配置已变化，请刷新查看器。')
    if not target_identity or not target_identity[1]:
        raise ValueError('查看器连接不可用。')
    binding = conversation_project(service, owner, scope)
    directory = _directory(service, owner, scope)
    with closing(_client(service, owner, server_id, directory[0])) as client:
        client._apps_enabled = True
        identity = _reference_identity(owner, scope, directory, client)
        viewers = [view for tool in client.list_tools() if (view := declarations(client, tool))]
        _verify_source(service, owner, scope, directory, server_id, identity)
    if store.read_versioned()[0] != revision or conversation_project(service, owner, scope) != binding:
        raise McpRevisionConflict('读取期间连接配置已变化，请重新选择查看器。')
    return dict(revision=revision, source_revision=source_revision(identity, generation, viewers, binding, target_identity[0]),
                scope=scope, viewers=viewers)


def conversation_project(service, owner, scope):
    if not scope['conversation_id']:
        return None
    with service.conversation_lock:
        chat = service.n['load_conversation'](owner, scope['conversation_id'])
        if chat.get('id') != scope['conversation_id'] or chat.get('archived'):
            raise ValueError('查看器所在的聊天已改变。')
        return (chat.get('local_project') or {}).get('id')


def current_target(service, owner, server_id):
    with McpStore(service.state, owner).viewer_targets() as (_, targets):
        target = targets.get(server_id)
        if not target or not target[1]:
            raise ValueError('查看器连接不可用。')
        return target[0]


def source_revision(identity, generation, viewers, binding, target_identity):
    # A client recovering a lost HTTP response cannot resubmit a viewer tool
    # against a new service instance that no longer owns the first registration.
    return hashlib.sha256(json.dumps([generation, identity, viewers, binding, target_identity],
                                     separators=(',', ':'), sort_keys=True).encode()).hexdigest()


def select_file(service, owner, scope, target, viewer):
    allowed = {'type', 'path', 'expected_root', 'root_id', 'expected_roots_revision'}
    if set(target) - allowed or not scope.get('project_id') or not isinstance(target.get('path'), str):
        raise ValueError('请选择当前项目中的文件。')
    binding = dict(owner=owner, project_id=scope['project_id'], relative=target['path'],
                   expected_root=target.get('expected_root'), root_id=target.get('root_id'),
                   expected_roots_revision=target.get('expected_roots_revision'))
    workspace = ProjectWorkspace(service)
    with workspace.file_binding(owner, scope['project_id'], binding['expected_root'], binding['root_id'],
                                binding['expected_roots_revision']) as root:
        selected = workspace._reference_bound(root, binding['relative'], scope['project_id'])
        binding['expected_root'] = str(root.root)
        stat = root.root.stat()
        directory_id = (stat.st_dev, stat.st_ino)
        parent = Path(selected['reference']['path']).parent
        parents = []
        for directory in (parent, *parent.parents):
            if not directory.is_relative_to(root.root):
                break
            details = directory.stat()
            parents.append((str(directory), (details.st_dev, details.st_ino)))
    name = PurePosixPath(selected['path']).name
    suffix = max((ext for ext in viewer['extensions'] if name.lower().endswith(ext)), key=len, default='')
    if not suffix:
        raise ValueError('查看器未声明该文件类型。')
    handle = 'codex-resource://viewer/' + uuid.uuid4().hex
    return {'file': {'name': name, 'resourceUri': handle}}, dict(uri=handle, binding=binding,
                    host_metadata={'openai/resource':{'path':selected['reference']['path']}}, directory_id=directory_id, parents=parents)


def read_file(service, selected, params, *, workspace=None):
    uri = params.get('uri')
    handle = selected['uri']
    if not isinstance(uri, str) or not (uri == handle or uri.startswith(handle + '/')):
        raise ValueError('资源不属于当前选中的文件。')
    meta = params.get('_meta', {})
    resource = meta.get('openai/resource', {}) if isinstance(meta, dict) else None
    if not isinstance(resource, dict) or resource.get('representation', 'auto') not in ('auto', 'text', 'blob'):
        raise ValueError('文件表示格式无效。')
    mode = resource.get('representation', 'auto')
    workspace = workspace or ProjectWorkspace(service)
    from .artifact_access import file_identity, open_registered_file
    from .mcp_viewer_file_write import selected_file
    with selected_file(workspace, selected) as (root, path):
        details = path.stat()
        with open_registered_file(path, file_identity(details)) as stream:
            raw = stream.read()
            if len(raw) != details.st_size:
                raise ValueError('读取时文件已改变，请重新打开。')
        root.verify()
        info = {'name':path.name}
    result = {'uri':uri, 'mimeType':mimetypes.guess_type(info['name'])[0] or 'application/octet-stream',
              '_meta':{'openai/resource':{'etag':hashlib.sha256(raw).hexdigest(), 'writable':True}}}
    if mode != 'blob':
        try:
            text = raw.decode('utf8')
            if mode == 'text' or '\x00' not in text:
                return {'contents':[dict(result, text=text)]}
        except UnicodeDecodeError:
            if mode == 'text':
                raise ValueError('文件无法按 UTF-8 文本读取。') from None
    return {'contents':[dict(result, blob=base64.b64encode(raw).decode('ascii'))]}


def select_url(service, target, viewer):
    if set(target) != {'type', 'url', 'pattern'} or target.get('pattern') not in viewer['patterns']:
        raise ValueError('查看器未声明该链接模式。')
    url = target['url']
    if not isinstance(url, str) or len(url) > 16384 or any(ord(c) < 32 for c in url):
        raise ValueError('查看器网址无效。')
    address = urlsplit(url)
    if address.scheme not in ('https', 'http') or not address.hostname or address.username is not None or address.password is not None:
        raise ValueError('请选择 HTTP 或 HTTPS 网页链接。')
    from .browser_runtime import runtime
    node, _ = runtime(service.root)
    # Use the same WHATWG URLPattern as the browser, including port, pathname,
    # query and IDN. Both untrusted strings arrive solely as JSON on stdin.
    script = ("const [p,s]=JSON.parse(require('node:fs').readFileSync(0,'utf8'));"
              "const u=new URL(s);if(!new URLPattern(p).test(u))process.exit(1);"
              "process.stdout.write(u.origin);")
    env = {k:v for k,v in os.environ.items() if k.upper() in ('SYSTEMROOT', 'WINDIR')}
    result = subprocess.run([str(node), '-e', script], input=json.dumps([target['pattern'], url]),
                            capture_output=True, encoding='utf8', timeout=5, env=env,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    if result.returncode or not result.stdout:
        raise ValueError('当前链接与查看器声明的地址不匹配。')
    return {'url':url}, result.stdout
