"""MCP Apps proxy delivery on an origin rejected by the workbench API.

This serves only two installed host assets. It cannot read arbitrary paths,
proxy network URLs, or return connection credentials. App HTML crosses the
authenticated host/SDK message channel after the resource policy is installed.
"""
from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import secrets
from pathlib import Path
import threading
from urllib.parse import urlsplit


HOST_SUFFIX = '.890-preview.localhost'


def origin(value):
    if not isinstance(value, str) or len(value) > 2048 or any(c.isspace() for c in value):
        raise ValueError('Invalid App origin')
    parsed = urlsplit(value)
    if (parsed.scheme not in {'http', 'https'} or not parsed.hostname or parsed.username or parsed.password
            or parsed.path not in {'', '/'} or parsed.query or parsed.fragment
            or any(c in value for c in "'\";*<>\\")):
        raise ValueError('Invalid App origin')
    if parsed.scheme == 'http':
        try:
            local = ipaddress.ip_address(parsed.hostname).is_loopback
        except ValueError:
            local = parsed.hostname == 'localhost' or parsed.hostname.endswith('.localhost')
        if not local:
            raise ValueError('MCP Apps require HTTPS or a loopback origin')
    _ = parsed.port
    return f'{parsed.scheme}://{parsed.netloc}'


def content_policy(resource, parent):
    ui = (resource.get('_meta') or {}).get('ui') or {}
    if not isinstance(ui, dict) or not isinstance(ui.get('csp', {}), dict):
        raise ValueError('Invalid MCP App resource policy')
    csp = ui.get('csp', {})
    domains = {}
    for key in ('connectDomains', 'resourceDomains', 'frameDomains', 'baseUriDomains'):
        values = csp.get(key, [])
        if not isinstance(values, list) or len(values) > 32:
            raise ValueError('Invalid MCP App domain policy')
        domains[key] = [origin(value) for value in values]
    # No device/clipboard permission is granted by a server declaration. The
    # host advertises none of those capabilities. A declared base URI is denied
    # explicitly rather than silently turning it into unrestricted navigation.
    if domains['baseUriDomains']:
        raise ValueError('MCP App base URI permissions are not supported')
    resources = ' '.join(domains['resourceDomains'])
    connects = ' '.join(domains['connectDomains']) or "'none'"
    frames = ' '.join(domains['frameDomains'])
    return '; '.join(["default-src 'none'", "script-src 'self' 'unsafe-inline' " + resources,
                     "style-src 'self' 'unsafe-inline' " + resources,
                     "img-src 'self' data: blob: " + resources, "font-src 'self' data: " + resources,
                     "media-src 'self' data: blob: " + resources, 'connect-src ' + connects,
                     "frame-src 'self' blob: " + frames, "base-uri 'none'", "object-src 'none'",
                     "form-action 'none'", 'frame-ancestors ' + origin(parent)])


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    block_on_close = True

    def service_actions(self):
        self.owner.apps.expire()


class _Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_args):
        pass

    def do_GET(self):
        self.server.owner.serve(self)

    def do_HEAD(self):
        self.server.owner.serve(self, head=True)


class McpAppSandbox:
    def __init__(self, root, apps):
        self.apps = apps
        self.lock = threading.RLock()
        self.closed = False
        self.sessions = {}
        asset = Path(root) / 'static/mcp-app-sandbox'
        self.template = (asset / 'proxy.html').read_text(encoding='utf8')
        self.script = (asset / 'proxy.js').read_bytes()
        if '__MCP_APP_PARENT_ORIGIN__' not in self.template:
            raise ValueError('MCP App proxy template is invalid')
        self.server = _Server(('127.0.0.1', 0), _Handler)
        self.server.owner = self
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={'poll_interval': 0.5},
                                       name='890-mcp-app-sandbox', daemon=True)
        try:
            self.thread.start()
        except Exception:
            self.server.server_close()
            raise

    def register(self, registration_id, parent_origin):
        parent = origin(parent_origin)
        if urlsplit(parent).hostname.endswith(HOST_SUFFIX):
            raise ValueError('A sandbox cannot become an App host')
        with self.lock:
            if self.closed or registration_id in self.sessions:
                raise ValueError('MCP App registration is unavailable')
            host = secrets.token_hex(24) + HOST_SUFFIX
            self.sessions[registration_id] = dict(host=host, parent=parent, policy=None)
            return f'http://{host}:{self.server.server_port}/{registration_id}/proxy.html'

    def set_resource(self, registration_id, resource):
        with self.lock:
            session = self.sessions.get(registration_id)
            if session is None or self.closed:
                raise ValueError('MCP App registration is closed')
            policy = content_policy(resource, session['parent'])
            if session['policy'] is not None and session['policy'] != policy:
                raise ValueError('MCP App resource policy cannot change within a registration')
            session['policy'] = policy

    def revoke(self, registration_id):
        with self.lock:
            self.sessions.pop(registration_id, None)

    def serve(self, handler, head=False):
        body, status, mime = b'', 404, 'text/plain; charset=utf-8'
        policy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        parts = urlsplit(handler.path)
        path = parts.path.strip('/').split('/')
        with self.lock:
            session = self.sessions.get(path[0]) if len(path) == 2 else None
            expected = f"{session['host']}:{self.server.server_port}" if session else None
            if (not self.closed and session and handler.headers.get('Host') == expected
                    and not parts.query and not parts.fragment and path[1] in {'proxy.html', 'proxy.js'}):
                if session['policy'] is None:
                    status, body = 409, b'App resource is not ready'
                else:
                    status, policy = 200, session['policy']
                    if path[1] == 'proxy.html':
                        body = self.template.replace('__MCP_APP_PARENT_ORIGIN__', escape(session['parent'], quote=True)).encode('utf8')
                        mime = 'text/html; charset=utf-8'
                    else:
                        body, mime = self.script, 'text/javascript; charset=utf-8'
        handler.send_response(status)
        for name, value in {'Content-Type': mime, 'Content-Length': str(len(body)),
            'Content-Security-Policy': policy, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=()',
            'Connection': 'close'}.items():
            handler.send_header(name, value)
        handler.end_headers()
        if not head:
            try:
                handler.wfile.write(body)
            except (OSError, ValueError):
                pass
        handler.close_connection = True

    def close(self):
        with self.lock:
            if self.closed:
                return
            self.closed = True
            self.sessions.clear()
        self.server.shutdown()
        self.server.server_close()
        if threading.current_thread() is not self.thread:
            self.thread.join(timeout=3)
            if self.thread.is_alive():
                raise RuntimeError('MCP App delivery server did not stop')
