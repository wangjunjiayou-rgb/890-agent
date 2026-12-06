"""Shared POSIX-only Markdown path and wire limits; no filesystem authority."""
import posixpath
import re
import base64
import hashlib
from urllib.parse import unquote, urlsplit

TEXT_LIMIT = 1024 * 1024
IMAGE_LIMIT = 50 * 1024 * 1024
ACTIONS = {'markdown-read', 'markdown-image', 'markdown-link'}


def resolve_reference(source, reference, home, *, image=False):
    if (not isinstance(reference, str) or not reference or len(reference) > 8192
            or re.search(r'[\x00-\x1f\x7f]', reference)
            or re.search(r'%(?![0-9a-fA-F]{2})', reference)):
        raise ValueError('invalid_reference')
    value = reference.strip()
    location = {}
    if not image:
        match = re.fullmatch(r'(.*?):(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?', value)
        if match is None:
            match = re.fullmatch(r'(.*?)#L(\d+)(?:C(\d+))?(?:-L(\d+)(?:C(\d+))?)?', value)
        if match:
            value = match[1]
            numbers = [int(n) if n is not None else None for n in match.groups()[1:]]
            if any(n is not None and n > 9007199254740991 for n in numbers):
                raise ValueError('invalid_reference')
            location = {key: n for key, n in zip(('line', 'column', 'end_line', 'end_column'), numbers) if n is not None}
            location.setdefault('column', 1)
    if value.lower().startswith('file:'):
        parts = urlsplit(value)
        if parts.netloc.lower() not in ('', 'localhost'):
            raise ValueError('invalid_reference')
        value = unquote(parts.path, encoding='utf-8', errors='strict')
    else:
        if re.match(r'^[A-Za-z][A-Za-z0-9+.-]*:', value):
            raise ValueError('invalid_reference')
        split = re.search(r'[?#]', value)
        prefix, tail = (value[:split.start()], value[split.start():]) if split else (value, '')
        if image:
            tail = ''
        else:
            reserved = set(';/?:@&=+$,#')
            tail = re.sub(r'%([0-9a-fA-F]{2})', lambda m: '%25' + m[1] if chr(int(m[1], 16)) in reserved else m[0], tail)
        value = unquote(prefix, encoding='utf-8', errors='strict') + unquote(tail, encoding='utf-8', errors='strict')
    if (not value or re.search(r'[\x00-\x1f\x7f]', value) or '\\' in value
            or value.startswith('//') or re.match(r'^/?[A-Za-z]:', value)):
        raise ValueError('invalid_reference')
    if value == '~' or value.startswith('~/'):
        value = home + value[1:]
    if not value.startswith('/'):
        value = posixpath.join(posixpath.dirname(source), value)
    return posixpath.normpath(value), location


def output_limit(action):
    if action == 'markdown-image':
        return ((IMAGE_LIMIT + 2) // 3) * 4 + 32768
    if action == 'markdown-read':
        return ((TEXT_LIMIT + 2) // 3) * 4 + 32768
    return 1024 * 1024


def validate_resource(payload, value, home, require, integer, absolute, identity):
    image = payload['action'] == 'markdown-image'
    require(set(value) == {'reference', 'source_revision', 'target'} | ({'data', 'revision'} if image else {'location'}))
    require(value['reference'] == payload['reference'] and value['source_revision'] == payload['source_revision'])
    expected, location = resolve_reference(payload['path'], payload['reference'], home, image=image)
    target = value['target']
    require(type(target) is dict and set(target) == {'path', 'kind', 'identity', 'size', 'modified_ns'})
    require(absolute(target['path']) and target['path'] == expected)
    require(any(expected == r['path'] or expected.startswith(r['path'].rstrip('/') + '/') for r in payload['roots']))
    require(target['kind'] in {'file', 'directory'} and identity(target['identity']))
    require(integer(target['size'], 0, (1 << 63) - 1) and integer(target['modified_ns'], -(1 << 63), (1 << 63) - 1))
    if not image:
        require(type(value['location']) is dict and value['location'] == location)
        require(all(type(n) is int for n in value['location'].values()))
        return
    require(target['kind'] == 'file' and target['size'] <= IMAGE_LIMIT)
    require(isinstance(value['data'], str) and len(value['data']) <= ((IMAGE_LIMIT + 2) // 3) * 4)
    raw = base64.b64decode(value['data'], validate=True)
    require(len(raw) == target['size'] and base64.b64encode(raw).decode('ascii') == value['data'])
    require(isinstance(value['revision'], str) and hashlib.sha256(raw).hexdigest() == value['revision'])
