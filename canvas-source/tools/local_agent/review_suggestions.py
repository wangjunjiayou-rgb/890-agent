"""Bounded, no-follow project metadata suggestions; never model/tool execution."""
from __future__ import annotations

import hashlib
import heapq
import json
import os
from pathlib import Path, PurePosixPath
import threading
import time

from .artifact_access import file_identity, open_registered_file
from .workspace import WorkspaceConflict

EXCLUDED = frozenset({'.git', '.hg', '.next', '.pnpm-store', '.svn', '.turbo',
                      '.yarn', 'build', 'coverage', 'dist', 'node_modules'})
FILE_LIMIT, SKILL_LIMIT = 50, 200
SCAN_LIMIT, SCAN_SECONDS = 20000, 2.0
FRONTMATTER_LIMIT, CONFIG_LIMIT = 16384, 65536


class SuggestionsUnavailable(RuntimeError):
    pass


def _identity(path):
    return os.path.normcase(str(path))


def _check_cancelled(cancelled):
    if cancelled.is_set():
        raise SuggestionsUnavailable('候选查询已取消。')


def _text(value, limit, *, multiline=False):
    return (isinstance(value, str) and len(value) <= limit and
            not any((ord(c) < 32 or ord(c) == 127) and not (multiline and c in '\r\n\t') for c in value))


def _rank(path, query):
    path, query = path.casefold(), query.casefold()
    name = path.rsplit('/', 1)[-1]
    if name == query:
        return 0, 0, len(path), path
    if name.startswith(query):
        return 1, 0, len(path), path
    found = path.find(query)
    if found >= 0:
        return 2, found, len(path), path
    positions, offset = [], 0
    for char in query:
        found = path.find(char, offset)
        if found < 0:
            return None
        positions.append(found)
        offset = found + 1
    return 3, positions[-1] - positions[0] - len(query), len(path), path


class ReviewSuggestions:
    def __init__(self, workspace):
        self.workspace = workspace
        self.service = workspace.service
        self._slots = threading.BoundedSemaphore(2)

    def _scan(self, root, start, cancelled, state, deadline):
        pending = [start]
        while pending:
            if cancelled.is_set():
                raise SuggestionsUnavailable('候选查询已取消。')
            relative = pending.pop()
            try:
                directory = self.workspace.resolve(root, relative, directory=True)
                with os.scandir(directory) as entries:
                    for entry in entries:
                        if cancelled.is_set():
                            raise SuggestionsUnavailable('候选查询已取消。')
                        if state['visited'] >= SCAN_LIMIT or time.monotonic() > deadline:
                            state['complete'] = False
                            return
                        state['visited'] += 1
                        if entry.name.casefold() in EXCLUDED:
                            continue
                        try:
                            details = entry.stat(follow_symlinks=False)
                            if entry.is_symlink() or getattr(details, 'st_file_attributes', 0) & 0x400:
                                continue
                            is_directory = entry.is_dir(follow_symlinks=False)
                            path = Path(entry.path)
                            child = path.relative_to(root).as_posix()
                            actual = self.workspace.resolve(root, child, directory=is_directory)
                            if is_directory:
                                pending.append(child)
                            yield actual, child, is_directory
                        except (OSError, ValueError):
                            state['complete'] = False
            except (OSError, ValueError):
                state['complete'] = False

    def _result(self, owner, project_id, root, items, **fields):
        if self.workspace.root(owner, project_id) != root:
            raise WorkspaceConflict('项目目录已变化，请重新打开候选。')
        value = {'project_id': project_id, 'root': str(root), 'items': items,
                 'next_cursor': None, **fields}
        value['generation'] = hashlib.sha256(json.dumps(value, sort_keys=True,
            ensure_ascii=False).encode('utf-8')).hexdigest()
        return value

    def files(self, owner, project_id, query, cancelled=None):
        root = self.workspace.root(owner, project_id)
        if not _text(query, 256) or ':' in query or query.startswith(('/', '\\')):
            raise ValueError('搜索内容应为不超过 256 字的项目内文件名或相对路径。')
        query = query.strip().replace('\\', '/')
        if '..' in PurePosixPath(query).parts:
            raise ValueError('不能搜索项目外的路径。')
        cancelled = cancelled or threading.Event()
        state, matches = {'visited': 0, 'complete': True}, []
        if query:
            if not self._slots.acquire(blocking=False):
                raise SuggestionsUnavailable('候选查询正忙，请稍后重试。')
            try:
                deadline = time.monotonic() + SCAN_SECONDS
                start = ''
                if '/' in query:
                    prefix = query.rsplit('/', 1)[0]
                    try:
                        if not any(part.casefold() in EXCLUDED for part in PurePosixPath(prefix).parts):
                            self.workspace.resolve(root, prefix, directory=True)
                            start = prefix
                    except (OSError, ValueError):
                        pass
                for actual, path, is_directory in self._scan(root, start, cancelled, state, deadline):
                    rank = _rank(path, query)
                    if rank is None or len(path) > 4096:
                        continue
                    parent = PurePosixPath(path).parent.as_posix()
                    matches.append((rank, {'kind': 'directory' if is_directory else 'file',
                        'label': actual.name, 'path': path + ('/' if is_directory else ''),
                        'fs_path': str(actual), 'relative_directory': '' if parent == '.' else parent,
                        'source': 'workspace'}))
            finally:
                self._slots.release()
        items = [item for rank, item in heapq.nsmallest(FILE_LIMIT, matches, key=lambda match: match[0])]
        return self._result(owner, project_id, root, items, query=query,
            source='workspace-safe-file-search', coverage='project-bounded-search',
            complete=state['complete'] and len(matches) <= FILE_LIMIT, limit=FILE_LIMIT,
            scan_limited=not state['complete'], scanned_entries=state['visited'])

    def _metadata(self, root, relative, *, frontmatter=False):
        path = self.workspace.resolve(root, relative)
        with open_registered_file(path, file_identity(path.stat())) as source:
            if not frontmatter:
                data = source.read(CONFIG_LIMIT + 1)
                if len(data) > CONFIG_LIMIT:
                    raise ValueError('metadata too large')
                return data.decode('utf-8-sig')
            first = source.readline(FRONTMATTER_LIMIT + 1)
            if first.decode('utf-8-sig').strip() != '---':
                raise ValueError('missing skill metadata')
            lines, size = [], len(first)
            while size <= FRONTMATTER_LIMIT:
                line = source.readline(FRONTMATTER_LIMIT - size + 1)
                if not line:
                    break
                size += len(line)
                if line.strip() == b'---':
                    return b''.join(lines).decode('utf-8')
                lines.append(line)
            raise ValueError('skill metadata too large or incomplete')

    def _skill_rules(self, root):
        relative = '.codex/config.toml'
        # resolve(missing=True) checks every component before existence checks.
        path = self.workspace.resolve(root, relative, missing=True)
        if not path.exists():
            return []
        from .suggestion_metadata import parse_toml
        config = parse_toml(self._metadata(root, relative))
        skills = config.get('skills', {})
        rules = skills.get('config', []) if isinstance(skills, dict) else None
        if not isinstance(rules, list) or len(rules) > 1024:
            raise ValueError('invalid skill settings')
        for rule in rules:
            if not isinstance(rule, dict) or type(rule.get('enabled')) is not bool or not (
                    _text(rule.get('name'), 256) or _text(rule.get('path'), 4096)):
                raise ValueError('invalid skill settings')
        return rules

    @staticmethod
    def _disabled(root, path, name, rules):
        for rule in rules:
            selected = rule.get('name') == name
            if rule.get('path'):
                candidate = Path(rule['path'])
                if not candidate.is_absolute():
                    candidate = root / candidate
                selected = selected or _identity(os.path.normpath(candidate)) == _identity(path)
            if selected and rule['enabled'] is False:
                return True
        return False

    def skills(self, owner, project_id, cancelled=None):
        root = self.workspace.root(owner, project_id)
        cancelled = cancelled or threading.Event()
        _check_cancelled(cancelled)
        if not self._slots.acquire(blocking=False):
            raise SuggestionsUnavailable('候选查询正忙，请稍后重试。')
        items, metadata_items, seen, state, issues = [], [], set(), {'visited': 0, 'complete': True}, []
        try:
            from .suggestion_metadata import parse_yaml
            deadline = time.monotonic() + SCAN_SECONDS
            try:
                rules = self._skill_rules(root)
            except (OSError, ValueError, UnicodeError, RecursionError):
                rules = None
                state['complete'] = False
                issues.append('项目技能设置无法安全读取，暂不显示项目技能。')
            _check_cancelled(cancelled)
            if rules is not None:
                for start in ('.agents/skills', '.codex/skills'):
                    try:
                        safe = self.workspace.resolve(root, start, missing=True)
                    except (OSError, ValueError):
                        state['complete'] = False
                        continue
                    if not safe.exists():
                        continue
                    for actual, relative, directory in self._scan(root, start, cancelled, state, deadline):
                        if directory or actual.name != 'SKILL.md' or _identity(actual) in seen:
                            continue
                        try:
                            _check_cancelled(cancelled)
                            meta = parse_yaml(self._metadata(root, relative, frontmatter=True))
                            _check_cancelled(cancelled)
                            name, description = meta.get('name'), meta.get('description')
                            if not _text(name, 256) or not name or not _text(description, 2000, multiline=True) or not description:
                                raise ValueError('invalid skill metadata')
                            enabled = not self._disabled(root, actual, name, rules)
                            display = name
                            interface_relative = (PurePosixPath(relative).parent / 'agents/openai.yaml').as_posix()
                            interface_path = self.workspace.resolve(root, interface_relative, missing=True)
                            if interface_path.exists():
                                interface = parse_yaml(self._metadata(root, interface_relative)).get('interface', {})
                                _check_cancelled(cancelled)
                                if isinstance(interface, dict) and _text(interface.get('display_name'), 256):
                                    display = interface['display_name'] or name
                            seen.add(_identity(actual))
                            item = {'kind': 'skill', 'name': name, 'display_name': display,
                                'path': str(actual), 'description': description, 'enabled': enabled,
                                'scope': 'repo', 'plugin_id': None, 'source': 'project-frontmatter'}
                            metadata_items.append(item)
                            if enabled:
                                items.append(item)
                        except (OSError, ValueError, UnicodeError, RecursionError):
                            state['complete'] = False
            _check_cancelled(cancelled)
            store = self.service.plugins(owner)
            with store._lock:
                _check_cancelled(cancelled)
                prepared = store.prepare()
                _check_cancelled(cancelled)
                descriptions = {item['id']: item['description'] for item in store.list() if item['can_use']}
            _check_cancelled(cancelled)
            for plugin in prepared['plugins']:
                if plugin['id'] not in descriptions:
                    continue
                for skill in plugin['skills']:
                    if not (_text(skill['id'], 256) and _text(skill['name'], 256) and
                            _text(skill['path'], 4096) and _text(descriptions[plugin['id']], 2000, multiline=True)):
                        state['complete'] = False
                        continue
                    if _identity(skill['path']) in seen:
                        continue
                    seen.add(_identity(skill['path']))
                    item = {'kind': 'skill', 'name': skill['id'], 'display_name': skill['name'],
                        'path': skill['path'], 'description': descriptions[plugin['id']], 'enabled': True,
                        'scope': 'plugin', 'plugin_id': plugin['id'], 'source': 'owner-plugin'}
                    items.append(item)
                    metadata_items.append(item)
        finally:
            self._slots.release()
        _check_cancelled(cancelled)
        items.sort(key=lambda item: (item['name'].casefold(), item['path'].casefold()))
        metadata_items.sort(key=lambda item: (item['name'].casefold(), item['path'].casefold()))
        return self._result(owner, project_id, root, items[:SKILL_LIMIT],
            source='workspace-project-and-owner-plugins', coverage=['project', 'enabled-owner-plugins'],
            # This is positive metadata, not the native global skills/list catalog.
            # Its omissions cannot establish removal or unique-name resolution.
            skill_metadata={'items': metadata_items[:SKILL_LIMIT],
                'scope': 'project-and-enabled-owner-plugins', 'catalog_authoritative': False,
                'covered_roots': [str(root / '.agents/skills'), str(root / '.codex/skills')],
                'scan_complete': state['complete'] and len(metadata_items) <= SKILL_LIMIT},
            complete=state['complete'] and len(items) <= SKILL_LIMIT, limit=SKILL_LIMIT,
            issues=issues, scan_limited=not state['complete'], scanned_entries=state['visited'])
