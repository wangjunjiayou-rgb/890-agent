"""Read-only source previews without captured execution, native threads or persistent transcript copies."""
from contextlib import ExitStack
import hashlib
import io
import json
import os
from pathlib import Path
import re
import tempfile
import threading
import uuid

from . import configuration_execution, session_preview_release
from .artifact_access import file_identity, open_registered_file
from .session_import_publication import _load
from .session_import_sources import SessionImportSources, _capture, _directories
from .transport import StdioJsonRpcTransport,TransportStartError
from .workspace import WorkspaceConflict


class SessionImportPreview:
    def __init__(self, service, owner, journal, source_store, stop):
        if (type(source_store) is not SessionImportSources or source_store.service is not service
                or journal.ledger is not service.manager(owner).ledger):
            raise ValueError('聊天预览不属于当前用户。')
        self.service,self.owner,self.journal,self.sources,self.stop=service,owner,journal,source_store,stop
        self._lock=threading.RLock()
        self._process=None
        self._retained=[]

    def close(self):
        with self._lock:
            if self._process is not None:
                self._process.close()
                self._process=None
            while self._retained:
                self._retained[-1].close()
                self._retained.pop()

    def _check(self,grant):
        if self.stop.is_set():
            raise WorkspaceConflict('聊天预览正在结束。')
        self.sources.check_authorization(self.owner,grant)

    def _ledger(self,provider,source_id,project_id):
        manager=self.service.manager(self.owner)
        cid=manager.ledger.imported_conversation_for_source(provider,source_id)
        if cid is None:
            return None
        binding=manager.ledger.get_conversation_import(cid)
        document=_load(self.service,self.owner,cid)
        if document is None or (document.get('local_project') or {}).get('id')!=project_id:
            raise WorkspaceConflict('导入聊天的项目已改变。')
        record=configuration_execution.validate_record(binding['captured_configuration'])
        context=record['source_context']
        home=Path(record['reference']['code_home'])
        if (context['owner']!=self.owner or context['conversation_id']!=cid
                or home!=manager._runtime_home(cid,'captured:'+record['reference']['fingerprint'])):
            raise WorkspaceConflict('导入历史不属于当前用户。')
        path=home/'external_agent_session_imports.json'
        # Copy only the small mapping ledger, not the conversation. Release its read
        # handle before native parsing so preview cannot hold up a later import writer.
        with ExitStack() as held,io.BytesIO() as raw:
            _capture(path,held,raw)
            return raw.getvalue()

    def preview(self,provider,grant,items,project_id):
        """Return exact current candidates; callers still revalidate in the actual import path."""
        if provider not in ('claude-code','cursor') or not isinstance(items,list):
            raise ValueError('聊天来源无效。')
        project=self.service._project_for_start(self.service.project_store(self.owner),{},project_id)
        destination=self.service._conversation_workdir({},project)
        pending={op['source_key'] for batch in self.journal.history() if batch['provider']==provider
                 for op in batch['operations'] if op['state'] in ('ready','submitted','accepted','unknown','received','unpublished')}
        result={'items':[],'unavailable_count':0,'pending_count':0}
        release=session_preview_release.RELEASE
        if os.name!='nt' or not release:
            raise RuntimeError('聊天只读预览组件尚未就绪。')
        with ExitStack() as outer:
            self._check(grant)
            _directories(outer,Path(destination))
            executable=self.service.root/release['path']
            capture=_capture(executable,outer)
            if capture['sha256']!=release['sha256'] or capture['size']!=release['size']:
                raise RuntimeError('聊天只读预览组件校验失败。')
            base=self.service.directory(self.owner)/'desktop/session-import-preview'
            _directories(outer,base,create=True)
            for start in range(0,len(items),256):
                self._check(grant)
                with ExitStack() as pins:
                    temporary=pins.enter_context(tempfile.TemporaryDirectory(prefix='read-',dir=base))
                    selected=[]; offered={}; scope=None
                    capture_source=pins.enter_context(self.sources.preview_scope(self.owner,grant))
                    for item in items[start:start+256]:
                        if (not isinstance(item,dict) or not all(isinstance(item.get(key),str)
                                and re.fullmatch('[0-9a-f]{64}',item[key]) for key in ('source_id','revision'))):
                            raise ValueError('聊天来源或版本标识无效。')
                        if item['source_id'] in pending:
                            result['pending_count']+=1
                            continue
                        if self.stop.is_set():
                            raise WorkspaceConflict('聊天预览正在结束。')
                        try:
                            source=capture_source(item['source_id'],item['revision'])
                            if source['provider']!=provider:
                                raise PermissionError('聊天来源与所选应用不一致。')
                            ledger_raw=self._ledger(provider,item['source_id'],project_id)
                            ledger=None
                            if ledger_raw is not None:
                                ledger_path=Path(temporary)/(uuid.uuid4().hex+'.json')
                                ledger_path.write_bytes(ledger_raw)
                                pins.enter_context(open_registered_file(ledger_path,file_identity(ledger_path.stat())))
                                ledger=dict(path=str(ledger_path),sha256=hashlib.sha256(ledger_raw).hexdigest(),size=len(ledger_raw))
                            selected.append(dict(source_id=item['source_id'],provider=provider,
                                snapshot={key:source[key] for key in ('path','sha256','size')},
                                source_key=source['source_key'],ledger=ledger))
                            offered[item['source_id']]={key:item[key] for key in ('source_id','revision')}
                            scope=source['owner_scope']
                        except (OSError,ValueError,WorkspaceConflict):
                            result['unavailable_count']+=1
                    if not selected:
                        continue
                    directory=Path(temporary)
                    descriptor=dict(schema_version=1,purpose='session_preview',owner_scope=scope,
                        operation_id=uuid.uuid4().hex,candidate_sha256=release['sha256'],
                        accepted_cwd=str(destination),items=selected)
                    raw=json.dumps(descriptor,sort_keys=True,separators=(',',':')).encode()
                    path=directory/'descriptor.json';path.write_bytes(raw)
                    pins.enter_context(open_registered_file(path,file_identity(path.stat())))
                    digest=hashlib.sha256(raw).hexdigest()
                    env={key:os.environ[key] for key in ('SYSTEMROOT','WINDIR','SYSTEMDRIVE') if key in os.environ}
                    env.update(HOME=temporary,USERPROFILE=temporary,APPDATA=temporary,LOCALAPPDATA=temporary,TEMP=temporary,TMP=temporary)
                    with self._lock:
                        self._check(grant)
                        if self._process is not None or self._retained:
                            raise WorkspaceConflict('聊天预览仍在进行。')
                        try:
                            self._process=StdioJsonRpcTransport([str(executable),str(path),digest],cwd=temporary,env=env)
                        except TransportStartError as error:
                            self._process=error.cleanup_transport
                            try:
                                self.close()
                            except BaseException:
                                self._retained.extend((outer.pop_all(),pins.pop_all()))
                                raise
                            raise
                        process=self._process
                    try:
                        ack=process.request('initialize',{},timeout=10)
                        expected={'version':1,'operationId':descriptor['operation_id'],'descriptorSha256':digest}
                        if ack.get('workbenchSessionPreview')!=expected:
                            raise RuntimeError('聊天只读预览组件身份不匹配。')
                        reply=process.request('preview',{},timeout=60)
                        self._check(grant)
                        if set(reply)!={'items'} or len(reply['items'])!=len(selected):
                            raise RuntimeError('聊天只读预览结果无效。')
                        seen=set()
                        for row in reply['items']:
                            key=row.get('source_id')
                            if key not in offered or key in seen:
                                raise RuntimeError('聊天只读预览结果不属于当前来源。')
                            seen.add(key)
                            if row.get('unavailable'):
                                result['unavailable_count']+=1
                            elif row.get('eligible'):
                                result['items'].append({**offered[key],'title':row.get('title'),'target':row.get('target')})
                    finally:
                        try:
                            self.close()
                        except BaseException:
                            self._retained.extend((outer.pop_all(),pins.pop_all()))
                            raise
            self._check(grant)
        return result
