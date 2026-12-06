"""Capability and cleanup for the signed-in workbench owner's local, managed Chromium profiles."""
import asyncio
from contextlib import ExitStack, contextmanager
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from types import SimpleNamespace

from . import browser_find
from .artifact_access import workspace_root_grant
from .browser_runtime import browser_executable, plain_path, runtime
from .file_open_with import _directory_identity
from .transport import StdioJsonRpcTransport, TransportError

KINDS = ('siteData','cache')
_BUSY = '受管浏览器资料正在使用，稍后可重新检查。'
_UNAVAILABLE = '当前无法核实全部受管资料的本机清理权限。'


def extension_options():
    if os.name != 'nt':
        return {}
    path = str(Path(__file__).with_name('browser_clear_extension'))
    return {'ignoreDefaultArgs':['--disable-extensions'],
            'args':['--load-extension='+path,'--disable-extensions-except='+path]}


def profile_lease(profile):
    import msvcrt
    stream = plain_path(profile.parent/'managed-profile.lock').open('a+b')
    try:
        stream.seek(0)
        msvcrt.locking(stream.fileno(),msvcrt.LK_NBLCK,1)
    except OSError:
        stream.close()
        raise ValueError(_BUSY) from None
    return stream


def _entries(service):
    owner = plain_path(service.directory)
    for child in sorted(owner.iterdir(),key=lambda path:path.name):
        special = child.name == 'history-view'
        if not special and not re.fullmatch('[a-f0-9]{24}',child.name):
            continue
        profile = plain_path(child/'profile')
        if not profile.exists():
            continue
        if not profile.is_dir():
            raise ValueError(_UNAVAILABLE)
        meta = {}
        if not special:
            meta = json.loads(plain_path(child/'session.json').read_text('utf8'))
            cid = meta.get('conversation_id')
            if not isinstance(cid,str) or sha256(cid.encode()).hexdigest()[:24] != child.name:
                raise ValueError(_UNAVAILABLE)
        yield profile, special, meta


@contextmanager
def _targets(service,changing=False):
    if os.name != 'nt':
        raise ValueError(_UNAVAILABLE)
    with ExitStack() as pins:
        # Use the same lock order as BrowserService.close. Never interrupt an ongoing tool action.
        targets = []
        entries = list(_entries(service))
        if not entries:
            raise ValueError('当前账号还没有受管浏览器资料。')
        with ExitStack() as snapshot:
            for lock in (service._history_view_lock,service._lock):
                if not lock.acquire(blocking=False):
                    raise ValueError(_BUSY)
                snapshot.callback(lock.release)
            for profile,special,meta in entries:
                session = service._history_view if special else service._sessions.get(profile.parent.name)
                default = plain_path(profile/'Default')
                if not default.is_dir() or any(path.is_dir() for path in profile.glob('Profile *')):
                    raise ValueError(_UNAVAILABLE)
                for root in (profile,default):
                    identity = {'path':str(root),'identity':list(_directory_identity(root))}
                    pins.enter_context(workspace_root_grant(root,identity))
                if session:
                    lock = session.lock
                    if not lock.acquire(blocking=False):
                        raise ValueError(_BUSY)
                    snapshot.callback(lock.release)
                    if session.operation_running or session.active_pick:
                        raise ValueError(_BUSY)
                    if changing:
                        if not session.operation_lock.acquire(blocking=False):
                            raise ValueError(_BUSY)
                        pins.callback(session.operation_lock.release)
                if session and session.client:
                    if not session.profile_lease or Path(session.profile) != profile:
                        raise ValueError(_UNAVAILABLE)
                    channel = SimpleNamespace(find_channel=session.find_channel,find_token=session.find_token)
                    targets.append((profile,channel))
                    continue
                # Legacy sessions without a cooperative lease need explicit confirmation of a prior close.
                if not plain_path(profile.parent/'managed-profile.lock').exists() and meta.get('status') != 'closed':
                    raise ValueError(_UNAVAILABLE)
                pins.enter_context(profile_lease(profile))
                targets.append((profile,None))
        yield targets


def _call(service,target,action,types,since):
    profile,session = target
    request = {'action':action,'types':types,'since':since}
    if session:
        data = {'command':'private-clear-data',**request}
        return asyncio.run(asyncio.wait_for(browser_find._exchange(session,data),60))
    node,_ = runtime(service.root)
    worker = Path(__file__).with_name('browser_clear_worker.cjs')
    with StdioJsonRpcTransport([str(node),str(worker)],cwd=str(worker.parent),stderr_limit=0) as child:
        return child.request('managed-data',{**request,'profile':str(profile),'executable':str(browser_executable())},timeout=60)


def _permissions(service,targets):
    allowed = set(KINDS)
    for target in targets:
        value = _call(service,target,'inspect',[],0)
        permissions = value.get('allowed') if isinstance(value,dict) else None
        if not isinstance(permissions,dict):
            raise ValueError(_UNAVAILABLE)
        allowed.intersection_update(k for k in KINDS if permissions.get(k) is True)
    return allowed


def capabilities(service):
    try:
        with _targets(service) as targets:
            enabled = _permissions(service,targets)
    except (ValueError,OSError,TransportError,asyncio.TimeoutError) as exc:
        reason = _BUSY if str(exc) == _BUSY else _UNAVAILABLE
        return {k:{'supported':False,'reason':reason} for k in KINDS}
    detail = {'siteData':'当前工作台账号受管浏览器中普通网站的 Cookie 和存储，按浏览器记录的时间清理。',
              'cache':'当前工作台账号受管浏览器中普通网站的图片和文件缓存。'}
    return {k:({'supported':True,'scope':'managed','detail':detail[k]} if k in enabled else
               {'supported':False,'reason':'该清理项目受到受管浏览器策略限制。'}) for k in KINDS}


def remove(service,kinds,since):
    confirmed = 0
    dispatched = False
    try:
        with _targets(service,changing=True) as targets:
            if not set(kinds).issubset(_permissions(service,targets)):
                raise ValueError(_UNAVAILABLE)
            for target in targets:
                dispatched = True
                value = _call(service,target,'clear',kinds,since)
                if not isinstance(value,dict) or value.get('cleared') != kinds:
                    raise ValueError(_UNAVAILABLE)
                confirmed += 1
    except (ValueError,OSError,TransportError,asyncio.TimeoutError) as exc:
        if dispatched:
            raise ValueError(f'已确认清理 {confirmed} 份受管资料，其余结果未确认。请核对后再操作。') from None
        raise ValueError(_BUSY if str(exc)==_BUSY else _UNAVAILABLE) from None
    return confirmed
