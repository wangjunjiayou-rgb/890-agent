"""Thread-safe native LSP activity, progress and issue state."""
import threading


class LanguageStatus:
    def __init__(self):
        self.lock = threading.RLock()
        self.state, self.server_info, self.issue, self.reason = 'starting', None, None, None
        self.tokens, self.progress = set(), {}
        self.active = False
        self.changed = lambda: None

    def ready(self, info):
        with self.lock:
            if isinstance(info, dict) and isinstance(info.get('name'), str):
                self.server_info = {key: info[key] for key in ('name', 'version') if isinstance(info.get(key), str)}
            self.state = 'busy' if self.active or self.progress else 'ready'
        self.changed()

    def request_active(self, active):
        with self.lock:
            self.active = active
            if self.state in ('ready', 'busy'):
                self.state = 'busy' if active or self.progress else 'ready'
        self.changed()

    def create_progress(self, token):
        if type(token) in (str, int):
            with self.lock:
                self.tokens.add(token)

    def notification(self, method, params):
        if not isinstance(params, dict):
            return
        activity = False
        with self.lock:
            if method == '$/progress':
                token, value = params.get('token'), params.get('value')
                if type(token) not in (str, int) or token not in self.tokens or not isinstance(value, dict):
                    return
                kind = value.get('kind')
                if kind == 'begin' and isinstance(value.get('title'), str):
                    self.progress.pop(token, None)
                    self.progress[token] = {'token': token, 'title': value['title']}
                if kind in ('begin', 'report') and token in self.progress:
                    for key in ('message', 'percentage'):
                        item = value.get(key)
                        if key == 'message' and isinstance(item, str) or key == 'percentage' and type(item) in (int, float):
                            self.progress[token][key] = item
                if kind == 'end':
                    self.progress.pop(token, None)
                    self.tokens.discard(token)
                if self.state in ('ready', 'busy'):
                    self.state = 'busy' if self.active or self.progress else 'ready'
                activity = True
            elif method in ('window/showMessage', 'window/logMessage') and params.get('type') in (1, 2) and isinstance(params.get('message'), str):
                self.issue = {'severity': 'error' if params['type'] == 1 else 'warning', 'message': params['message']}
        if activity:
            self.changed()

    def failed(self, message):
        with self.lock:
            self.state, self.reason = 'error', 'server-stopped'
            self.issue = {'severity': 'error', 'message': str(message)}
        self.changed()

    def closed(self, reason):
        with self.lock:
            self.progress.clear()
            self.tokens.clear()
            if self.state != 'error':
                self.state, self.reason = 'idle', reason
        self.changed()

    def snapshot(self):
        with self.lock:
            return {'state': self.state, 'serverInfo': dict(self.server_info) if self.server_info else None,
                    'progress': [dict(row) for row in self.progress.values()],
                    'issue': dict(self.issue) if self.issue else None, 'reason': self.reason}
