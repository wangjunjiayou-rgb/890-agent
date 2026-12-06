"""Owner worktree preferences. They never alter captured conversation config."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from tools.workspace_state import atomic_json
from .file_open_with import _directory_identity
from .ledger import LedgerConflictError
from .plugins import _plain
from .sidebar_actions import _key


DEFAULTS = dict(worktree_root='', auto_cleanup_enabled=True, keep_count=15, upstream_refresh_mode='never')


class WorktreeSettingsPending(RuntimeError):
    pass


def values(data):
    if (not isinstance(data, dict) or set(data) != set(DEFAULTS)
            or not isinstance(data['worktree_root'], str) or len(data['worktree_root']) > 32767
            or type(data['auto_cleanup_enabled']) is not bool
            or type(data['keep_count']) is not int or not 1 <= data['keep_count'] <= 9007199254740991
            or data['upstream_refresh_mode'] not in ('never', 'best-effort')):
        raise ValueError('工作树设置格式无效。')
    return {**data, 'worktree_root': data['worktree_root'].strip()}


class WorktreeSettings:
    def __init__(self, trees):
        self.trees, self.service = trees, trees.service
        self.lock = trees.lock

    def _path(self, owner):
        return self.service.directory(owner) / 'worktree-settings.json'

    def root_proof(self, text):
        path = Path(text or self.trees.root)
        if (not path.is_absolute() or str(path).startswith(('\\\\', '//'))
                or path == path.parent or any(p in ('.', '..') or p.endswith((' ', '.'))
                    or any(ord(c) < 32 for c in p) for p in path.parts[1:])):
            raise ValueError('工作树根应为独立的本地绝对目录，不使用网络路径或目录链接。')
        path = path.absolute()
        state = self.service.state.absolute()
        if path == state or path.is_relative_to(state) or state.is_relative_to(path):
            raise ValueError('工作树根不能使用程序数据目录。')
        for name in ('static', 'tools', 'python', 'CLI', 'API', 'data/private'):
            if path.is_relative_to((self.service.root / name).absolute()):
                raise ValueError('工作树根不能使用程序或私密配置目录。')
        anchor = path
        while not anchor.exists():
            if anchor.is_symlink() or anchor == anchor.parent:
                raise ValueError('无法确认工作树根的实际父目录。')
            anchor = anchor.parent
        for part in (anchor, *anchor.parents):
            _plain(part)
            if not part.is_dir():
                raise ValueError('工作树根必须位于实际目录内。')
        return {'path': str(path), 'anchor': str(anchor), 'identity': list(_directory_identity(anchor))}

    def verify_root(self, proof):
        if not isinstance(proof, dict) or set(proof) != {'path', 'anchor', 'identity'}:
            raise LedgerConflictError('工作树根授权记录无效。')
        current = self.root_proof(proof['path'])
        anchor = Path(proof['anchor'])
        if (not Path(proof['path']).is_relative_to(anchor) or not anchor.is_dir()
                or list(_directory_identity(anchor)) != proof['identity']):
            raise LedgerConflictError('工作树根的原父目录身份已改变，请重新保存设置。')
        return current

    def _read(self, owner):
        path = self._path(owner)
        if not path.exists():
            return dict(version=1, owner=owner, revision=0, values=deepcopy(DEFAULTS),
                        root_proof=None, operations={})
        value = json.loads(path.read_text(encoding='utf-8'))
        if (not isinstance(value, dict) or set(value) != {'version', 'owner', 'revision', 'values', 'root_proof', 'operations'}
                or type(value['version']) is not int or value['version'] != 1 or value['owner'] != owner
                or type(value['revision']) is not int or value['revision'] < 1
                or not isinstance(value['operations'], dict) or values(value['values']) != value['values']):
            raise LedgerConflictError('工作树设置记录损坏，自动清理已停止。')
        if not isinstance(value['root_proof'], dict) or value['root_proof'].get('path') != str(Path(value['values']['worktree_root'] or self.trees.root)):
            raise LedgerConflictError('工作树设置与保存的根不匹配。')
        return value

    def snapshot(self, owner):
        with self.lock:
            record = self._read(owner)
            proof = record['root_proof'] or self.root_proof('')
            self.verify_root(proof)
            base = Path(proof['path']) / hashlib.sha256(owner.encode()).hexdigest()[:24]
            return dict(revision=record['revision'], values=deepcopy(record['values']),
                        allocation=dict(base=str(base), root_proof=deepcopy(proof),
                                        settings_revision=record['revision'], identity=None))

    def _public(self, owner, record):
        base = Path(record['values']['worktree_root'] or self.trees.root) / hashlib.sha256(owner.encode()).hexdigest()[:24]
        return dict(revision=record['revision'], values=deepcopy(record['values']), effective_root=str(base),
                    cleanup=self.trees.cleanup().status(owner))

    def get(self, owner):
        with self.lock:
            return self._public(owner, self._read(owner))

    def save(self, owner, data):
        if (not isinstance(data, dict) or set(data) != {'revision', 'operation_id', 'values'}
                or type(data['revision']) is not int or data['revision'] < 0):
            raise ValueError('工作树设置只接受版本、操作标识和完整设置。')
        key = _key(data['operation_id'])
        request = {**data, 'values': values(data['values'])}
        with self.lock:
            record = self._read(owner)
            prior = record['operations'].get(key)
            if prior is not None:
                if prior['request'] != request:
                    raise LedgerConflictError('此操作标识已用于其他设置。')
                result = deepcopy(prior['result'])
            else:
                if record['revision'] != data['revision']:
                    raise LedgerConflictError('工作树设置已变化，请重新读取。')
                proof = self.root_proof(request['values']['worktree_root'])
                record.update(values=request['values'], revision=record['revision'] + 1, root_proof=proof)
                result = self._public(owner, record)
                record['operations'][key] = dict(request=deepcopy(request), result=deepcopy(result))
                atomic_json(self._path(owner), record)
        try:
            self.trees.cleanup().request(owner, trigger='settings:' + str(result['revision']))
        except Exception as error:
            raise WorktreeSettingsPending('设置已保存，清理排队尚未确认；请重试原保存操作。') from error
        return result
