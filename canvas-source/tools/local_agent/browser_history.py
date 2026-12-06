"""Visits committed in this workbench user's managed browsers."""
import hashlib
import base64
import json
import logging
import re
import secrets
import sqlite3
from contextlib import closing, nullcontext
from datetime import datetime
from urllib.parse import urlsplit, urlunsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from .browser_runtime import page_boundary, plain_path
from .browser_history_search import matcher
from .mcp_store import _dpapi, McpStoreError


def environment(session):
    database = plain_path(session.service.directory / "history.sqlite3")
    try:
        with closing(sqlite3.connect(database)) as db:
            db.executescript("""
            CREATE TABLE IF NOT EXISTS visits (
                id TEXT PRIMARY KEY NOT NULL, url TEXT NOT NULL, title TEXT NOT NULL,
                visited_at INTEGER NOT NULL, source TEXT NOT NULL CHECK (source IN ('agent','other'))
            );
            CREATE INDEX IF NOT EXISTS visits_time ON visits(visited_at DESC);
            CREATE INDEX IF NOT EXISTS visits_url ON visits(url);
            CREATE TABLE IF NOT EXISTS site_icons (url TEXT PRIMARY KEY NOT NULL, data_url TEXT NOT NULL);
            CREATE TRIGGER IF NOT EXISTS forget_site_icon AFTER DELETE ON visits
            WHEN NOT EXISTS (SELECT 1 FROM visits WHERE url=OLD.url)
            BEGIN DELETE FROM site_icons WHERE url=OLD.url; END;
            CREATE TABLE IF NOT EXISTS history_key (id INTEGER PRIMARY KEY CHECK(id=1), protected BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS history_targets (visit_id TEXT PRIMARY KEY, signature TEXT NOT NULL, sealed BLOB NOT NULL);
            CREATE TRIGGER IF NOT EXISTS forget_history_target AFTER DELETE ON visits
            BEGIN DELETE FROM history_targets WHERE visit_id=OLD.id; END;
            """)
            entropy=b"890-managed-browser-history-v1:"+session.service.directory.name.encode()
            db.execute("BEGIN IMMEDIATE")
            saved=db.execute("SELECT protected FROM history_key WHERE id=1").fetchone()
            if saved:
                key=_dpapi(saved[0],entropy,decrypt=True)
            else:
                key=secrets.token_bytes(32)
                db.execute("INSERT INTO history_key VALUES(1,?)",(_dpapi(key,entropy),))
            db.commit()
    except sqlite3.Error:
        logging.getLogger(__name__).warning("Managed browser history storage unavailable")
        return {}
    except McpStoreError:
        key=None
    env={"WORKBENCH_HISTORY_DB":str(database), "WORKBENCH_HISTORY_SESSION":str(session.directory / "session.json")}
    if key and len(key)==32:
        env["WORKBENCH_HISTORY_PRIVATE_KEY"]=base64.b64encode(key).decode("ascii")
    return env


def agent_target(value):
    if not isinstance(value,str) or not value:
        return None
    try:
        p = urlsplit(value)
    except ValueError:
        return None
    if p.scheme not in ("http","https") or not p.hostname or p.username or p.password:
        return None
    netloc = p.netloc.lower()
    if netloc.endswith(":80") and p.scheme == "http" or netloc.endswith(":443") and p.scheme == "https":
        netloc = netloc.rsplit(":",1)[0]
    canonical = urlunsplit((p.scheme,netloc,p.path or "/",p.query,p.fragment))
    return hashlib.sha256(canonical.encode()).hexdigest()


def _timezone(name):
    if name is None or name == "":
        return None
    if not isinstance(name,str) or len(name)>100:
        raise ValueError("历史记录时区无效。")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("历史记录时区无效。") from exc


def _open(path, zone):
    db = sqlite3.connect(path,timeout=3)
    db.row_factory = sqlite3.Row
    db.create_function("local_day",1,lambda ms: datetime.fromtimestamp(ms/1000,zone).date().isoformat())
    return db


def _identity_sql(db):
    # Old stores can be listed or pruned before a current-version browser starts.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='history_targets'").fetchone():
        return "coalesce((SELECT signature FROM history_targets WHERE visit_id=visits.id), '')"
    return "''"


def listing(service, query="", source="all", timezone=None, offset=0, before=None):
    zone = _timezone(timezone)
    if source not in ("all","agent","other") or not isinstance(query,str) or len(query)>1000:
        raise ValueError("历史记录筛选无效。")
    boundary = page_boundary(offset, before, "历史记录分页无效。")
    path = plain_path(service.directory / "history.sqlite3")
    if not path.is_file():
        return {"entries":[],"truncated":False}
    needle = query.strip()
    with closing(_open(path,zone)) as db, (matcher(needle) if needle else nullcontext(None)) as matches:
        db.create_function("matches_query",2,matches or (lambda url,title: True))
        identity=_identity_sql(db)
        rows = db.execute(f"""
            WITH filtered AS (
                SELECT rowid AS sequence,*,local_day(visited_at) AS local_date,{identity} AS destination FROM visits
                WHERE (? = 'all' OR source = ?) AND
                      (? = '' OR matches_query(url,title))
            ), ranked AS (
                SELECT *,row_number() OVER (
                    PARTITION BY local_date,url,destination ORDER BY visited_at DESC,sequence DESC
                ) AS rank FROM filtered
            )
            SELECT id,url,title,visited_at,source,local_date,sequence,destination!='' AS private_destination FROM ranked
            WHERE rank = 1 AND (? IS NULL OR (visited_at,sequence) < (?,?))
            ORDER BY visited_at DESC,sequence DESC LIMIT 101 OFFSET ?
        """,(source,source,needle,before,*(boundary or (None,None)),offset)).fetchall()
        entries = [dict(row) for row in rows[:100]]
        if entries and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_icons'").fetchone():
            icons = dict(db.execute("SELECT url,data_url FROM site_icons WHERE url IN (SELECT value FROM json_each(?))",
                                    (json.dumps([entry["url"] for entry in entries]),)))
            for entry in entries:
                if entry["url"] in icons:
                    entry["favicon_data_url"] = icons[entry["url"]]
    for entry in entries:
        del entry["sequence"]
        if entry.pop("private_destination"):
            entry["private_destination"]=True
    result = {"entries":entries,"truncated":len(rows)>100}
    if result["truncated"]:
        last = rows[99]
        result["next_cursor"] = f"{last['visited_at']}:{last['sequence']}"
    return result


def view(service, data):
    """Open an owned visit in the workbench when there is no conversation browser."""
    from uuid import uuid4
    from .browser import _Session, _url
    from . import browser_find, browser_viewport
    action = data.get("action") if isinstance(data, dict) else None
    opening=action in ("open","open-bookmark","open-bookmark-tab")
    fields={"open":{"action","entry_id"},"viewport":{"action","id","viewport"},"close":{"action","id"}}
    if opening:fields[action]=fields["open"]
    if not isinstance(action,str) or action not in fields or set(data) != fields[action]:
        raise ValueError("浏览历史打开参数无效。")
    key = data.get("entry_id") if opening else data.get("id")
    if not isinstance(key,str) or not re.fullmatch(r"[a-f0-9]{32}",key):
        raise ValueError("浏览历史标识无效。")
    with service._history_view_lock:
        session = service._history_view
        if opening:
            private_destination = False
            if action in ("open-bookmark","open-bookmark-tab"):
                from .browser_bookmarks import resolve
                url = resolve(service,key)
            else:
                database = plain_path(service.directory / "history.sqlite3")
                row = None
                if database.is_file():
                    with closing(_open(database,None)) as db:
                        identity=_identity_sql(db)
                        row = db.execute(f"SELECT url,{identity}!='' AS private_destination FROM visits WHERE id=?", (key,)).fetchone()
                if row is None:
                    raise ValueError("此历史记录已移除，请刷新浏览历史。")
                url = _url(row["url"])
                private_destination = bool(row["private_destination"])
            if session is None:
                directory = plain_path(service.directory / "history-view")
                directory.mkdir(parents=True,exist_ok=True)
                session = _Session(service,"history-view",None,directory,directory,None,{})
            try:
                session.connect(headless=True)
                if action=="open-bookmark-tab":
                    reply=session.client.call_tool("browser_tabs", {"action":"new","url":url})
                else:
                    reply=session.client.call_tool("browser_navigate", {"url":"about:blank" if private_destination else url})
                if reply.get("isError"):
                    raise ValueError("工作台浏览器无法打开此网页。")
                if private_destination:
                    current=browser_find.request(session,{"kind":"navigation","command":"status"})
                    if current.get("state")!="ready":
                        raise ValueError("工作台浏览器暂未就绪，请重试。")
                    result=browser_find.request(session,{"kind":"navigation","command":"history","history_id":key,
                        "page_id":current["page_id"],"entry_id":current["entry_id"]})
                    if result.get("state")!="dispatched":
                        raise ValueError("此历史记录已移除或详细地址暂不可用。")
            except Exception:
                service._history_view = None
                session.close_driver()
                raise
            session.history_view_id = uuid4().hex
            service._history_view = session
            return {"id":session.history_view_id}
        if session is None or session.history_view_id != key:
            return {"state":"closed"}
        if action == "close":
            service._history_view = None
            session.close_driver()
            return {"state":"closed"}
        viewport = browser_viewport.validate(data["viewport"])
        return browser_find.request(session,{"command":"viewport","viewport":viewport,"temporary":False})


def delete(service, value):
    if not isinstance(value,dict) or set(value)-{"ids","timezone"}:
        raise ValueError("待删除的历史记录无效。")
    ids = value.get("ids")
    if not isinstance(ids,list) or len(ids)>10000 or not all(
        isinstance(item,str) and re.fullmatch(r"[a-f0-9]{32}",item) for item in ids
    ):
        raise ValueError("待删除的历史记录无效。")
    zone = _timezone(value.get("timezone"))
    path = plain_path(service.directory / "history.sqlite3")
    if not ids or not path.is_file():
        return {"deleted":0}
    with closing(_open(path,zone)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        identity=_identity_sql(db)
        groups = db.execute(f"""
            SELECT DISTINCT url,local_day(visited_at),{identity} FROM visits
            WHERE id IN (SELECT value FROM json_each(?))
        """,(json.dumps(ids),)).fetchall()
        db.executemany(f"DELETE FROM visits WHERE url=? AND local_day(visited_at)=? AND {identity}=?",groups)
    return {"deleted":len(groups)}
