"""A workbench user's saved pages and folders, independent of individual chats."""
from contextlib import closing
import re
import sqlite3
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

from .browser_runtime import plain_path


def _open(service):
    db=sqlite3.connect(plain_path(service.directory/"bookmarks.sqlite3"),timeout=4)
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.execute("""CREATE TABLE IF NOT EXISTS entries(
        id TEXT PRIMARY KEY, parent_id TEXT REFERENCES entries(id), title TEXT NOT NULL,
        url TEXT UNIQUE, kind TEXT NOT NULL CHECK(kind IN ('page','folder')))""")
    return db


def _entries(db):
    return [dict(row) for row in db.execute("SELECT id,kind,parent_id,title,url FROM entries ORDER BY rowid")]


def listing(service):
    with closing(_open(service)) as db:
        return {"entries":_entries(db)}


def _identifier(value):
    if not isinstance(value,str) or not re.fullmatch(r"[a-f0-9]{32}",value):
        raise ValueError("书签标识无效。")
    return value


def _address(raw):
    from .browser import _url
    url=urlsplit(_url(raw))
    try:
        host=url.hostname.encode('idna').decode().lower()
        port=url.port
    except (ValueError,UnicodeError):
        raise ValueError("书签网址无效。") from None
    if ":" in host:
        host="["+host+"]"
    if port is not None and port!=(443 if url.scheme=="https" else 80):
        host+=":"+str(port)
    address=urlunsplit((url.scheme,host,url.path or "/","",""))
    if "?" in raw.partition("#")[0]:address+="?"+url.query
    if "#" in raw:address+="#"+url.fragment
    return address


def resolve(service, identifier):
    with closing(_open(service)) as db:
        row=db.execute("SELECT url FROM entries WHERE id=? AND kind='page'",(_identifier(identifier),)).fetchone()
    if row is None:
        raise ValueError("此书签已移除。")
    return _address(row["url"])


def change(service, data):
    keys={"save":{"url","title","parent_id"},"update":{"id","title","parent_id"},"remove":{"id"},
          "new-folder":{"title"},"rename-folder":{"id","title"},"remove-folder":{"id"}}
    action=data.get("action") if isinstance(data,dict) else None
    if not isinstance(action,str) or action not in keys or set(data)!=(keys[action]|{"action"}):
        raise ValueError("书签操作参数无效。")
    title=data.get("title")
    if "title" in data and (not isinstance(title,str) or not title.strip() or len(title)>1024):
        raise ValueError("请输入不超过 1024 个字符的名称。")
    if title is not None:title=title.strip()
    identifier=_identifier(data["id"]) if "id" in data else uuid4().hex
    parent=_identifier(data["parent_id"]) if data.get("parent_id") is not None else None
    with closing(_open(service)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if "id" in data:
            previous=db.execute("SELECT kind,parent_id FROM entries WHERE id=?",(identifier,)).fetchone()
            kind="folder" if action.endswith("-folder") else "page"
            if previous is None or previous["kind"]!=kind:raise ValueError("书签或文件夹已变化，请刷新。")
        if action=="save":
            url=_address(data["url"])
            existing=db.execute("SELECT id FROM entries WHERE url=?",(url,)).fetchone()
            if existing:return {"id":existing["id"],"entries":_entries(db)}
        if parent and not db.execute("SELECT id FROM entries WHERE id=? AND kind='folder'",(parent,)).fetchone():
            raise ValueError("书签文件夹已移除。")
        if action=="save":
            db.execute("INSERT INTO entries(id,kind,parent_id,title,url) VALUES(?,'page',?,?,?)",(identifier,parent,title,url))
        elif action=="new-folder":
            db.execute("INSERT INTO entries(id,kind,title) VALUES(?,'folder',?)",(identifier,title))
        elif action=="update":
            db.execute("UPDATE entries SET title=?,parent_id=? WHERE id=?",(title,parent,identifier))
        elif action=="rename-folder":
            db.execute("UPDATE entries SET title=? WHERE id=?",(title,identifier))
        else:
            if action=="remove-folder":
                db.execute("UPDATE entries SET parent_id=? WHERE parent_id=?",(previous["parent_id"],identifier))
            db.execute("DELETE FROM entries WHERE id=?",(identifier,))
        return {"id":identifier,"entries":_entries(db)}
