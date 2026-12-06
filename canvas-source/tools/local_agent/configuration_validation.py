"""Complete User write validation through one private, no-turn native session."""
from contextlib import ExitStack
import os
import threading
import time
import json
from copy import deepcopy

from . import configuration_requirements_reader as reader
from .native_startup_clock import StartupBudget, expiry
from .configuration_requirements import RequirementsUnavailable
from .custom_file_handlers import CONFIG_LIMIT
from .suggestion_metadata import parse_toml
from .transport import RpcError
from .workspace import WorkspaceConflict


def validate_user_candidate(root, content, policy, *, cancel_event=None, trust_folder=None):
    if not isinstance(content, str) or len(content.encode('utf-8')) > CONFIG_LIMIT:
        raise ValueError('用户配置必须是读取限制内的 TOML 文本。')
    original = parse_toml(content)
    cancelled = cancel_event if cancel_event is not None else threading.Event()
    budget = StartupBudget(reader.READ_SECONDS) if os.name == 'nt' else time.monotonic() + reader.READ_SECONDS
    deadline, acquired, rejected = expiry(budget), False, False
    try:
        reader._cancel(cancelled)
        while not acquired:
            acquired = reader._slots.acquire(timeout=.05)
            reader._cancel(cancelled)
            if time.monotonic() >= deadline:
                raise RequirementsUnavailable('用户配置校验繁忙，请稍后重试。')
        with ExitStack() as sources:
            raw, config, stamp = reader._sources(sources)
            reader._preflight(raw, config)
            if not isinstance(policy, dict) or stamp != policy.get('source_stamp'):
                raise WorkspaceConflict('安装策略来源已变化，请重新读取配置。')
            reader.verify(policy, deadline=deadline, cancel_event=cancelled)
            with reader._native_session(root, cancelled, budget, strict=False) as (request, home):
                deadline = expiry(budget)
                reader.verify_runtime(policy, request('configRequirements/read', {}),
                    deadline=deadline, cancel_event=cancelled)
                candidate, expected = home / 'config.toml', content.encode('utf-8')
                candidate.write_bytes(expected)
                try:
                    edits = [] if trust_folder is None else [{'keyPath':'projects.' + json.dumps(trust_folder, ensure_ascii=False) + '.trust_level',
                                                              'mergeStrategy':'replace','value':'trusted'}]
                    response = request('config/batchWrite', {'edits': edits, 'reloadUserConfig': False})
                except RpcError as error:
                    if (error.code == -32600 and isinstance(error.data, dict)
                            and error.data.get('config_write_error_code') == 'configValidationError'):
                        rejected = True
                    else:
                        raise
                reader._cancel(cancelled)
                updated = candidate.read_bytes()
                if trust_folder is not None and not rejected:
                    if len(updated) > CONFIG_LIMIT:
                        raise ValueError('用户配置过大。')
                    target = deepcopy(original)
                    target.setdefault('projects', {}).setdefault(trust_folder, {})['trust_level'] = 'trusted'
                    if parse_toml(updated.decode('utf-8')) != target:
                        raise RequirementsUnavailable('文件夹信任保存结果未通过复核，原文件未修改。')
                elif updated != expected:
                    raise RequirementsUnavailable('用户配置校验组件修改了候选，请重新读取。')
                reader.verify(policy, deadline=deadline, cancel_event=cancelled)
                if not rejected and (not isinstance(response, dict) or response.get('status') != 'ok'):
                    raise RequirementsUnavailable('用户配置校验响应无效，原文件未修改。')
            reader.verify(policy, deadline=deadline, cancel_event=cancelled)
    except (RequirementsUnavailable, WorkspaceConflict):
        raise
    except Exception:
        raise RequirementsUnavailable('无法完成用户配置校验，原文件未修改；请重试。') from None
    finally:
        if acquired:
            reader._slots.release()
    if rejected:
        raise ValueError('用户配置包含无效的完整配置值，原文件未修改；请打开配置文件修正。')
    if trust_folder is not None:
        return updated.decode('utf-8')
