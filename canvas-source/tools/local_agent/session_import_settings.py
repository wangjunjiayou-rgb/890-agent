"""Settings entry points for the signed-in owner's external chat sessions."""
from contextlib import ExitStack
import os
from pathlib import Path
import re
import threading

from . import configuration_native, cowork_import_release, session_import_release, session_preview_release
from .cowork_snapshots import CoworkSnapshots
from .cowork_sources import CoworkSources, windows_roots
from .cowork_project_routes import source_routes
from .cowork_project_registration import CoworkProjectRegistration
from .manager import ManagerBusyError
from .scheduler import device_identity
from .session_import_jobs import ChatImportJobs
from .session_import_journal import SessionImportJournal
from .session_import_preview import SessionImportPreview
from .session_import_sources import SessionImportSources, _directories
from .workspace import WorkspaceConflict


PROVIDERS = {'claude-code': '.claude', 'cursor': '.cursor'}


def available(service):
    releases = (session_import_release.RELEASE, session_preview_release.RELEASE)
    if os.name != 'nt' or not all(releases):
        return False
    try:
        return all((service.root / release['path']).stat().st_size == release['size'] for release in releases)
    except OSError:
        return False


def sync_available(service,owner):
    if not available(service) or not callable(getattr(service,'chat_imports',None)):
        return False
    if getattr(service,'_chat_imports_closing',False):return False
    controller=getattr(service,'_chat_imports',{}).get(owner)
    return controller is None or controller.sync.available()


def cowork_available(service):
    return available(service) and cowork_import_release.supports(service.root, 'claude-cowork')


class ChatImports:
    def __init__(self, service, owner):
        self.service, self.owner = service, owner
        device = device_identity()['id']
        self.store = SessionImportSources(service, device_id=device)
        self.journal = SessionImportJournal(service.manager(owner).ledger, device)
        self.cowork_sources = CoworkSources(service, device_id=device)
        self.cowork_projects = CoworkProjectRegistration(service, owner, sources=self.cowork_sources)
        self.jobs = ChatImportJobs(service,owner,self.journal,self.store,
                                   cowork_sources=self.cowork_sources, cowork_snapshots=CoworkSnapshots(self.cowork_sources))
        self.preview = SessionImportPreview(service,owner,self.journal,self.store,self.jobs.stop)
        self._lock = threading.Lock()
        self._offers = {}
        from .session_import_sync_runner import ImportSyncRunner
        self.sync=ImportSyncRunner(self)
        self.jobs.start()
        self.sync.start()

    def _require_open(self):
        if self.jobs.stop.is_set():
            raise ManagerBusyError('聊天导入服务正在关闭。')

    @staticmethod
    def _root(provider):
        if provider not in PROVIDERS:
            raise ValueError('聊天来源无效。')
        return Path(configuration_native._profile_directory()) / PROVIDERS[provider] / 'projects'

    def _project(self, project_id):
        if project_id is not None and (not isinstance(project_id,str) or not re.fullmatch('[0-9a-f]{32}',project_id)):
            raise ValueError('请选择当前工作台项目。')
        self.service._project_for_start(self.service.project_store(self.owner),{},project_id)

    def _cowork_roots(self):
        if not cowork_available(self.service):
            return []
        locations = windows_roots(str(configuration_native._profile_directory()),
                                  os.environ.get('LOCALAPPDATA'), os.environ.get('APPDATA'))
        roots = []
        for location in locations:
            root = Path(location)
            try:
                with ExitStack() as pins:
                    _directories(pins, root / 'local-agent-mode-sessions')
            except (OSError, ValueError):
                continue
            roots.append(root)
        return roots

    def providers(self):
        self._require_open()
        result = []
        for provider in ('claude-code', 'claude-cowork', 'cursor'):
            if provider == 'claude-cowork':
                if self._cowork_roots():
                    result.append({'id':provider})
                continue
            root = self._root(provider)
            if root.is_dir():
                try:
                    with ExitStack() as pins:
                        _directories(pins,root)
                except (OSError, ValueError):
                    continue
                result.append({'id':provider})
        return {'providers':result}

    def cowork_routes(self, grant, items):
        metadata = self.cowork_sources.selection_metadata(self.owner, grant, items) if items else {}
        return source_routes(self.service.project_store(self.owner), metadata)

    def detect(self, provider, project_id):
        with self._lock:
            self._require_open()
            self.preview.close()
            if provider == 'claude-cowork' and project_id is not None:
                raise ValueError('Cowork 聊天按来源项目导入。')
            self._project(project_id)
            key = (provider,project_id)
            self._offers.pop(key,None)
            if provider == 'claude-cowork':
                roots = self._cowork_roots()
                if not roots:
                    raise ValueError('当前没有可导入的本机 Cowork 聊天来源。')
                grant = self.cowork_sources.authorize(self.owner, roots)['grant_id']
                preview = self.cowork_sources.discover(self.owner, grant, cancel_event=self.jobs.stop)
            else:
                grant = self.store.authorize(self.owner,provider,self._root(provider))['grant_id']
                discovery = self.store.discover_recent(self.owner,grant,self.journal)
                preview = self.preview.preview(provider,grant,discovery['items'],project_id)
                for count in ('pending_count', 'unavailable_count'):
                    preview[count] += discovery[count]
            items = [{k:item[k] for k in ('source_id','revision')} for item in preview['items']]
            self._require_open()
            detail = {}
            if provider == 'claude-cowork':
                routes, missing = self.cowork_routes(grant, items)
                detected = items
                candidates = {sid:path for sid,path in missing.items() if path is not None}
                plan, groups = self.cowork_projects.prepare(candidates,grant_id=grant,items=detected) if candidates else (None, [])
                new_ids = {key for group in groups for key in group['source_ids']}
                additions = [item for item in detected if item['source_id'] in new_ids]
                items = [item for item in items if item['source_id'] in routes]
                self._offers[key] = grant, items, routes, detected, plan, additions
                if groups:
                    detail.update(new_projects=[{'path':group['path'], 'chat_count':group['chat_count']} for group in groups],
                                  new_project_items=additions)
                if len(missing) > len(additions):
                    detail['unregistered_project_chats'] = len(missing) - len(additions)
            else:
                self._offers[key] = grant, items
            return {'grant_id':grant,'items':items,'pending_count':preview['pending_count'],
                    'unavailable_count':preview['unavailable_count'], **detail}

    def submit(self, provider, data):
        with self._lock:
            self._require_open()
            rid,grant,items,project_id = (data[k] for k in ('request_id','grant_id','items','project_id'))
            if not isinstance(rid,str) or not re.fullmatch('[0-9a-f]{32}',rid):
                raise ValueError('聊天导入请求标识无效。')
            routes = None
            try:
                self.journal.batch_scope(rid)
            except KeyError:
                self._project(project_id)
                offer = self._offers.get((provider,project_id))
                accept = data.get('accept_new_projects') is True
                if not offer or offer[0] != grant or (accept and (provider != 'claude-cowork' or not offer[5])):
                    raise WorkspaceConflict('来源或选择已变化，请重新检查要导入的聊天。') from None
                if items != (offer[1]+offer[5] if accept else offer[1]):
                    raise WorkspaceConflict('来源或选择已变化，请重新检查要导入的聊天。') from None
                if provider == 'claude-cowork':
                    if not cowork_available(self.service):
                        raise WorkspaceConflict('Cowork 导入引擎当前不可用。')
                    self.cowork_sources.check_authorization(self.owner, grant)
                    routes, missing = self.cowork_routes(grant, offer[1])
                    if missing or routes != offer[2]:
                        raise WorkspaceConflict('Cowork 来源所属项目已改变，请重新检查。')
                    if accept:
                        new_ids = [item['source_id'] for item in offer[5]]
                        routes.update({sid:{'unavailable':True} for sid in new_ids})
                        self.journal.require_idle()
                        result = self.cowork_projects.confirm(offer[4],grant_id=grant,items=offer[3])
                        failed = {sid for failure in result['failures'] for sid in failure['source_ids']}
                        added, _ = self.cowork_routes(grant,offer[5])
                        routes.update({sid:route for sid,route in added.items() if sid not in failed})
                else:
                    authority = self.store.check_authorization(self.owner,grant)
                    if authority['provider'] != provider or Path(authority['path']) != self._root(provider):
                        raise WorkspaceConflict('聊天来源授权已变化。')
            self.journal.start(rid,provider,grant,items,project_id=project_id,routes=routes)
            self.sync.state.remember_batch(rid)
            self.sync.wake()
            self.jobs.wake()
            return {'request_id':rid}

    def sync_state(self):
        self._require_open()
        if not self.sync.available():raise ManagerBusyError('导入同步当前不可用。')
        return self.sync.state.read()

    def save_sync(self,data):
        self.sync_state()
        state=self.sync.state.set_preferences(data['expected_revision'],**{k:v for k,v in data.items() if k!='expected_revision'})
        self.sync.wake()
        return state

    def close(self):
        self.sync.close()
        self.jobs.close()
        if not self._lock.acquire(timeout=30):
            raise ManagerBusyError('聊天来源检查尚未结束。')
        try:
            self.preview.close()
        finally:
            self._lock.release()
