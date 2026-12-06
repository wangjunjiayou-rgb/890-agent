"""One local-host viewer preference store per authenticated workbench owner."""
import asyncio
from contextlib import closing, contextmanager
import ipaddress
import json
import re
import sqlite3
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import Request
from fastapi.responses import JSONResponse

from .file_open_with import _directory_grant
from .mcp_store import McpStore
from .plugins import _plain
from .workspace import WorkspaceConflict


def _origin(value):
    if not isinstance(value,str) or not value.isascii() or any(ord(c)<33 for c in value) or any(c in value for c in "\\?#%"):
        raise ValueError("请选择 HTTP 或 HTTPS 站点来源。")
    url = urlsplit(value)
    host = url.hostname
    if (url.scheme not in ("http","https") or not host or url.username is not None
            or url.password is not None or url.path not in ("","/")):
        raise ValueError("请选择 HTTP 或 HTTPS 站点来源。")
    if ":" in host:
        host = "["+str(ipaddress.IPv6Address(host))+"]"
    elif not re.fullmatch(r"[a-z0-9._-]+",host):
        raise ValueError("站点主机名无效。")
    port = url.port
    suffix = "" if port is None or port == {"http":80,"https":443}[url.scheme] else ":"+str(port)
    return url.scheme+"://"+host+suffix


def _change(data):
    fields={"revision","kind","key","value"}
    if not isinstance(data,dict) or set(data) not in (fields,fields|{"config_revision"}):
        raise ValueError("查看器偏好参数无效。")
    revision,kind,key,value=(data[k] for k in ("revision","kind","key","value"))
    if type(revision) is not int or revision<0 or not isinstance(key,str):
        raise ValueError("查看器偏好修订号或键无效。")
    if kind=="extension":
        key=key.strip().lower()
        if not key.startswith(".") or not key.strip(".") or any(c in "/\\:\x00" or ord(c)<32 for c in key):
            raise ValueError("文件扩展名无效。")
        if value=="default" or value is None:
            return revision,"extensions",key,value,None
        if not isinstance(value,list) or len(value)!=2 or not isinstance(value[1],str) or not value[1].strip() or any(ord(c)<32 for c in value[1]):
            raise ValueError("请选择文件查看器。")
        server=value[0]
        group="extensions"
    elif kind=="origin":
        key=_origin(key)
        server=value
        group="origins"
    else:
        raise ValueError("查看器偏好类型无效。")
    if server is not None and (not isinstance(server,str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}",server)):
        raise ValueError("请选择有效的查看器连接。")
    if kind=="extension" and server is None:
        raise ValueError("请选择有效的文件查看器。")
    return revision,group,key,value,server


def _empty():
    return {"revision":0,"extensions":{},"origins":{}}


def _stored(db):
    row=db.execute("SELECT revision, choices FROM viewer_preferences WHERE id=1").fetchone()
    if row is None:
        return _empty()
    revision,raw=row
    choices=json.loads(raw)
    return {"revision":revision, "extensions":choices["extensions"], "origins":choices["origins"]}


def _persist(db,current):
    choices={k:current[k] for k in ("extensions","origins")}
    db.execute("INSERT OR REPLACE INTO viewer_preferences VALUES(1,?,?)",(current["revision"],json.dumps(choices,ensure_ascii=False)))


@contextmanager
def _preferences(service,owner,*,create=False):
    directory=_plain(service.directory(owner)/"desktop")
    path=_plain(directory/"viewer-preferences.sqlite")
    if not create and not path.is_file():
        yield None,None,{},_empty()
        return
    if create:
        directory.mkdir(parents=True,exist_ok=True)
    # Always take the configuration lock before the SQLite transaction. The HTTP
    # editor and the CLI atomically replace their encrypted file under that lock.
    with McpStore(service.state,owner).viewer_targets() as (config_revision,targets):
        with _directory_grant(directory), closing(sqlite3.connect(path,timeout=10)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("CREATE TABLE IF NOT EXISTS viewer_preferences (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, choices TEXT NOT NULL)")
            db.execute("CREATE TABLE IF NOT EXISTS viewer_origin_grants (origin TEXT PRIMARY KEY, server TEXT NOT NULL, grant_id TEXT NOT NULL, target TEXT)")
            if not any(row[1]=="target" for row in db.execute("PRAGMA table_info(viewer_origin_grants)")):
                db.execute("ALTER TABLE viewer_origin_grants ADD COLUMN target TEXT")
            current=_stored(db)
            bound={origin:(server,target) for origin,server,target in db.execute("SELECT origin,server,target FROM viewer_origin_grants")}
            stale=[key for key,sid in current["origins"].items() if sid not in targets or bound.get(key)!=(sid,targets[sid][0])]
            if stale:
                for key in stale:
                    del current["origins"][key]
                    db.execute("DELETE FROM viewer_origin_grants WHERE origin=?",(key,))
                current["revision"]+=1
                _persist(db,current)
            yield db,config_revision,targets,current


def get_preferences(service,owner):
    with _preferences(service,owner) as (_,__,___,current):
        return current


def get_origin_grant(service,owner,origin):
    """Return the current origin authorization, including its durable generation."""
    key=_origin(origin)
    with _preferences(service,owner) as (db,_,targets,current):
        server=current["origins"].get(key)
        if server and targets[server][1]:
            row=db.execute("SELECT grant_id FROM viewer_origin_grants WHERE origin=?",(key,)).fetchone()
            return server,row[0]
        return None


def set_preference(service,owner,data):
    revision,group,key,value,server=_change(data)
    with _preferences(service,owner,create=True) as (db,config_revision,targets,current):
        if current["revision"]!=revision or ("config_revision" in data and data["config_revision"]!=config_revision):
            # Commit any obsolete authorization removed while reading, even on CAS failure.
            db.commit()
            raise WorkspaceConflict("查看器偏好或连接已更改，请重新读取。")
        if server is not None and (server not in targets or not targets[server][1]):
            raise ValueError("该查看器连接已不可用。")
        if current[group].get(key)==value:
            return current
        if value is None:
            current[group].pop(key,None)
        else:
            current[group][key]=value
        if group=="origins":
            if value is None:
                db.execute("DELETE FROM viewer_origin_grants WHERE origin=?",(key,))
            else:
                db.execute("INSERT OR REPLACE INTO viewer_origin_grants(origin,server,grant_id,target) VALUES(?,?,?,?)",
                           (key,value,uuid4().hex,targets[value][0]))
        current["revision"]+=1
        _persist(db,current)
        return current


def install_viewer_preference_routes(router,service,user,body,converted):
    path="/mcp/viewers/preferences"
    async def run(request,method):
        owner=user(request)
        try:
            if request.query_params:
                raise ValueError("查看器偏好不接受查询参数。")
            args=(await body(request),) if method is set_preference else ()
            data=await asyncio.to_thread(method,service,owner,*args)
            return JSONResponse(data,headers={"Cache-Control":"no-store"})
        except Exception as exc:
            raise converted(exc) from None

    @router.get(path)
    async def read(request:Request):
        return await run(request,get_preferences)

    @router.post(path)
    async def write(request:Request):
        return await run(request,set_preference)
