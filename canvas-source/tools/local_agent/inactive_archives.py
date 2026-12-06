"""Idle-only automatic archive for the requesting local workspace."""
import asyncio
import ctypes
import json
import logging
import re
import sys
import threading
import time

from fastapi import HTTPException, Request
from tools.workspace_state import atomic_json
from .conversation_workspaces import local_record
from .ledger import LedgerConflictError
from .management_http import sidebar
from .scheduler import followup_schedules
from .sidebar_actions import _locked, _tasks

DAYS = (0, 1, 7, 14, 30, 90)
PAGE = 50
IDLE_SECONDS = 900
log = logging.getLogger(__name__)


def windows_idle_seconds():
    if sys.platform != 'win32':
        return None
    from ctypes import wintypes
    class LastInput(ctypes.Structure):
        _fields_ = [('size', wintypes.UINT), ('tick', wintypes.DWORD)]
    kernel = ctypes.windll.kernel32
    session = wintypes.DWORD()
    if not kernel.ProcessIdToSessionId(kernel.GetCurrentProcessId(), ctypes.byref(session)) or not session.value:
        return None
    last = LastInput(ctypes.sizeof(LastInput), 0)
    if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(last)):
        return None
    return ((kernel.GetTickCount() - last.tick) & 0xffffffff) / 1000


class InactiveArchives:
    def __init__(self, service):
        self.service = service
        self.last_run = {}
        self.running = set()
        self.gate = threading.Lock()

    def settings(self, owner, data=None):
        path = self.service.directory(owner) / 'inactive-archive.json'
        with self.service.lock:
            value = json.loads(path.read_bytes()) if path.is_file() else {'days': 0, 'revision': 0}
            if type(value['days']) is not int or value['days'] not in DAYS or type(value['revision']) is not int:
                raise ValueError('无法读取自动归档设置。')
            if data is not None:
                if (not isinstance(data, dict) or set(data) != {'days', 'revision'}
                        or type(data['days']) is not int or data['days'] not in DAYS or type(data['revision']) is not int):
                    raise ValueError('请选择有效的自动归档期限。')
                if data['revision'] != value['revision']:
                    raise LedgerConflictError('自动归档设置已更改，请重新选择。')
                if data['days'] != value['days']:
                    value = {'days': data['days'], 'revision': data['revision'] + 1}
                    atomic_json(path, value)
            return value

    def candidates(self, owner, cutoff):
        rows = self.service.n['list_conversations'](owner)
        return sorted((row['updated_at'], row['id']) for row in rows
                      if not row.get('archived') and type(row.get('updated_at')) is int
                      and 0 < row['updated_at'] < cutoff and isinstance(row.get('id'), str)
                      and re.fullmatch(r'[A-Za-z0-9_-]+', row['id']))

    def archive(self, owner, cid, cutoff, settings):
        with _locked(self.service, owner):
            if self.settings(owner) != settings or (windows_idle_seconds() or 0) < IDLE_SECONDS:
                return None
            chat = self.service.n['load_conversation'](owner, cid)
            if (chat.get('id') != cid or type(chat.get('updated_at')) is not int or not 0 < chat['updated_at'] < cutoff
                    or any(chat.get(key) for key in ('archived', 'pinned', 'unread', 'wsl_target'))
                    or any(message.get('status') in ('pending', 'running', 'streaming') for message in chat.get('messages', []))):
                return False
            local_record(chat)
            project = chat.get('local_project')
            if project:
                local_record(project)
                local_record(self.service.project_store(owner).get(project['id']))
            if sidebar(self.service, owner)['conversation_sections'].get(cid) == 'pinned':
                return False
            tasks = _tasks(self.service, owner, cid, include_foreign=True)
            if tasks['running'] or tasks['blocked'] or tasks['foreign']:
                return False
            if followup_schedules(self.service.directory(owner) / 'tasks.sqlite', cid):
                return False
            update = self.service.n['ConversationMetaUpdate'](archived=True, metadata_revision=chat.get('metadata_revision', 0))
            self.service.n['apply_conversation_metadata'](owner, cid, update)
            return True

    async def check(self, owner, disconnected):
        with self.gate:
            now = time.monotonic()
            if owner in self.running or now - self.last_run.get(owner, -float('inf')) < IDLE_SECONDS:
                return {'archived': 0}
            self.running.add(owner)
        count = 0
        try:
            settings = await asyncio.to_thread(self.settings, owner)
            if not settings['days'] or (windows_idle_seconds() or 0) < IDLE_SECONDS:
                return {'archived': 0}
            with self.gate:
                self.last_run[owner] = time.monotonic()
            cutoff = time.time() * 1000 - settings['days'] * 86400_000
            rows = await asyncio.to_thread(self.candidates, owner, cutoff)
            for index in range(0, len(rows), PAGE):
                for _, cid in rows[index:index + PAGE]:
                    if await disconnected():
                        return {'archived': count}
                    try:
                        changed = await asyncio.to_thread(self.archive, owner, cid, cutoff, settings)
                    except (KeyError, LedgerConflictError):
                        continue
                    except HTTPException as exc:
                        if exc.status_code not in (404, 409):
                            log.warning('Skipping an unavailable auto-archive target', exc_info=True)
                        continue
                    except (OSError, ValueError, RuntimeError) as exc:
                        log.warning('Auto-archive skipped a target (%s)', type(exc).__name__)
                        continue
                    if changed is None:
                        return {'archived': count}
                    count += int(changed)
                    if count == PAGE:
                        return {'archived': count}
            return {'archived': count}
        finally:
            with self.gate:
                self.running.discard(owner)


def install_routes(router, service, user, body, converted):
    archive = InactiveArchives(service)

    @router.get('/inactive-archive')
    async def get_archive(request: Request):
        owner = user(request)
        try:
            value = await asyncio.to_thread(archive.settings, owner)
            return {**value, 'available': windows_idle_seconds() is not None}
        except Exception as error:
            raise converted(error) from None

    @router.put('/inactive-archive')
    async def set_archive(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(archive.settings, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.post('/inactive-archive/check')
    async def check_archive(request: Request):
        owner = user(request)
        try:
            return await archive.check(owner, request.is_disconnected)
        except Exception as error:
            raise converted(error) from None
