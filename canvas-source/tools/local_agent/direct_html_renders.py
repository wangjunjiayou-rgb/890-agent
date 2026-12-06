"""Short-lived authenticated preparation for isolated HTML dependency snapshots."""
from contextlib import contextmanager
import base64
import hashlib
from pathlib import Path
import re
import secrets
import threading
import time

from .artifact_access import open_registered_file
from .direct_path_metadata import inspect_path
from .workspace import ProjectWorkspace, WorkspaceConflict

RESOURCE_BYTES = 5 * 1024 * 1024
TOTAL_BYTES = 10 * 1024 * 1024
LINK_PREFIX = 'https://890-preview-link.invalid/'


def _id(value):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}',value):
        raise ValueError('HTML 准备标识无效。')
    return value


class DirectHtmlRenders:
    def __init__(self, direct_paths, *, clock=time.monotonic):
        self.direct_paths, self.clock = direct_paths, clock
        self.lock, self.records = threading.RLock(), {}

    def _prune(self):
        now = self.clock()
        self.records = {key:value for key,value in self.records.items() if now-value['touched'] < 300}

    @staticmethod
    def _read(path, identity):
        if identity['st_size'] > RESOURCE_BYTES:
            raise ValueError('HTML 资源超过 5 MiB。')
        with open_registered_file(path,identity) as stream:
            raw = stream.read(RESOURCE_BYTES+1)
            if len(raw) > RESOURCE_BYTES:
                raise ValueError('HTML 资源超过 5 MiB。')
            return raw

    def begin(self, owner, scope_id, client, epoch, request_id, cancelled=None):
        _id(request_id)
        cancelled = cancelled or threading.Event()
        with self.direct_paths.file_binding(owner,scope_id,client,epoch) as binding, self.lock:
            self._prune()
            if cancelled.is_set():
                raise WorkspaceConflict('HTML 准备已取消。')
            if binding.path.suffix.lower() not in {'.html','.htm'}:
                raise ValueError('此入口只支持 HTML 文件。')
            previous = next((record for record in self.records.values() if record['owner'] == owner
                and record['client'] == client and record['request_id'] == request_id),None)
            if previous:
                if previous['scope_id'] != scope_id or previous['epoch'] != epoch:
                    raise WorkspaceConflict('HTML 准备请求已用于其他文件。')
                if previous['identity'] != binding.identity:
                    raise WorkspaceConflict('HTML 文件已改变，请重新准备。')
                previous['touched'] = self.clock()
                return dict(previous['public'])
            # Existing previews allow four live sessions per owner; reserve one
            # preparation per live session so all four can be reloaded.
            if len(self.records) >= 24 or sum(item['owner'] == owner for item in self.records.values()) >= 8:
                raise ValueError('HTML 准备数量已达上限，请关闭不用的预览。')
            identity = dict(binding.identity)
            raw = self._read(binding.path,identity)
            try:
                contents = raw.decode('utf-8-sig')
            except UnicodeDecodeError:
                raise ValueError('HTML 文件不是 UTF-8 文本。') from None
            binding.verify()
            if binding.identity != identity or cancelled.is_set():
                raise WorkspaceConflict('HTML 文件在读取期间已改变。')
            render_id = secrets.token_urlsafe(24)
            public = {'render_id':render_id,'contents':contents,'entryPath':str(binding.path),
                      'resourceRoot':str(binding.path.parent),'revision':hashlib.sha256(raw).hexdigest()}
            self.records[render_id] = {'owner':owner,'scope_id':scope_id,'client':dict(client),'epoch':epoch,
                'request_id':request_id,'identity':dict(binding.identity),'touched':self.clock(),'public':public,
                'resources':{},'bytes':0,'compiled':None,'links':{}}
            cancelled._html_render = (render_id,self.records[render_id])
            return dict(public)

    def cancel_begin(self, operation):
        operation.set()
        with self.lock:
            receipt = getattr(operation,'_html_render',None)
            if receipt is not None:
                render_id,record = receipt
                if self.records.get(render_id) is record:
                    self.records.pop(render_id)

    @contextmanager
    def bound(self, owner, scope_id, client, epoch, render_id):
        _id(render_id)
        with self.direct_paths.file_binding(owner,scope_id,client,epoch) as binding, self.lock:
            self._prune()
            record = self.records.get(render_id)
            if (not record or record['owner'] != owner or record['scope_id'] != scope_id
                    or record['client'] != client or record['epoch'] != epoch):
                raise KeyError(render_id)
            if record['identity'] != binding.identity:
                raise WorkspaceConflict('HTML 文件已改变，请重新准备预览。')
            record['touched'] = self.clock()
            yield binding,record
            binding.verify()
            if record['identity'] != binding.identity:
                raise WorkspaceConflict('HTML 文件在准备期间已改变。')

    def resource(self, owner, scope_id, client, epoch, render_id, relative_path):
        with self.bound(owner,scope_id,client,epoch,render_id) as (binding,record):
            if record['compiled'] is not None:
                raise WorkspaceConflict('HTML 准备已提交，不能追加资源。')
            if not isinstance(relative_path,str) or not relative_path or len(relative_path) > 8192:
                raise ValueError('HTML 资源相对路径无效。')
            path = ProjectWorkspace.resolve(binding.path.parent,relative_path)
            relative_path = path.relative_to(binding.path.parent).as_posix()
            metadata = inspect_path(str(path),self.direct_paths.policy)
            if metadata['kind'] != 'file' or Path(metadata['absolute_path']) != path:
                raise WorkspaceConflict('HTML 资源真实路径已改变。')
            prior = record['resources'].get(relative_path)
            if prior:
                if prior['identity'] != metadata['identity']:
                    raise WorkspaceConflict('HTML 资源已改变，请重新准备。')
                return {'contents_base64':prior['base64'],'size':prior['size']}
            if len(record['resources']) >= 64:
                raise ValueError('HTML 依赖资源超过 64 个。')
            raw = self._read(path,metadata['identity'])
            if record['bytes']+len(raw) > TOTAL_BYTES:
                raise ValueError('HTML 依赖资源总量超过 10 MiB。')
            if inspect_path(str(path),self.direct_paths.policy)['identity'] != metadata['identity']:
                raise WorkspaceConflict('HTML 资源在读取期间已改变。')
            encoded = base64.b64encode(raw).decode('ascii')
            record['resources'][relative_path] = {'identity':metadata['identity'],'base64':encoded,'size':len(raw)}
            record['bytes'] += len(raw)
            return {'contents_base64':encoded,'size':len(raw)}

    def commit(self, owner, scope_id, client, epoch, render_id, contents, links):
        if not isinstance(contents,str) or len(contents.encode('utf-16-le'))//2 > 5_000_000:
            raise ValueError('HTML 预览内容超过大小限制。')
        if not isinstance(links,dict):
            raise ValueError('HTML 链接映射无效。')
        with self.bound(owner,scope_id,client,epoch,render_id) as (binding,record):
            checked = {}
            for href,value in links.items():
                if (not isinstance(href,str) or not href.startswith(LINK_PREFIX)
                        or not re.fullmatch(r'[A-Za-z0-9_-]{16,100}',href[len(LINK_PREFIX):])
                        or not isinstance(value,dict) or set(value)-{'relativePath','absolutePath','search','hash'}
                        or not {'relativePath','search','hash'} <= set(value)):
                    raise ValueError('HTML 链接映射无效。')
                relative = value['relativePath']
                if not isinstance(relative,str) or not relative or len(relative) > 8192:
                    raise ValueError('HTML 链接路径无效。')
                # Links are descriptors only. Existence/identity is checked again
                # if the user explicitly chooses one; no file grant is minted here.
                path = binding.path.parent.joinpath(relative)
                if ('\\' in relative or ':' in relative or relative.startswith('/')
                        or any(part in {'.','..','.git'} for part in relative.split('/'))):
                    raise ValueError('HTML 链接超出资源目录。')
                for key,prefix in (('search','?'),('hash','#')):
                    suffix = value[key]
                    if (not isinstance(suffix,str) or len(suffix) > 8192 or suffix and not suffix.startswith(prefix)
                            or any(ord(char) < 32 or ord(char) == 127 for char in suffix)):
                        raise ValueError('HTML 链接后缀无效。')
                checked[href] = {'relativePath':relative,'absolutePath':str(path),'search':value['search'],'hash':value['hash']}
            if record['compiled'] is not None and (record['compiled'] != contents or record['links'] != checked):
                raise WorkspaceConflict('已提交的 HTML 预览不能替换。')
            record['compiled'],record['links'] = contents,checked
            record['resources'].clear()
            return {'source':{'kind':'direct-file','scope_id':scope_id,'scope_epoch':epoch,
                             'client_scope':dict(client),'render_id':render_id}}

    def discard(self, owner, scope_id, client, epoch, render_id):
        with self.lock:
            record = self.records.get(render_id)
            if (record and record['owner'] == owner and record['scope_id'] == scope_id
                    and record['client'] == client and record['epoch'] == epoch):
                self.records.pop(render_id)
        return {'discarded':True}

    def follow_link(self, owner, scope_id, client, epoch, render_id, href, cancelled=None):
        cancelled = cancelled or threading.Event()
        try:
            with self.bound(owner,scope_id,client,epoch,render_id) as (binding,record):
                if record['compiled'] is None or not isinstance(href,str) or href not in record['links']:
                    raise KeyError(href)
                link = record['links'][href]
                with open_registered_file(binding.path,binding.identity) as original:
                    if hashlib.sha256(original.read(RESOURCE_BYTES+1)).hexdigest() != record['public']['revision']:
                        raise WorkspaceConflict('HTML 原文已改变，请重新准备预览。')
                    value = self.direct_paths.accept_related_file(owner,scope_id,client,epoch,
                        binding.path.parent/link['relativePath'],cancelled)
                return {**value,'search':link['search'],'hash':link['hash']}
        except BaseException:
            self.direct_paths.cancel_related_file(owner,scope_id,client,epoch,cancelled)
            raise

    def close(self):
        with self.lock:
            self.records.clear()
