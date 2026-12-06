"""Project-bound files and local Git operations for the user-driven workspace."""
from __future__ import annotations

from contextlib import ExitStack, nullcontext
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import subprocess
import tempfile
import threading


TEXT_LIMIT = 1024 * 1024
DOWNLOAD_LIMIT = 50 * 1024 * 1024
DIFF_LIMIT = 2 * 1024 * 1024
OPEN_DOCUMENT_SUFFIXES = frozenset((
    '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.pdf', '.rtf',
    '.doc', '.docx', '.odt', '.ppt', '.pptx', '.odp', '.xls', '.xlsx', '.ods',
    '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.svg',
    '.mp3', '.wav', '.flac', '.m4a', '.ogg', '.mp4', '.mov', '.webm', '.avi',
    '.zip', '.7z', '.rar',
))


class WorkspaceConflict(ValueError):
    pass


class ProjectWorkspace:
    def __init__(self, service):
        self.service = service
        self._guard = threading.Lock()
        self._locks = {}
        from .workspace_git_process import bind, for_service
        self._git = bind(for_service(service), lambda *args, **kwargs: type(self)._git(*args, **kwargs))

    def root(self, owner, project_id, *, deadline=None):
        options = {'deadline': deadline} if deadline is not None else {}
        record = self.service.project_store(owner, **options).get(project_id, **options)
        return Path(self.service.workdir(record["path"])).resolve()

    def bound_root(self, owner, project_id, expected_root=None, *, deadline=None):
        root = self.root(owner, project_id, **({'deadline': deadline} if deadline is not None else {}))
        if expected_root is not None:
            if (not isinstance(expected_root, str) or not expected_root or '\0' in expected_root or
                    os.path.normcase(os.path.normpath(expected_root)) != os.path.normcase(str(root))):
                raise WorkspaceConflict('项目目录已变化，请重新搜索或打开文件。')
        self.resolve(root, '', directory=True)
        return root

    def file_binding(self, owner, project_id, expected_root=None, root_id=None, expected_roots_revision=None, write=False):
        from .workspace_roots import file_binding
        return file_binding(self, owner, project_id, expected_root, root_id, expected_roots_revision, write)

    def roots(self, owner, project_id):
        from .workspace_roots import snapshot
        return snapshot(self, owner, project_id)

    def reference(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None):
        with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return self._reference_bound(binding, relative, project_id)

    def _reference_bound(self, binding, relative, project_id=None):
        from .artifact_access import file_identity, open_registered_file
        path = self.resolve(binding.root, relative)
        identity = file_identity(path.stat())
        with open_registered_file(path, identity) as stream:
            binding.verify()
            if self.resolve(binding.root, relative) != path or file_identity(os.fstat(stream.fileno())) != file_identity(path.stat()):
                raise WorkspaceConflict('文件已改变，请重新选择。')
            return binding.fields({**({'project_id': project_id} if project_id is not None else {}), 'path': path.relative_to(binding.root).as_posix(),
                'reference': {'kind': 'file', 'name': path.name, 'path': str(path)}})

    def verify_root(self, owner, project_id, root, *, deadline=None):
        self.bound_root(owner, project_id, str(root), **({'deadline': deadline} if deadline is not None else {}))

    def lock(self, root):
        if not shutil.which('git'):
            with self._guard:
                return self._locks.setdefault(os.path.normcase(str(root)), threading.RLock())
        repository = self._git(root, ['rev-parse', '--show-toplevel'], check=False)
        if repository.returncode == 0:
            from .managed_worktrees import common_git_lock
            return common_git_lock(root)
        with self._guard:
            return self._locks.setdefault(os.path.normcase(str(root)), threading.RLock())

    @staticmethod
    def resolve(root, relative, *, directory=False, missing=False):
        if not isinstance(relative, str) or "\0" in relative or ":" in relative:
            raise ValueError("请选择项目内的相对路径")
        normalized = relative.replace("\\", "/")
        path = PurePosixPath(normalized)
        if path.is_absolute() or ".." in path.parts or any(part.lower() == ".git" for part in path.parts):
            raise ValueError("不能访问项目外的路径或 Git 内部文件")
        candidate = root.joinpath(*path.parts)
        for part in (root, *[root.joinpath(*path.parts[:i]) for i in range(1, len(path.parts) + 1)]):
            if part.is_symlink() or (part.exists() and getattr(part.stat(), "st_file_attributes", 0) & 0x400):
                raise ValueError("不支持通过链接访问文件")
        resolved = candidate.resolve()
        if not resolved.is_relative_to(root):
            raise ValueError("不能访问项目外的路径")
        if directory:
            if not resolved.is_dir():
                raise ValueError("文件夹不存在")
        elif not missing and not resolved.is_file():
            raise ValueError("文件不存在")
        return resolved

    def tree(self, owner, project_id, relative="", offset=0, expected_root=None, root_id=None, expected_roots_revision=None):
        with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return self._tree_bound(binding, relative, offset)

    def _tree_bound(self, binding, relative="", offset=0):
        root = binding.root
        directory = self.resolve(root, relative, directory=True)
        if not isinstance(offset, int) or offset < 0:
            raise ValueError("无效的目录页码")
        entries = []
        for child in directory.iterdir():
            if child.name.lower() == ".git":
                continue
            try:
                path = self.resolve(root, child.relative_to(root).as_posix(), missing=True)
                info = path.stat()
                entries.append({"name": child.name, "path": child.relative_to(root).as_posix(),
                                "kind": "directory" if child.is_dir() else "file", "size": info.st_size,
                                "modified_at": int(info.st_mtime * 1000)})
            except (OSError, ValueError):
                continue
        entries.sort(key=lambda item: (item["kind"] != "directory", item["name"].casefold()))
        page = entries[offset:offset + 300]
        more = offset + len(page) < len(entries)
        return binding.fields({"root": str(root), "path": directory.relative_to(root).as_posix() if directory != root else "",
                "entries": page, "has_more": more, "next_offset": offset + len(page) if more else None})

    @staticmethod
    def _permission_readonly(path):
        writable_bits = stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH
        return not (path.stat().st_mode & writable_bits) or not os.access(path, os.W_OK)

    @staticmethod
    def _read(path, root, *, limit=TEXT_LIMIT):
        from .text_editor_capacity import EDITOR_READ_LIMIT, loaded_state
        if limit is not None and path.stat().st_size > limit:
            raise ValueError("文件超过 20 MiB，请下载或使用本地编辑器打开" if limit == EDITOR_READ_LIMIT else "文件超过 1 MB，请下载或使用本地编辑器打开")
        with path.open('rb') as stream:
            raw = stream.read(limit + 1 if limit is not None else -1)
        if (limit is not None and len(raw) > limit) or b"\0" in raw:
            raise ValueError("此文件不适合文本编辑，请使用预览或下载")
        encoding = "utf-8-sig" if raw.startswith(b"\xef\xbb\xbf") else "utf-8"
        try:
            content = raw.decode(encoding)
        except UnicodeDecodeError:
            raise ValueError("此文件不是 UTF-8 文本，请使用本地编辑器打开") from None
        return {"path": path.relative_to(root).as_posix(), "name": path.name, "content": content,
                "revision": hashlib.sha256(raw).hexdigest(), "encoding": encoding, "size": len(raw),
                **(loaded_state(len(raw), permission_readonly=ProjectWorkspace._permission_readonly(path)) if limit == EDITOR_READ_LIMIT else {})}

    def read(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None):
        with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
            return self._read_bound(binding, relative)

    def _read_bound(self, binding, relative):
        from .text_editor_capacity import EDITOR_READ_LIMIT
        root = binding.root
        value = self._read(self.resolve(root, relative), root, limit=EDITOR_READ_LIMIT)
        return binding.fields({**value, 'root': str(root)})

    def new_document(self, owner, project_id, name, expected_root):
        from .presentation_preview import blank_document
        if (not isinstance(name, str) or not name.strip() or len(name) > 150 or name != Path(name).name
                or any(char in name for char in '/\\:<>"|?*') or any(ord(char) < 32 for char in name)
                or Path(name).is_reserved() or not name.lower().endswith(('.md', '.pptx'))):
            raise ValueError('请输入有效的 Markdown 或 PPTX 文件名。')
        data = blank_document(name)
        with self.file_binding(owner, project_id, expected_root, write=True) as binding:
            with self.lock(binding.root):
                path = self.resolve(binding.root, name, missing=True)
                binding.verify()
                # Publish the complete new file without ever replacing an existing one.
                stream = tempfile.NamedTemporaryFile(dir=binding.root, delete=False)
                temp_path = Path(stream.name)
                try:
                    with stream:
                        stream.write(data)
                    if os.name == 'nt':
                        os.rename(temp_path, path)
                    else:
                        os.link(temp_path, path)
                except FileExistsError:
                    raise ValueError('已有同名文件，请换一个名称。') from None
                finally:
                    temp_path.unlink(missing_ok=True)
                return binding.write_result({'path': name})

    def download(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None):
        """Open current disk bytes under the selected root; never create a copy."""
        source = None
        try:
            with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision) as binding:
                source, value = self._download_bound(binding, relative)
            return source, value
        except BaseException:
            if source is not None:
                source.close()
            raise

    def _download_bound(self, binding, relative):
        from .artifact_access import file_identity, open_registered_file
        source = None
        try:
            root = binding.root
            with self.lock(root):
                path = self.resolve(root, relative)
                details = path.stat()
                if details.st_size > DOWNLOAD_LIMIT:
                    raise ValueError("文件超过 50 MiB，请使用本地文件管理器复制。")
                try:
                    source = open_registered_file(path, file_identity(details))
                except (OSError, ValueError):
                    raise WorkspaceConflict("文件当前无法安全读取，请关闭占用或刷新后重试。") from None
                return source, binding.fields({"name": path.name, "size": details.st_size})
        except BaseException:
            if source is not None:
                source.close()
            raise

    def open_default(self, owner, project_id, relative, expected_root=None, root_id=None, expected_roots_revision=None):
        with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision, write=True) as binding:
            return self._open_default_bound(binding, relative)

    def _open_default_bound(self, binding, relative):
        root = binding.root
        path = self.resolve(root, relative)
        if path.suffix.lower() not in OPEN_DOCUMENT_SUFFIXES:
            raise ValueError('此文件类型请在工作台查看，或在文件管理器中自行打开；此入口不会运行程序、脚本或快捷方式。')
        opener = getattr(os, 'startfile', None)
        if opener is None:
            raise ValueError('此系统暂不支持默认应用打开。')
        binding.verify()
        try:
            opener(str(path), 'open')
        except OSError as error:
            raise ValueError('无法打开文件，请确认已安装该文件类型的默认应用。') from error
        return binding.write_result({'opened': True, 'path': path.relative_to(root).as_posix(), 'name': path.name})

    def save(self, owner, project_id, relative, content, revision, expected_root=None, root_id=None, expected_roots_revision=None):
        if not isinstance(content, str) or not isinstance(revision, str) or not revision:
            raise ValueError("保存需要文本内容与读取时的文件版本")
        with self.file_binding(owner, project_id, expected_root, root_id, expected_roots_revision, write=True) as binding:
            return self._save_bound(binding, relative, content, revision)

    def _save_bound(self, binding, relative, content, revision):
        if not isinstance(content, str) or not isinstance(revision, str) or not revision:
            raise ValueError("保存需要文本内容与读取时的文件版本")
        root = binding.root
        with self.lock(root):
            self._check_hunk_pending(root)
            path = self.resolve(root, relative)
            current = self._read(path, root, limit=None)
            if revision != current["revision"]:
                raise WorkspaceConflict("文件已被其他操作修改。请重新读取并合并修改后保存。")
            if self._permission_readonly(path):
                raise PermissionError('当前文件为只读，无法保存。')
            raw = content.encode(current["encoding"])
            if "\0" in content:
                raise ValueError("仅支持不含空字符的 UTF-8 文本文件")
            if raw == path.read_bytes():
                binding.verify()
                return binding.write_result(current)
            fd, temporary = tempfile.mkstemp(prefix=".890-save-", dir=path.parent)
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
                # Windows cannot replace a readonly destination. Keep the owned
                # temporary writable so that rejection can clean it up unchanged.
                if os.name != 'nt':
                    shutil.copymode(path, temporary)
                self.resolve(root, relative)
                if self._read(path, root, limit=None)["revision"] != revision:
                    raise WorkspaceConflict("文件在保存前发生变化，请重新读取后再保存。")
                # Final admission, under the existing file/Git lock. No store→Git long lock.
                binding.verify()
                if self._permission_readonly(path):
                    raise PermissionError('当前文件为只读，无法保存。')
                os.replace(temporary, path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            if binding.modern:
                # Receipt describes the bytes this operation committed, even if an
                # external writer changes/deletes the file immediately afterwards.
                applied = {"path": path.relative_to(root).as_posix(), "name": path.name,
                           "content": content, "revision": hashlib.sha256(raw).hexdigest(),
                           "encoding": current["encoding"], "size": len(raw)}
                return binding.write_result(applied)
            return self._read(path, root, limit=None)

    @staticmethod
    def _git(root, args, *, check=True, limit=4 * 1024 * 1024, extra=(), input=None, _index_file=None, _cancel=None, timeout=30, _deadline=None):
        if _deadline is not None:
            if (tuple(args) not in {('rev-parse', '--path-format=absolute', '--git-common-dir'),
                                   ('worktree', 'list', '--porcelain', '-z')}
                    or input is not None or _index_file is not None or _cancel is not None or extra):
                raise ValueError('查询预算仅用于只读工作树身份校验。')
            from .managed_worktree_fetch import run
            read_cancel = threading.Event()
        executable = shutil.which("git")
        if not executable:
            raise ValueError("未安装 Git，文件编辑仍可使用")
        env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
        env.update(GIT_TERMINAL_PROMPT="0", GIT_OPTIONAL_LOCKS="0", GCM_INTERACTIVE="never", GIT_NO_LAZY_FETCH="1")
        if _index_file is not None:
            env["GIT_INDEX_FILE"] = str(_index_file)
        operation = nullcontext(None)
        if os.name == 'nt' and _deadline is None and _cancel is None:
            from .workspace_git_process import current
            operation = current().operation(root)
        with operation as ordinary_run:
            try:
                # Even read-only status/diff may otherwise run repository clean filters.
                filter_command = [executable, "-C", str(root), "config", "--name-only", "--get-regexp",
                                  r"^filter\..*\.(clean|smudge|process|required)$"]
                if _deadline is not None:
                    # The two allowlisted metadata commands never convert worktree
                    # contents; avoid a second process solely to discover filters.
                    filters = None
                elif _cancel is not None:
                    if not args or args[0] not in ('fetch', 'push') or input is not None or _index_file is not None:
                        raise ValueError('Only explicit fetch or push supports cancellation')
                    from .managed_worktree_fetch import run
                    filters = run(filter_command, env=env, timeout=10, cancel=_cancel)
                elif ordinary_run is not None:
                    filters = ordinary_run(filter_command, env=env, timeout=10)
                else:
                    filters = subprocess.run(filter_command, env=env, capture_output=True, timeout=10,
                                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
                safe_filters = []
                for name in filters.stdout.decode("utf-8").splitlines() if filters is not None else ():
                    safe_filters.extend(["-c", name + ("=false" if name.endswith(".required") else "=")])
                command = [executable, "--literal-pathspecs", "-c", "core.quotepath=false", "-c", "core.fsmonitor=false",
                           "-c", f"core.hooksPath={os.devnull}", "-c", "commit.gpgsign=false", *safe_filters, *extra,
                           "-C", str(root), *args]
                if _deadline is not None:
                    result = run(command, env=env, timeout=timeout, cancel=read_cancel, deadline=_deadline)
                elif _cancel is not None:
                    result = run(command, env=env, timeout=timeout, cancel=_cancel)
                elif ordinary_run is not None:
                    result = ordinary_run(command, env=env, input=input, timeout=timeout)
                else:
                    result = subprocess.run(command, env=env, input=input, capture_output=True, timeout=timeout,
                                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            except subprocess.TimeoutExpired:
                if _deadline is not None:
                    raise TimeoutError('工作树身份查询已超时。') from None
                raise ValueError("Git 操作超时，请检查本地仓库后重试") from None
            if check and result.returncode:
                message = result.stderr.decode("utf-8", errors="replace").strip()
                raise ValueError(message[:2000] or "Git 操作未完成")
            if len(result.stdout) > limit:
                raise ValueError("Git 结果过大，请在本地 Git 工具中操作")
            return result

    def _repository(self, root):
        result = self._git(root, ["rev-parse", "--show-toplevel"], check=False)
        return result.returncode == 0 and Path(result.stdout.decode("utf-8").strip()).resolve() == root

    def _check_hunk_pending(self, root):
        hunks = getattr(self, "_hunks", None)
        if hunks is not None:
            hunks.require_settled(root)

    def git_repository(self, owner, project_id):
        root = self.root(owner, project_id)
        return {"root": str(root), "repository": bool(shutil.which("git") and self._repository(root))}

    def git_status(self, owner, project_id):
        root = self.root(owner, project_id)
        with self.lock(root):
            return self._status(root)

    def _status(self, root):
        if not shutil.which("git"):
            return {"available": False, "repository": False, "reason": "未安装 Git", "entries": []}
        if not self._repository(root):
            return {"available": True, "repository": False, "reason": "请选择 Git 仓库的根文件夹", "entries": []}
        status = self._git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=all"]).stdout
        branch = self._git(root, ["symbolic-ref", "--short", "-q", "HEAD"], check=False).stdout.decode("utf-8").strip()
        head = self._git(root, ["rev-parse", "--verify", "HEAD"], check=False).stdout
        index = self._git(root, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--raw", "-z"]).stdout
        parts = status.decode("utf-8", errors="replace").split("\0")
        entries, stamps = [], []
        i = 0
        while i < len(parts) and parts[i]:
            entry = parts[i]
            i += 1
            original = None
            if entry[0] in "RC" or entry[1] in "RC":
                original = parts[i]
                i += 1
            name = entry[3:]
            entries.append({"path": name, "original_path": original,
                            "index_status": entry[0], "worktree_status": entry[1]})
            try:
                path = self.resolve(root, name, missing=True)
                info = path.stat()
                stamps.append((name, info.st_size, info.st_mtime_ns))
            except (OSError, ValueError):
                stamps.append((name, None, None))
        revision = hashlib.sha256(status + head + branch.encode("utf-8") + index + json.dumps(stamps).encode()).hexdigest()
        return {"available": True, "repository": True, "branch": branch or "分离 HEAD", "entries": entries,
                "revision": revision}

    def git_diff(self, owner, project_id, relative="", staged=False):
        root = self.root(owner, project_id)
        if not self._repository(root):
            raise ValueError("请选择 Git 仓库的根文件夹")
        args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--stat", "--patch"]
        if staged:
            args.append("--cached")
        if relative:
            self.resolve(root, relative, missing=True)
            args.extend(["--", relative])
        result = self._git(root, args, limit=16 * 1024 * 1024)
        output = result.stdout
        if not output and relative and not staged:
            untracked = self._git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", relative]).stdout
            if relative in untracked.decode("utf-8", errors="replace").split("\0"):
                return {"path": relative, "staged": False, "diff": self.read(owner, project_id, relative)["content"],
                        "truncated": False, "untracked": True}
        return {"path": relative, "staged": bool(staged), "diff": output[:DIFF_LIMIT].decode("utf-8", errors="replace"),
                "truncated": len(output) > DIFF_LIMIT}

    def git_branches(self, owner, project_id):
        root = self.root(owner, project_id)
        with self.lock(root):
            return self._branches(root)

    def _branches(self, root):
        status = self._status(root)
        if not status.get("repository"):
            return {"status": status, "current": None, "branches": [], "truncated": False}
        current = self._git(root, ["symbolic-ref", "--short", "-q", "HEAD"], check=False).stdout.decode("utf-8").strip()
        raw = self._git(root, ["for-each-ref", "--sort=refname", "--count=501",
            "--format=%(refname:lstrip=2)%00%(objectname)%00%(worktreepath)", "refs/heads/"]).stdout
        branches = []
        for line in raw.decode("utf-8", errors="replace").splitlines():
            name, head, worktree = line.split("\0", 2)
            branches.append({"name": name, "head": head, "current": name == current,
                             "worktree_path": worktree or None})
        return {"status": status, "current": current or None, "branches": branches[:500], "truncated": len(branches) > 500}

    def git_history(self, owner, project_id, limit=30, offset=0):
        if type(limit) is not int or not 1 <= limit <= 100 or type(offset) is not int or not 0 <= offset <= 10000:
            raise ValueError("提交历史分页参数无效")
        root = self.root(owner, project_id)
        with self.lock(root):
            status = self._status(root)
            head = self._git(root, ["rev-parse", "--verify", "HEAD"], check=False).stdout.decode().strip() if status.get("repository") else ""
            commits = []
            if head:
                raw = self._git(root, ["log", "--no-decorate", "--no-show-signature", f"--max-count={limit + 1}",
                    f"--skip={offset}", "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%B%x00%cI%x00", head, "--"]).stdout
                fields = raw.decode("utf-8", errors="replace").split("\0")
                for position in range(0, len(fields) - 1, 7):
                    identity, parents, author, date, subject, message, committed_at = fields[position:position + 7]
                    identity = identity.strip()
                    commits.append({"id": identity, "short_id": identity[:8], "parents": parents.split(),
                                    "subject": subject, "author": author, "date": date,
                                    "message": message, "committed_at": committed_at})
            return {"head": head or None, "revision": status.get("revision"), "commits": commits[:limit],
                    "next_offset": offset + limit if len(commits) > limit else None}

    def _branch_name(self, root, name):
        if (not isinstance(name, str) or not name or len(name) > 200 or name.startswith("-") or "@{" in name
                or any(ord(character) < 32 for character in name)
                or self._git(root, ["check-ref-format", "--branch", name], check=False).returncode):
            raise ValueError("请输入有效的本地分支名称")
        return "refs/heads/" + name

    def git_create_branch(self, owner, project_id, name, revision):
        root = self.root(owner, project_id)
        with self.lock(root):
            self._check_git_revision(root, revision)
            self._branch_name(root, name)
            if self._git(root, ["rev-parse", "--verify", "HEAD"], check=False).returncode:
                raise ValueError("请先完成仓库的第一次提交，再创建分支。")
            self._git(root, ["branch", "--", name, "HEAD"])
            return {**self._branches(root), "created": name}

    def git_create_checkout_branch(self, owner, project_id, name, revision, *, _expected_root, _cancel, _on_start):
        return self.git_switch_branch(owner, project_id, name, revision,
                                      _new=True, _expected_root=_expected_root, _cancel=_cancel, _on_start=_on_start)

    def git_switch_branch(self, owner, project_id, name, revision, *, _new=False, _expected_root=None, _cancel=None, _on_start=None):
        with ExitStack() as locks:
            # Keep manager creation and task dispatch excluded through checkout.
            # Do not wait for a manager that may be asking the service for tools.
            locks.enter_context(getattr(self.service, "lock", nullcontext()))
            managers = list(getattr(self.service, "managers", {}).values())
            for manager in managers:
                if not manager._lock.acquire(blocking=False):
                    raise WorkspaceConflict("任务状态正在变化，请稍后再切换分支。")
                locks.callback(manager._lock.release)
            root = self.root(owner, project_id)
            if _expected_root is not None and root != _expected_root:
                raise WorkspaceConflict("项目目录已改变，未创建分支。")
            locks.enter_context(self.lock(root))
            for manager in managers:
                directories = [Path(task["workdir"]).resolve() for task in manager.active_tasks()]
                if any(directory == root or directory in root.parents or root in directory.parents for directory in directories):
                    raise WorkspaceConflict("此目录仍有任务或上下文整理在运行，请等待完成后再切换分支。")
            self._check_git_revision(root, revision)
            reference = self._branch_name(root, name)
            exists = self._git(root, ["show-ref", "--verify", "--quiet", reference], check=False).returncode == 0
            if _new:
                if exists:
                    raise WorkspaceConflict("分支已存在，请选择新的名称；不会重用或覆盖已有分支。")
                if self._git(root, ["rev-parse", "--verify", "HEAD"], check=False).returncode:
                    raise ValueError("请先完成仓库的第一次提交，再创建分支。")
                reference = "HEAD"
            else:
                if not exists:
                    raise ValueError("所选本地分支不存在，请刷新分支列表。")
                dirty = self._git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none"]).stdout
                if dirty:
                    raise WorkspaceConflict("工作区有未提交或未跟踪的修改，请先处理后再切换分支。")
            occupied = "" if _new else self._git(root, ["for-each-ref", "--format=%(worktreepath)", reference]).stdout.decode("utf-8").strip()
            if occupied and Path(occupied).resolve() != root:
                raise WorkspaceConflict("此分支正由另一个工作树使用，请在对应工作树中操作。")
            # Inspect target attributes before checkout; never run smudge/LFS hooks
            # or silently replace filtered files with unprocessed repository blobs.
            files = self._git(root, ["ls-tree", "-r", "-z", "--name-only", reference]).stdout
            if files:
                attrs = self._git(root, ["check-attr", "--source=" + reference, "-z", "--stdin", "filter"], input=files).stdout.decode("utf-8").split("\0")
                if any(value not in {"unspecified", "unset", ""} for value in attrs[2::3]):
                    raise ValueError("目标分支使用 Git LFS 或自定义过滤器，请在本地 Git 工具中切换，避免改变文件格式。")
            if _cancel is not None and _cancel.is_set():
                raise WorkspaceConflict("已取消，未开始创建分支。")
            args = ["switch", "--no-guess", "--no-recurse-submodules", "--no-overwrite-ignore"]
            args += ["--no-track", "-c", name, "HEAD"] if _new else ["--", name]
            if _on_start is not None:
                _on_start()
            result = self._git(root, args, check=False)
            if result.returncode:
                raise WorkspaceConflict(result.stderr.decode("utf-8", errors="replace").strip()[:2000] or "分支切换未完成，请刷新仓库状态。")
            return {**self._branches(root), "switched": name, **({"created": name} if _new else {})}

    def git_change(self, owner, project_id, operation, paths, revision):
        root = self.root(owner, project_id)
        if not isinstance(paths, list) or not paths or len(paths) > 300 or any(not isinstance(p, str) or not p for p in paths):
            raise ValueError("请选择需要操作的文件")
        with self.lock(root):
            self._check_git_revision(root, revision)
            for path in paths:
                self.resolve(root, path, missing=True)
            if operation == "stage":
                self._check_filters(root, paths)
                self._git(root, ["add", "--", *paths])
            elif operation == "unstage":
                has_head = self._git(root, ["rev-parse", "--verify", "HEAD"], check=False).returncode == 0
                args = ["restore", "--staged", "--"] if has_head else ["rm", "--cached", "--force", "--ignore-unmatch", "--"]
                self._git(root, [*args, *paths])
            else:
                raise ValueError("不支持的 Git 操作")
            return self._status(root)

    def _check_filters(self, root, paths):
        names = self._git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *paths]).stdout
        files = list(dict.fromkeys(name for name in names.decode("utf-8").split("\0") if name))
        for offset in range(0, len(files), 50):
            attrs = self._git(root, ["check-attr", "-z", "filter", "--", *files[offset:offset + 50]]).stdout.decode("utf-8").split("\0")
            if any(value not in {"unspecified", "unset", ""} for value in attrs[2::3]):
                raise ValueError("所选文件使用 Git LFS 或自定义过滤器，请在本地终端中暂存和提交，避免改变文件格式。")

    def _check_git_revision(self, root, revision):
        self._check_hunk_pending(root)
        current = self._status(root)
        if not current.get("repository"):
            raise ValueError(current.get("reason", "请选择 Git 仓库"))
        if not isinstance(revision, str) or current["revision"] != revision:
            raise WorkspaceConflict("仓库已发生变化，请刷新差异后再操作。")
        return current

    def git_commit(self, owner, project_id, message, revision, include_unstaged=False, *, _expected_root=None):
        if not isinstance(include_unstaged, bool):
            raise ValueError("是否包含未暂存更改必须为布尔值")
        if not isinstance(message, str) or not message.strip() or len(message) > 4000 or "\0" in message:
            raise ValueError("请输入不超过 4000 字的提交说明")
        root = self.root(owner, project_id)
        if _expected_root is not None and root != _expected_root:
            raise WorkspaceConflict('项目目录已改变，未创建提交。')
        with self.lock(root):
            current = self._check_git_revision(root, revision)
            if include_unstaged:
                paths = list(dict.fromkeys(path for item in current["entries"]
                                           if item["index_status"] != "!" and item["worktree_status"] != " "
                                           for path in (item["path"], item.get("original_path") if item["worktree_status"] == "R" else None) if path))
                for path in paths:
                    self.resolve(root, path, missing=True)
                for offset in range(0, len(paths), 50):
                    self._check_filters(root, paths[offset:offset + 50])
                if paths:
                    self._git(root, ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
                              input=("\0".join(paths) + "\0").encode("utf-8"))
                    current = self._status(root)
            if not any(item["index_status"] not in {" ", "?", "!"} for item in current["entries"]):
                raise ValueError("没有已暂存的修改")
            self._check_filters(root, [item["path"] for item in current["entries"] if item["index_status"] not in {" ", "?", "!"}])
            self._git(root, ["commit", "--no-verify", "-m", message.strip()])
            commit = self._git(root, ["rev-parse", "HEAD"]).stdout.decode().strip()
            return {"commit": commit, "status": self._status(root)}
