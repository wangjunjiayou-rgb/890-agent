"""Owner/device import sync preferences and durable, single-owner scheduling.

No discovery, model, source-path access or background thread is started here.
The host closes its preview before finish(); accepted journal tasks retain their
existing worker and native owner leases independently of the sync switch.
"""
import json
import os
import re
import time
import uuid

from .ledger import _json,LedgerConflictError
from .owner_process_lease import _identity
from .workspace import WorkspaceConflict

INTERVAL_MS=12*60*60*1000
BUSY_RETRY_MS=60*1000
KINDS=frozenset(('SESSIONS','AGENTS_MD','CONFIG','SKILLS','PLUGINS','MCP_SERVER_CONFIG','SUBAGENTS','HOOKS','COMMANDS','MEMORY'))
SUPPORTED_TYPES=('SESSIONS',)
_PROVIDERS=frozenset(('claude-code','claude-cowork','cursor'))
_UNSET=object()

def _id(value):return isinstance(value,str) and re.fullmatch('[0-9a-f]{32}',value)

def _preferences(value):
    if value is None or value=='all':return value
    if not isinstance(value,dict) or not value or set(value)-KINDS:
        raise ValueError('同步内容类别无效。')
    if any(type(v) is not bool and v!='original' for v in value.values()):
        raise ValueError('同步类别必须使用开关或原选择。')
    if not any(v is True or v=='original' for v in value.values()):
        raise ValueError('请至少选择一种同步内容，或关闭同步。')
    return dict(value)

def _selection(value):
    if not isinstance(value,dict) or not value or set(value)-KINDS:
        raise ValueError('原导入选择的类别无效。')
    selected={}
    for kind,choice in value.items():
        if type(choice) is bool:selected[kind]=choice
        elif isinstance(choice,dict) and choice and all(isinstance(k,str) and re.fullmatch('[A-Za-z0-9_.:-]{1,128}',k) and type(v) is bool for k,v in choice.items()):
            selected[kind]=dict(choice)
        else:raise ValueError('原导入选择无效。')
    if not any(v if type(v) is bool else any(v.values()) for v in selected.values()):
        raise ValueError('没有已接收的导入内容。')
    return selected

class SessionImportSync:
    def __init__(self,service,owner,journal,*,clock_ms=None,writable=True):
        if journal.ledger is not service.manager(owner).ledger or not _id(journal.device):
            raise PermissionError('导入同步不属于当前用户或设备。')
        self.service,self.owner,self.journal=service,owner,journal
        self.ledger,self.device=journal.ledger,journal.device
        if type(writable) is not bool:raise ValueError('同步设置写入能力无效。')
        self.writable=writable
        self.clock=clock_ms or (lambda:time.time_ns()//1_000_000)
        self.server=_identity(os.getpid())
        if self.server is None:raise WorkspaceConflict('无法确认同步调度宿主。')
        with self.ledger._transaction() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS external_import_sync(
                device TEXT PRIMARY KEY, revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
                item_types TEXT, sources TEXT NOT NULL, last_started_ms INTEGER,
                next_due_ms INTEGER, lease TEXT, last_batch_rowid INTEGER NOT NULL DEFAULT 0)''')
            db.execute("INSERT OR IGNORE INTO external_import_sync VALUES (?,0,0,NULL,'[]',NULL,NULL,NULL,0)",(self.device,))

    def _read(self,db):
        row=dict(db.execute('SELECT * FROM external_import_sync WHERE device=?',(self.device,)).fetchone())
        for key in ('item_types','sources','lease'):
            if row[key] is not None:row[key]=json.loads(row[key])
        # Reconcile accepted receipts in the same SQLite transaction. This also
        # upgrades pre-sync journals and closes a crash before remember_batch.
        batches=db.execute('SELECT rowid,provider,project_id,grant_id FROM external_chat_batches WHERE device=? AND rowid>? ORDER BY rowid',
            (self.device,row['last_batch_rowid'])).fetchall()
        changed=False
        for batch in batches:
            changed=self._merge_source(row,batch['provider'],batch['project_id'],{'SESSIONS':True},batch['grant_id']) or changed
            row['last_batch_rowid']=batch['rowid']
        if batches:
            if changed:row['revision']+=1
            self._anchor(row)
            db.execute('UPDATE external_import_sync SET revision=?,sources=?,last_started_ms=?,next_due_ms=?,last_batch_rowid=? WHERE device=?',
                (row['revision'],_json(row['sources']),row['last_started_ms'],row['next_due_ms'],row['last_batch_rowid'],self.device))
        return row

    def _public(self,row):
        return dict(revision=row['revision'],writable=self.writable,enabled=bool(row['enabled']),item_types=row['item_types'],
            sources=[{k:s[k] for k in ('provider','project_id','selection')} for s in row['sources']],last_sync_started_at_ms=row['last_started_ms'],
            next_sync_at_ms=row['next_due_ms'] if row['enabled'] and row['sources'] else None,
            phase='submitted' if row['lease'] and row['lease']['requests'] else 'preview' if row['lease'] else 'idle',
            supported_types=list(SUPPORTED_TYPES))

    def read(self):
        with self.ledger._transaction() as db:return self._public(self._read(db))

    def set_preferences(self,expected_revision,*,enabled=_UNSET,item_types=_UNSET):
        if not self.writable:raise PermissionError('当前同步设置只读。')
        if (type(expected_revision) is not int or expected_revision<0
                or enabled is not _UNSET and type(enabled) is not bool
                or enabled is _UNSET and item_types is _UNSET):
            raise ValueError('同步设置版本或开关无效。')
        if item_types is not _UNSET:item_types=_preferences(item_types)
        with self.ledger._transaction() as db:
            row=self._read(db)
            if row['revision']!=expected_revision:raise LedgerConflictError('同步设置已在另一个窗口改变，请刷新后重试。')
            if enabled is _UNSET:enabled=bool(row['enabled'])
            if item_types is _UNSET:item_types=row['item_types']
            if bool(row['enabled'])==enabled and row['item_types']==item_types:return self._public(row)
            row.update(enabled=int(enabled),item_types=item_types,revision=expected_revision+1)
            self._anchor(row)
            db.execute('UPDATE external_import_sync SET revision=?,enabled=?,item_types=?,last_started_ms=?,next_due_ms=? WHERE device=?',
                (row['revision'],row['enabled'],_json(item_types) if item_types is not None else None,row['last_started_ms'],row['next_due_ms'],self.device))
            return self._public(row)

    def _anchor(self,row):
        if row['enabled'] and row['sources'] and row['last_started_ms'] is None:
            row['last_started_ms']=self.clock();row['next_due_ms']=row['last_started_ms']+INTERVAL_MS

    def remember_batch(self,request_id):
        """Remember a real confirmed chat batch, even if native work has not completed."""
        self.journal.batch_scope(request_id)
        return self.read()

    @staticmethod
    def _merge_source(row,provider,project_id,selection,grant_id):
        sources=row['sources']
        current=next((s for s in sources if (s['provider'],s['project_id'])==(provider,project_id)),None)
        if current is None:
            sources.append(dict(provider=provider,project_id=project_id,selection=selection,grant_id=grant_id))
            return True
        merged=dict(selection)
        for kind,old in current['selection'].items():
            merged[kind]={**merged[kind],**old} if isinstance(old,dict) and isinstance(merged.get(kind),dict) else old
        new_grant=grant_id or current.get('grant_id')
        if merged==current['selection'] and new_grant==current.get('grant_id'):return False
        current.update(selection=merged,grant_id=new_grant)
        return True

    def remember_accepted(self,provider,project_id,selection,*,grant_id=None):
        """Host-only hook after an actual import API accepts the original selection.

        Project-category adapters may stage their original choices here; only
        SUPPORTED_TYPES have an automatic submission path in this version.
        """
        if provider not in _PROVIDERS or project_id is not None and not _id(project_id):
            raise ValueError('同步来源或已登记目的项目无效。')
        selection=_selection(selection)
        if grant_id is not None and not _id(grant_id) or selection.get('SESSIONS') and not _id(grant_id):
            raise ValueError('聊天同步缺少原受理时的来源授权。')
        with self.ledger._transaction() as db:
            row=self._read(db)
            if not self._merge_source(row,provider,project_id,selection,grant_id):return self._public(row)
            row['revision']+=1;self._anchor(row)
            db.execute('UPDATE external_import_sync SET revision=?,sources=?,last_started_ms=?,next_due_ms=? WHERE device=?',
                (row['revision'],_json(row['sources']),row['last_started_ms'],row['next_due_ms'],self.device))
            return self._public(row)

    @staticmethod
    def _effective(row):
        effective=[]
        for source in row['sources']:
            selected={};preferences=row['item_types']
            for kind in SUPPORTED_TYPES:
                pref='original' if preferences is None else True if preferences=='all' else preferences.get(kind,False)
                value=source['selection'].get(kind,False) if pref=='original' else pref
                if value if type(value) is bool else any(value.values()):selected[kind]=value
            if selected and _id(source.get('grant_id')):effective.append({**source,'selection':selected})
        return effective

    def _lease(self,row,lease):
        current=row['lease']
        if (not isinstance(lease,dict) or not current or current['id']!=lease.get('id')
                or current['server']!=self.server or lease.get('device')!=self.device):
            raise WorkspaceConflict('同步调度租约已改变。')
        return current

    def claim_due(self,*,busy=False):
        """Claim a due read-only discovery, never start a model or import here."""
        now=self.clock()
        with self.ledger._transaction() as db:
            row=self._read(db);prior=row['lease']
            if prior:
                if _identity(prior['server']['pid'])==prior['server']:return None
                # A dead preview has no effects. A recorded admission is already
                # in the same journal transaction and must not be submitted again.
                if prior['requests']:
                    for rid in prior['requests']:
                        if not db.execute('SELECT 1 FROM external_chat_batches WHERE device=? AND request_id=?',(self.device,rid)).fetchone():
                            raise WorkspaceConflict('同步提交回执缺失，保留调度占用。')
                    db.execute('UPDATE external_import_sync SET lease=NULL,last_started_ms=?,next_due_ms=? WHERE device=?',
                        (prior['started_ms'],prior['started_ms']+INTERVAL_MS,self.device))
                    return None
                db.execute('UPDATE external_import_sync SET lease=NULL WHERE device=?',(self.device,));row['lease']=None
            if not row['enabled'] or not row['sources'] or row['next_due_ms'] is None or now<row['next_due_ms']:return None
            if busy or db.execute("SELECT 1 FROM external_chat_operations WHERE device=? AND state IN ('ready','submitted','accepted','received') LIMIT 1",(self.device,)).fetchone():
                db.execute('UPDATE external_import_sync SET next_due_ms=? WHERE device=?',(now+BUSY_RETRY_MS,self.device));return None
            sources=self._effective(row)
            if not sources:
                db.execute('UPDATE external_import_sync SET last_started_ms=?,next_due_ms=? WHERE device=?',(now,now+INTERVAL_MS,self.device));return None
            lease=dict(id=uuid.uuid4().hex,device=self.device,server=self.server,revision=row['revision'],
                started_ms=now,sources=sources,requests=[])
            db.execute('UPDATE external_import_sync SET lease=? WHERE device=?',(_json(lease),self.device))
            return json.loads(_json(lease))

    def _admit(self,db,lease,request_id,provider,project_id,grant_id):
        row=self._read(db);current=self._lease(row,lease)
        if not row['enabled'] or row['revision']!=current['revision']:
            raise WorkspaceConflict('自动同步已关闭或选择已改变，未准入新的导入。')
        source=next((s for s in current['sources'] if (s['provider'],s['project_id'])==(provider,project_id)),None)
        if source is None or source['selection'].get('SESSIONS') is not True:
            raise PermissionError('此来源的聊天未被选中自动同步。')
        if source['grant_id']!=grant_id:
            raise PermissionError('自动同步不能替换原来源授权。')
        current['requests'].append(request_id)
        db.execute('UPDATE external_import_sync SET lease=? WHERE device=?',(_json(current),self.device))

    def admit_chat_batch(self,lease,request_id,provider,grant_id,items,project_id,*,routes=None):
        """After current real detect, linearize enable check and durable acceptance."""
        return self.journal.start(request_id,provider,grant_id,items,project_id=project_id,routes=routes,
            _admission=lambda db:self._admit(db,lease,request_id,provider,project_id,grant_id))

    def finish(self,lease,outcome):
        """Call only after preview resources close; never cancels accepted journal work."""
        if outcome not in ('synced','unchanged','busy','disabled','failed'):
            raise ValueError('同步调度结果无效。')
        with self.ledger._transaction() as db:
            row=self._read(db);current=self._lease(row,lease);now=self.clock()
            if outcome=='busy':due=now+BUSY_RETRY_MS;last=row['last_started_ms']
            elif outcome in ('synced','unchanged'):
                last=current['started_ms'];due=last+INTERVAL_MS
            elif outcome=='failed':last=row['last_started_ms'];due=now+INTERVAL_MS
            else:last=row['last_started_ms'];due=row['next_due_ms']
            db.execute('UPDATE external_import_sync SET lease=NULL,last_started_ms=?,next_due_ms=? WHERE device=?',(last,due,self.device))
            return self._public(self._read(db))
