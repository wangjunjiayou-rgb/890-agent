"""Keep active preview documents away from the app's HTTP and WebSocket authority."""
import json
from urllib.parse import urlsplit

from .html_preview import HOST_SUFFIX


def is_preview_origin(value):
    if not isinstance(value, str):
        return False
    try:
        parsed = urlsplit(value)
        hostname = (parsed.hostname or '').lower().rstrip('.')
        return parsed.scheme in {'http', 'https', 'ws', 'wss'} and hostname.endswith(HOST_SUFFIX)
    except ValueError:
        return False


def _origin(value, *, referer=False):
    try:
        if not value or any(character.isspace() or ord(character) < 32 for character in value):
            return None
        parsed = urlsplit(value)
        scheme = {'ws': 'http', 'wss': 'https'}.get(parsed.scheme, parsed.scheme)
        if scheme not in {'http', 'https'} or not parsed.hostname or parsed.username is not None:
            return None
        if not referer and (parsed.path or parsed.query or parsed.fragment or '?' in value or '#' in value):
            return None
        return scheme, parsed.hostname.lower().rstrip('.'), parsed.port or (443 if scheme == 'https' else 80)
    except ValueError:
        return None


def _headers(scope):
    headers, valid = {}, True
    for key, value in scope.get('headers', []):
        key, value = key.decode('latin1').lower(), value.decode('latin1')
        if key in headers and (key in {'host', 'origin', 'referer'} or key.startswith('sec-fetch-')):
            valid = False
        headers[key] = value
    return headers, valid


def supports_preview_request(scope):
    headers, valid = _headers(scope)
    target = scope.get('scheme', 'http') + '://' + headers.get('host', '')
    return (valid and _origin(target) is not None and headers.get('sec-fetch-site') == 'same-origin'
            and headers.get('sec-fetch-mode') in {'cors', 'same-origin'}
            and headers.get('sec-fetch-dest') == 'empty'
            and all(key not in headers or _origin(headers[key], referer=key == 'referer') == _origin(target) for key in ('origin', 'referer')))


class PreviewAccessMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] not in {'http', 'websocket'}:
            return await self.app(scope, receive, send)
        headers, valid = _headers(scope)
        origin, referer = headers.get('origin', ''), headers.get('referer', '')
        target = scope.get('scheme', 'http') + '://' + headers.get('host', '')
        # Namespace matching deliberately survives expiry and process restart.
        denied = not valid or any(is_preview_origin(value) for value in (origin, referer, target))
        path = scope.get('path', '').lower()
        protected = scope['type'] == 'websocket' or any(path == prefix or path.startswith(prefix + '/')
            for prefix in ('/api', '/assets', '/output', '/ws')) or path == '/generate'
        html_entry = path == '/' or (path.startswith('/static/') and path.endswith(('.html', '.htm')))
        # Preserve explicit top-level entry from ordinary external links. A
        # recognized preview is already denied above; embedded app entry is not.
        protected = protected or (html_entry and headers.get('sec-fetch-dest') != 'document')
        if protected:
            site = headers.get('sec-fetch-site', '')
            metadata = any(key.startswith('sec-fetch-') for key in headers)
            if 'origin' in headers:
                denied = denied or _origin(origin) is None or _origin(origin) != _origin(target)
            if site in {'cross-site', 'same-site'}:
                denied = True
            elif metadata and site != 'same-origin':
                denied = True
            if 'referer' in headers and _origin(referer, referer=True) != _origin(target):
                denied = True
        if not denied:
            return await self.app(scope, receive, send)
        if scope['type'] == 'websocket':
            await send({'type': 'websocket.close', 'code': 1008})
        else:
            payload = json.dumps({'detail': '预览页面不能访问工作台接口或用户文件。'}, ensure_ascii=False).encode('utf-8')
            await send({'type': 'http.response.start', 'status': 403, 'headers': [
                (b'content-type', b'application/json; charset=utf-8'), (b'cache-control', b'no-store')]})
            await send({'type': 'http.response.body', 'body': payload})
