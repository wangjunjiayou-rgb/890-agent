"""Managed media storage with stable legacy URLs and resumable, verified migration."""
from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import threading
import time
import urllib.parse
import uuid
import zipfile
import httpx

from fastapi import HTTPException, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask


LAYOUT = {
    "input": ("上传/参考与附件", "assets/input", "/assets/input/"),
    "uploads": ("上传/素材", "assets/uploads", "/assets/uploads/"),
    "output": ("生成结果", "assets/output", "/assets/output/"),
    "library": ("收藏", "assets/library", "/assets/library/"),
    "exports": ("导出与报告/画布分组", "output/smart-groups", "/output/smart-groups/"),
    "reports": ("导出与报告/跨境", "data/cross_border/runs", "/api/cross-border/artifacts/"),
    "local_agent_artifacts": ("导出与报告/智能助手", "data/private/local_agent_artifacts", ""),
    "previews": ("缓存/预览", "data/media_previews", ""),
    "attachments": ("缓存/文档解析", "data/chat_attachment_cache", ""),
}
MEDIA_KINDS = {
    **{x: "image" for x in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".tiff")},
    **{x: "video" for x in (".mp4", ".webm", ".mov", ".mkv", ".avi", ".m4v", ".flv")},
    **{x: "audio" for x in (".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac")},
}


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    try:
        with temporary.open("w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.flush()
            os.fsync(handle.fileno())
        for attempt in range(6):
            try:
                os.replace(temporary, path)
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.02 * (attempt + 1))
    finally:
        temporary.unlink(missing_ok=True)


def digest(path):
    result = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def asset_library_index(data_dir, *, for_write=False):
    legacy = Path(data_dir) / "asset_library.json"
    current = legacy.parent / legacy.stem / legacy.name
    return current if for_write or current.exists() else legacy


class AssetLibrarySnapshot(dict):
    def __init__(self, value, revision=None):
        super().__init__(value)
        self.revision = revision


def read_asset_library_index(data_dir, default):
    try:
        raw = asset_library_index(data_dir).read_bytes()
    except FileNotFoundError:
        return AssetLibrarySnapshot(default())
    try:
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError("invalid catalog")
    except (UnicodeError, ValueError) as exc:
        raise HTTPException(409, "收藏索引无法读取，请恢复索引后重试。") from exc
    return AssetLibrarySnapshot(value, hashlib.sha256(raw).digest())


def write_asset_library_index(data_dir, library):
    # A running local Agent can pin data/ while still allowing atomic saves inside its children.
    target = asset_library_index(data_dir, for_write=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    with (target.parent / "write.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            previous = asset_library_index(data_dir).read_bytes()
        except FileNotFoundError:
            previous = None
        revision = hashlib.sha256(previous).digest() if previous is not None else None
        if revision != getattr(library, "revision", None):
            raise HTTPException(409, "资产库已被其他操作更新，请重新打开资产库后重试。")
        atomic_json(target, library)
        if isinstance(library, AssetLibrarySnapshot):
            library.revision = hashlib.sha256(target.read_bytes()).digest()


def contained(root, relative):
    root = Path(root).resolve()
    path = (root / str(relative).replace("\\", "/")).resolve()
    try:
        path.relative_to(root)
    except ValueError:
        raise HTTPException(400, "素材路径超出允许目录")
    return path


class MediaStorage:
    def __init__(self, base_dir, maintenance=None, active_tasks=None):
        self.base = Path(base_dir).resolve()
        self.root = self.base / "用户数据"
        self.state_dir = self.base / "data" / "media_storage"
        self.maintenance = maintenance
        self.active_tasks = active_tasks or (lambda: [])
        self.lock = threading.RLock()
        self.cancel_event = threading.Event()
        self.worker = None
        self.export_jobs = {}
        self.preview_jobs = {}
        self.preview_semaphore = None
        self._inventory = []
        self._inventory_at = 0.0
        self._inventory_ready = False
        self._inventory_refreshing = False
        self._inventory_revision = 0
        self._inventory_invalidation = 0
        self._inventory_error = ""
        self._inventory_lock = threading.Lock()
        self._reference_cache = {}
        self.aliases = self._read("aliases.json", {})
        self.allowed_origins = set(self._read("origins.json", ["http://127.0.0.1:890", "http://localhost:890", "http://[::1]:890"]))
        self._status = self._read("migration.json", {"phase": "idle", "storage_version": 1})
        if self._status.get("phase") in {"preflight", "copying", "verifying", "cleaning"}:
            self._status["phase"] = "interrupted"

    def _read(self, name, default):
        try:
            return json.loads((self.state_dir / name).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return default
        except (ValueError, OSError) as exc:
            raise RuntimeError(f"素材管理记录无法读取：{name}") from exc

    def directory(self, category):
        return self.root / LAYOUT[category][0]

    def legacy_directory(self, category):
        return self.base / LAYOUT[category][1]

    def canonical_url(self, url, follow_aliases=True):
        text = str(url or "").strip()
        parsed = urllib.parse.urlsplit(text)
        if parsed.scheme or parsed.netloc:
            if (parsed.scheme + "://" + parsed.netloc).lower() not in self.allowed_origins:
                return text
            text = parsed.path
        else:
            text = text.split("?", 1)[0].split("#", 1)[0]
        text = urllib.parse.unquote(text).replace("\\", "/")
        for _ in range(32 if follow_aliases else 0):
            target = self.aliases.get(text)
            if not target or target == text:
                break
            text = target
        return text

    def resolve(self, url):
        text = self.canonical_url(url)
        for category, (_, _, prefix) in LAYOUT.items():
            if prefix and text.startswith(prefix):
                relative = text[len(prefix):]
                if not relative:
                    return None
                candidate = contained(self.directory(category), relative)
                if candidate.is_file():
                    return candidate
                candidate = contained(self.legacy_directory(category), relative)
                return candidate if candidate.is_file() else None
        if text.startswith("/output/"):
            candidate = contained(self.base / "output", text[len("/output/"):])
            if candidate.is_file():
                return candidate
        return None

    def url_for_path(self, path):
        path = Path(path).resolve()
        for category, (_, _, prefix) in LAYOUT.items():
            for root in (self.directory(category), self.legacy_directory(category)):
                try:
                    relative = path.relative_to(root.resolve()).as_posix()
                    return prefix + urllib.parse.quote(relative, safe="/") if prefix else ""
                except ValueError:
                    continue
        return ""

    def add_alias(self, old_url, new_url):
        old = self.canonical_url(old_url, follow_aliases=False)
        new = self.canonical_url(new_url, follow_aliases=False)
        if old == new:
            return
        with self.lock:
            affected = [key for key in self.aliases if self.canonical_url(key) == old]
            # Renaming B back to A makes A the real file again, not an alias to B.
            self.aliases.pop(new, None)
            for key in affected:
                if key != new:
                    self.aliases[key] = new
            self.aliases[old] = new
            atomic_json(self.state_dir / "aliases.json", self.aliases)
        self.invalidate()

    def invalidate(self):
        self._inventory_invalidation += 1
        self._inventory_at = 0.0

    async def build_preview(self, key, callback):
        if self.preview_semaphore is None:
            self.preview_semaphore = asyncio.Semaphore(3)
        existing = self.preview_jobs.get(key)
        if existing:
            return await asyncio.shield(existing)
        async def run():
            async with self.preview_semaphore:
                return await asyncio.to_thread(callback)
        task = asyncio.create_task(run())
        self.preview_jobs[key] = task
        task.add_done_callback(lambda done: self.preview_jobs.pop(key, None))
        return await asyncio.shield(task)

    def _sources(self):
        for category in LAYOUT:
            root = self.legacy_directory(category)
            if not root.exists():
                continue
            for current, dirs, files in os.walk(root, followlinks=False):
                dirs[:] = [d for d in dirs if not Path(current, d).is_symlink()]
                for name in files:
                    path = Path(current, name)
                    if path.is_symlink() or name.endswith((".tmp", ".part")):
                        continue
                    if category == "reports" and name == "run.json":
                        continue
                    yield category, path, path.relative_to(root).as_posix()

    def preflight(self):
        counts = {}
        for category, path, _ in self._sources():
            item = counts.setdefault(category, {"files": 0, "bytes": 0})
            item["files"] += 1
            item["bytes"] += path.stat().st_size
        total = sum(item["bytes"] for item in counts.values())
        free = shutil.disk_usage(self.base).free
        return {"root": str(self.root), "categories": counts,
                "files": sum(item["files"] for item in counts.values()), "bytes": total,
                "required_bytes": total + max(64 * 1024 * 1024, total // 20), "free_bytes": free,
                "has_space": free >= total + max(64 * 1024 * 1024, total // 20),
                "active_tasks": self.active_tasks(), "storage_version": 1}

    def status(self):
        with self.lock:
            return {**{k: v for k, v in self._status.items() if k != "files"},
                    "root": str(self.root),
                    "inventory_refreshing": self._inventory_refreshing, "inventory_revision": self._inventory_revision,
                    "inventory_error": self._inventory_error}

    def _save_status(self, **changes):
        with self.lock:
            self._status.update(changes, updated_at=time.time(), storage_version=1)
            atomic_json(self.state_dir / "migration.json", self._status)

    def start_migration(self):
        with self.lock:
            if self.worker and self.worker.is_alive():
                return self.status()
            if self.active_tasks():
                raise HTTPException(409, "请等待当前任务完成后整理素材")
            operation_id = self._status.get("migration_id") or uuid.uuid4().hex
            if self.maintenance and not self.maintenance.try_begin("media-migration", operation_id):
                raise HTTPException(409, "升级或素材整理正在进行")
            try:
                self.cancel_event.clear()
                self._save_status(phase="preflight", migration_id=operation_id, error="", can_cancel=True)
                self.worker = threading.Thread(target=self.migrate, daemon=True, name="media-migration")
                self.worker.start()
            except Exception as exc:
                self.worker = None
                self._status.update(phase="failed", error=str(exc), can_cancel=False)
                try:
                    self._save_status()
                except Exception:
                    pass
                if self.maintenance:
                    self.maintenance.end("media-migration")
                raise
            return self.status()

    def cancel(self):
        self.cancel_event.set()
        return {"ok": True, **self.status()}

    def migrate(self):
        """Copy/verify every entry before deleting any legacy source; safe to resume."""
        try:
            check = self.preflight()
            if check["active_tasks"]:
                raise RuntimeError("仍有任务正在使用素材，请稍后重试")
            if not check["has_space"]:
                raise RuntimeError("剩余磁盘空间不足，旧素材保持原状")
            previous = {item["source"]: item for item in self._status.get("files", [])}
            entries = []
            for category, source, relative in self._sources():
                key = source.relative_to(self.base).as_posix()
                item = previous.get(key, {"source": key, "category": category, "relative": relative})
                entries.append(item)
            # Preserve verified entries whose originals were removed before interruption.
            current_sources = {item["source"] for item in entries}
            entries.extend(item for key, item in previous.items() if key not in current_sources)
            self._save_status(phase="copying", files=entries, total_files=len(entries), migrated_files=0)
            last_checkpoint = time.monotonic()
            for index, item in enumerate(entries):
                if self.cancel_event.is_set():
                    self._save_status(phase="cancelled", can_cancel=False)
                    return
                source = contained(self.base, item["source"])
                target = contained(self.directory(item["category"]), item["relative"])
                if not source.exists():
                    if item.get("sha256") and target.is_file() and digest(target) == item["sha256"]:
                        with self.lock:
                            self._status["migrated_files"] = index + 1
                        continue
                    raise RuntimeError("迁移源文件缺失，已停止并保留现有文件")
                signature = source.stat()
                source_hash = digest(source)
                if target.exists():
                    if digest(target) != source_hash:
                        raise RuntimeError("新旧素材存在同名不同内容文件，未覆盖，请先处理冲突")
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    temporary = target.with_name(target.name + ".migration.part")
                    try:
                        with source.open("rb") as reader, temporary.open("wb") as writer:
                            for block in iter(lambda: reader.read(1024 * 1024), b""):
                                if self.cancel_event.is_set():
                                    raise InterruptedError("素材整理已暂停")
                                writer.write(block)
                            writer.flush()
                            os.fsync(writer.fileno())
                        if digest(temporary) != source_hash or source.stat().st_mtime_ns != signature.st_mtime_ns:
                            raise RuntimeError("复制期间源文件发生变化，旧素材保持原状")
                        shutil.copystat(source, temporary)
                        os.replace(temporary, target)
                    finally:
                        temporary.unlink(missing_ok=True)
                item.update(sha256=source_hash, bytes=signature.st_size, verified=True)
                with self.lock:
                    self._status["migrated_files"] = index + 1
                if index % 25 == 0 or time.monotonic() - last_checkpoint > 2:
                    self._save_status()
                    last_checkpoint = time.monotonic()
            self._save_status(phase="verifying", can_cancel=True)
            for item in entries:
                target = contained(self.directory(item["category"]), item["relative"])
                if not target.is_file() or digest(target) != item["sha256"]:
                    raise RuntimeError("目标素材校验失败，旧素材保持原状")
            if self.cancel_event.is_set():
                self._save_status(phase="cancelled", can_cancel=False)
                return
            self._save_status(phase="cleaning", can_cancel=False)
            for index, item in enumerate(entries):
                source = contained(self.base, item["source"])
                if source.is_file():
                    if digest(source) != item["sha256"]:
                        raise RuntimeError("旧素材在校验后发生变化，已保留文件并停止清理")
                    source.unlink()
                item["source_removed"] = True
                if index % 50 == 0:
                    self._save_status()
            self._save_status(phase="completed", migrated_files=len(entries), completed_at=time.time())
            self.invalidate()
        except InterruptedError:
            self._save_status(phase="cancelled", can_cancel=False)
        except Exception as exc:
            self._save_status(phase="failed", error=str(exc), can_cancel=False)
        finally:
            if self.maintenance:
                self.maintenance.end("media-migration")

    def restore_legacy_paths(self):
        """Compatibility rollback: reconstruct verified legacy files without deleting new data."""
        copies = {}
        for category in LAYOUT:
            root = self.directory(category)
            for source in root.rglob("*"):
                if source.is_file() and not source.is_symlink() and not source.name.endswith((".tmp", ".part")):
                    target = contained(self.legacy_directory(category), source.relative_to(root))
                    copies[target] = source
        for old_url in self.aliases:
            source = self.resolve(old_url)
            if not source:
                continue
            for category, (_, _, prefix) in LAYOUT.items():
                if prefix and old_url.startswith(prefix):
                    copies[contained(self.legacy_directory(category), old_url[len(prefix):])] = source
                    break
        for target, source in copies.items():
            if target.exists() and digest(target) != digest(source):
                raise RuntimeError("旧目录存在不同内容文件，无法覆盖")
        for target, source in copies.items():
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                temporary = target.with_name(target.name + ".restore.part")
                try:
                    shutil.copy2(source, temporary)
                    if digest(temporary) != digest(source):
                        raise RuntimeError("回滚复制校验失败，新素材保持原状")
                    os.replace(temporary, target)
                finally:
                    temporary.unlink(missing_ok=True)

    def _metadata(self, strict=False):
        groups = (("canvas", "canvases"), ("chat", "conversations"), ("history", "history"),
                  ("singer", "ai-singer"), ("singer-b", "ai-singer-b"), ("draft", "workspace_drafts"), ("report", "cross_border/runs"),
                  ("layers", "canvas_layers"))
        for kind, folder in groups:
            for path in (self.base / "data" / folder).rglob("*.json"):
                if kind == "canvas" and ("-" in path.stem or path.parent.name == "backups"):
                    continue
                try:
                    value = self._reference_summary(path)
                except (ValueError, OSError):
                    if strict:
                        raise HTTPException(409, "部分作品记录无法读取，暂不能确认文件引用，请修复记录后再清理")
                    continue
                if kind == "canvas" and path.stem != value.get("id"):
                    continue
                yield kind, path, value
        path = asset_library_index(self.base / "data")
        if path.is_file():
            try:
                yield "library", path, self._reference_summary(path)
            except (OSError, ValueError):
                if strict:
                    raise HTTPException(409, "收藏记录无法读取，暂不能确认文件引用")

        path = self.base / "data" / "canvas_layer_psd.json"
        if path.is_file():
            try:
                yield "layer-psd", path, self._reference_summary(path)
            except (OSError, ValueError):
                if strict:
                    raise HTTPException(409, "图层导出记录无法读取，暂不能确认文件引用")

    def _reference_summary(self, path):
        stat = path.stat()
        signature = (stat.st_mtime_ns, stat.st_size)
        cached = self._reference_cache.get(str(path))
        if cached and cached[0] == signature:
            return cached[1]
        value = json.loads(path.read_text(encoding="utf-8-sig"))
        urls = set()
        origins = "|".join(re.escape(origin) for origin in sorted(self.allowed_origins))
        url_pattern = re.compile(r"(?<![\w:/])(?:(?:" + origins + r"))?/(?:assets|output|api/cross-border/artifacts)/[^\s\"'<>\)\]\}]+")
        def visit(node):
            if isinstance(node, str):
                if node.startswith(("/assets/", "/output/", "/api/cross-border/artifacts/", "http://localhost:", "http://127.0.0.1:", "http://[::1]:")):
                    urls.add(node)
                urls.update(match.group(0) for match in url_pattern.finditer(node))
                if os.path.isabs(node) and not node.startswith(("/assets/", "/output/", "/api/cross-border/artifacts/")):
                    try:
                        url = self.url_for_path(node)
                        if url:
                            urls.add(url)
                    except (ValueError, OSError):
                        pass
            elif isinstance(node, dict):
                for child in node.values():
                    visit(child)
            elif isinstance(node, list):
                for child in node:
                    visit(child)
        visit(value)
        summary = {"id": value.get("id") if isinstance(value, dict) else path.stem,
                   "title": str(value.get("title") or value.get("name") or path.stem)[:120] if isinstance(value, dict) else path.stem,
                   "urls": list(urls)}
        if len(self._reference_cache) > 10000:
            self._reference_cache.clear()
        self._reference_cache[str(path)] = (signature, summary)
        return summary

    def references(self, url, exclude=()):
        canonical = self.canonical_url(url)
        excluded = {str(Path(p).resolve()) for p in exclude}
        def contains(value):
            if isinstance(value, str):
                return self.canonical_url(value) == canonical
            if isinstance(value, dict):
                return any(contains(v) for v in value.values())
            if isinstance(value, list):
                return any(contains(v) for v in value)
            return False
        result = []
        for kind, path, value in self._metadata(strict=True):
            if str(path.resolve()) in excluded or not contains(value):
                continue
            result.append({"kind": kind, "id": path.stem,
                           "label": str(value.get("title") or value.get("name") or path.stem)[:120] if isinstance(value, dict) else path.stem})
        return result

    def missing(self, offset=0, limit=60, q=""):
        missing = {}
        for kind, path, record in self._metadata():
            for url in record.get("urls", []):
                canonical = self.canonical_url(url)
                if not canonical.startswith(("/assets/", "/output/", "/api/cross-border/artifacts/")):
                    continue
                try:
                    exists = self.resolve(canonical)
                except HTTPException:
                    continue
                if exists:
                    continue
                if canonical not in missing:
                    missing[canonical] = {"id": canonical, "url": canonical, "name": canonical.rsplit("/", 1)[-1],
                                          "kind": MEDIA_KINDS.get(Path(canonical).suffix.lower(), "document"), "missing": True,
                                          "references": []}
                missing[canonical]["references"].append({"kind": kind, "id": path.stem, "label": record.get("title") or path.stem})
        items = [item for item in missing.values() if not q or q.casefold() in item["name"].casefold()]
        offset, limit = max(0, int(offset)), max(1, min(200, int(limit)))
        return {"items": items[offset:offset + limit], "total": len(items), "has_more": offset + limit < len(items)}

    def relink(self, old_url, new_url):
        old = self.canonical_url(old_url)
        if not old.startswith(("/assets/", "/output/", "/api/cross-border/artifacts/")):
            raise HTTPException(400, "只能重新关联工作台素材")
        if self.resolve(old):
            raise HTTPException(409, "原素材仍然存在，未替换现有文件")
        replacement = self.resolve(new_url)
        if not replacement:
            raise HTTPException(404, "替代素材不存在")
        self.add_alias(old, self.url_for_path(replacement))
        return {"ok": True, "url": old_url}

    def trash_file(self, url, exclude=(), force=False):
        with self.lock:
            path = self.resolve(url)
            if not path:
                return {"deleted": False, "missing": True}
            refs = self.references(url, exclude)
            if refs and not force:
                return {"deleted": False, "retained": True, "references": refs}
            # Only managed categories may be deleted, never arbitrary /output developer files.
            if not any(path.is_relative_to(root.resolve()) for key in LAYOUT for root in (self.directory(key), self.legacy_directory(key))):
                raise HTTPException(400, "该文件不属于可清理的用户素材")
            trash_id = uuid.uuid4().hex
            folder = self.root / "回收站" / trash_id
            folder.mkdir(parents=True, exist_ok=True)
            record = {"id": trash_id, "url": self.canonical_url(url), "name": path.name,
                      "source": str(path.relative_to(self.base)), "deleted_at": time.time(), "bytes": path.stat().st_size,
                      "references": refs, "files": []}
            candidates = [path]
            if path.suffix.lower() in MEDIA_KINDS:
                candidates.extend(p for p in (path.with_suffix(".txt"), path.with_suffix(".classification.json"), Path(str(path) + ".canvas-project.json")) if p.is_file())
            record["files"] = [{"name": source.name, "source": str(source.relative_to(self.base))} for source in candidates]
            atomic_json(folder / "record.json", record)
            for source in candidates:
                destination = folder / source.name
                os.replace(source, destination)
            self.invalidate()
            return {"deleted": True, "trash_id": trash_id, "references": refs}

    def purge_canvas_media(self, record_path):
        """Delete only managed media owned exclusively by this canvas."""
        record_path = Path(record_path).resolve()
        canvas_root = (self.base / "data" / "canvases").resolve()
        if record_path.parent != canvas_root:
            raise HTTPException(400, "画布记录路径无效")
        if not record_path.is_file():
            return {"removed": 0, "bytes": 0}
        with self.lock:
            urls = self._reference_summary(record_path)["urls"]
            if not urls:
                return {"removed": 0, "bytes": 0}
            remaining = {self.canonical_url(url) for url in urls}
            protected = set()
            for _, path, record in self._metadata(strict=True):
                if path.resolve() != record_path:
                    references = {self.canonical_url(url) for url in record["urls"]}
                    protected.update(references)
                    remaining.difference_update(references)
                    if not remaining:
                        return {"removed": 0, "bytes": 0}
            # Uploads and favorites are independently browsable assets, even with no other canvas reference.
            roots = [root.resolve() for key in LAYOUT if key not in ("uploads", "library")
                     for root in (self.directory(key), self.legacy_directory(key))]
            protected_paths = {path.resolve() for url in protected
                               if (path := self.resolve(url)) is not None}
            files = set()
            for url in urls:
                canonical = self.canonical_url(url)
                if canonical in protected:
                    continue
                path = self.resolve(canonical)
                if path is None or path.is_symlink():
                    continue
                path = path.resolve()
                if not any(path.is_relative_to(root) for root in roots):
                    continue
                for candidate in (path, path.with_suffix(".txt"), path.with_suffix(".classification.json"), Path(str(path) + ".canvas-project.json")):
                    if candidate.is_file() and not candidate.is_symlink() and candidate not in protected_paths:
                        files.add(candidate)
            removed_bytes = 0
            for path in files:
                size = path.stat().st_size
                path.unlink()
                removed_bytes += size
            self.invalidate()
            return {"removed": len(files), "bytes": removed_bytes}

    def trash(self):
        items = []
        for path in (self.root / "回收站").glob("*/record.json"):
            try:
                items.append(json.loads(path.read_text(encoding="utf-8")))
            except (ValueError, OSError):
                continue
        return {"items": sorted(items, key=lambda x: x.get("deleted_at", 0), reverse=True)}

    def restore(self, trash_id):
        folder = contained(self.root / "回收站", trash_id)
        if folder.parent != self.root / "回收站" or not (folder / "record.json").is_file():
            raise HTTPException(404, "回收记录不存在")
        record = json.loads((folder / "record.json").read_text(encoding="utf-8"))
        for item in record["files"]:
            target = contained(self.base, item["source"])
            source = contained(folder, item["name"])
            if not source.exists() and target.exists():
                continue
            if target.exists():
                raise HTTPException(409, "原位置已有文件，未覆盖，请先处理重名文件")
            if not source.is_file():
                raise HTTPException(409, "部分回收文件已缺失，请检查文件夹")
        for item in record["files"]:
            target = contained(self.base, item["source"])
            source = contained(folder, item["name"])
            if not source.exists() and target.exists():
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(source, target)
        (folder / "record.json").unlink()
        folder.rmdir()
        self.invalidate()
        return {"ok": True, "url": record["url"]}

    def purge(self, ids):
        removed = 0
        for trash_id in ids:
            folder = contained(self.root / "回收站", trash_id)
            if folder.parent != self.root / "回收站" or not (folder / "record.json").is_file():
                continue
            shutil.rmtree(folder)
            removed += 1
        return {"ok": True, "removed": removed}

    def inventory(self):
        with self._inventory_lock:
            if self._inventory_ready:
                if time.monotonic() - self._inventory_at >= 30 and not self._inventory_refreshing:
                    self._inventory_refreshing = True
                    threading.Thread(target=self._refresh_inventory, daemon=True, name="media-index").start()
                return self._inventory
            self._inventory = self._scan_inventory()
            self._inventory_ready = True
            self._inventory_revision += 1
            self._inventory_at = time.monotonic()
            return self._inventory

    def _scan_inventory(self):
        items = {}
        for category, (_, _, prefix) in LAYOUT.items():
            for root in (self.legacy_directory(category), self.directory(category)):
                for current, dirs, files in os.walk(root, followlinks=False):
                    dirs[:] = [d for d in dirs if not Path(current, d).is_symlink()]
                    for name in files:
                        path = Path(current, name)
                        if path.is_symlink() or name.endswith((".part", ".tmp", ".classification.json", ".canvas-project.json")):
                            continue
                        if category == "reports" and name == "run.json":
                            continue
                        try:
                            stat = path.stat()
                        except OSError:
                            continue
                        relative = path.relative_to(root).as_posix()
                        key = category + ":" + relative
                        items[key] = {"id": key, "category": category, "name": name, "relative_path": relative,
                                      "url": prefix + urllib.parse.quote(relative, safe="/") if prefix else "",
                                      "kind": MEDIA_KINDS.get(path.suffix.lower(), "document"),
                                      "bytes": stat.st_size, "size": stat.st_size, "created_at": stat.st_ctime * 1000,
                                      "modified_at": stat.st_mtime * 1000}
        return sorted(items.values(), key=lambda item: item["modified_at"], reverse=True)

    def _refresh_inventory(self):
        generation = self._inventory_invalidation
        try:
            items = self._scan_inventory()
            with self._inventory_lock:
                self._inventory = items
                self._inventory_revision += 1
                self._inventory_at = time.monotonic() if generation == self._inventory_invalidation else 0.0
                self._inventory_error = ""
        except Exception:
            self._inventory_error = "部分素材目录暂时无法读取，请稍后刷新"
            self._inventory_at = time.monotonic()
        finally:
            self._inventory_refreshing = False

    def list_items(self, category="", kind="", q="", offset=0, limit=60, refresh=False):
        if refresh:
            self.invalidate()
        items = [item for item in self.inventory() if (item["category"] == category if category else item["category"] not in {"previews", "attachments"})
                 and (not kind or item["kind"] == kind) and (not q or q.casefold() in item["name"].casefold())]
        offset, limit = max(0, int(offset)), max(1, min(200, int(limit)))
        return {"items": items[offset:offset + limit], "total": len(items), "offset": offset,
                "limit": limit, "has_more": offset + limit < len(items), "refreshing": self._inventory_refreshing,
                "revision": self._inventory_revision}

    def usage(self):
        categories = {}
        for item in self.inventory():
            value = categories.setdefault(item["category"], {"files": 0, "bytes": 0})
            value["files"] += 1
            value["bytes"] += item["bytes"]
        return {"root": str(self.root), "categories": categories,
                "bytes": sum(item["bytes"] for item in categories.values()), "free_bytes": shutil.disk_usage(self.base).free,
                "trash_bytes": sum(item.get("bytes", 0) for item in self.trash()["items"])}

    def prune_cache(self, max_bytes=512 * 1024 * 1024, max_age_days=30):
        if self.maintenance and not self.maintenance.try_begin("media-cache"):
            return {"removed_bytes": 0, "remaining_bytes": 0, "skipped": "maintenance"}
        try:
            if self._status.get("files") and self._status.get("phase") != "completed":
                return {"removed_bytes": 0, "remaining_bytes": 0, "skipped": "migration-incomplete"}
            return self._prune_cache(max_bytes, max_age_days)
        finally:
            if self.maintenance:
                self.maintenance.end("media-cache")

    def _prune_cache(self, max_bytes, max_age_days):
        candidates = []
        for category in ("previews", "attachments"):
            for root in (self.directory(category), self.legacy_directory(category)):
                for path in root.glob("*"):
                    if path.is_file() and not path.is_symlink():
                        stat = path.stat()
                        candidates.append((stat.st_mtime, stat.st_size, path))
        total = sum(item[1] for item in candidates)
        removed = 0
        for modified, size, path in sorted(candidates):
            if total <= max_bytes and modified >= time.time() - max_age_days * 86400:
                continue
            try:
                path.unlink()
                total -= size
                removed += size
            except OSError:
                continue
        active_exports = {key for key, job in self.export_jobs.items() if job["status"] in {"queued", "running"}}
        for folder in (self.root / "缓存" / "导出任务").glob("*"):
            if folder.is_dir() and folder.name not in active_exports and (max_age_days == 0 or folder.stat().st_mtime < time.time() - 86400):
                removed += sum(path.stat().st_size for path in folder.rglob("*") if path.is_file())
                shutil.rmtree(folder, ignore_errors=True)
                self.export_jobs.pop(folder.name, None)
        self.invalidate()
        return {"removed_bytes": removed, "remaining_bytes": total}

    def start_export(self, items, filename="素材导出.zip"):
        if self.maintenance and self.maintenance.status().get("busy"):
            raise HTTPException(409, "系统维护中，请稍后导出")
        with self.lock:
            if sum(job["status"] in {"queued", "running"} for job in self.export_jobs.values()) >= 2:
                raise HTTPException(429, "已有两个导出任务，请等待完成")
            job_id = uuid.uuid4().hex
            job = {"id": job_id, "status": "queued", "completed": 0, "total": min(len(items), 1000),
                   "filename": Path(str(filename).replace("\\", "/")).name[:160] or "素材导出.zip",
                   "created_at": time.time(), "bytes": 0, "error": "", "cancel": threading.Event()}
            self.export_jobs[job_id] = job
        threading.Thread(target=self._export, args=(job, items[:1000]), daemon=True, name="media-export").start()
        return self.export_status(job_id)

    def export_status(self, job_id):
        job = self.export_jobs.get(job_id)
        if not job:
            raise HTTPException(404, "导出任务不存在或服务已重启")
        return {k: v for k, v in job.items() if k not in {"cancel", "path"}}

    def _export(self, job, items):
        folder = self.root / "缓存" / "导出任务" / job["id"]
        try:
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / "download.zip"
            job.update(status="running", path=str(path))
            total, names = 0, set()
            with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
                for index, item in enumerate(items):
                    if job["cancel"].is_set():
                        raise InterruptedError("导出已取消")
                    raw = item if isinstance(item, dict) else {"url": str(item)}
                    url = str(raw.get("url") or "")
                    source = self.resolve(url)
                    temporary = None
                    if not url and raw.get("kind") in ("text", "script") and isinstance(raw.get("text"), str):
                        inline_suffix = ".csv" if raw["kind"] == "script" else ".txt"
                        temporary = folder / f"source-{index}{inline_suffix}"
                        temporary.write_bytes(raw["text"].encode("utf-8"))
                        source = temporary
                    if not source and url.startswith("/static/"):
                        parsed_path = urllib.parse.unquote(urllib.parse.urlsplit(url).path)
                        for prefix in ("static/media/canvas-examples/", "static/media/canvas-toolbox/", "static/audio/smart-canvas/"):
                            if parsed_path.startswith("/" + prefix):
                                candidate = contained(self.base / prefix, parsed_path[len(prefix) + 1:])
                                if candidate.suffix.lower() in MEDIA_KINDS and candidate.is_file():
                                    source = candidate
                                break
                    source_suffix = source.suffix if source else ""
                    if not source:
                        parsed = urllib.parse.urlsplit(url)
                        if parsed.scheme not in {"http", "https"}:
                            raise RuntimeError("所选素材已缺失，请重新选择")
                        temporary = folder / f"source-{index}"
                        with httpx.stream("GET", url, follow_redirects=True, timeout=60) as response:
                            response.raise_for_status()
                            media_file = any(Path(str(name)).suffix.lower() in MEDIA_KINDS for name in (raw.get("name") or "", parsed.path)) or raw.get("mediaKind") in {"image", "video", "audio"}
                            content_type = response.headers.get("content-type", "").lower()
                            source_suffix = Path(urllib.parse.unquote(parsed.path)).suffix
                            if source_suffix.lower() not in MEDIA_KINDS:
                                media_type = content_type.partition(";")[0].strip()
                                source_suffix = mimetypes.guess_extension(media_type) or "." + media_type.partition("/")[2]
                            webpage_error = f"第 {index + 1} 项远程链接返回的是网页，不是媒体文件，请使用可直接读取的媒体地址"
                            if media_file and any(kind in content_type for kind in ("text/html", "application/xhtml", "application/json")):
                                raise RuntimeError(webpage_error)
                            count = 0
                            with temporary.open("wb") as output:
                                for block in response.iter_bytes(1024 * 1024):
                                    if job["cancel"].is_set():
                                        raise InterruptedError("导出已取消")
                                    if media_file and count == 0 and block.lstrip().lower().startswith((b"<!doctype html", b"<html")):
                                        raise RuntimeError(webpage_error)
                                    count += len(block)
                                    if count > 220 * 1024 * 1024:
                                        raise RuntimeError("单个远程素材超过 220 MB，请单独下载")
                                    output.write(block)
                            if not count:
                                raise RuntimeError(f"第 {index + 1} 项远程素材返回了空文件，请检查素材地址")
                        source = temporary
                    marked = raw.get("ai_mark") is True
                    if marked:
                        if MEDIA_KINDS.get(source_suffix.lower()) != "image":
                            raise RuntimeError("AI 水印仅适用于图片")
                        from tools.canvas_image_download import write_marked_png
                        marked_file = folder / f"marked-{index}.png"
                        write_marked_png(source, marked_file)
                        if temporary:
                            temporary.unlink(missing_ok=True)
                        source = temporary = marked_file
                        source_suffix = ".png"
                    total += source.stat().st_size
                    if total > 2 * 1024 * 1024 * 1024:
                        raise RuntimeError("本次导出超过 2 GB，请分批导出")
                    if shutil.disk_usage(folder).free < source.stat().st_size + 64 * 1024 * 1024:
                        raise RuntimeError("磁盘空间不足，导出已停止")
                    name = Path(str(raw.get("name") or urllib.parse.unquote(urllib.parse.urlsplit(url).path).rsplit("/", 1)[-1] or source.name).replace("\\", "/")).name
                    name = "".join("_" if ch in ':*?"<>|' else ch for ch in name) or f"素材-{index + 1}"
                    stem, suffix = os.path.splitext(name)
                    if marked and suffix.lower() in MEDIA_KINDS:
                        suffix = ".png"
                        name = stem + suffix
                    if not url and source_suffix in (".txt", ".csv") and suffix.lower() != source_suffix:
                        stem, suffix = name, source_suffix
                        name = stem + suffix
                    if source_suffix.lower() in MEDIA_KINDS and suffix.lower() not in MEDIA_KINDS:
                        stem, suffix = name, source_suffix
                        name = stem + suffix
                    serial = 2
                    while name.casefold() in names:
                        name = f"{stem}-{serial}{suffix}"
                        serial += 1
                    names.add(name.casefold())
                    with source.open("rb") as reader, archive.open(name, "w", force_zip64=True) as writer:
                        for block in iter(lambda: reader.read(1024 * 1024), b""):
                            if job["cancel"].is_set():
                                raise InterruptedError("导出已取消")
                            writer.write(block)
                    if temporary:
                        temporary.unlink(missing_ok=True)
                    job.update(completed=index + 1, bytes=total)
            if not names:
                raise RuntimeError("没有可导出的素材")
            job.update(status="completed", bytes=path.stat().st_size)
        except InterruptedError:
            shutil.rmtree(folder, ignore_errors=True)
            job.update(status="cancelled")
        except Exception as exc:
            shutil.rmtree(folder, ignore_errors=True)
            job.update(status="failed", error=str(exc))

    def export_response(self, job_id, cleanup=False):
        self.export_status(job_id)
        job = self.export_jobs[job_id]
        if job["status"] != "completed":
            raise HTTPException(409, job.get("error") or "导出尚未完成")
        path = Path(job["path"])
        if not path.is_file():
            raise HTTPException(404, "导出文件已清理，请重新导出")
        return FileResponse(path, media_type="application/zip", filename=job["filename"],
                            background=BackgroundTask(shutil.rmtree, path.parent, ignore_errors=True) if cleanup else None)


_instances = {}


def get_media_storage(base_dir):
    key = str(Path(base_dir).resolve())
    if key not in _instances:
        _instances[key] = MediaStorage(base_dir)
    return _instances[key]


class MediaStaticFiles:
    """Serve legacy URLs through the same resolver used by processing and download."""
    def __init__(self, storage, prefix):
        self.storage, self.prefix = storage, prefix

    async def __call__(self, scope, receive, send):
        request = Request(scope)
        # Preserve encoded filename characters such as # and ? until resolution.
        path = scope.get("raw_path", b"").decode("ascii") or request.url.path
        if not path.startswith(self.prefix):
            path = self.prefix.rstrip("/") + "/" + scope["path"].lstrip("/")
        target = await asyncio.to_thread(self.storage.resolve, path)
        if not target:
            from starlette.responses import Response
            response = Response("素材文件不存在或已被清理", status_code=404)
        else:
            managed_attachment = self.storage.canonical_url(path).startswith("/assets/input/agent_attachments/")
            preview_extensions = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif",
                                  ".mp4", ".webm", ".mov", ".m4v", ".flv",
                                  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}
            if managed_attachment and target.suffix.lower() not in preview_extensions:
                response = FileResponse(target, filename=target.name, media_type="application/octet-stream",
                                        headers={"X-Content-Type-Options": "nosniff"})
            else:
                response = FileResponse(target, headers={"X-Content-Type-Options": "nosniff"} if managed_attachment else None)
        await response(scope, receive, send)


def register_storage_api(app, storage):
    def same_origin(request):
        origin = request.headers.get("origin")
        if origin and origin.rstrip("/") != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "仅允许工作台页面操作素材")

    @app.on_event("startup")
    async def start_cache_maintenance():
        async def maintain():
            await asyncio.sleep(60)
            while True:
                try:
                    if not storage.maintenance or not storage.maintenance.status().get("busy"):
                        await asyncio.to_thread(storage.prune_cache)
                except (OSError, RuntimeError):
                    pass
                await asyncio.sleep(900)
        storage.cleanup_task = asyncio.create_task(maintain())

    @app.on_event("shutdown")
    async def stop_cache_maintenance():
        task = getattr(storage, "cleanup_task", None)
        if task:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    @app.get("/api/storage/preflight")
    async def preflight():
        return await asyncio.to_thread(storage.preflight)

    @app.get("/api/storage/status")
    async def status():
        return storage.status()

    @app.get("/api/storage/usage")
    async def usage():
        return await asyncio.to_thread(storage.usage)

    @app.get("/api/storage/items")
    async def items(category: str = "", kind: str = "", q: str = "", offset: int = 0, limit: int = 60, refresh: bool = False):
        return await asyncio.to_thread(storage.list_items, category, kind, q, offset, limit, refresh)

    @app.get("/api/storage/refs")
    async def refs(url: str):
        return {"references": await asyncio.to_thread(storage.references, url)}

    @app.get("/api/storage/missing")
    async def missing(offset: int = 0, limit: int = 60, q: str = ""):
        return await asyncio.to_thread(storage.missing, offset, limit, q)

    @app.post("/api/storage/relink")
    async def relink(request: Request):
        same_origin(request)
        payload = await request.json()
        return await asyncio.to_thread(storage.relink, str(payload.get("url") or ""), str(payload.get("replacement_url") or ""))

    @app.post("/api/storage/migrate")
    async def migrate(request: Request):
        same_origin(request)
        return storage.start_migration()

    @app.post("/api/storage/cancel")
    async def cancel(request: Request):
        same_origin(request)
        return storage.cancel()

    @app.get("/api/storage/trash")
    async def trash():
        return await asyncio.to_thread(storage.trash)

    @app.post("/api/storage/trash/restore")
    async def restore(request: Request):
        same_origin(request)
        payload = await request.json()
        return await asyncio.to_thread(storage.restore, str(payload.get("id") or ""))

    @app.post("/api/storage/trash/purge")
    async def purge(request: Request):
        same_origin(request)
        payload = await request.json()
        return await asyncio.to_thread(storage.purge, list(payload.get("ids") or []))

    @app.post("/api/storage/trash")
    async def delete(request: Request):
        same_origin(request)
        payload = await request.json()
        return await asyncio.to_thread(storage.trash_file, str(payload.get("url") or ""))

    @app.post("/api/storage/cache/clear")
    async def clear_cache(request: Request):
        same_origin(request)
        result = await asyncio.to_thread(storage.prune_cache, 0, 0)
        if result.get("skipped") == "migration-incomplete":
            raise HTTPException(409, "请先完成素材整理，再清理缓存")
        return result

    @app.post("/api/storage/exports")
    async def export(request: Request):
        same_origin(request)
        payload = await request.json()
        return storage.start_export(list(payload.get("items") or []), str(payload.get("filename") or "素材导出.zip"))

    @app.get("/api/storage/exports/{job_id}")
    async def export_status(job_id: str):
        return storage.export_status(job_id)

    @app.post("/api/storage/exports/{job_id}/cancel")
    async def export_cancel(job_id: str, request: Request):
        same_origin(request)
        storage.export_status(job_id)
        storage.export_jobs[job_id]["cancel"].set()
        return {"ok": True}

    @app.get("/api/storage/exports/{job_id}/download")
    async def export_download(job_id: str):
        return storage.export_response(job_id, cleanup=True)
