"""One explicit interactive shell with the connected Linux user's authorization."""
import base64
import codecs
from pathlib import Path
import uuid
import zlib

from . import wsl_chat_guest
from .remote_hosts import HELPER_SOURCE, RemoteError
from .wsl_chat_transport import WslChatTransport


WORKER = Path(__file__).with_name('wsl_terminal_worker.py').read_text(encoding='utf8')


def settings_for(hosts, owner, descriptor, root):
    settings, authority = wsl_chat_guest._describe(hosts, owner, descriptor, root)
    scope = wsl_chat_guest._digest(['interactive-terminal', authority, settings['root']])
    return dict(root=settings['root'], binary_sha256=settings['binary_sha256'], scope=scope,
                permission_file='terminal-' + scope + '.json')


def bootstrap(settings, action):
    # Both workers share private-directory and binary verification with chat.
    # Compress the fixed sources to stay below the Windows command-line limit.
    code = ('exec(' + repr(HELPER_SOURCE) + ',shared:={"__name__":"shared"})\n'
            + wsl_chat_guest.WORKER + '\n' + WORKER + '\nterminal_main('
            + repr(dict(settings, action=action)) + ',shared,private_dir,pinned_binary)')
    body = base64.b64encode(zlib.compress(code.encode('utf8'))).decode('ascii')
    return 'import base64,zlib;exec(zlib.decompress(base64.b64decode(' + repr(body) + ')))'


def probe(hosts, owner, descriptor, root):
    settings = settings_for(hosts, owner, descriptor, root)
    transport = WslChatTransport(hosts, owner, descriptor, bootstrap(settings, 'probe'))
    try:
        status = transport.request('workbench/terminalStatus', {}, timeout=15)
        return {'available': status.get('available') is True, 'reason': status.get('reason'),
                'permission_path': '~/.890-wsl-chat/' + settings['permission_file']}
    finally:
        transport.close()


class WslTerminalProcess:
    def __init__(self, hosts, owner, descriptor, root, cols, rows):
        settings = settings_for(hosts, owner, descriptor, root)
        self.handle = uuid.uuid4().hex
        self.decoder = codecs.getincrementaldecoder('utf8')(errors='replace')
        self.transport = WslChatTransport(hosts, owner, descriptor, bootstrap(settings, 'open'))
        try:
            status = self.transport.request('workbench/terminalStatus', {}, timeout=15)
            if status.get('available') is not True:
                raise RemoteError(status.get('reason') or 'terminal_runtime_unavailable')
            wsl_chat_guest._initialize(self.transport)
            self.transport.request('process/spawn', dict(processHandle=self.handle,
                command=[status['shell'], '-i'], cwd='/proc/self/cwd',
                env={'HOME': status['home'], 'SHELL': status['shell']}, tty=True,
                streamStdin=True, streamStdoutStderr=True, outputBytesCap=None, timeoutMs=None,
                size={'cols': cols, 'rows': rows}), timeout=15)
        except BaseException:
            self.close()
            raise

    def write(self, data):
        encoded = base64.b64encode(data.encode('utf8')).decode('ascii')
        self.transport.request('process/writeStdin', {'processHandle': self.handle, 'deltaBase64': encoded}, timeout=10)

    def resize(self, cols, rows):
        self.transport.request('process/resizePty', {'processHandle': self.handle, 'size': {'cols': cols, 'rows': rows}}, timeout=10)

    def read(self, timeout):
        event = self.transport.next_event(timeout=timeout)
        params = event.get('params') or {}
        if params.get('processHandle') != self.handle:
            return '', None
        if event.get('method') == 'process/outputDelta':
            return self.decoder.decode(base64.b64decode(params['deltaBase64'], validate=True)), None
        if event.get('method') == 'process/exited':
            return self.decoder.decode(b'', final=True), int(params['exitCode'])
        return '', None

    def close(self):
        self.transport.close()
