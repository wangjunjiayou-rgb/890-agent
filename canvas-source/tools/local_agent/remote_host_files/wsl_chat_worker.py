"""Fixed guest bootstrap. Credentials are read by the selected Linux user only."""
import base64
import hashlib
import json
import os
import pwd
import re
import stat
import sys
import uuid
from urllib.parse import urlsplit


def private_dir(parent, name, *, create=False):
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd=os.open(name, os.O_DIRECTORY|os.O_NOFOLLOW|os.O_RDONLY, dir_fd=parent)
    info=os.fstat(fd)
    if info.st_uid!=os.getuid() or info.st_mode&0o077:
        raise ValueError('wsl_chat_guest_directory')
    return fd


def pinned_binary(directory,name,expected):
    fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW,dir_fd=directory)
    info=os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or info.st_mode&0o022 or info.st_uid not in (0,os.getuid()):
        raise ValueError('wsl_chat_guest_binary')
    digest=hashlib.sha256()
    with os.fdopen(os.dup(fd),'rb') as stream:
        for chunk in iter(lambda:stream.read(2*1024*1024),b''):
            digest.update(chunk)
    if digest.hexdigest()!=expected:
        raise ValueError('wsl_chat_guest_binary')
    return fd


def attachment_transfer(directory,root_path):
    target = stream = temporary = None
    def existing():
        try: fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=target)
        except FileNotFoundError: return False
        with os.fdopen(fd,'rb') as check:
            info=os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_uid!=os.getuid() or info.st_mode&0o077
                    or info.st_size!=size or hashlib.file_digest(check,'sha256').hexdigest()!=digest):
                raise ValueError('attachment_changed')
        return True
    try:
        for raw in sys.stdin.buffer:
            if len(raw)>400000: raise ValueError('attachment_chunk')
            request=json.loads(raw)
            params=request['params']
            method=request['method']
            result={}
            if method=='attachment/open' and stream is None:
                name,digest,size=params['name'],params['sha256'],params['size']
                if (not isinstance(name,str) or not name or len(os.fsencode(name))>255 or name in {'.','..'}
                        or any(ord(c)<32 or c in '/\\\\' for c in name) or not re.fullmatch('[a-f0-9]{64}',digest)
                        or type(size)!=int or not 0<=size<=50*1024*1024):
                    raise ValueError('attachment_name')
                if target is not None: os.close(target)
                target=private_dir(directory,digest,create=True)
                path=root_path+'/'+digest+'/'+name
                result={'ready':existing(),'path':path}
                if not result['ready']:
                    temporary='.part-'+uuid.uuid4().hex
                    stream=os.fdopen(os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=target),'wb')
                    checksum=hashlib.sha256()
            elif method=='attachment/append' and stream is not None:
                chunk=base64.b64decode(params['part'],validate=True)
                if not 0<len(chunk)<=256*1024 or stream.tell()+len(chunk)>size: raise ValueError('attachment_size')
                stream.write(chunk);checksum.update(chunk)
            elif method=='attachment/finish' and stream is not None:
                if stream.tell()!=size or checksum.hexdigest()!=digest: raise ValueError('attachment_changed')
                stream.flush();os.fsync(stream.fileno());stream.close();stream=None
                try: os.link(temporary,name,src_dir_fd=target,dst_dir_fd=target,follow_symlinks=False)
                except FileExistsError:
                    if not existing(): raise ValueError('attachment_changed')
                os.unlink(temporary,dir_fd=target);temporary=None
                result={'ready':True,'path':path}
            else:
                raise ValueError('attachment_state')
            print(json.dumps({'id':request['id'],'result':result}),flush=True)
    finally:
        if stream is not None:stream.close()
        if temporary is not None:os.unlink(temporary,dir_fd=target)
        if target is not None:os.close(target)


def main(settings, helper):
    uid=os.getuid()
    if not uid:
        raise ValueError('wsl_chat_root_account')
    home=pwd.getpwuid(uid).pw_dir
    homefd=helper['directory'](home)
    directory=private_dir(homefd,'.890-wsl-chat')
    resources=private_dir(directory,'codex-resources')
    os.close(pinned_binary(resources,'bwrap','77360cb751ccedc5971391444ac86a8a33c15b04d6b4a6fe45f5d25496e62c4c'))
    binary=pinned_binary(directory,'codex-app-server',settings['binary_sha256'])
    os.close(pinned_binary(directory,'codex-code-mode-host',settings['companion_sha256']))
    cfg=os.open(settings['provider_file'],os.O_RDONLY|os.O_NOFOLLOW,dir_fd=directory)
    info=os.fstat(cfg)
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=uid or info.st_mode&0o077 or info.st_nlink!=1 or not 0<info.st_size<=16384:
        raise ValueError('wsl_chat_guest_provider')
    with os.fdopen(cfg,'rb') as stream:
        provider=json.loads(stream.read(16385))
    if not isinstance(provider,dict) or set(provider)-{'reasoning_efforts'}!={'base_url','api_key','models'}:
        raise ValueError('wsl_chat_guest_provider')
    key=provider['api_key']
    url=provider['base_url']
    endpoint=urlsplit(url)
    if (not isinstance(key,str) or not 1<=len(key)<=4096 or any(ord(c)<33 or ord(c)>126 for c in key)
            or not isinstance(url,str) or len(url)>2048 or any(ord(c)<33 or ord(c)>126 for c in url)
            or endpoint.username is not None or endpoint.password is not None or not endpoint.hostname or endpoint.query or endpoint.fragment
            or not (endpoint.scheme=='https' or endpoint.scheme=='http' and endpoint.hostname in ('127.0.0.1','::1'))):
        raise ValueError('wsl_chat_guest_provider')
    models=provider['models']
    if not isinstance(models,list) or not models or any(m not in settings['models'] for m in models) or len(set(models))!=len(models):
        raise ValueError('wsl_chat_guest_models')
    efforts=provider.get('reasoning_efforts',{})
    if not isinstance(efforts,dict) or any(model not in models or not isinstance(info,dict)
            or set(info)!={'options','default'} or not isinstance(info['options'],list) or not 1<=len(info['options'])<=5
            or any(level not in ('low','medium','high','xhigh','max') for level in info['options'])
            or len(set(info['options']))!=len(info['options']) or info['default'] not in info['options']
            for model,info in efforts.items()):
        raise ValueError('wsl_chat_guest_reasoning')
    with helper['bound_target']({'roots':[settings['root']],'path':settings['root']['path']}) as (fd,info,metadata):
        if metadata['kind']!='directory':
            raise ValueError('wsl_chat_project')
        os.fchdir(fd)
    identity = hashlib.sha256(url.encode()).hexdigest()
    if settings['action'] == 'selection-edit':
        editor_selection(settings, helper, endpoint, key, models, identity)
        return
    if settings['action'] in ('catalog', 'start'):
        request = json.loads(sys.stdin.buffer.readline(512))
        if request.get('method') != 'workbench/guestStatus' or type(request.get('id')) is not int:
            raise ValueError('wsl_chat_guest_probe')
        apimart = (endpoint.scheme == 'https' and endpoint.hostname in settings['apimart_hosts']
                   and endpoint.port in (None, 443) and endpoint.path.rstrip('/') == '/v1')
        result = dict(models=models, provider_identity=identity, apimart_pricing=apimart, reasoning_efforts=efforts)
        print(json.dumps({'id':request['id'], 'result':result}), flush=True)
        if settings['action'] == 'catalog' and not apimart and not efforts:
            sys.stdin.buffer.read(1)
            return
        # The next request initializes the app-server in this same verified process.
        scope = json.dumps([*settings['scope_prefix'], identity], sort_keys=True, separators=(',', ':'))
        settings = dict(settings, scope=hashlib.sha256(scope.encode()).hexdigest(), provider_identity=identity,
                        model=settings.get('model', models[0]))
    if settings['model'] not in models or settings['provider_identity'] != identity:
        raise ValueError('wsl_chat_guest_models')
    state=private_dir(directory,'sessions',create=True)
    scope=private_dir(state,settings['scope'],create=True)
    state_path=home+'/.890-wsl-chat/sessions/'+settings['scope']
    attachments=private_dir(scope,'attachments',create=True)
    attachment_path=state_path+'/attachments'
    if settings['action']=='attachments':
        attachment_transfer(attachments,attachment_path)
        return
    env={'PATH':'/usr/bin:/bin','HOME':state_path,'CODEX_HOME':state_path,'LANG':'C.UTF-8','WB_GUEST_PROVIDER_KEY':key}
    overrides={'model_provider':'workbench_guest','model_providers.workbench_guest.name':'890 guest',
        'model_providers.workbench_guest.wire_api':'responses','model_providers.workbench_guest.env_key':'WB_GUEST_PROVIDER_KEY',
        'model_providers.workbench_guest.base_url':url,'default_permissions':'workbench-root',
        'approval_policy':'on-request','shell_environment_policy.inherit':'none'}
    argv=['codex-app-server']
    for name,value in overrides.items():
        argv.extend(['-c',name+'='+json.dumps(value)])
    readonly=[':minimal',':workspace_roots',attachment_path,home+'/.890-wsl-chat/codex-app-server']
    filesystem=','.join(json.dumps(path)+'="read"' for path in readonly)
    argv.extend(['-c','permissions.workbench-root.filesystem={'+filesystem+'}'])
    os.execve(binary,[*argv,'--listen','stdio://'],env)
