"""Stage one selected external project skill and publish its complete directory on Windows."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import stat
import tempfile
import time

from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant
from .workspace import WorkspaceConflict


SOURCE_DIR = {"claude-code": ".claude", "cursor": ".cursor"}
DEST = Path(".agents/skills")
HISTORY_TABLE = {"SKILLS": "skill_imports", "COMMANDS": "command_imports"}


def _item(name, kind="SKILLS"):
    return {"kind": kind, "relative_dir": (DEST / name).as_posix()}


def _mark(digest, value):
    digest.update(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf8") + b"\n")


def _plain_stat(path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
        raise ValueError("技能目录包含链接。")
    return info


def _walk(source, dest=None, *, markdown_only=False):
    """Hash the selected tree, optionally streaming the same bytes into a private staging tree."""
    digest = hashlib.sha256()

    def visit(folder, relative):
        with _directory_grant(folder) as directory_id:
            _mark(digest, ["dir", relative.as_posix(), directory_id])
            if dest is not None:
                (dest / relative).mkdir(parents=True)
            children = sorted(folder.iterdir(), key=lambda path: path.name)
            for child in children:
                sub = relative / child.name
                if child.name.lower() == ".git":
                    raise ValueError("技能包含 Git 内部目录。")
                info = _plain_stat(child)
                if stat.S_ISDIR(info.st_mode):
                    visit(child, sub)
                    continue
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError("技能包含特殊文件。")
                if markdown_only and child.suffix.lower() != ".md":
                    continue
                stamp = file_identity(info)
                content = hashlib.sha256()
                with ExitStack() as stack:
                    stream = stack.enter_context(open_registered_file(child, stamp))
                    output = stack.enter_context((dest / sub).open("xb")) if dest is not None else None
                    for block in iter(lambda: stream.read(1024 * 1024), b""):
                        content.update(block)
                        if output is not None:
                            output.write(block)
                    if stamp != file_identity(os.fstat(stream.fileno())):
                        raise WorkspaceConflict("技能文件在读取期间已改变。")
                _mark(digest, ["file", sub.as_posix(), stamp, content.hexdigest()])
            if sorted(folder.iterdir(), key=lambda path: path.name) != children:
                raise WorkspaceConflict("技能目录在读取期间已改变。")

    visit(source, Path())
    return digest.hexdigest()


def _parents(stack, root, relative, *, create=False):
    current = root
    for part in relative.parts:
        current /= part
        if create:
            current.mkdir(exist_ok=True)
        try:
            info = _plain_stat(current)
        except FileNotFoundError:
            return False
        if not stat.S_ISDIR(info.st_mode):
            raise NotADirectoryError(current)
        stack.enter_context(_directory_grant(current))
    return True


def _latest(db, scope, provider, name, kind):
    row = db.execute(f"SELECT id FROM {HISTORY_TABLE[kind]} WHERE scope=? AND provider=? AND name=? AND state='done' "
                     "ORDER BY completed_at DESC,rowid DESC LIMIT 1", (scope, provider, name)).fetchone()
    return row[0] if row else None


def _key(scope, provider, name, last, revision):
    digest = hashlib.sha256()
    _mark(digest, [scope, provider, name, last, revision])
    return digest.hexdigest()


def _history(binding, db, scope, provider, kind="SKILLS"):
    table = HISTORY_TABLE[kind]
    db.execute(f"""CREATE TABLE IF NOT EXISTS {table}
        (id TEXT PRIMARY KEY,scope TEXT NOT NULL,provider TEXT NOT NULL,name TEXT NOT NULL,
         completed_at INTEGER NOT NULL,dir_key TEXT NOT NULL,state TEXT NOT NULL)""")
    rows = db.execute(f"SELECT id,name,completed_at,dir_key,state FROM {table} WHERE scope=? AND provider=? "
                      "ORDER BY completed_at DESC,rowid DESC", (scope, provider)).fetchall()
    history = []
    for key, name, timestamp, identity, state in rows:
        if Path(name).name != name or name in (".", "..", ""):
            raise ValueError("技能历史中的目录无效。")
        if state == "pending":
            with ExitStack() as pins:
                try:
                    if not _parents(pins, binding.root, DEST):
                        continue
                    current = _plain_stat(binding.root / DEST / name)
                except (OSError, ValueError):
                    continue
                if not stat.S_ISDIR(current.st_mode) or identity != str((current.st_dev, current.st_ino)):
                    continue
                with db:
                    db.execute(f"UPDATE {table} SET state='done' WHERE id=?", (key,))
        history.append({"id":key, "completed_at_ms":timestamp, **_item(name,kind)})
    return history


def snapshot(binding, db, scope, provider, writer):
    with writer:
        history = _history(binding, db, scope, provider)
    # History is newest first. Hashing other projects' assets needs no shared writer lock.
    previous = {row["relative_dir"]: row["id"] for row in reversed(history)}
    result = {"items": [], "history": history}
    source_dir = Path(SOURCE_DIR[provider]) / "skills"
    with ExitStack() as pins:
        try:
            if not _parents(pins, binding.root, source_dir):
                return result
            sources = sorted((binding.root / source_dir).iterdir(), key=lambda p: p.name.casefold())
        except NotADirectoryError:
            return result
        except (OSError, ValueError):
            result["unavailable_source"] = True
            return result
        try:
            target_exists = _parents(pins, binding.root, DEST)
        except (OSError, ValueError):
            result["unavailable_target"] = True
            return result
        for source in sources:
            name = source.name
            if target_exists and os.path.lexists(binding.root / DEST / name):
                continue
            if name.lower() == ".git":
                continue
            try:
                if not stat.S_ISDIR(_plain_stat(source).st_mode):
                    continue
                revision = _walk(source)
            except (ValueError, OSError):
                result["unavailable_count"] = result.get("unavailable_count", 0) + 1
                continue
            item = _item(name)
            key = _key(scope, provider, name, previous.get(item["relative_dir"]), revision)
            result["items"].append({"id":key, **item})
        binding.verify()
    return result


def command_snapshot(binding, db, scope, provider, engine_root, convert, writer):
    with writer:
        history = _history(binding, db, scope, provider, "COMMANDS")
    result = {"items": [], "history": history}
    source_dir = Path(SOURCE_DIR[provider]) / "commands"
    with ExitStack() as pins:
        try:
            if not _parents(pins, binding.root, source_dir):
                return result
        except NotADirectoryError:
            return result
        except (OSError, ValueError):
            result["unavailable_command_source"] = True
            return result
        try:
            target_exists = _parents(pins, binding.root, DEST)
        except (OSError, ValueError):
            result["unavailable_target"] = True
            return result
        revision = None
        def prepare(project):
            nonlocal revision
            revision = _walk(binding.root / source_dir, project / source_dir, markdown_only=True)
        try:
            names = convert(engine_root, provider, "COMMANDS", prepare, None, list_commands=True)
        except (OSError, ValueError, WorkspaceConflict):
            result["unavailable_command_source"] = True
            return result
        previous = {row["relative_dir"]: row["id"] for row in reversed(history)}
        for name in names:
            if target_exists and os.path.lexists(binding.root / DEST / name):
                continue
            item = _item(name, "COMMANDS")
            key = _key(scope, provider, name, previous.get(item["relative_dir"]), ["COMMANDS",revision])
            result["items"].append({"id":key, **item})
        binding.verify()
    return result


def apply(binding, db, scope, provider, key, relative_dir, engine_root, convert, writer, *, kind="SKILLS"):
    name = Path(relative_dir).name
    public = _item(name, kind)
    if relative_dir != public["relative_dir"]:
        raise ValueError("技能目标目录无效。")
    command = kind == "COMMANDS"
    table = HISTORY_TABLE[kind]
    source_dir = Path(SOURCE_DIR[provider]) / ("commands" if command else "skills")
    relative_source = source_dir if command else source_dir / name
    source = binding.root / relative_source
    target = binding.root / DEST / name

    def done():
        return any(row["id"] == key for row in _history(binding, db, scope, provider, kind))

    def verify_revision(revision):
        expected = _key(scope, provider, name, _latest(db, scope, provider, name, kind), ["COMMANDS",revision] if command else revision)
        if expected != key or os.path.lexists(target):
            raise WorkspaceConflict("技能内容或目标目录已改变，请重新选择。")

    with writer:
        if done():
            return {"skipped": [public]}
    with ExitStack() as pins:
        if not _parents(pins, binding.root, source_dir):
            raise WorkspaceConflict("待导入技能已移走。")
        holder = Path(pins.enter_context(tempfile.TemporaryDirectory(dir=binding.root, prefix=".890-skill-import-")))
        pins.enter_context(_directory_grant(holder))
        staged = holder / "payload"

        def prepare(project):
            revision = _walk(source, project / relative_source, markdown_only=command)
            with writer:
                verify_revision(revision)

        try:
            collect = lambda project: _walk(project / DEST / name, staged)
            if command:
                convert(engine_root, provider, kind, prepare, collect, command=name)
            else:
                convert(engine_root, provider, kind, prepare, collect)
        except (FileNotFoundError, WorkspaceConflict):
            with writer:
                if done():
                    return {"skipped": [public]}
            raise WorkspaceConflict("待导入的技能已改变，请重新选择。") from None
        with writer:
            if done():
                return {"skipped": [public]}
            verify_revision(_walk(source, markdown_only=command))
            binding.verify()
            _parents(pins, binding.root, DEST, create=True)
            identity = _plain_stat(staged)
            with db:
                db.execute(f"INSERT OR REPLACE INTO {table} VALUES(?,?,?,?,?,?,'pending')",
                           (key, scope, provider, name, int(time.time()*1000), str((identity.st_dev, identity.st_ino))))
            binding.verify()
            # Windows rename refuses to replace a destination created since the check.
            try:
                staged.rename(target)
            except FileExistsError:
                raise WorkspaceConflict("目标技能目录已存在。") from None
            with db:
                db.execute(f"UPDATE {table} SET state='done' WHERE id=?", (key,))
    return {"imported": [public]}
