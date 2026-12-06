"""Downloads observed by this user's managed Chromium sessions."""
import hashlib
import json
import logging
import re
import sqlite3
import time
import uuid
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path, PureWindowsPath

from . import browser_find, file_open_with
from .artifact_access import file_identity, open_registered_file, validate_local_artifact, workspace_root_grant
from .browser_runtime import page_boundary, plain_path
from .workspace import OPEN_DOCUMENT_SUFFIXES


def _file(service):
    return plain_path(service.directory / 'downloads.sqlite3')


def _connect(path, *, timeout=3):
    db = sqlite3.connect(path, timeout=timeout)
    db.row_factory = sqlite3.Row
    return db


def environment(session):
    from .file_open_with import _directory_identity
    database = _file(session.service)
    try:
        with closing(_connect(database)) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS downloads (
                    id TEXT PRIMARY KEY, session TEXT NOT NULL, driver TEXT NOT NULL, pid INTEGER NOT NULL,
                    filename TEXT NOT NULL, url TEXT NOT NULL, status TEXT NOT NULL,
                    started INTEGER NOT NULL, completed INTEGER, received INTEGER DEFAULT 0, total INTEGER,
                    grants TEXT NOT NULL, digest TEXT, file_identity TEXT
                );
                CREATE INDEX IF NOT EXISTS downloads_time ON downloads(started DESC);
                CREATE INDEX IF NOT EXISTS downloads_active ON downloads(status,session);
            """)
        session.download_driver = uuid.uuid4().hex
        output = {'path':str(session.output),'identity':list(_directory_identity(session.output))}
        grants = json.dumps([session.workspace_root,output])
        return {'WORKBENCH_DOWNLOAD_DB':str(database),'WORKBENCH_DOWNLOAD_SESSION':session.id,
                'WORKBENCH_DOWNLOAD_OUTPUT':str(session.output),'WORKBENCH_DOWNLOAD_GRANTS':grants,
                'WORKBENCH_DOWNLOAD_DRIVER':session.download_driver}
    except (OSError, sqlite3.Error, ValueError):
        logging.getLogger(__name__).warning('Managed download storage unavailable')
        return {}


def _reconcile(db, session_id=None):
    from .owner_process_lease import _identity
    from .workspace import WorkspaceConflict
    scope = ' AND session=?' if session_id else ''
    args = (session_id,) if session_id else ()
    drivers = db.execute("SELECT pid,driver,min(started) FROM downloads WHERE status='progressing'" +
                         scope + ' GROUP BY pid,driver',args).fetchall()
    for pid, driver, first_download in drivers:
        try:
            process = _identity(pid)
        except WorkspaceConflict:
            continue  # An inaccessible process is not evidence of a failed transfer.
        if process is None or int(process['created'])//10000-11644473600000 > first_download:
            db.execute("UPDATE downloads SET status='failed',completed=? WHERE status='progressing' AND driver=?",
                       (int(time.time()*1000),driver))


def active(service, session_id):
    empty = {'count':0,'received_bytes':0,'total_bytes':0}
    if not session_id:
        return empty
    path = _file(service)
    if not path.is_file():
        return empty
    try:
        with closing(_connect(path)) as db, db:
            _reconcile(db,session_id)
            count, received, known, total = db.execute("""SELECT count(*),sum(received),count(total),sum(total)
                FROM downloads WHERE session=? AND status='progressing'""",(session_id,)).fetchone()
    except sqlite3.Error:
        return empty
    return {'count':count,'received_bytes':received or 0,'total_bytes':(total or 0) if known==count else None}


@contextmanager
def _registered(service, row, *, verify_bytes=False):
    filename = row['filename']
    if (not row['file_identity'] or not row['digest'] or not filename or PureWindowsPath(filename).name != filename
            or not re.fullmatch('[a-f0-9]{24}',row['session'])):
        raise ValueError('下载文件当前不可用。')
    workspace, output = json.loads(row['grants'])
    metadata = json.loads(plain_path(service.directory/row['session']/'session.json').read_text(encoding='utf-8'))
    origin = metadata.get('conversation_id')
    if (not isinstance(origin,str) or hashlib.sha256(origin.encode()).hexdigest()[:24]!=row['session']
            or metadata.get('workspace_root')!=workspace or metadata.get('workdir')!=workspace['path']):
        raise ValueError('无法核对该账户的下载工作区。')
    directory = Path(workspace['path'])/'browser'/row['session']
    if directory != Path(output['path']):
        raise ValueError('下载目录记录不一致。')
    path = directory / filename
    with ExitStack() as stack:
        for grant in (workspace,output):
            stack.enter_context(workspace_root_grant(path,grant))
        checked = validate_local_artifact(path)
        expected = dict(zip(('st_dev','st_ino','st_size','st_mtime_ns'),map(int,json.loads(row['file_identity'])),strict=True))
        if file_identity(checked.stat()) != expected:
            raise ValueError('下载文件已移动或替换。')
        if verify_bytes:
            handle = stack.enter_context(open_registered_file(checked,expected))
            digest = hashlib.sha256()
            for chunk in iter(lambda:handle.read(1024*1024),b''):
                digest.update(chunk)
            if digest.hexdigest() != row['digest']:
                raise ValueError('下载文件已被替换。')
        yield checked


def listing(service, query='', offset=0, before=None):
    if not isinstance(query,str) or len(query)>1000:
        raise ValueError('下载筛选条件无效。')
    boundary = page_boundary(offset, before, '下载筛选条件无效。')
    path = _file(service)
    if not path.is_file():
        return {'entries':[],'truncated':False,'can_clear':False}
    needle = query.strip().casefold()
    # Listing runs off the HTTP event loop. Allow a driver commit to finish
    # before reading the ledger, without extending action or status polling.
    with closing(_connect(path, timeout=10)) as db, db:
        _reconcile(db)
        db.create_function('folded',1,str.casefold)
        sql = """SELECT rowid AS sequence,* FROM downloads WHERE
            (instr(folded(filename),?) OR instr(folded(url),?))"""
        args = [needle,needle]
        if boundary is not None:
            sql += ' AND (started,rowid) < (?,?)'
            args.extend(boundary)
        rows = db.execute(sql+' ORDER BY started DESC,rowid DESC LIMIT 101 OFFSET ?',(*args,offset)).fetchall()
        can_clear = db.execute("SELECT 1 FROM downloads WHERE status!='progressing' LIMIT 1").fetchone() is not None
    entries = []
    for row in rows[:100]:
        saved = False
        if row['status']=='completed':
            try:
                with _registered(service,row):
                    saved = True
            except (OSError,ValueError):
                pass
        result = {key:row[key] for key in ('id','filename','url','status')}
        entries.append({**result,'started_at':row['started'],'completed_at':row['completed'],
                        'received_bytes':row['received'],'total_bytes':row['total'],
                        'file_state':'available' if saved else 'missing' if row['status']=='completed' else None,
                        'can_open':saved and Path(row['filename']).suffix.lower() in OPEN_DOCUMENT_SUFFIXES,
                        'can_reveal':saved,'can_cancel':row['status']=='progressing'})
    result = {'entries':entries,'truncated':len(rows)>100,'can_clear':can_clear}
    if result['truncated']:
        last = rows[99]
        result['next_cursor'] = f"{last['started']}:{last['sequence']}"
    return result


def action(service, value):
    if not isinstance(value,dict):
        raise ValueError('下载操作无效。')
    operation = value.get('action')
    if operation=='clear' and set(value)=={'action'}:
        path = _file(service)
        if not path.is_file():
            return {'ok':True,'removed':0}
        with closing(_connect(path)) as db, db:
            _reconcile(db)
            count = db.execute("DELETE FROM downloads WHERE status!='progressing'").rowcount
        return {'ok':True,'removed':count}
    if (operation not in ('open','reveal','cancel','remove') or set(value)!={'id','action'}
            or not isinstance(value['id'],str) or not re.fullmatch('[a-f0-9]{32}',value['id'])):
        raise ValueError('下载操作无效。')
    path = _file(service)
    if not path.is_file():
        raise KeyError('没有这条下载记录。')
    with closing(_connect(path)) as db, db:
        _reconcile(db)
        row = db.execute('SELECT * FROM downloads WHERE id=?',(value['id'],)).fetchone()
        if row is None:
            raise KeyError('没有这条下载记录。')
        if operation=='remove':
            if not db.execute("DELETE FROM downloads WHERE id=? AND status!='progressing'",(row['id'],)).rowcount:
                raise ValueError('请先完成或取消下载。')
            return {'ok':True,'removed':1}
    if operation=='cancel':
        with service._lock:
            session = service._sessions.get(row['session'])
        if row['status']!='progressing' or session is None or getattr(session,'download_driver',None)!=row['driver']:
            raise ValueError('下载当前无法取消。')
        if browser_find.request(session,{'command':'download-cancel','id':row['id']}).get('state')!='accepted':
            raise ValueError('浏览器未确认取消下载，请刷新后检查。')
    else:
        if row['status']!='completed':
            raise ValueError('下载尚未完成。')
        try:
            with _registered(service,row,verify_bytes=True) as checked:
                if operation=='open' and checked.suffix.lower() not in OPEN_DOCUMENT_SUFFIXES:
                    raise ValueError('请在文件夹中查看此类型的下载文件。')
                target = 'systemDefault' if operation=='open' else 'fileManager'
                file_open_with.dispatch({'id':target,'command':None},checked)
        except OSError:
            raise ValueError('下载文件或默认应用当前不可用。') from None
    return {'ok':True}
