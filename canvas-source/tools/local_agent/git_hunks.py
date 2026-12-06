"""Reviewed single-hunk index transactions; never writes worktree content."""
from __future__ import annotations

from contextlib import ExitStack, contextmanager, nullcontext
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time

from .git_changes import GitChanges
from .workspace import WorkspaceConflict


TTL = 600
INDEX_LIMIT = 16 * 1024 * 1024
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
PENDING = {"prepared", "applying", "unknown"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


class GitHunks:
    def __init__(self, workspace, changes=None):
        self.workspace = workspace
        self.changes = changes or GitChanges(workspace)
        self.tokens = {}
        self.token_lock = threading.RLock()
        state = getattr(workspace.service, "state", None)
        self.database = Path(state) / "git-hunks.sqlite" if state is not None else None
        workspace._hunks = self

    @contextmanager
    def _db(self):
        if self.database is None:
            raise ValueError("当前服务没有可用的 Git 操作收据存储。")
        self.database.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.database, timeout=10)
        try:
            with db:
                db.execute("PRAGMA synchronous=FULL")
                db.execute("CREATE TABLE IF NOT EXISTS operations (owner TEXT, key TEXT, root TEXT, value TEXT, PRIMARY KEY(owner,key))")
                yield db
        finally:
            db.close()

    def _rows(self, owner=None, key=None, root=None):
        if self.database is None or not self.database.exists():
            return []
        terms, args = [], []
        for column, value in (("owner", owner), ("key", key), ("root", root)):
            if value is not None:
                terms.append(column + "=?")
                args.append(value)
        with self._db() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT value FROM operations" + (" WHERE " + " AND ".join(terms) if terms else ""), args)]

    def _save(self, record):
        with self._db() as db:
            db.execute("INSERT OR REPLACE INTO operations VALUES(?,?,?,?)", (record["owner"], record["idempotency_key"], record["root"], json.dumps(record)))

    def _claim(self, record):
        with self._db() as db:
            return db.execute("INSERT OR IGNORE INTO operations VALUES(?,?,?,?)", (record["owner"], record["idempotency_key"], record["root"], json.dumps(record))).rowcount == 1

    @staticmethod
    def _root_key(root):
        return os.path.normcase(str(root))

    def require_settled(self, root):
        if any(row["state"] in PENDING for row in self._rows(root=self._root_key(root))):
            raise WorkspaceConflict("此项目有尚未核实的 Git 操作，请先核对操作结果。")

    def remove_project(self, owner, project_id):
        # Retain the authorized root/receipt recovery path while an outcome is unresolved.
        with self._admit(owner, project_id, metadata_removal=True) as root:
            self.require_settled(root)
            return self.workspace.service.remove_project(owner, project_id)

    @staticmethod
    def _public(record):
        if record is None:
            return {"receipt": None}
        public = {key: record.get(key) for key in ("idempotency_key", "project_id", "path", "operation", "state", "message", "outcome")}
        if public["state"] in {"prepared", "applying"}:
            public.update(state="unknown", message="操作尚未确认，请核对结果；不会自动再次应用。")
        return {"receipt": public}

    @staticmethod
    def _validate_key(key):
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("需要有效的操作幂等标识。")

    @staticmethod
    def _signature(token):
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{20,160}", token):
            raise ValueError("差异块凭据无效，请刷新。")
        return digest(token.encode())

    @contextmanager
    def _admit(self, owner, project_id, *, metadata_removal=False):
        service = self.workspace.service
        with ExitStack() as locks:
            locks.enter_context(getattr(service, "lock", nullcontext()))
            managers = list(getattr(service, "managers", {}).values())
            for manager in managers:
                if not manager._lock.acquire(blocking=False):
                    raise WorkspaceConflict("任务状态正在变化，请稍后再操作。")
                locks.callback(manager._lock.release)
            root = self.workspace.root(owner, project_id)
            # Readers can already hold this repository while resolving their project.
            # Release the service and manager locks on contention so those reads finish.
            repo_lock = self.workspace.lock(root)
            if not repo_lock.acquire(blocking=False):
                raise WorkspaceConflict("项目正在读取或更新 Git 状态，请稍后重试。")
            locks.callback(repo_lock.release)
            for manager in ([] if metadata_removal else managers):
                for task in manager.active_tasks():
                    directory = Path(task["workdir"]).resolve()
                    if directory == root or directory in root.parents or root in directory.parents:
                        raise WorkspaceConflict("此目录仍有任务或上下文整理运行，请等待完成后再操作差异块。")
            yield root

    def _index_path(self, root):
        gitdir = root / ".git"
        if not gitdir.is_dir() or gitdir.is_symlink() or getattr(gitdir.stat(), "st_file_attributes", 0) & 0x400:
            raise ValueError("此仓库形态暂不支持单块操作，请使用本地 Git 工具。")
        index = Path(self.workspace._git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]).stdout.decode().strip())
        if (index != gitdir / "index" or index.is_symlink() or
                index.exists() and getattr(index.stat(), "st_file_attributes", 0) & 0x400):
            raise ValueError("当前索引形态暂不支持单块操作。")
        return index

    def _index(self, root):
        index = self._index_path(root)
        if not index.is_file():
            raise ValueError("当前索引不存在，请刷新或使用本地 Git 工具。")
        info = index.stat()
        if info.st_nlink != 1 or getattr(info, "st_file_attributes", 0) & 0x400 or info.st_size > INDEX_LIMIT:
            raise ValueError("当前索引形态或大小暂不支持单块操作。")
        if self.workspace._git(root, ["rev-parse", "--shared-index-path"]).stdout.strip():
            raise ValueError("拆分索引暂不支持单块操作，请使用本地 Git 工具。")
        if self.workspace._git(root, ["config", "--bool", "core.sparseCheckout"], check=False).stdout.strip() == b"true":
            raise ValueError("稀疏检出暂不支持单块操作，请使用本地 Git 工具。")
        raw = self._index_bytes(index)
        if len(raw) > INDEX_LIMIT or raw[:4] != b"DIRC" or int.from_bytes(raw[4:8], "big") not in {2, 3}:
            raise ValueError("此索引版本暂不支持单块操作，请使用本地 Git 工具。")
        return index, raw

    @staticmethod
    def _index_bytes(index):
        with index.open("rb") as stream:
            raw = stream.read(INDEX_LIMIT + 1)
        if len(raw) > INDEX_LIMIT:
            raise ValueError("索引超过单块操作大小限制，请使用本地 Git 工具。")
        return raw

    @contextmanager
    def _index_lock(self, index):
        path = index.with_name(index.name + ".lock")
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            raise WorkspaceConflict("Git 索引被其他操作锁定，请等待完成后再核对；不会移除已有锁。") from None
        identity = os.fstat(fd)
        stream = os.fdopen(fd, "wb")
        try:
            yield path, stream
        finally:
            stream.close()
            try:
                current = path.lstat()
                if (current.st_dev, current.st_ino) == (identity.st_dev, identity.st_ino):
                    path.unlink()
            except FileNotFoundError:
                pass

    @staticmethod
    def _split(diff):
        lines = diff.split("\n")
        starts = [i for i, line in enumerate(lines) if HUNK.match(line)]
        if not starts:
            return []
        header = "\n".join(lines[:starts[0]]) + "\n"
        result = []
        for number, start in enumerate(starts):
            end = starts[number + 1] if number + 1 < len(starts) else len(lines)
            chunk = "\n".join(lines[start:end])
            if not chunk.endswith("\n"):
                chunk += "\n"
            match = HUNK.match(lines[start])
            result.append({"id": "hunk-" + str(number), "header": lines[start], "old_start": int(match[1]),
                "old_lines": int(match[2] or 1), "new_start": int(match[3]), "new_lines": int(match[4] or 1),
                "patch": (header + chunk).encode("utf-8")})
        return result

    def _eligible(self, root, result):
        if self.database is None:
            raise ValueError("当前服务暂不支持单块操作收据。")
        if result["mode"] not in {"staged", "unstaged"}:
            raise ValueError("单块操作仅适用于暂存区或未暂存的差异。")
        if result["kind"] != "modified" or result["original_path"] or result["binary"] or result["truncated"] or result["reason"]:
            raise ValueError("此差异暂不支持单块操作，请使用整文件操作或本地 Git 工具。")
        path = result["path"]
        self.workspace.resolve(root, path)
        self.workspace._check_filters(root, [path])
        for cached in ([], ["--cached"]):
            attrs = self.workspace._git(root, ["check-attr", *cached, "-z", "filter", "working-tree-encoding", "ident", "--", path]).stdout.split(b"\0")
            if any(value not in {b"", b"unspecified", b"unset"} for value in attrs[2::3]):
                raise ValueError("此文件使用内容转换规则，暂不支持单块操作。")
        entries = self.workspace._git(root, ["ls-files", "-v", "--stage", "-z", "--", path]).stdout
        if not entries.startswith(b"H 100") or b" 0\t" not in entries or entries.count(b"\0") != 1:
            raise ValueError("此文件索引标记或冲突状态暂不支持单块操作。")
        if "\nold mode " in result["diff"] or "\nnew mode " in result["diff"]:
            raise ValueError("文件权限变化暂不支持单块操作。")

    def preview(self, owner, project_id, path, mode, base_branch=None, commit=None, context=3, revision=None, file_revision=None):
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            result = self.changes.detail(owner, project_id, path, mode, base_branch, commit, context, revision, file_revision)
            result.update(hunks=[], hunk_actions={"available": False, "operation": None, "reason": None, "expires_at": None})
            try:
                self.require_settled(root)
                self._eligible(root, result)
                index, before = self._index(root)
                checked = self.changes.detail(owner, project_id, path, mode, context=context, file_revision=result["revision"])
                if checked["diff"] != result["diff"] or self._index_bytes(index) != before:
                    raise WorkspaceConflict("差异或索引已改变，请刷新。")
                hunks = self._split(result["diff"])
                if not hunks:
                    raise ValueError("此文件没有可单独操作的文本差异块。")
                if len(hunks) > 128:
                    raise ValueError("此文件差异块过多，请使用整文件操作或本地 Git 工具。")
            except ValueError as error:
                result["hunk_actions"]["reason"] = str(error)
                return result
            now = time.time()
            operation = "stage" if mode == "unstaged" else "unstage"
            with self.token_lock:
                self.tokens = {key: item for key, item in self.tokens.items() if item["expires"] > now}
                for hunk in hunks:
                    if len(self.tokens) >= 512:
                        self.tokens.pop(next(iter(self.tokens)))
                    token = secrets.token_urlsafe(32)
                    self.tokens[token] = {"owner": owner, "project_id": project_id, "root": self._root_key(root), "path": path,
                        "mode": mode, "operation": operation, "context": context, "revision": result["revision"],
                        "head_oid": result["head_oid"], "index": digest(before), "patch": hunk["patch"], "expires": now + TTL}
                    result["hunks"].append({key: value for key, value in hunk.items() if key != "patch"} | {"token": token})
            result["hunk_actions"] = {"available": True, "operation": operation, "reason": None, "expires_at": int((now + TTL) * 1000)}
            return result

    def _prior(self, owner, project_id, key, signature=None, root=None):
        rows = self._rows(owner=owner, key=key)
        record = rows[0] if rows else None
        if record and record.get("kind") == "index-actions":
            raise WorkspaceConflict("此收据属于文件或分区暂存操作，请使用对应核对入口。")
        if record and record.get("operation") == "revert":
            raise WorkspaceConflict("此收据属于还原操作，请使用还原核对入口。")
        if record and (record["project_id"] != project_id or signature is not None and record["signature"] != signature):
            raise WorkspaceConflict("此操作标识已经用于另一项请求。")
        if record and root is not None and record["root"] != self._root_key(root):
            raise WorkspaceConflict("项目目录已改变，不能在新目录核对旧操作。")
        return record

    def receipt(self, owner, project_id, key):
        self._validate_key(key)
        root = self.workspace.root(owner, project_id)
        return self._public(self._prior(owner, project_id, key, root=root))

    def pending(self, owner, project_id):
        root = self.workspace.root(owner, project_id)
        rows = self._rows(owner=owner, root=self._root_key(root))
        return {"receipts": [self._public(record)["receipt"] for record in rows
            if record.get("operation") != "revert" and record.get("kind") != "index-actions"
            and record["project_id"] == project_id and record["state"] in PENDING]}

    def _reconcile(self, root, record):
        if record["state"] not in PENDING:
            return record
        try:
            index = self._index_path(root)
            with self._index_lock(index):
                record = self._prior(record["owner"], record["project_id"], record["idempotency_key"], record["signature"], root)
                if record["state"] not in PENDING:
                    return record
                current = digest(self._index_bytes(index))
                if record.get("after") and current == record["after"]:
                    record.update(state="completed", message="已核实所选差异块操作完成。")
                elif record.get("before") and current == record["before"]:
                    record.update(state="failed", message="当前索引与操作前一致；本请求不会再次应用。")
                else:
                    record.update(state="unknown", message="索引已发生其他变化，无法证明本次结果；请在本地 Git 工具中核对。")
                self._save(record)
                return record
        except (OSError, ValueError):
            # A competing publisher may complete after this failed lock attempt.
            # Never persist a stale unknown result without holding the index lock.
            latest = self._prior(record["owner"], record["project_id"], record["idempotency_key"], record["signature"], root)
            if latest["state"] in PENDING:
                latest = {**latest, "state": "unknown", "message": "当前无法核对 Git 索引，请等待其他 Git 操作结束后再核对。"}
            return latest

    def check(self, owner, project_id, token, key):
        self._validate_key(key)
        signature = self._signature(token) if token is not None else None
        with self._admit(owner, project_id) as root:
            record = self._prior(owner, project_id, key, signature, root)
            if record:
                return self._public(self._reconcile(root, record))
            if signature is None:
                raise ValueError("未找到此操作的收据；没有原始凭据，不能停止受理一个未知请求。")
            record = {"owner": owner, "project_id": project_id, "root": self._root_key(root), "idempotency_key": key,
                "signature": signature, "state": "failed", "path": None, "operation": None,
                "message": "此请求未被受理，已停止受理此操作标识；未应用任何差异块。"}
            index = self._index_path(root)
            with self._index_lock(index):
                if not self._claim(record):
                    return self._public(self._prior(owner, project_id, key, signature, root))
                return self._public(record)

    def _verify(self, owner, project_id, root, preview):
        result = self.changes.detail(owner, project_id, preview["path"], preview["mode"], context=preview["context"], file_revision=preview["revision"])
        self._eligible(root, result)
        if result["head_oid"] != preview["head_oid"] or preview["patch"] not in [hunk["patch"] for hunk in self._split(result["diff"])]:
            raise WorkspaceConflict("差异块或比较基线已改变，请刷新。")

    def abandon(self, owner, project_id, token, key):
        self._validate_key(key)
        signature = self._signature(token) if token is not None else None
        with self._admit(owner, project_id) as root:
            record = self._prior(owner, project_id, key, signature, root)
            if record is None:
                raise ValueError("此操作没有待核对的收据，请先核对状态。")
            if record["state"] not in PENDING:
                return self._public(record)
            index = self._index_path(root)
            with self._index_lock(index):
                record = self._prior(owner, project_id, key, signature, root)
                if record["state"] in PENDING:
                    record.update(state="abandoned", outcome="unknown", message="已停止核对此次结果；未撤销或重做更改，请刷新后按当前索引继续。")
                    self._save(record)
                return self._public(record)

    def _entries(self, root, index=None):
        return self.workspace._git(root, ["ls-files", "-v", "--stage", "-z"], _index_file=index, limit=INDEX_LIMIT).stdout.split(b"\0")

    def apply(self, owner, project_id, token, key):
        self._validate_key(key)
        signature = self._signature(token)
        with self._admit(owner, project_id) as root:
            prior = self._prior(owner, project_id, key, signature, root)
            if prior:
                return self._public(prior)
            self.require_settled(root)
            with self.token_lock:
                preview = self.tokens.get(token)
            if not preview or preview["expires"] <= time.time():
                raise WorkspaceConflict("差异块凭据已过期，请刷新差异后再操作。")
            if any(preview[name] != value for name, value in (("owner", owner), ("project_id", project_id), ("root", self._root_key(root)))):
                raise WorkspaceConflict("差异块不属于当前项目或用户。")
            index, _ = self._index(root)
            with self._index_lock(index) as (lockpath, stream):
                prior = self._prior(owner, project_id, key, signature, root)
                if prior:
                    return self._public(prior)
                self.require_settled(root)
                before = self._index_bytes(index)
                if digest(before) != preview["index"]:
                    raise WorkspaceConflict("Git 索引已改变，请刷新差异。")
                self._verify(owner, project_id, root, preview)
                record = {key: value for key, value in preview.items() if key in {"owner", "project_id", "root", "path", "operation"}}
                record.update(idempotency_key=key, signature=signature, state="prepared", before=digest(before), after=None,
                    message="正在准备所选差异块。")
                if not self._claim(record):
                    return self._public(self._prior(owner, project_id, key, signature, root))
                temporary = None
                try:
                    fd, name = tempfile.mkstemp(prefix="890-hunk-", dir=index.parent)
                    temporary = Path(name)
                    with os.fdopen(fd, "wb") as candidate:
                        candidate.write(before)
                    original_entries = self._entries(root)
                    args = ["apply", "--cached", "--whitespace=nowarn"]
                    if preview["operation"] == "unstage":
                        args.append("--reverse")
                    self.workspace._git(root, args, input=preview["patch"], _index_file=temporary)
                    path_suffix = b"\t" + preview["path"].encode("utf-8")
                    others = lambda rows: [row for row in rows if not row.endswith(path_suffix)]
                    candidate_entries = self._entries(root, temporary)
                    if others(original_entries) != others(candidate_entries):
                        raise WorkspaceConflict("候选索引改变了其他文件，未发布任何修改。")
                    selected_before = [row.split(b"\t", 1)[0].split() for row in original_entries if row.endswith(path_suffix)]
                    selected_after = [row.split(b"\t", 1)[0].split() for row in candidate_entries if row.endswith(path_suffix)]
                    if (len(selected_before) != 1 or len(selected_after) != 1 or
                            selected_before[0][:2] + selected_before[0][3:] != selected_after[0][:2] + selected_after[0][3:] or
                            selected_before[0][2] == selected_after[0][2]):
                        raise WorkspaceConflict("候选索引的文件身份不符合所选差异块，未发布修改。")
                    self.workspace._git(root, ["cat-file", "-e", selected_after[0][2].decode() + "^{blob}"])
                    after = self._index_bytes(temporary)
                    if after == before:
                        raise WorkspaceConflict("差异块未改变候选索引，请刷新。")
                    self._verify(owner, project_id, root, preview)
                    if self._index_bytes(index) != before:
                        raise WorkspaceConflict("Git 索引在操作期间改变，未发布候选修改。")
                    record.update(state="applying", after=digest(after), message="正在发布所选差异块。")
                    self._save(record)
                    stream.write(after)
                    stream.flush()
                    os.fsync(stream.fileno())
                    shutil.copymode(index, lockpath)
                    self._verify(owner, project_id, root, preview)
                    if self._index_bytes(index) != before:
                        raise WorkspaceConflict("Git 索引在发布前改变，未发布候选修改。")
                    held, present = os.fstat(stream.fileno()), lockpath.lstat()
                    if (held.st_dev, held.st_ino) != (present.st_dev, present.st_ino):
                        raise WorkspaceConflict("索引锁身份已改变，未发布候选修改。")
                    stream.close()
                    os.replace(lockpath, index)
                    record.update(state="completed", message="已暂存所选差异块。" if preview["operation"] == "stage" else "已取消暂存所选差异块。")
                    self._save(record)
                except Exception:
                    # Never apply again after uncertain publication. A later check compares durable digests.
                    try:
                        current = digest(self._index_bytes(index))
                    except (OSError, ValueError):
                        current = None
                    if record.get("after") and current == record["after"]:
                        record.update(state="completed", message="已核实所选差异块操作完成。")
                    elif current == record["before"]:
                        record.update(state="failed", message="差异块操作未完成，索引保持操作前状态，请刷新后重试。")
                    else:
                        record.update(state="unknown", message="无法确认索引结果，请核对；不会自动再次应用。")
                    self._save(record)
                finally:
                    if temporary is not None:
                        temporary.unlink(missing_ok=True)
                        temporary.with_name(temporary.name + ".lock").unlink(missing_ok=True)
                return self._public(record)
