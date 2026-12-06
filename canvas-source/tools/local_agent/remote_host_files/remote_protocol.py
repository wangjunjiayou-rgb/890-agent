"""Exact one-request wire schema; all paths remain in the POSIX namespace."""
import base64
import hashlib
import json
import posixpath
import re
from .remote_listing_protocol import validate
from .remote_markdown import TEXT_LIMIT, validate_resource

ERRORS = {'invalid_path','outside_roots','root_changed','unsupported_file','file_changed',
          'too_large','invalid_reference','remote_file_unavailable','unsupported_operation','directory_changed','invalid_query',
          'revision_conflict','hardlinked_file','invalid_content','cancelled'}


class ProtocolInvalid(ValueError):
    pass


def require(value):
    if not value:
        raise ProtocolInvalid('remote_protocol_invalid')


def integer(value, low=0, high=(1 << 64)-1):
    return type(value) is int and low <= value <= high


def absolute(path):
    return (isinstance(path,str) and 0 < len(path) <= 8192 and path.startswith('/')
            and not path.startswith('//') and '\\' not in path
            and not any(ord(c)<32 for c in path) and posixpath.normpath(path)==path)


def identity(value):
    return isinstance(value,list) and len(value)==2 and integer(value[0]) and integer(value[1],1)


def pairs(values):
    result={}
    for key,value in values:
        require(key not in result)
        result[key]=value
    return result


def decode(payload, output, home):
    try:
        lines=output.decode('utf-8').splitlines()
        require(len(lines)==2)
        ready,reply=[json.loads(line,object_pairs_hook=pairs,parse_constant=lambda _:require(False)) for line in lines]
        require(type(ready) is dict and set(ready)=={'event','nonce','pid','start_time'})
        require(ready['event']=='ready' and ready['nonce']==payload['nonce'] and integer(ready['pid'],2,(1<<31)-1))
        require(isinstance(ready['start_time'],str) and re.fullmatch(r'[0-9]{1,20}',ready['start_time']) is not None)
        require(type(reply) is dict and reply.get('nonce')==payload['nonce'])
        if set(reply)=={'nonce','error'}:
            require(isinstance(reply['error'],str) and reply['error'] in ERRORS)
            return reply
        require(set(reply)=={'nonce','result'} and type(reply['result']) is dict)
        value=reply['result']
        if payload['action']=='home':
            require(set(value)=={'home','uid','platform','roots'})
            require(absolute(value['home']) and integer(value['uid'],0,(1<<32)-1) and value['platform']=='posix')
            require(type(value['roots']) is list and len(value['roots'])==len(payload['roots']))
            for root,requested in zip(value['roots'],payload['roots']):
                require(type(root) is dict and set(root)=={'path','identity'})
                expected=value['home']+requested[1:] if requested=='~' or requested.startswith('~/') else requested
                require(absolute(root['path']) and root['path']==posixpath.normpath(expected) and identity(root['identity']))
            return reply
        if payload['action'] in {'tree','search'}:
            validate(payload,value,require,integer,absolute)
            return reply
        if payload['action'] in {'markdown-image','markdown-link'}:
            validate_resource(payload,value,home,require,integer,absolute,identity)
            return reply
        if payload['action'] in {'editor-read','editor-save'}:
            from .remote_edit import validate as validate_editor
            validate_editor(payload,value,require,integer,absolute,identity)
            return reply
        path=payload['path']
        require(isinstance(path,str) and 0 < len(path) <= 8192
                and '\\' not in path and '..' not in path.split('/')
                and not any(ord(c)<32 for c in path))
        if path=='~' or path.startswith('~/'):
            require(absolute(home))
            path=home+path[1:]
        require(path.startswith('/') and not path.startswith('//'))
        expected=posixpath.normpath(path)
        require(absolute(expected) and value.get('path')==expected)
        require(any(expected==root['path'] or expected.startswith(root['path'].rstrip('/')+'/')
                    for root in payload['roots']))
        if payload['action']=='metadata' and set(value)=={'path','exists'}:
            require(value['exists'] is False)
            return reply
        fields={'path','kind','identity','size','modified_ns'}
        require(set(value)==fields | ({'data','revision'} if payload['action'] in {'read','markdown-read'} else set()))
        require(value['kind'] in {'file','directory'} and identity(value['identity']))
        require(integer(value['size'],0,(1<<63)-1) and integer(value['modified_ns'],-(1<<63),(1<<63)-1))
        if payload['action'] in {'read','markdown-read'}:
            limit=TEXT_LIMIT if payload['action']=='markdown-read' else 65536
            require(value['kind']=='file' and value['identity']==payload['identity'] and value['size']<=limit)
            require(isinstance(value['data'],str) and len(value['data'])<=((limit+2)//3)*4)
            data=base64.b64decode(value['data'],validate=True)
            require(base64.b64encode(data).decode('ascii')==value['data'] and len(data)==value['size'])
            require(isinstance(value['revision'],str) and re.fullmatch('[0-9a-f]{64}',value['revision']) is not None)
            require(hashlib.sha256(data).hexdigest()==value['revision'])
            if payload['action']=='markdown-read':
                require(posixpath.splitext(expected)[1].lower() in {'.md','.markdown'} and b'\x00' not in data)
                data.decode('utf-8')
        return reply
    except (KeyError,TypeError,ValueError,UnicodeError,OverflowError):
        raise ProtocolInvalid('remote_protocol_invalid') from None
