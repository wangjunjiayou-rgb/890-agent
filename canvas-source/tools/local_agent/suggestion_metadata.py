"""Pinned pure Python parsers, independent of customer site-packages."""
from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import threading

from .plugins import _plain

_lock = threading.Lock()
_loaded = {}


def _parser(name, version, package):
    with _lock:
        if name in _loaded:
            return _loaded[name]
        directory = _plain(Path(__file__).parent / 'vendor/review-metadata' / name.lower() / version)
        manifest = json.loads(_plain(directory / 'integrity.json').read_text(encoding='utf-8'))
        if (manifest.get('name') != name or manifest.get('version') != version or
                manifest.get('entry_files') != [package + '/__init__.py']):
            raise ValueError('项目技能解析组件不完整。')
        for relative, record in manifest['files'].items():
            path = _plain(directory / relative)
            if not path.resolve().is_relative_to(directory) or not path.is_file():
                raise ValueError('项目技能解析组件不完整。')
            data = path.read_bytes()
            if len(data) != record['size'] or hashlib.sha256(data).hexdigest() != record['sha256']:
                raise ValueError('项目技能解析组件校验失败。')
        module_name = '_890_review_' + package
        spec = importlib.util.spec_from_file_location(module_name, directory / package / '__init__.py',
            submodule_search_locations=[str(directory / package)])
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
        except BaseException:
            sys.modules.pop(module_name, None)
            raise
        _loaded[name] = module
        return module


def parse_yaml(text):
    module = _parser('PyYAML', '6.0.3', 'yaml')
    try:
        value = module.safe_load(text)
        if not isinstance(value, dict):
            raise ValueError('invalid skill metadata')
        return value
    except (module.YAMLError, RecursionError):
        raise ValueError('项目技能元数据无效。') from None


def parse_toml(text):
    module = _parser('tomli', '2.2.1', 'tomli')
    try:
        return module.loads(text.removeprefix('\ufeff'))
    except (module.TOMLDecodeError, RecursionError):
        raise ValueError('项目技能设置无效。') from None
