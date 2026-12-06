"""Import selected project resources using the shipped Windows converter."""
from contextlib import ExitStack, closing, contextmanager
import asyncio
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import threading
import time

from .artifact_access import file_identity, open_registered_file
from .file_open_with import _directory_grant
from .git_revert_files import _open, write_open_file
from .package import runtime_executable
from .plugins import _plain
from . import project_skill_import as skills
from .transport import StdioJsonRpcTransport, TransportError
from .workspace import WorkspaceConflict
from .text_editor_capacity import EDITOR_READ_LIMIT
from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse


# Source precedence matches external-agent-migration in the shipped 0.157.1.
SOURCES = {"claude-code": ("CLAUDE.md", ".claude/CLAUDE.md"), "cursor": (".cursorrules",)}
TARGET = "AGENTS.md"
ITEM = {"kind": "AGENTS_MD", "relative_dir": "."}
_WRITER = threading.RLock()


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _read_file(path):
    try:
        stamp = file_identity(path.lstat())
    except FileNotFoundError:
        return None, None
    with open_registered_file(path, stamp) as stream:
        raw = stream.read(EDITOR_READ_LIMIT + 1)
    if len(raw) > EDITOR_READ_LIMIT:
        raise ValueError("项目说明超过工作台的文本文件大小上限。")
    return raw, stamp


def convert(root, provider, filename, raw):
    def prepare(project):
        source = project / filename
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_bytes(raw)
    return _native_convert(root, provider, "AGENTS_MD", prepare, lambda project: (project / TARGET).read_bytes())


def _native_convert(root, provider, kind, prepare, collect, *, list_commands=False, command=None):
    # The native process sees only the explicitly selected input and its own home.
    exe = runtime_executable(root)
    with tempfile.TemporaryDirectory(prefix="890-instruction-import-") as tmp:
        private = Path(tmp).resolve()
        project, engine, profile = [private / name for name in ("project", "engine", "profile")]
        for path in (project / ".git", engine, profile):
            path.mkdir(parents=True)
        prepare(project)
        (engine / "config.toml").write_text('cli_auth_credentials_store="ephemeral"\n'
            'check_for_update_on_startup=false\n[analytics]\nenabled=false\n[feedback]\nenabled=false\n', encoding="utf8")
        env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "ComSpec") if k in os.environ}
        env.update(CODEX_HOME=str(engine), HOME=str(profile), USERPROFILE=str(profile),
                   APPDATA=str(profile / "Roaming"), LOCALAPPDATA=str(profile / "Local"),
                   PATH=str(Path(os.environ["SystemRoot"]) / "System32"), TEMP=str(private), TMP=str(private))
        with closing(StdioJsonRpcTransport([str(exe), "--listen", "stdio://"], cwd=str(private), env=env)) as proc:
            identity = proc.request("initialize", {"clientInfo": {"name": "workbench_project_import", "version": "1"},
                                                   "capabilities": {"experimentalApi": True}})
            if Path(identity["codexHome"]).resolve() != engine:
                raise RuntimeError("导入组件工作目录无效。")
            proc.notify("initialized", {})
            detected = proc.request("externalAgentConfig/detect", {"migrationSource": provider, "includeHome": False,
                                     "cwds": [str(project)]})["items"]
            items = [i for i in detected if i["itemType"] == kind and Path(i["cwd"]).resolve() == project]
            if list_commands or command is not None:
                names = [row["name"] for item in items for row in item["details"]["commands"]]
                if any(not name.startswith("source-command-") or Path(name).name != name or ":" in name for name in names):
                    raise ValueError("转换组件返回了无效的命令目标。")
                if list_commands:
                    return names
                if command not in names:
                    raise WorkspaceConflict("命令的可导入状态已改变。")
                # The packaged converter re-detects the entire group on import.
                # Occupied skills are skipped, so reserve unselected names only in its private project.
                for other in names:
                    if other != command:
                        reserved = project / skills.DEST / other
                        reserved.mkdir(parents=True)
                        (reserved / "SKILL.md").write_text("Reserved", encoding="utf8")
            if len(items) != 1:
                raise WorkspaceConflict("当前引擎没有找到所选的导入项。")
            token = proc.request("externalAgentConfig/import", {"migrationSource": provider, "providerId": provider,
                                 "migrationItems": items})["importId"]
            deadline = time.monotonic() + 45
            while time.monotonic() < deadline:
                event = proc.next_event(timeout=max(0.01, deadline - time.monotonic()))
                if event.get("method") != "externalAgentConfig/import/completed" or event["params"]["importId"] != token:
                    continue
                results = event["params"]["itemTypeResults"]
                if (len(results) == 1 and results[0]["itemType"] == kind and
                        len(results[0]["successes"]) == 1 and not results[0]["failures"]):
                    return collect(project)
                break
            raise RuntimeError("引擎未能完成转换。")


class ProjectAgentImport:
    def __init__(self, workspace):
        self.workspace = workspace

    @contextmanager
    def _project(self, owner, project_id, provider, root_scope=None):
        if os.name != "nt" or provider not in (*SOURCES, 'claude-cowork'):
            raise ValueError("当前环境不支持所选导入来源。")
        with self.workspace.file_binding(owner, project_id, **(root_scope or {})) as binding, ExitStack() as stack:
            root = binding.root
            identity = stack.enter_context(_directory_grant(root))
            scope = _digest([owner, project_id, str(root), identity])
            desktop = _plain(self.workspace.service.directory(owner) / "desktop")
            desktop.mkdir(parents=True, exist_ok=True)
            stack.enter_context(_directory_grant(desktop))
            database = _plain(desktop / "project-import.sqlite")
            with closing(sqlite3.connect(database, timeout=10)) as db:
                db.execute("""CREATE TABLE IF NOT EXISTS imports
                    (id TEXT PRIMARY KEY, scope TEXT NOT NULL, provider TEXT NOT NULL, completed_at INTEGER NOT NULL,
                     digest TEXT NOT NULL, file_key TEXT NOT NULL, state TEXT NOT NULL)""")
                yield binding, scope, db

    def _selection(self, binding, scope, provider, history, sources=None):
        root = binding.root
        if provider == 'claude-cowork':
            from . import cowork_project_instructions as instructions
            if history:
                return None
            if sources is None:
                sources = instructions.read_spaces([str(root)])
            source = sources.get(os.path.normcase(str(root)))
            if source is None:
                return None
        target = self.workspace.resolve(root, TARGET, missing=True)
        existing, destination_stamp = _read_file(target)
        if provider == 'claude-cowork':
            result = instructions.content(existing, source[3])
            if result is None:
                return None
            if len(result) > EDITOR_READ_LIMIT:
                raise ValueError("合并后的项目说明超过工作台的文本文件大小上限。")
            key = _digest([scope, provider, binding.scope.revision, source, destination_stamp,
                           hashlib.sha256(existing).hexdigest() if existing is not None else None])
            return key, None, result, existing, destination_stamp
        if existing is not None:
            try:
                occupied = bool(existing.decode("utf8").strip())
            except UnicodeDecodeError:
                occupied = True
            if occupied:
                return None
        for filename in SOURCES[provider]:
            path = self.workspace.resolve(root, filename, missing=True)
            if not path.parent.is_dir():
                continue
            with _directory_grant(path.parent):
                raw, stamp = _read_file(path)
            if raw is not None and raw.decode("utf8").strip():
                key = _digest([scope, provider, history[0]["id"] if history else None,
                               filename, stamp, hashlib.sha256(raw).hexdigest(),
                               destination_stamp, None if existing is None else hashlib.sha256(existing).hexdigest()])
                return key, filename, raw, existing, destination_stamp
        return None

    def _history(self, db, scope, provider, binding):
        pending = db.execute("SELECT id,digest,file_key FROM imports WHERE scope=? AND provider=? AND state='pending'",
                             (scope, provider)).fetchall()
        if pending:
            raw, stamp = _read_file(self.workspace.resolve(binding.root, TARGET, missing=True))
            digest = hashlib.sha256(raw).hexdigest() if raw is not None else None
            with db:
                for key, expected, file_key in pending:
                    if digest == expected and stamp and file_key == _digest([stamp["st_dev"], stamp["st_ino"]]):
                        db.execute("UPDATE imports SET state='done' WHERE id=?", (key,))
        return [{"id": key, "completed_at_ms": timestamp, **ITEM} for key, timestamp in db.execute(
            "SELECT id,completed_at FROM imports WHERE scope=? AND provider=? AND state='done' ORDER BY completed_at DESC,id",
            (scope, provider))]

    def snapshot(self, owner, project_id, provider):
        if provider == 'claude-cowork':
            from .cowork_project_instructions import read_spaces
            registry = self.workspace.roots(owner, project_id)
            sources = read_spaces([root['path'] for root in registry['roots']])
            result = {'items': [], 'history': []}
            for root in registry['roots']:
                root_scope = dict(root_id=root['root_id'], expected_roots_revision=registry['roots_revision'])
                details = dict(target_root=root['path'], **root_scope)
                with self._project(owner, project_id, provider, root_scope) as (binding, scope, db), _WRITER:
                    history = self._history(db, scope, provider, binding)
                    result['history'].extend({**item, **details} for item in history)
                    item = self._selection(binding, scope, provider, history, sources)
                    if item:
                        result['items'].append(dict(id=item[0], **ITEM, **details))
            result['history'].sort(key=lambda row:row['completed_at_ms'], reverse=True)
            return result
        with self._project(owner, project_id, provider) as (binding, scope, db):
            with _WRITER:
                history = self._history(db, scope, provider, binding)
                selected = self._selection(binding, scope, provider, history)
            result = skills.snapshot(binding, db, scope, provider, _WRITER)
            commands = skills.command_snapshot(binding, db, scope, provider, self.workspace.service.root, _native_convert, _WRITER)
            result["items"].extend(commands.pop("items"))
            result["history"].extend(commands.pop("history"))
            result.update(commands)
            if selected:
                result["items"].insert(0, {"id": selected[0], **ITEM})
            result["history"] = sorted(history + result["history"], key=lambda row: row["completed_at_ms"], reverse=True)
            return result

    def apply(self, owner, project_id, provider, item_ids):
        if (not isinstance(item_ids, list) or not item_ids or any(not isinstance(key, str) for key in item_ids)
                or len(set(item_ids)) != len(item_ids)):
            raise ValueError("请选择要导入的项目内容。")
        listed = self.snapshot(owner, project_id, provider)
        choices = {row["id"]: row for row in listed["history"] + listed["items"]}
        if any(key not in choices for key in item_ids):
            raise WorkspaceConflict("选中的内容已经改变，请刷新后重试。")
        result = {"imported": [], "skipped": []}
        for key in item_ids:
            row = choices[key]
            if row["kind"] == "AGENTS_MD":
                root_scope = ({k:row[k] for k in ('root_id','expected_roots_revision')}
                              if provider == 'claude-cowork' else None)
                item = self._apply_instructions(owner, project_id, provider, key, root_scope)
            else:
                with self._project(owner, project_id, provider) as (binding, scope, db):
                    item = skills.apply(binding, db, scope, provider, key, row["relative_dir"],
                                        self.workspace.service.root, _native_convert, _WRITER, kind=row["kind"])
            for status in result:
                result[status].extend(item.get(status, ()))
        return result

    def _apply_instructions(self, owner, project_id, provider, key, root_scope=None):
        with self._project(owner, project_id, provider, root_scope) as (binding, scope, db):
            with _WRITER:
                history = self._history(db, scope, provider, binding)
                if any(row["id"] == key for row in history):
                    return {"imported": [], "skipped": [ITEM]}
                selected = self._selection(binding, scope, provider, history)
                if selected is None or selected[0] != key:
                    raise WorkspaceConflict("项目说明已改变，请刷新后重新选择。")
            try:
                result = (selected[2] if provider == 'claude-cowork' else
                          convert(self.workspace.service.root, provider, selected[1], selected[2]))
            except TransportError:
                raise RuntimeError("无法读取导入组件的结果，请重试。") from None
            with _WRITER:
                history = self._history(db, scope, provider, binding)
                if any(row["id"] == key for row in history):
                    return {"imported": [], "skipped": [ITEM]}
                current = self._selection(binding, scope, provider, history)
                if not current or current[0] != key:
                    raise WorkspaceConflict("项目说明在导入期间已改变，请刷新后重试。")
                binding.verify()
                target = binding.root / TARGET
                def record_intent(stream):
                    stat = os.fstat(stream.fileno())
                    with db:
                        db.execute("INSERT OR REPLACE INTO imports VALUES(?,?,?,?,?,?,'pending')",
                                   (key, scope, provider, int(time.time()*1000), hashlib.sha256(result).hexdigest(),
                                    _digest([stat.st_dev, stat.st_ino])))
                if selected[3] is None:
                    # On Windows rename never replaces an entry which appeared
                    # since selection. Readers only see the complete, synced file.
                    descriptor, name = tempfile.mkstemp(dir=binding.root, prefix=".890-import-")
                    staged = Path(name)
                    try:
                        with os.fdopen(descriptor, "wb") as output:
                            output.write(result)
                            output.flush()
                            os.fsync(output.fileno())
                            record_intent(output)
                        binding.verify()
                        try:
                            staged.rename(target)
                        except FileExistsError:
                            raise WorkspaceConflict("目标文件已创建，请刷新后重试。") from None
                    finally:
                        staged.unlink(missing_ok=True)
                else:
                    with _open(target) as output:
                        if file_identity(os.fstat(output.fileno())) != selected[4] or output.read() != selected[3]:
                            raise WorkspaceConflict("已有说明已改变，请刷新后重试。")
                        binding.verify()
                        record_intent(output)
                        try:
                            write_open_file(output, result)
                        except OSError:
                            write_open_file(output, selected[3])
                            raise
                with db:
                    db.execute("UPDATE imports SET state='done' WHERE id=?", (key,))
            return {"imported": [ITEM], "skipped": []}


def install_routes(router, workspace, user, body, converted):
    imports = ProjectAgentImport(workspace)
    route = "/projects/{project_id}/agent-import/{provider}"

    async def call(owner, request, project_id, provider, method, *args):
        if request.query_params:
            raise HTTPException(400, "项目导入不接受查询参数。")
        try:
            result = await asyncio.to_thread(method, owner, project_id, provider, *args)
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/agent-import/chats/history")
    async def chat_history(request: Request):
        owner = user(request)
        if request.query_params:
            raise HTTPException(400, "聊天导入历史不接受查询参数。")
        from .scheduler import device_identity
        from .session_import_history import public_history
        from .session_import_journal import SessionImportJournal

        def history():
            service = workspace.service
            journal = SessionImportJournal(service.manager(owner).ledger, device_identity()['id'])
            return {'batches':public_history(service, owner, journal)}

        try:
            result = await asyncio.to_thread(history)
            return JSONResponse(result, headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    async def chat_action(request, owner, method, *args):
        if request.query_params:
            raise HTTPException(400, "聊天导入不接受查询参数。")
        def invoke():
            controller = workspace.service.chat_imports(owner)
            return getattr(controller,method)(*args)
        try:
            return JSONResponse(await asyncio.to_thread(invoke), headers={"Cache-Control":"no-store"})
        except Exception as error:
            raise converted(error) from None

    @router.get("/agent-import/chats/sources")
    async def chat_sources(request: Request):
        return await chat_action(request,user(request),'providers')

    @router.get("/agent-import/chats/sync")
    async def import_sync_state(request: Request):
        return await chat_action(request,user(request),'sync_state')

    @router.post("/agent-import/chats/sync")
    async def save_import_sync(request: Request):
        owner=user(request)
        data=await body(request)
        if ('expected_revision' not in data or not set(data)&{'enabled','item_types'}
                or set(data)-{'expected_revision','enabled','item_types'}):
            raise HTTPException(400,"导入同步设置参数无效。")
        return await chat_action(request,owner,'save_sync',data)

    @router.post("/agent-import/chats/{provider}/detect")
    async def detect_chats(request: Request, provider: str):
        owner = user(request)
        data = await body(request)
        if set(data) != {'project_id'}:
            raise HTTPException(400,"聊天来源检查参数无效。")
        return await chat_action(request,owner,'detect',provider,data['project_id'])

    @router.post("/agent-import/chats/{provider}/start")
    async def start_chat_import(request: Request, provider: str):
        owner = user(request)
        data = await body(request)
        fields={'request_id','grant_id','items','project_id'}
        if set(data) != fields and not (provider=='claude-cowork' and set(data)==fields|{'accept_new_projects'}
                                         and data['accept_new_projects'] is True):
            raise HTTPException(400,"聊天导入参数无效。")
        return await chat_action(request,owner,'submit',provider,data)

    @router.get(route)
    async def inspect_project_import(request: Request, project_id: str, provider: str):
        return await call(user(request), request, project_id, provider, imports.snapshot)

    @router.post(route)
    async def apply_project_import(request: Request, project_id: str, provider: str):
        owner = user(request)
        data = await body(request)
        if set(data) != {"item_ids"}:
            raise HTTPException(400, "项目导入参数无效。")
        return await call(owner, request, project_id, provider, imports.apply, data["item_ids"])
