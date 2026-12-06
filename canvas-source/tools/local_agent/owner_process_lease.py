"""Durable ownership of named process Jobs; no PID-based process termination."""
from contextlib import contextmanager, closing
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
from uuid import uuid4

from .plugins import _plain
from .side_conversation_policy import USER_SIDE_PURPOSES
from .workspace import WorkspaceConflict

_TOKEN = object()
_LOCK = threading.RLock()
_STORES = {}
_ID = re.compile('[0-9a-f]{32}')
_HOST_OWNER = ('lease_id', 'operation_id', 'conversation_id', 'owner_instance_id')


def _identity(pid):
    """Read exact process creation identity; access denied stays unknown."""
    if os.name != 'nt':
        raise WorkspaceConflict('独立助手进程恢复需要本机 Windows Job 支持。')
    from ctypes import wintypes
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    api.OpenProcess.restype = wintypes.HANDLE
    api.GetProcessTimes.argtypes = [wintypes.HANDLE, *[ctypes.POINTER(wintypes.FILETIME)] * 4]
    api.GetProcessTimes.restype = wintypes.BOOL
    api.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    api.WaitForSingleObject.restype = wintypes.DWORD
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    api.CloseHandle.restype = wintypes.BOOL
    handle = api.OpenProcess(0x100000 | 0x1000, False, pid)  # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
    if not handle:
        if ctypes.get_last_error() == 87:
            return None
        raise WorkspaceConflict('无法确认原宿主进程身份，继续保留占用。')
    try:
        state = api.WaitForSingleObject(handle, 0)
        if state == 0:
            return None
        if state != 258:  # WAIT_TIMEOUT is the only confirmed live result.
            raise WorkspaceConflict('无法确认原宿主进程是否已经退出。')
        values = [wintypes.FILETIME() for _ in range(4)]
        if not api.GetProcessTimes(handle, *(ctypes.byref(value) for value in values)):
            raise WorkspaceConflict('无法确认原宿主进程创建身份。')
        created = values[0].dwLowDateTime | values[0].dwHighDateTime << 32
        return dict(pid=pid, created=str(created))
    finally:
        if not api.CloseHandle(handle):
            raise WorkspaceConflict('原宿主进程查询句柄未正常关闭。')


def _job_absent(name):
    from ctypes import wintypes
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.OpenJobObjectW.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR]
    api.OpenJobObjectW.restype = wintypes.HANDLE
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    api.CloseHandle.restype = wintypes.BOOL
    handle = api.OpenJobObjectW(0x0004, False, name)  # JOB_OBJECT_QUERY only
    if handle:
        if not api.CloseHandle(handle):
            raise WorkspaceConflict('原进程组查询句柄未正常关闭。')
        return False
    if ctypes.get_last_error() == 2:  # ERROR_FILE_NOT_FOUND; never treat denied as gone.
        return True
    raise WorkspaceConflict('无法确认原进程组是否已退出，继续保留占用。')


def resume_owned_process(process):
    """Resume the one initial thread only after suspended spawn was assigned."""
    from ctypes import wintypes
    class ThreadEntry(ctypes.Structure):
        _fields_ = [('size', wintypes.DWORD), ('usage', wintypes.DWORD),
                   ('thread', wintypes.DWORD), ('process', wintypes.DWORD),
                   ('base_priority', wintypes.LONG), ('delta_priority', wintypes.LONG),
                   ('flags', wintypes.DWORD)]
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    api.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    for name in ('Thread32First', 'Thread32Next'):
        function = getattr(api, name)
        function.argtypes = [wintypes.HANDLE, ctypes.POINTER(ThreadEntry)]
        function.restype = wintypes.BOOL
    api.OpenThread.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    api.OpenThread.restype = wintypes.HANDLE
    api.GetProcessIdOfThread.argtypes = [wintypes.HANDLE]
    api.GetProcessIdOfThread.restype = wintypes.DWORD
    api.ResumeThread.argtypes = [wintypes.HANDLE]
    api.ResumeThread.restype = wintypes.DWORD
    api.CloseHandle.argtypes = [wintypes.HANDLE]
    api.CloseHandle.restype = wintypes.BOOL
    snapshot = api.CreateToolhelp32Snapshot(0x0004, 0)  # TH32CS_SNAPTHREAD
    if snapshot == ctypes.c_void_p(-1).value:
        raise WorkspaceConflict('无法核对受管进程的初始线程。')
    try:
        entry, threads = ThreadEntry(), []
        entry.size = ctypes.sizeof(entry)
        present = api.Thread32First(snapshot, ctypes.byref(entry))
        while present:
            if entry.process == process.pid:
                threads.append(entry.thread)
            entry.size = ctypes.sizeof(entry)
            present = api.Thread32Next(snapshot, ctypes.byref(entry))
        if ctypes.get_last_error() != 18 or len(threads) != 1:  # ERROR_NO_MORE_FILES
            raise WorkspaceConflict('受管进程的初始线程身份不确定。')
    finally:
        if not api.CloseHandle(snapshot):
            raise WorkspaceConflict('线程枚举句柄未正常释放。')
    handle = api.OpenThread(0x0002 | 0x0800, False, threads[0])  # SUSPEND_RESUME | QUERY_LIMITED_INFORMATION
    if not handle:
        raise WorkspaceConflict('无法取得受管进程的初始线程。')
    try:
        # Popen retains the original process handle. A signaled/foreign process
        # cannot pass this check by reusing its numeric PID.
        if process.poll() is not None or api.GetProcessIdOfThread(handle) != process.pid:
            raise WorkspaceConflict('受管进程在恢复前已经改变。')
        if api.ResumeThread(handle) != 1:
            raise WorkspaceConflict('受管进程初始线程恢复结果未知。')
    finally:
        if not api.CloseHandle(handle):
            raise WorkspaceConflict('受管进程线程句柄未正常释放。')


class OwnerProcessStore:
    def __init__(self, directory):
        self.directory = _plain(Path(directory))
        self.path = self.directory / 'owner-processes.sqlite3'
        if self.path.exists():
            _plain(self.path)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, timeout=5, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=FULL;
            BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS leases(
                id TEXT PRIMARY KEY, cid TEXT NOT NULL, operation TEXT NOT NULL,
                phase TEXT NOT NULL, data TEXT NOT NULL);
            DROP INDEX IF EXISTS retained_owner_cid;
            CREATE UNIQUE INDEX retained_owner_cid ON leases(cid)
                WHERE phase != 'released' AND coalesce(json_extract(data, '$.kind'), '') NOT IN
                    ('parent_session', 'user_side_chat', 'attached_side_create', 'attached_side_resume');
            DROP INDEX IF EXISTS retained_user_side_operation;
            CREATE UNIQUE INDEX retained_user_side_operation ON leases(cid, operation)
                WHERE phase != 'released' AND json_extract(data, '$.kind') IN
                    ('user_side_chat', 'attached_side_create', 'attached_side_resume');
            CREATE UNIQUE INDEX IF NOT EXISTS retained_parent_cid ON leases(cid)
                WHERE phase != 'released' AND json_extract(data, '$.kind') = 'parent_session';
            COMMIT;
        """)
        self.db.commit()

    @contextmanager
    def transaction(self):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                yield self.db
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise

    def reserve(self, cid, operation, instance, lease_id, *, kind):
        if (any(not isinstance(value, str) or not _ID.fullmatch(value)
                for value in (cid, operation, instance, lease_id))
                or kind not in USER_SIDE_PURPOSES | {'environment_assistant', 'collaboration_root', 'parent_session', 'session_import'}):
            raise WorkspaceConflict('独立执行进程租约身份无效。')
        directory = self.directory.stat()
        scope = hashlib.sha256(str(self.directory).casefold().encode()).hexdigest()[:16]
        value = dict(schema_version=1, conversation_id=cid, operation_id=operation,
            owner_instance_id=instance, lease_id=lease_id, kind=kind,
            owner_directory=str(self.directory), owner_identity=[directory.st_dev, directory.st_ino],
            server=_identity(os.getpid()), job_name='Local\\890.owner.' + scope + '.' + lease_id,
            host_resources_pending=[])
        if value['server'] is None:
            raise WorkspaceConflict('当前宿主进程身份不可用。')
        with self.transaction() as db:
            if db.execute('SELECT 1 FROM leases WHERE id=?', (lease_id,)).fetchone():
                raise WorkspaceConflict('此聊天仍有未核实的进程租约。')
            rows = db.execute('SELECT id FROM leases WHERE cid=? AND phase!=?', (cid, 'released')).fetchall()
            if rows:
                prior = [self.read(row['id']) for row in rows]
                kinds = {kind, *(item['kind'] for item in prior)}
                users = not kinds.isdisjoint(USER_SIDE_PURPOSES)
                compatible = (kinds <= USER_SIDE_PURPOSES | {'parent_session'}
                    and sum(item['kind'] == 'parent_session' for item in [*prior, value]) <= 1
                    and all(item['operation_id'] != operation for item in prior)) if users else (
                    len(prior) == 1 and kinds == {'parent_session', 'environment_assistant'})
                if (not compatible or any(item['phase'] not in {'prepared', 'assigned'}
                        or any(item[key] != value[key] for key in
                            ('owner_instance_id', 'server', 'owner_directory', 'owner_identity')) for item in prior)):
                    raise WorkspaceConflict('此聊天仍有不兼容或未核实的进程租约。')
            db.execute('INSERT INTO leases VALUES(?,?,?,?,?)', (lease_id, cid, operation,
                'prepared', json.dumps(value, sort_keys=True, separators=(',', ':'))))
        return OwnerProcessLease(_TOKEN, self, lease_id)

    def read(self, lease_id):
        with self.lock:
            row = self.db.execute('SELECT * FROM leases WHERE id=?', (lease_id,)).fetchone()
            if row is None:
                raise WorkspaceConflict('独立执行进程租约不存在。')
            value = json.loads(row['data'])
            details = _plain(self.directory).stat()
            if (value['owner_directory'] != str(self.directory)
                    or value['owner_identity'] != [details.st_dev, details.st_ino]
                    or (value['lease_id'], value['conversation_id'], value['operation_id'])
                       != (row['id'], row['cid'], row['operation'])):
                raise WorkspaceConflict('独立执行进程租约归属已改变。')
            return {**value, 'phase': row['phase']}

    def transition(self, lease_id, before, after):
        with self.transaction() as db:
            value = self.read(lease_id)
            if value['phase'] == after:
                return value
            if value['phase'] not in before:
                raise WorkspaceConflict('独立执行进程状态未得到确认。')
            db.execute('UPDATE leases SET phase=? WHERE id=?', (after, lease_id))
            return {**value, 'phase': after}

    def verify_recovery(self, lease_id):
        """Read-only OS proof then journal CAS; never kill by a PID or recreate."""
        value = self.read(lease_id)
        if value['phase'] == 'released':
            return value
        if _identity(value['server']['pid']) == value['server']:
            raise WorkspaceConflict('原宿主仍持有执行租约，请在原实例关闭助手。')
        if value['phase'] == 'creating':
            raise WorkspaceConflict('原进程的分组登记结果未知，不能推测已经退出。')
        if not _job_absent(value['job_name']):
            raise WorkspaceConflict('原进程组尚未完全退出，继续保留占用。')
        if value['host_resources_pending']:
            raise WorkspaceConflict('原宿主工具资源尚未核实，继续保留占用。')
        if value['phase'] not in ('prepared', 'assigned', 'closed'):
            raise WorkspaceConflict('原进程租约状态无法核实。')
        with self.transaction() as db:
            if self.read(lease_id) != value:
                raise WorkspaceConflict('核实期间进程租约已变化，继续保留占用。')
            db.execute('UPDATE leases SET phase=? WHERE id=?', ('closed', lease_id))
            return {**value, 'phase': 'closed'}

    def release_retained_parent(self, observation):
        """Recover only proven parents and their exact registered resources."""
        data = observation['data']
        value = self.read(data['lease_id'])
        if (value['kind'] != 'parent_session'
                or (value['conversation_id'], value['operation_id'], value['owner_instance_id']) !=
                   (observation['cid'], data['operation_id'], observation['instance'])):
            raise WorkspaceConflict('原父会话的租约或私有资源归属尚未核实。')
        resources = value.get('private_capsules', {})
        if type(resources) is not dict:
            raise WorkspaceConflict('原父会话的私有资源记录格式未能核实。')
        if resources:
            proof = data.get('parent_capsule_binding')
            if (not isinstance(proof, dict) or proof != value.get('parent_capsule_binding')
                    or value['phase'] not in ('prepared', 'assigned', 'closed', 'released')):
                raise WorkspaceConflict('原父会话的私有资源记录或进程退出尚未核实。')
            reason = 'owned_resources_recovered'
        elif value['phase'] == 'released':
            reason = 'already_released'
        elif (value['phase'] == 'prepared' and observation['state'] == 'prepared'
                and data.get('root_status') == 'idle' and data.get('root_turn_id') is None
                and data.get('children') == {} and data.get('requests') == [] and data.get('tools') == {}
                and data.get('observation_complete') is False):
            # RootOwner persists starting before any launcher/native start. A
            # prepared observation with no resource registrations never did so.
            reason = 'never_started'
        else:
            raise WorkspaceConflict('已派发父会话的私有资源尚待核实，继续保留恢复占用。')
        if _identity(value['server']['pid']) == value['server']:
            raise WorkspaceConflict('原父会话宿主仍在运行，未释放它的占用。')
        if not _job_absent(value['job_name']):
            raise WorkspaceConflict('原父会话进程组尚未完全退出。')
        if value['host_resources_pending']:
            value = self._recover_parent_hosts(value)
        if resources:
            from .owner_capsule_recovery import recover
            verified = self.verify_recovery(value['lease_id'])
            if verified != {**value, 'phase': verified['phase']}:
                raise WorkspaceConflict('核实期间父会话租约已改变，继续保留占用。')
            recover(self, value['lease_id'], proof)
            recovered = self.read(value['lease_id'])
            if ({k: v for k, v in recovered.items() if k != 'private_capsules'} !=
                    {k: v for k, v in verified.items() if k != 'private_capsules'}):
                raise WorkspaceConflict('私有资源清理期间父会话归属已改变。')
            value = recovered
        with self.transaction() as db:
            if self.read(value['lease_id']) != value:
                raise WorkspaceConflict('核实期间父会话租约已改变，继续保留占用。')
            if value['phase'] in ('prepared', 'closed'):
                # One transaction avoids an unproven intermediate closed state
                # if this recovery itself is interrupted by a second restart.
                db.execute('UPDATE leases SET phase=? WHERE id=?', ('released', value['lease_id']))
        return {'lease_id': value['lease_id'], 'reason': reason}

    def _recover_parent_hosts(self, value):
        """Only exact dead-host stdio Jobs; no process lookup or termination."""
        records = value.get('host_resources')
        pending = value['host_resources_pending']
        if (value['kind'] != 'parent_session' or type(records) is not dict
                or type(pending) is not list or len(pending) != len(set(pending))):
            raise WorkspaceConflict('原宿主工具没有可核实的独立进程记录。')
        updated = dict(records)
        for identity in pending:
            record = records.get(identity)
            if (not isinstance(identity, str) or not _ID.fullmatch(identity)
                    or not isinstance(record, dict) or record.get('resource_id') != identity
                    or record.get('version') != 1 or record.get('transport') not in ('stdio', 'http')
                    or any(record.get(key) != value[key] for key in _HOST_OWNER)
                    or record.get('server') != value['server']):
                raise WorkspaceConflict('原宿主工具身份或归属尚未核实。')
            phase = record.get('phase')
            if record['transport'] == 'http':
                if (record.get('job_name') is not None or record.get('process') is not None
                        or phase not in ('prepared', 'closed')):
                    raise WorkspaceConflict('原 HTTP 工具请求结果未知，不能通过本机进程退出推断完成。')
            else:
                expected = value['job_name'] + '.host.' + identity
                if record.get('job_name') != expected or not _job_absent(expected):
                    raise WorkspaceConflict('原宿主工具进程组尚未核实退出。')
                if phase == 'prepared' and record.get('process') is not None:
                    raise WorkspaceConflict('未启动宿主工具记录包含不一致的进程身份。')
                if phase == 'creating':
                    process = record.get('process')
                    if (not isinstance(process, dict) or set(process) != {'pid', 'created'}
                            or type(process['pid']) is not int or process['pid'] <= 0
                            or not isinstance(process['created'], str) or not process['created']
                            or _identity(process['pid']) == process):
                        raise WorkspaceConflict('原宿主工具分组结果未知，继续保留占用。')
                elif phase not in ('prepared', 'assigned', 'closed'):
                    raise WorkspaceConflict('原宿主工具退出阶段尚未核实。')
            updated[identity] = {**record, 'phase': 'closed', 'recovered_after_host_exit': True}
        with self.transaction() as db:
            if self.read(value['lease_id']) != value:
                raise WorkspaceConflict('核实期间宿主工具租约已改变。')
            result = {**value, 'host_resources': updated, 'host_resources_pending': []}
            stored = dict(result); stored.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?',
                (json.dumps(stored, sort_keys=True, separators=(',', ':')), value['lease_id']))
            return result

    def release_recovered(self, lease_id, *, conversation_id, operation_id, owner_instance_id, proof):
        """Release only the exact dead environment owner; repeatable after a crash."""
        with self.lock:
            value = self.read(lease_id)
            if (value['kind'] not in USER_SIDE_PURPOSES | {'environment_assistant', 'session_import'} or
                    (value['conversation_id'], value['operation_id'], value['owner_instance_id']) !=
                    (conversation_id, operation_id, owner_instance_id)):
                raise WorkspaceConflict('待清理助手与进程租约不匹配。')
            verified = self.verify_recovery(lease_id)
            if verified != {**value, 'phase': verified['phase']} or verified['host_resources_pending']:
                raise WorkspaceConflict('待清理进程租约已变化，继续保留占用。')
            if self.read(lease_id) != verified:
                raise WorkspaceConflict('核实后的进程租约已变化，继续保留占用。')
            from .owner_capsule_recovery import recover
            recover(self, lease_id, proof)
            recovered = self.read(lease_id)
            if {k: v for k, v in recovered.items() if k != 'private_capsules'} != {k: v for k, v in verified.items() if k != 'private_capsules'}:
                raise WorkspaceConflict('资源清理期间进程租约已变化，继续保留占用。')
            verified = recovered
            with self.transaction() as db:
                if self.read(lease_id) != verified or verified['phase'] not in ('closed', 'released'):
                    raise WorkspaceConflict('已核实进程租约已变化，继续保留占用。')
                db.execute('UPDATE leases SET phase=? WHERE id=?', ('released', lease_id))
                return {**verified, 'phase': 'released'}

    def host_resource(self, lease_id, identity, *, closed):
        if not isinstance(identity, str) or not _ID.fullmatch(identity):
            raise WorkspaceConflict('宿主工具资源身份无效。')
        with self.transaction() as db:
            value = self.read(lease_id)
            if value['phase'] == 'released':
                raise WorkspaceConflict('执行进程租约已释放。')
            resources = set(value['host_resources_pending'])
            if closed:
                resources.discard(identity)
            else:
                resources.add(identity)
            value['host_resources_pending'] = sorted(resources)
            value.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?',
                (json.dumps(value, sort_keys=True, separators=(',', ':')), lease_id))


class OwnerProcessLease:
    def __init__(self, token, store, lease_id):
        if token is not _TOKEN:
            raise WorkspaceConflict('缺少私有进程组租约。')
        self.store, self.lease_id = store, lease_id
        self._active = True
        self._closed_proven = False

    def _live(self):
        value = self.store.read(self.lease_id)
        if not self._active or value['server'] != _identity(os.getpid()):
            raise WorkspaceConflict('进程组租约不属于当前宿主。')
        return value

    def starting(self):
        self._live()
        value = self.store.transition(self.lease_id, {'prepared'}, 'creating')
        return value['job_name']

    def assigned(self):
        self._live()
        self.store.transition(self.lease_id, {'creating'}, 'assigned')

    def closed(self):
        # Repeated transport cleanup may follow lease release and store close.
        # Only this object's successfully committed exit proof is reusable.
        if self._closed_proven:
            return
        self._live()
        self.store.transition(self.lease_id, {'prepared', 'creating', 'assigned', 'closed'}, 'closed')
        self._closed_proven = True

    def release(self):
        if self._live()['host_resources_pending']:
            raise WorkspaceConflict('独立宿主工具尚未确认关闭。')
        self.store.transition(self.lease_id, {'closed'}, 'released')
        self._active = False

    def host_open(self, identity):
        self._live()
        self.store.host_resource(self.lease_id, identity, closed=False)

    def host_closed(self, identity):
        self._live()
        self.store.host_resource(self.lease_id, identity, closed=True)

    def open_host(self, transport):
        value = self._live()
        if (value['kind'] != 'parent_session' or value['phase'] not in ('prepared', 'assigned')
                or transport not in ('stdio', 'http')):
            raise WorkspaceConflict('缺少父会话宿主工具资源授权。')
        identity = uuid4().hex
        record = dict(version=1, resource_id=identity, transport=transport, phase='prepared',
            **{key: value[key] for key in _HOST_OWNER}, server=value['server'], process=None,
            job_name=value['job_name'] + '.host.' + identity if transport == 'stdio' else None)
        with self.store.transaction() as db:
            if self.store.read(self.lease_id) != value:
                raise WorkspaceConflict('创建宿主工具记录期间父会话已改变。')
            resources = value.setdefault('host_resources', {})
            if type(resources) is not dict or identity in resources:
                raise WorkspaceConflict('宿主工具记录冲突。')
            resources[identity] = record
            value['host_resources_pending'] = sorted([*value['host_resources_pending'], identity])
            value.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?',
                (json.dumps(value, sort_keys=True, separators=(',', ':')), self.lease_id))
        return OwnerHostProcessLease(_TOKEN, self, identity)


class OwnerHostProcessLease:
    """One backend-created MCP client, independently owned from the native parent."""
    def __init__(self, token, parent, identity):
        if token is not _TOKEN or type(parent) is not OwnerProcessLease:
            raise WorkspaceConflict('缺少私有宿主工具租约。')
        self.parent, self.identity = parent, identity
        self._closed_proven = False

    def _live(self):
        parent = self.parent._live()
        record = parent.get('host_resources', {}).get(self.identity)
        if (parent['kind'] != 'parent_session' or not isinstance(record, dict)
                or record.get('resource_id') != self.identity
                or any(record.get(key) != parent[key] for key in _HOST_OWNER)
                or record.get('server') != parent['server']):
            raise WorkspaceConflict('宿主工具租约不属于当前父会话。')
        return parent, record

    def _set(self, before, after):
        parent, current = self._live()
        if current != before:
            raise WorkspaceConflict('宿主工具阶段已改变。')
        with self.parent.store.transaction() as db:
            if self.parent.store.read(self.parent.lease_id) != parent:
                raise WorkspaceConflict('宿主工具更新期间父租约已改变。')
            parent['host_resources'][self.identity] = after
            if after['phase'] == 'closed':
                parent['host_resources_pending'].remove(self.identity)
            parent.pop('phase')
            db.execute('UPDATE leases SET data=? WHERE id=?',
                (json.dumps(parent, sort_keys=True, separators=(',', ':')), self.parent.lease_id))

    def starting(self):
        _, record = self._live()
        if record['transport'] != 'stdio' or record['phase'] != 'prepared':
            raise WorkspaceConflict('宿主工具不能重复启动。')
        self._set(record, {**record, 'phase': 'creating'})
        return record['job_name']

    def spawned(self, process):
        _, record = self._live()
        identity = _identity(process.pid)
        if (record['phase'] != 'creating' or record['process'] is not None
                or process.poll() is not None or identity is None):
            raise WorkspaceConflict('宿主工具初始进程身份尚未核实。')
        self._set(record, {**record, 'process': identity})

    def assigned(self):
        _, record = self._live()
        if record['phase'] != 'creating' or record['process'] is None:
            raise WorkspaceConflict('宿主工具分组阶段未得到确认。')
        self._set(record, {**record, 'phase': 'assigned'})

    def starting_http(self):
        _, record = self._live()
        if record['transport'] != 'http' or record['phase'] != 'prepared':
            raise WorkspaceConflict('HTTP 工具不能重复初始化。')
        self._set(record, {**record, 'phase': 'http_open'})

    def closed(self):
        if self._closed_proven:
            return
        _, record = self._live()
        if record['phase'] != 'closed':
            self._set(record, {**record, 'phase': 'closed'})
        self._closed_proven = True

    def client_closed(self):
        _, record = self._live()
        if record['transport'] == 'stdio' and record['phase'] not in ('prepared', 'closed'):
            raise WorkspaceConflict('宿主工具进程尚未确认关闭。')
        self.closed()


def store(directory):
    key = str(Path(directory))
    with _LOCK:
        if key not in _STORES:
            _STORES[key] = OwnerProcessStore(directory)
        return _STORES[key]


def retained(directory, *, parent_sessions=False, import_sessions=False):
    """Manager startup read; missing state stays missing."""
    path = Path(directory) / 'owner-processes.sqlite3'
    if not path.exists():
        return {}
    _plain(path)
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=5)) as db:
        rows = db.execute('SELECT id, cid, operation, data FROM leases WHERE phase != ?', ('released',)).fetchall()
    groups, selected = {}, {}
    for lease_id, cid, operation, raw in rows:
        value = json.loads(raw)
        kind = value.get('kind')
        if (kind not in USER_SIDE_PURPOSES | {'parent_session', 'environment_assistant', 'collaboration_root', 'session_import'}
                or any(not isinstance(item, str) or not _ID.fullmatch(item)
                       for item in (lease_id, cid, operation, value.get('owner_instance_id')))
                or (value.get('lease_id'), value.get('conversation_id'), value.get('operation_id')) != (lease_id, cid, operation)):
            raise WorkspaceConflict('独立执行进程占用记录冲突。')
        prior = groups.setdefault(cid, [])
        prior.append(value)
        kinds = {item['kind'] for item in prior}
        users = not kinds.isdisjoint(USER_SIDE_PURPOSES)
        compatible = (kinds <= USER_SIDE_PURPOSES | {'parent_session'}
            and sum(item['kind'] == 'parent_session' for item in prior) <= 1
            and len({item['operation_id'] for item in prior}) == len(prior)) if users else (
            len(prior) <= 2 and len(kinds) == len(prior)
            and (len(prior) == 1 or kinds == {'parent_session', 'environment_assistant'}))
        if (not compatible or any(item.get(key) != value.get(key) for item in prior
                for key in ('owner_instance_id', 'server', 'owner_directory', 'owner_identity'))):
            raise WorkspaceConflict('独立执行进程占用记录冲突。')
        selected_kind = kind == 'session_import' if import_sessions else (kind == 'parent_session') is parent_sessions
        if selected_kind:
            selected[cid] = (selected.get(cid, frozenset()) | {operation}
                if kind in USER_SIDE_PURPOSES else operation)
    return selected


def close_store(directory):
    key = str(Path(directory))
    with _LOCK:
        current = _STORES.pop(key, None)
        if current is not None:
            with current.lock:
                current.db.close()
