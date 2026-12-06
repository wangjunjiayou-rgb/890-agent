"""Read-only, project-bound Git comparisons and selected-file content versions."""
from __future__ import annotations

import difflib
import hashlib
import json
from pathlib import PurePosixPath
import re

from .artifact_access import file_identity, open_registered_file
from .workspace import DIFF_LIMIT, DOWNLOAD_LIMIT, WorkspaceConflict


MODES = {"uncommitted", "staged", "unstaged", "branch", "commit"}
CONTEXTS = {3, 20, 100}
GIT_TEXT_LIMIT = 5 * 1024 * 1024
KINDS = {"A": "added", "D": "deleted", "M": "modified", "R": "renamed", "C": "copied", "T": "type_changed", "U": "unmerged", "?": "untracked"}
REASONS = {"over_text_limit": "文件超过 5 MiB，暂不展示文本差异，请在本地 Git 工具中查看。",
           "over_fingerprint_limit": "文件超过 50 MiB，暂不读取文件内容，请在本地 Git 工具中查看。",
           "unmerged_or_special_file": "此文件有未解决的合并冲突或属于特殊文件，暂不展示文本差异。",
           "missing_object": "此侧缺少可读取的 Git 对象，不能使用当前磁盘内容代替历史版本。",
           "not_utf8": "此文件不是 UTF-8 文本，请在本地 Git 工具中查看。",
           "binary": "此文件是二进制文件，不能展开文本差异。"}


def _version(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()


def _lines(text):
    # Git separates lines at LF, not Unicode separators, vertical tab or form feed.
    parts = text.split("\n")
    return [part + "\n" for part in parts[:-1]] + ([parts[-1]] if parts[-1] else [])


def _patch_uses_normalized_worktree(patch, data):
    """Recognize Git's CRLF conversion by the target blob ID in its full-index header."""
    if not data or b"\r\n" not in data:
        return False
    header = patch.partition(b"\n@@ ")[0]
    match = re.search(rb"^index [0-9a-f]+\.\.([0-9a-f]{40}(?:[0-9a-f]{24})?)(?: [0-7]{6})?$", header, re.M)
    if not match:
        return False
    oid = match[1].decode("ascii")
    normalized = data.replace(b"\r\n", b"\n")
    digest = hashlib.new("sha1" if len(oid) == 40 else "sha256")
    digest.update(b"blob %d\0" % len(normalized))
    digest.update(normalized)
    return digest.hexdigest() == oid


class GitChanges:
    def __init__(self, workspace):
        self.workspace = workspace

    def _git(self, root, args, **kwargs):
        return self.workspace._git(root, args, **kwargs)

    def _validate_path(self, root, path, *, objects_only=False):
        if not isinstance(path, str) or not path or "\0" in path or ":" in path:
            raise ValueError("请选择项目内的相对文件路径")
        relative = PurePosixPath(path.replace("\\", "/"))
        if not relative.parts or relative.is_absolute() or ".." in relative.parts or any(part.lower() == ".git" for part in relative.parts):
            raise ValueError("不能访问项目外的路径或 Git 内部文件")
        if not objects_only:
            self.workspace.resolve(root, path, missing=True)

    def _baseline(self, root, mode, base_branch, commit):
        if mode not in MODES or (base_branch is not None and mode != "branch") or (commit is not None and mode != "commit"):
            raise ValueError("无效的差异来源或比较参数")
        if not self.workspace._repository(root):
            raise ValueError("请选择 Git 仓库的根文件夹")
        head = self._git(root, ["rev-parse", "--verify", "HEAD^{commit}"], check=False).stdout.decode().strip() or None
        empty = None
        def empty_tree():
            nonlocal empty
            if empty is None:
                empty = self._git(root, ["hash-object", "-t", "tree", "--stdin"], input=b"").stdout.decode().strip()
            return empty
        base, target, base_tip = head, None, None
        if mode == "unstaged":
            base, args = None, []
        elif mode == "staged":
            base = head or empty_tree()
            args = ["--cached", base]
        elif mode == "uncommitted":
            base = head or empty_tree()
            args = [base]
        elif mode == "branch":
            from .code_review_git import resolve_branch
            base_tip = resolve_branch(self.workspace, root, base_branch)
            if not head:
                raise ValueError("当前 HEAD 不存在")
            merged = self._git(root, ["merge-base", head, base_tip], check=False)
            if merged.returncode or not merged.stdout.strip():
                raise ValueError("当前分支与基准分支没有可用的共同祖先")
            base = merged.stdout.decode().strip()
            args = [base]
        else:
            if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-fA-F]{40}|[0-9a-fA-F]{64}", commit):
                raise ValueError("请选择完整的本地提交标识")
            target = commit.lower()
            kind = self._git(root, ["cat-file", "-t", target], check=False)
            if kind.returncode or kind.stdout.strip() != b"commit":
                raise ValueError("所选本地提交不存在")
            parents = self._git(root, ["rev-list", "--parents", "-n", "1", target]).stdout.decode().split()
            base = parents[1] if len(parents) > 1 else empty_tree()
            args = [base, target]
        return {"mode": mode, "base_branch": base_branch, "base_oid": base, "base_branch_oid": base_tip,
                "head_oid": head, "commit_oid": target, "base_kind": "index" if mode == "unstaged" else "empty_tree" if base == empty else "commit",
                "target_kind": "index" if mode == "staged" else "commit" if mode == "commit" else "worktree"}, args

    def _collect(self, root, mode, base_branch, commit):
        baseline, args = self._baseline(root, mode, base_branch, commit)
        raw = self._git(root, ["diff", "--raw", "-z", "--no-abbrev", "--find-renames",
            "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", *args, "--"], limit=16 * 1024 * 1024).stdout
        chunks, entries, position = raw.split(b"\0"), [], 0
        while position < len(chunks) and chunks[position]:
            header = chunks[position].decode("ascii").split()
            position += 1
            path = chunks[position].decode("utf-8", errors="strict")
            position += 1
            status, original = header[4], None
            if status[0] in "RC":
                original, path = path, chunks[position].decode("utf-8", errors="strict")
                position += 1
            entries.append({"path": path, "original_path": original, "status": status[0],
                "kind": KINDS.get(status[0], "changed"), "untracked": False,
                "old_mode": header[0][1:], "new_mode": header[1], "old_oid": header[2], "new_oid": header[3]})
        untracked = b""
        if mode in {"uncommitted", "unstaged", "branch"}:
            untracked = self._git(root, ["ls-files", "--others", "--exclude-standard", "-z"], limit=16 * 1024 * 1024).stdout
            for path in untracked.decode("utf-8", errors="strict").split("\0"):
                if path:
                    entries.append({"path": path, "original_path": None, "status": "?", "kind": "untracked",
                        "untracked": True, "old_mode": "000000", "new_mode": "100644", "old_oid": "0", "new_oid": "0"})
        # An unresolved merge can emit U and M for one path; retain the conflict.
        unique = {}
        for entry in entries:
            if entry["path"] not in unique or entry["status"] == "U":
                unique[entry["path"]] = entry
        entries = sorted(unique.values(), key=lambda item: item["path"])
        revision = _version([baseline, raw.hex(), untracked.hex()])
        return {**baseline, "revision": revision, "entries": entries}, args

    @staticmethod
    def _public(entry):
        return {key: entry[key] for key in ("path", "original_path", "status", "kind", "untracked")}

    def list(self, owner, project_id, mode="uncommitted", base_branch=None, commit=None, offset=0, revision=None):
        if type(offset) is not int or not 0 <= offset <= 100000:
            raise ValueError("差异列表页码无效")
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            view, _ = self._collect(root, mode, base_branch, commit)
            after, _ = self._baseline(root, mode, base_branch, commit)
            if any(view[key] != value for key, value in after.items()):
                raise WorkspaceConflict("比较基线在读取期间改变，请刷新。")
            if revision is not None and revision != view["revision"]:
                raise WorkspaceConflict("差异文件列表或比较基线已改变，请刷新。")
            page = view["entries"][offset:offset + 200]
            more = offset + len(page) < len(view["entries"])
            return {key: value for key, value in view.items() if key != "entries"} | {
                "revision_kind": "baseline_and_file_list", "files": [self._public(entry) | {
                    "binary": None, "additions": None, "deletions": None, "revision": None} for entry in page],
                "total": len(view["entries"]), "next_offset": offset + len(page) if more else None,
                "has_more": more, "truncated": more}

    def _blob(self, root, oid):
        if not oid.strip("0"):
            return {"identity": oid, "data": None, "reason": "missing_object"}
        size = int(self._git(root, ["cat-file", "-s", oid]).stdout)
        if size > GIT_TEXT_LIMIT:
            return {"identity": oid, "data": None, "reason": "over_text_limit"}
        return {"identity": oid, "data": self._git(root, ["cat-file", "blob", oid], limit=GIT_TEXT_LIMIT + 1).stdout, "reason": None}

    def _current(self, root, entry):
        if entry["new_mode"] == "000000":
            return {"identity": "absent", "data": b"", "reason": None}
        try:
            path = self.workspace.resolve(root, entry["path"])
            details = path.stat()
        except (OSError, ValueError):
            raise WorkspaceConflict("文件在读取前已改变或无法访问，请刷新。") from None
        if details.st_size > DOWNLOAD_LIMIT:
            return {"identity": None, "data": None, "reason": "over_fingerprint_limit"}
        checksum, data, size = hashlib.sha256(), bytearray(), 0
        try:
            with open_registered_file(path, file_identity(details)) as source:
                while chunk := source.read(65536):
                    size += len(chunk)
                    if size > DOWNLOAD_LIMIT:
                        raise ValueError("文件在读取期间变大")
                    checksum.update(chunk)
                    if details.st_size <= GIT_TEXT_LIMIT:
                        data.extend(chunk)
                if size != details.st_size or file_identity(path.stat()) != file_identity(details):
                    raise ValueError("文件在读取期间改变")
        except (OSError, ValueError):
            raise WorkspaceConflict("文件在读取时发生变化或被占用，请刷新。") from None
        return {"identity": checksum.hexdigest(), "data": bytes(data) if details.st_size <= GIT_TEXT_LIMIT else None,
                "reason": None if details.st_size <= GIT_TEXT_LIMIT else "over_text_limit"}

    def _sides(self, root, view, entry):
        for path in (entry["original_path"], entry["path"]):
            if path:
                self._validate_path(root, path, objects_only=view["target_kind"] in {"commit", "index"})
        if entry["status"] == "U" or any(entry[key] not in {"000000", "100644", "100755"} for key in ("old_mode", "new_mode")):
            return None, None, "unmerged_or_special_file"
        absent = {"identity": "absent", "data": b"", "reason": None}
        old = absent if entry["old_mode"] == "000000" else self._blob(root, entry["old_oid"])
        new = absent if entry["new_mode"] == "000000" else self._current(root, entry) if view["target_kind"] == "worktree" else self._blob(root, entry["new_oid"])
        return old, new, old["reason"] or new["reason"]

    @staticmethod
    def _file_version(view, entry, old, new):
        if old is None or new is None or old["identity"] is None or new["identity"] is None:
            return None
        return _version([{key: value for key, value in view.items() if key not in {"entries", "revision"}},
                         entry, old["identity"], new["identity"]])

    def context(self, owner, project_id, path, mode, base_branch=None, commit=None, revision=None, file_revision=None):
        """Read both actual sides for a previously reviewed file generation.

        Text is literal UTF-8, never a guessed historical working-tree version
        or a clean/smudge result. The client must validate it against its patch
        before exposing unchanged gaps (Git may normalize working-tree text).
        """
        if not isinstance(revision, str) or not revision or not isinstance(file_revision, str) or not file_revision:
            raise ValueError("展开上下文需要当前差异列表与文件版本，请刷新后重试。")
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            self._validate_path(root, path, objects_only=mode in {"commit", "staged"})
            view, _ = self._collect(root, mode, base_branch, commit)
            if revision != view["revision"]:
                raise WorkspaceConflict("差异文件列表或比较基线已改变，请刷新。")
            entry = next((item for item in view["entries"] if item["path"] == path), None)
            if entry is None:
                raise WorkspaceConflict("所选文件已不在当前差异列表中，请刷新。")
            old, new, reason = self._sides(root, view, entry)
            fingerprint = self._file_version(view, entry, old, new)
            if file_revision != fingerprint:
                raise WorkspaceConflict("文件内容已改变，请刷新差异后再展开。")
            texts = [None, None]
            if reason is None:
                if b"\0" in old["data"] or b"\0" in new["data"]:
                    reason = "binary"
                else:
                    try:
                        texts = [old["data"].decode("utf-8"), new["data"].decode("utf-8")]
                    except UnicodeDecodeError:
                        reason = "not_utf8"
            after, _ = self._collect(root, mode, base_branch, commit)
            next_entry = next((item for item in after["entries"] if item["path"] == path), None)
            if after["revision"] != view["revision"] or next_entry != entry:
                raise WorkspaceConflict("比较基线或文件列表在读取期间改变，请刷新。")
            last_old, last_new, _ = self._sides(root, after, next_entry)
            if self._file_version(after, next_entry, last_old, last_new) != fingerprint:
                raise WorkspaceConflict("文件在读取上下文期间发生变化，请刷新。")
            available = reason is None
            sides = []
            for index, (side, side_mode, oid, filename) in enumerate([
                    (old, entry["old_mode"], entry["old_oid"], entry["original_path"] or path),
                    (new, entry["new_mode"], entry["new_oid"], path)]):
                exists = side_mode != "000000"
                source = "absent" if not exists else "worktree" if index == 1 and view["target_kind"] == "worktree" else "git-object"
                text = texts[index] if available else None
                sides.append({"source": source, "path": filename, "exists": exists,
                    "oid": oid if source == "git-object" else None, "identity": side["identity"] if side else None,
                    "text": text, "line_count": text.count("\n") + int(bool(text) and not text.endswith("\n")) if text is not None else None,
                    "ends_with_newline": text.endswith("\n") if text is not None else None, "complete": available})
            return {key: value for key, value in view.items() if key not in {"entries", "revision"}} | self._public(entry) | {
                "revision": fingerprint, "view_revision": view["revision"], "available": available,
                "representation": "raw_utf8", "line_separator": "LF", "requires_diff_validation": True,
                "old": sides[0], "new": sides[1], "reason_code": reason, "reason": REASONS.get(reason)}

    def detail(self, owner, project_id, path, mode, base_branch=None, commit=None, context=3, revision=None, file_revision=None):
        if type(context) is not int or context not in CONTEXTS:
            raise ValueError("差异上下文仅支持 3、20 或 100 行")
        root = self.workspace.root(owner, project_id)
        with self.workspace.lock(root):
            self._validate_path(root, path, objects_only=mode in {"commit", "staged"})
            view, args = self._collect(root, mode, base_branch, commit)
            if revision is not None and revision != view["revision"]:
                raise WorkspaceConflict("差异文件列表或比较基线已改变，请刷新。")
            entry = next((item for item in view["entries"] if item["path"] == path), None)
            if entry is None:
                raise WorkspaceConflict("所选文件已不在当前差异列表中，请刷新。")
            old, new, reason = self._sides(root, view, entry)
            fingerprint = self._file_version(view, entry, old, new)
            if file_revision is not None and file_revision != fingerprint:
                raise WorkspaceConflict("文件内容已改变，请刷新差异后再展开。")
            binary, output = None, b""
            if reason is None:
                binary = b"\0" in old["data"] or b"\0" in new["data"]
                try:
                    old["data"].decode("utf-8")
                    text = new["data"].decode("utf-8")
                except UnicodeDecodeError:
                    reason = "not_utf8"
                if binary:
                    reason = "binary"
                if reason is None and entry["untracked"]:
                    lines = difflib.unified_diff([], _lines(text), fromfile="/dev/null",
                        tofile=json.dumps("b/" + path, ensure_ascii=False), n=context)
                    output = "".join(line if line.endswith("\n") else line + "\n\\ No newline at end of file\n" for line in lines).encode("utf-8")
                elif reason is None:
                    paths = [entry["original_path"], path] if entry["original_path"] else [path]
                    output = self._git(root, ["diff", "--patch", "--full-index", "--find-renames", "--no-color",
                        "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty", "--src-prefix=a/", "--dst-prefix=b/",
                        "--output-indicator-new=+", "--output-indicator-old=-", "--output-indicator-context= ",
                        "--unified=" + str(context), *args, "--", *paths], limit=16 * 1024 * 1024).stdout
                    if b"\nBinary files " in output:
                        binary, reason, output = True, "binary", b""
            after, _ = self._collect(root, mode, base_branch, commit)
            next_entry = next((item for item in after["entries"] if item["path"] == path), None)
            if after["revision"] != view["revision"] or next_entry != entry:
                raise WorkspaceConflict("比较基线或文件列表在读取期间改变，请刷新。")
            last_old, last_new, _ = self._sides(root, after, next_entry)
            if self._file_version(after, next_entry, last_old, last_new) != fingerprint:
                raise WorkspaceConflict("文件在读取差异期间发生变化，请刷新。")
            lines = output.decode("utf-8", errors="replace").split("\n")
            additions, deletions, in_hunk = 0, 0, False
            for line in lines:
                if line.startswith("diff --git "):
                    in_hunk = False
                elif line.startswith("@@ "):
                    in_hunk = True
                elif in_hunk:
                    additions += line.startswith("+")
                    deletions += line.startswith("-")
            truncated = len(output) > DIFF_LIMIT
            empty_file = reason is None and entry["old_mode"] == "000000" and new["data"] == b""
            return {key: value for key, value in view.items() if key not in {"entries", "revision"}} | self._public(entry) | {
                "revision": fingerprint, "view_revision": view["revision"], "context": context,
                "diff": output[:DIFF_LIMIT].decode("utf-8", errors="replace"), "binary": binary,
                "reason": REASONS.get(reason), "reason_code": reason,
                "empty_file": empty_file, "message": "新增空文件。" if empty_file else None,
                "additions": additions if reason is None else None,
                "deletions": deletions if reason is None else None,
                "truncated": truncated, "can_expand_context": in_hunk and reason is None and not truncated and context < 100,
                "worktree_crlf_normalized": bool(in_hunk and not truncated and view["target_kind"] == "worktree"
                                                 and new and _patch_uses_normalized_worktree(output, new["data"])),
                "can_expand_full_context": in_hunk and reason is None and not truncated
                    and entry["old_mode"] != "000000" and entry["new_mode"] != "000000",
                "context_strategy": "bounded_unified"}
