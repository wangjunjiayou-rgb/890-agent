"""Raw environment editing in an admitted conversation's current workspace."""
from copy import deepcopy
import os
from pathlib import Path

from .ledger import LedgerConflictError
from .local_environment_actions import LocalEnvironmentActions


class LocalEnvironmentConfigs:
    def __init__(self, terminals):
        self.terminals = terminals
        self.actions = LocalEnvironmentActions(terminals)

    @staticmethod
    def _new_path(metadata):
        folder = metadata.workspace / '.codex/environments'
        number = 1
        while True:
            path = folder / ('environment.toml' if number == 1 else f'environment-{number}.toml')
            try:
                path.lstat()
            except FileNotFoundError:
                return path
            number += 1

    def _selected_path(self, metadata, value):
        if not isinstance(value, str):
            raise ValueError('请使用当前环境列表中的配置路径。')
        path = metadata._path(value)
        allowed = [entry['configPath'] for entry in metadata.discover()]
        allowed.append(str(self._new_path(metadata)))
        if os.path.normcase(str(path)) not in {os.path.normcase(item) for item in allowed}:
            raise ValueError('请使用当前环境列表或建议的新配置路径。')
        return path

    @staticmethod
    def _request(data, *, save=False):
        required = {'scope_revision', 'config_path'}
        if save:
            required |= {'raw', 'expected_revision'}
        if (not isinstance(data, dict) or set(data) != required
                or not isinstance(data['scope_revision'], str)):
            raise ValueError('环境编辑请求仅接受当前工作区版本、配置路径和保存文本。')
        if save and (not isinstance(data['raw'], str)
                or len(data['raw'].encode('utf-8')) > 1024 * 1024
                or (data['expected_revision'] is not None and not isinstance(data['expected_revision'], str))):
            raise ValueError('环境配置需要有效的原字节版本和不超过 1 MiB 的 UTF-8 文本。')

    def list(self, owner, conversation_id):
        with self.terminals._admit(owner, conversation_id) as scope:
            with self.actions._metadata(owner, conversation_id, scope) as (metadata, revision):
                entries = []
                for item in metadata.discover():
                    entry = deepcopy(item)
                    try:
                        entry['revision'] = metadata.read(entry['configPath'])['revision']
                    except (OSError, ValueError):
                        entry['revision'] = None
                    entry['inherited'] = Path(entry['configPath']).parent.parent.parent != metadata.workspace
                    entries.append(entry)
                return dict(scope_revision=revision, registry_id=scope['registry_id'],
                    environments=entries, new_config_path=str(self._new_path(metadata)))

    def read(self, owner, conversation_id, data):
        self._request(data)
        with self.terminals._admit(owner, conversation_id) as scope:
            with self.actions._metadata(owner, conversation_id, scope) as (metadata, revision):
                if revision != data['scope_revision']:
                    raise LedgerConflictError('环境编辑工作区已变化，请重新读取。')
                path = self._selected_path(metadata, data['config_path'])
                return dict(scope_revision=revision, config_path=str(path), **metadata.read(path))

    def save(self, owner, conversation_id, data):
        self._request(data, save=True)
        with self.terminals._admit(owner, conversation_id) as scope:
            with self.actions._metadata(owner, conversation_id, scope) as (metadata, revision):
                if revision != data['scope_revision']:
                    raise LedgerConflictError('环境编辑工作区已变化，请重新读取。')
                path = self._selected_path(metadata, data['config_path'])
                result = metadata.save(path, data['raw'], data['expected_revision'])
                return dict(scope_revision=revision, config_path=str(path), **result, **metadata.read(path))
