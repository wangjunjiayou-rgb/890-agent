"""Time-scoped deletion from the current workbench account's managed browser."""
from contextlib import closing
import sqlite3
import time
from urllib.parse import urlsplit

from .browser_runtime import plain_path
from . import browser_clear_profiles


_HOURS = {'lastHour':1, 'lastDay':24, 'lastWeek':168, 'lastMonth':672, 'allTime':None}
_TYPES = ('history','siteData','cache','downloads','formData','siteSettings')
_STORES = {'history':('history.sqlite3','visits','visited_at'), 'downloads':('downloads.sqlite3','downloads','started')}
_NATIVE_REASON = '当前受管浏览器暂不支持按此时间范围清除此项。'


def _bounds(period):
    if not isinstance(period,str) or period not in _HOURS:
        raise ValueError('浏览数据时间范围无效。')
    now = time.time_ns()//1_000_000
    hours = _HOURS[period]
    return (max(0,now-hours*3600000) if hours else 0), now


def _attach(db, service, kind, readonly):
    file = plain_path(service.directory/_STORES[kind][0])
    if not file.exists():
        return False
    db.execute('ATTACH DATABASE ? AS '+kind, (file.as_uri()+('?mode=ro' if readonly else '?mode=rw'),))
    return True


def _where(kind):
    _,table,stamp = _STORES[kind]
    return f'FROM {kind}.{table} WHERE {stamp} BETWEEN ? AND ?' + (
        " AND status IN ('completed','cancelled','failed')" if kind=='downloads' else '')


def _versions(db):
    tables = {row[0] for row in db.execute("SELECT name FROM main.sqlite_master WHERE type='table'")}
    return {key:db.execute('SELECT coalesce(max(revision),0) FROM main.'+table).fetchone()[0] if table in tables else 0
            for key,table in [('revision','changes'),('downloadsRevision','download_changes')]}


def versions(service):
    path = plain_path(service.directory/'browsing-data.sqlite3')
    if not path.exists():
        return {'revision':0,'downloadsRevision':0}
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=1)) as db:
        db.execute('BEGIN')
        return _versions(db)


def summary(service, period):
    limits = _bounds(period)
    types = {name:{'supported':False,'reason':_NATIVE_REASON} for name in _TYPES}
    path = plain_path(service.directory/'browsing-data.sqlite3')
    main = path.as_uri()+'?mode=ro' if path.exists() else ':memory:'
    with closing(sqlite3.connect(main,uri=True,timeout=3)) as db:
        present = {name:_attach(db,service,name,True) for name in _STORES}
        db.execute('BEGIN')
        state = _versions(db)
        hosts = {}
        if present['history']:
            rows = db.execute('SELECT url '+_where('history')+' ORDER BY visited_at DESC,rowid DESC',limits)
            for (url,) in rows:
                try:
                    host = urlsplit(url).hostname
                except ValueError:
                    continue
                if host:
                    hosts[host] = None
        types['history'] = {'supported':True,'scope':'workbench','count':len(hosts),'firstSite':next(iter(hosts),None)}
        count = db.execute('SELECT count(*) '+_where('downloads'),limits).fetchone()[0] if present['downloads'] else 0
        types['downloads'] = {'supported':True,'scope':'workbench','count':count}
    types.update(browser_clear_profiles.capabilities(service))
    return {'timeRange':period,'types':types,**state}


def clear(service, value):
    if not isinstance(value,dict) or set(value)!={'timeRange','dataTypes'}:
        raise ValueError('清除浏览数据的请求无效。')
    limits = _bounds(value['timeRange'])
    kinds = value['dataTypes']
    if (not isinstance(kinds,list) or not 0<len(kinds)<=len(_TYPES)
            or any(not isinstance(k,str) or k not in _TYPES for k in kinds) or len(set(kinds))!=len(kinds)):
        raise ValueError('请选择有效的浏览数据类别。')
    native = [k for k in kinds if k in browser_clear_profiles.KINDS]
    if any(k not in _STORES and k not in native for k in kinds):
        raise ValueError(_NATIVE_REASON)
    path = plain_path(service.directory/'browsing-data.sqlite3')
    with closing(sqlite3.connect(path.as_uri()+'?mode=rwc',uri=True,timeout=3)) as db, db:
        present = {name:_attach(db,service,name,False) for name in _STORES if name in kinds}
        db.execute('BEGIN IMMEDIATE')
        db.execute('CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL)')
        db.execute('INSERT INTO changes VALUES(1,1) ON CONFLICT(id) DO UPDATE SET revision=revision+1')
        rev = db.execute('SELECT revision FROM changes WHERE id=1').fetchone()[0]
        if 'downloads' in kinds:
            db.execute('CREATE TABLE IF NOT EXISTS download_changes(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL)')
            db.execute('INSERT OR REPLACE INTO download_changes VALUES(1,?)',(rev,))
        # Updating the existing visits table invokes its original icon and target cleanup triggers.
        cleared = {name:db.execute('DELETE '+_where(name),limits).rowcount if exists else 0 for name,exists in present.items()}
        state = _versions(db)
        if native:
            native_count = browser_clear_profiles.remove(service,native,limits[0])
            try:
                db.commit()
            except sqlite3.Error:
                raise ValueError(f'已清理 {native_count} 份受管浏览器资料，工作台记录提交未确认。请重新查看记录。') from None
    return {'ok':True,'cleared':cleared,**({'clearedProfiles':native_count} if native else {}),**state}
