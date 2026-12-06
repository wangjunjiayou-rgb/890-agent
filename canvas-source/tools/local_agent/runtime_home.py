"""Pure owner-local native home identity, shared by execution and read-only views."""
import hashlib
import json
import os
from pathlib import Path


def owned_runtime_home(state_dir, conversation_id, configuration, legacy_owner=None):
    def digest(value):
        return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
            separators=(',', ':')).encode('utf-8')).hexdigest()

    if legacy_owner:
        from tools.chat_identity import browser_identity
        if not browser_identity(legacy_owner):
            raise ValueError('旧任务工作区标识无效')
        state_dir = state_dir.parent / legacy_owner
    if os.name == 'nt':
        local = os.environ.get('LOCALAPPDATA')
        if not local:
            raise ValueError('无法找到本机应用数据目录，不能创建独立引擎目录。')
        base = Path(local) / '890-workbench' / 'agent' / digest(str(state_dir))[:12]
    else:
        base = state_dir / 'runtime-homes'
    return base / digest([conversation_id, configuration])[:24]
