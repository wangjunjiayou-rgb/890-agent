"""Recover an exact native metadata receipt after a lost response without sending another RPC."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3

from .artifact_access import file_identity, open_registered_file, validate_local_artifact
from .configuration_bundle import BundleReference
from .side_conversation_capsule import checked_rollout, _key


def _native_path(value):
    if isinstance(value,str) and value.startswith('\\\\?\\') and len(value)>6 and value[5:7] == ':\\':
        value = value[4:]
    return value


def remember_dispatch(journal,binding,data):
    ref = BundleReference(**binding['reference'])
    old = checked_rollout(ref,binding['child_thread_id'],binding['rollout_path'],archived=data.get('archived') is False)
    identity = old.stat()
    if not identity.st_ino:
        raise ValueError('无法核对此侧聊历史文件的身份。')
    with journal._transaction() as db:
        db.execute('''INSERT INTO attached_metadata_dispatch VALUES(?,?,?,?,?)''',
                   (binding['operation_id'],data['request_id'],data['metadata_revision'],str(identity.st_dev),str(identity.st_ino)))


def readback(journal,binding,data):
    """A mismatch or an unavailable native history leaves the original request pending."""
    with journal._transaction() as db:
        pin = db.execute('''SELECT device,file_number FROM attached_metadata_dispatch
            WHERE operation_id=? AND request_id=? AND revision=?''',
            (binding['operation_id'],data['request_id'],data['metadata_revision'])).fetchone()
    if pin is None:
        return None
    ref = BundleReference(**binding['reference'])
    child = binding['child_thread_id']
    old_path = Path(binding['rollout_path'])
    archive = data.get('archived',False)
    try:
        database = validate_local_artifact(Path(ref.code_home)/'state_5.sqlite')
        for suffix in ('-wal','-shm','-journal'):
            sidecar = Path(str(database)+suffix)
            if sidecar.exists() or sidecar.is_symlink():
                validate_local_artifact(sidecar)
        with closing(sqlite3.connect(database.as_uri()+'?mode=ro',uri=True,timeout=1)) as conn:
            row = conn.execute('SELECT rollout_path,archived,cwd,thread_source,name FROM threads WHERE id=?',
                               (child,)).fetchone()
            if (not row or row[1] != int(archive) or _key(_native_path(row[2])) != _key(binding['accepted_cwd'])
                    or row[3] != 'user' or 'title' in data and row[4] != data['title'].strip()):
                return None
            path = checked_rollout(ref,child,_native_path(row[0]),archived=archive)
            if path.name != old_path.name or ('archived' in data and (path == old_path or old_path.exists())):
                return None
            if 'title' in data and path != old_path:
                return None
            stat = path.stat()
            if (str(stat.st_dev),str(stat.st_ino)) != tuple(pin):
                return None
            with open_registered_file(path,file_identity(stat)) as handle:
                header = json.loads(handle.readline(4*1024*1024))
                if (header.get('type') != 'session_meta' or header['payload']['id'] != child
                        or header['payload']['forked_from_id'] != binding['parent_thread_id']):
                    return None
            return (dict(thread_id=child,name=row[4]) if 'title' in data else
                    dict(thread_id=child,archived=archive,rollout_path=str(path)))
    except (OSError,ValueError,KeyError,TypeError,sqlite3.Error):
        return None
