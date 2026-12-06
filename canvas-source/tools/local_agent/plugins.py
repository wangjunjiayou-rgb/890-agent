"""Reviewed local plugin packages; installation never executes package code."""
from __future__ import annotations

import hashlib
import importlib.machinery
import json
from pathlib import Path
import re
import threading
import time

from tools.workspace_state import atomic_json

PACKAGE_DIRECTORY = "tools/local_agent/vendor/plugins"
PYTHON_DIRECTORY = "tools/local_agent/vendor/plugin-python/2026.10.08"
_NATIVE_MANIFESTS = ("plugin.json", ".codex-plugin/plugin.json", ".claude-plugin/plugin.json", ".cursor-plugin/plugin.json")


def _plain(path):
    path = Path(path).absolute()
    for part in (path, *path.parents):
        if part.is_symlink() or (part.exists() and getattr(part.lstat(), "st_file_attributes", 0) & 0x400):
            raise ValueError("插件目录不能使用链接或重解析路径。")
    return path


def _directory_identity(path):
    path = _plain(path)
    if not path.is_dir():
        raise ValueError("插件目录身份已改变。")
    info = path.stat()
    return [str(info.st_dev), str(info.st_ino)]


def _metadata_file(path, *, optional=False):
    path = _plain(path)
    try:
        before = path.stat()
    except FileNotFoundError:
        if not optional:
            raise
        ancestor = path.parent
        while not ancestor.exists():
            ancestor = ancestor.parent
        return {"path": str(path), "exists": False, "sha256": None, "identity": None,
                "absence": {"ancestor": str(ancestor), "identity": _directory_identity(ancestor),
                            "missing": list(path.relative_to(ancestor).parts)}}, None
    parent_identity = _directory_identity(path.parent)
    data = path.read_bytes()
    after = _plain(path).stat()
    signature = lambda info: (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)
    if signature(before) != signature(after) or _directory_identity(path.parent) != parent_identity:
        raise ValueError("插件元数据在读取时已改变。")
    return {"path": str(path), "exists": True, "sha256": hashlib.sha256(data).hexdigest(),
            "identity": [str(after.st_dev), str(after.st_ino)], "parent_identity": parent_identity, "bytes": len(data),
            "mtime_ns": str(after.st_mtime_ns)}, data


def _metadata_digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True,
                                    separators=(",", ":"), allow_nan=False).encode("utf-8")).hexdigest()


def _metadata_object(pairs):
    value = {}
    for key, item in pairs:
        if key in value:
            raise ValueError("插件元数据包含重复字段。")
        value[key] = item
    return value


class PluginStore:
    def __init__(self, root, state_directory, user):
        if not isinstance(user, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", user) or user in {".", ".."}:
            raise ValueError("无效用户")
        self.root = Path(root).resolve()
        self.user = user
        self.packages = _plain(self.root / PACKAGE_DIRECTORY)
        self.path = _plain(Path(state_directory) / user / "plugins.json")
        self._lock = threading.RLock()

    def _catalog(self):
        data = json.loads(_plain(self.packages / "catalog.json").read_text(encoding="utf-8"))
        if data.get("schema_version") != 1 or not isinstance(data.get("plugins"), list):
            raise ValueError("插件目录格式不兼容。")
        return {item["id"]: item for item in data["plugins"]}

    def _load(self):
        if not self.path.exists():
            return {"schema_version": 1, "installed": {}}
        value = json.loads(_plain(self.path).read_text(encoding="utf-8"))
        if value.get("schema_version") != 1 or not isinstance(value.get("installed"), dict):
            raise ValueError("插件安装记录格式不兼容，请恢复有效备份。")
        return value

    def _package(self, entry, version):
        relative = entry["versions"].get(version)
        if not relative or not isinstance(relative, str):
            raise ValueError("指定插件版本不存在。")
        directory = _plain(self.packages / relative)
        if not directory.resolve().is_relative_to(self.packages.resolve()):
            raise ValueError("插件路径越过目录。")
        manifest = json.loads(_plain(directory / "manifest.json").read_text(encoding="utf-8"))
        if manifest.get("id") != entry["id"] or manifest.get("version") != version:
            raise ValueError("插件版本记录不一致。")
        for name, expected in manifest["files"].items():
            path = _plain(directory / name)
            if not path.resolve().is_relative_to(directory.resolve()) or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError("插件文件校验失败，请恢复完整插件包。")
        if any(item.get("path") not in manifest["files"] for item in manifest.get("skills", [])):
            raise ValueError("插件技能未列入校验清单。")
        return directory, manifest

    def _dependencies(self, manifest):
        dependencies = []
        for name in manifest.get("dependencies", []):
            if name == "browser":
                from .browser_runtime import availability
                state = availability(self.root)
                available, reason = state["available"], state.get("reason", "")
            elif name == "python":
                available, reason = (self.root / "python/python.exe").is_file(), "缺少工作台 Python"
            else:
                directory = _plain(self.root / PYTHON_DIRECTORY)
                available = importlib.machinery.PathFinder.find_spec(name, [str(directory)]) is not None
                reason = "缺少共享 Python 依赖 " + name
            dependencies.append({"id": name, "name": name, "available": available,
                                 "required": True, "reason": "" if available else reason})
        return dependencies

    def _present(self, entry, installed):
        current = installed.get(entry["id"])
        version = current["version"] if current else entry["latest_version"]
        error, dependencies = "", []
        try:
            _directory, manifest = self._package(entry, version)
            dependencies = self._dependencies(manifest)
        except (ValueError, OSError, KeyError, TypeError):
            error = "插件包不完整或文件校验失败。"
        enabled = bool(current and current.get("enabled"))
        ready = not error and all(item["available"] for item in dependencies)
        status = ("invalid_package" if error else "not_installed" if not current else
                  "disabled" if not enabled else "missing_dependencies" if not ready else "available")
        return {key: entry[key] for key in ("id", "name", "description", "license", "source")} | {
            "version": version, "latest_version": entry["latest_version"], "installed": bool(current),
            "enabled": enabled, "status": status, "can_use": bool(current and enabled and ready),
            "dependencies": dependencies, "error": error, "account_required": False,
            "adapter": "890-skill-adapter", "update_available": bool(current and version != entry["latest_version"]),
            "can_rollback": bool(current and current.get("previous_version"))}

    def list(self):
        with self._lock:
            state = self._load()
            return [self._present(entry, state["installed"]) for entry in self._catalog().values()]

    def metadata_snapshot(self):
        """Internal owner inventory; never prepares or executes plugin components.

        Inclusion does not require executable dependencies. Native manifests are
        preserved verbatim for the native parser: this adapter does not infer a
        namespace, discovery mode, or a complete native catalog from their names.
        Revalidate this snapshot before publishing a later captured catalog.
        """
        with self._lock:
            registry, registry_bytes = _metadata_file(self.path, optional=True)
            catalog_file, catalog_bytes = _metadata_file(self.packages / "catalog.json")
            documents = {"registry": registry_bytes.decode("utf-8") if registry_bytes is not None else None,
                         "catalog": catalog_bytes.decode("utf-8"), "manifests": {}}
            state = (json.loads(documents["registry"], object_pairs_hook=_metadata_object)
                     if registry_bytes is not None else {"schema_version": 1, "installed": {}})
            catalog_data = json.loads(documents["catalog"], object_pairs_hook=_metadata_object)
            if (not isinstance(state, dict) or state.get("schema_version") != 1
                    or not isinstance(state.get("installed"), dict)):
                raise ValueError("插件安装记录格式不兼容，请恢复有效备份。")
            if (not isinstance(catalog_data, dict) or catalog_data.get("schema_version") != 1
                    or not isinstance(catalog_data.get("plugins"), list)):
                raise ValueError("插件目录格式不兼容。")
            entries = catalog_data["plugins"]
            catalog = {item["id"]: item for item in entries}
            if len(entries) != len(catalog):
                raise ValueError("插件目录包含重复身份。")
            checks = [registry, catalog_file]
            packages, plugins, errors = [], [], []
            exclusions = [{"id": key, "reason": "not_installed"} for key in sorted(catalog)
                          if key not in state["installed"]]
            for plugin_id, installed in sorted(state["installed"].items()):
                row = {"id": plugin_id, "version": None, "installed": True, "enabled": False,
                       "valid": False, "included": False, "package": None, "skills": [], "error": None,
                       "execution": {"ready": False, "dependencies": [], "error": None},
                       "native": {"status": "incomplete", "namespace": None, "discovery_mode": None,
                                  "manifests": [], "reason": "native_mapping_missing"}}
                plugins.append(row)
                if (not isinstance(installed, dict) or type(installed.get("enabled")) is not bool
                        or not isinstance(installed.get("version"), str) or not installed["version"]):
                    row["error"] = "invalid_installation"
                    errors.append({"id": plugin_id, "code": row["error"]})
                    continue
                row.update(version=installed["version"], enabled=installed["enabled"])
                if not row["enabled"]:
                    exclusions.append({"id": plugin_id, "reason": "disabled"})
                try:
                    if plugin_id not in catalog:
                        row["error"] = "catalog_entry_missing"
                        raise ValueError("安装记录没有对应的插件目录项。")
                    directory, manifest = self._package(catalog[plugin_id], row["version"])
                    proof, raw = _metadata_file(directory / "manifest.json")
                    captured_manifest = json.loads(raw, object_pairs_hook=_metadata_object)
                    if _metadata_digest(captured_manifest) != _metadata_digest(manifest):
                        raise ValueError("插件清单在校验时已改变。")
                    manifest = captured_manifest
                    skills = manifest.get("skills")
                    if (not isinstance(skills, list) or any(not isinstance(item, dict)
                            or any(not isinstance(item.get(key), str) or not item[key] for key in ("id", "name", "path"))
                            for item in skills)):
                        raise ValueError("插件技能记录无效。")
                    package = {"root": str(directory), "identity": _directory_identity(directory),
                               "manifest": proof, "files": dict(manifest["files"])}
                    package["sha256"] = _metadata_digest({"manifest": proof["sha256"], "files": package["files"]})
                    row.update(valid=True, included=row["enabled"], package=package,
                               skills=[{**item, "relative_path": item["path"], "path": str(directory / item["path"]),
                                        "sha256": manifest["files"][item["path"]]} for item in skills])
                    documents["manifests"][plugin_id] = raw.decode("utf-8")
                    checks.append(proof)
                    packages.append((catalog[plugin_id], row["version"], package, manifest))
                except (ValueError, OSError, KeyError, TypeError, AttributeError):
                    row["error"] = row["error"] or "invalid_package"
                    if row["enabled"]:
                        errors.append({"id": plugin_id, "code": row["error"]})
                    continue
                if not row["included"]:
                    continue
                try:
                    dependencies = self._dependencies(manifest)
                    row["execution"].update(dependencies=dependencies, ready=all(item["available"] for item in dependencies))
                except (ValueError, OSError, ImportError):
                    row["execution"]["error"] = "dependency_check_failed"
                native = row["native"]
                for relative in _NATIVE_MANIFESTS:
                    candidate = directory / relative
                    try:
                        _plain(candidate)
                        if candidate.exists() and relative not in manifest["files"]:
                            native["reason"] = "native_manifest_unverified"
                            continue
                        proof, raw = _metadata_file(candidate, optional=True)
                        checks.append(proof)
                        if raw is not None:
                            native["manifests"].append({**proof, "relative_path": relative, "content": raw.decode("utf-8")})
                    except (ValueError, OSError, UnicodeError):
                        native["reason"] = "native_manifest_invalid"
                if native["manifests"] and native["reason"] == "native_mapping_missing":
                    native.update(status="requires_native_parser", reason="native_parse_required")
                errors.append({"id": plugin_id, "code": native["reason"]})
            # Recheck owner state and verified package contents after dependency
            # observation; another PluginStore instance need not share this lock.
            for entry, version, package, manifest in packages:
                try:
                    directory, current = self._package(entry, version)
                except (ValueError, OSError, KeyError, TypeError, AttributeError):
                    raise ValueError("插件包在目录读取期间已改变。") from None
                if (_metadata_digest(current) != _metadata_digest(manifest)
                        or _directory_identity(directory) != package["identity"]):
                    raise ValueError("插件包身份已改变，请重新读取目录。")
            for proof in checks:
                current, _ = _metadata_file(proof["path"], optional=not proof["exists"])
                if current != proof:
                    raise ValueError("插件注册或元数据已改变，请重新读取目录。")
            snapshot = {"schema_version": 1, "owner": self.user, "registry": registry, "catalog": catalog_file,
                        "plugins": plugins, "exclusions": exclusions, "errors": errors, "complete": not errors,
                        "documents": documents}
            snapshot["fingerprint"] = _metadata_digest(snapshot)
            return snapshot

    def install(self, plugin_id, version=None):
        with self._lock:
            catalog, state = self._catalog(), self._load()
            if plugin_id not in catalog:
                raise ValueError("插件不存在。")
            entry = catalog[plugin_id]
            version = version or entry["latest_version"]
            _directory, manifest = self._package(entry, version)
            previous = state["installed"].get(plugin_id, {})
            record = {"version": version, "enabled": previous.get("enabled", True),
                      "installed_at": previous.get("installed_at", time.time()), "updated_at": time.time(),
                      "dependencies": self._dependencies(manifest)}
            if previous.get("version") and previous["version"] != version:
                record["previous_version"] = previous["version"]
            elif previous.get("previous_version"):
                record["previous_version"] = previous["previous_version"]
            state["installed"][plugin_id] = record
            atomic_json(self.path, state)
            return self._present(entry, state["installed"])

    def set_enabled(self, plugin_id, enabled):
        if type(enabled) is not bool:
            raise ValueError("启停状态必须为布尔值。")
        with self._lock:
            state, catalog = self._load(), self._catalog()
            if plugin_id not in catalog or plugin_id not in state["installed"]:
                raise ValueError("请先安装插件。")
            if enabled:
                self._package(catalog[plugin_id], state["installed"][plugin_id]["version"])
            state["installed"][plugin_id]["enabled"] = enabled
            state["installed"][plugin_id]["updated_at"] = time.time()
            atomic_json(self.path, state)
            return self._present(catalog[plugin_id], state["installed"])

    def uninstall(self, plugin_id):
        with self._lock:
            state, catalog = self._load(), self._catalog()
            if plugin_id not in catalog:
                raise ValueError("插件不存在。")
            state["installed"].pop(plugin_id, None)
            atomic_json(self.path, state)
            return self._present(catalog[plugin_id], state["installed"])

    def rollback(self, plugin_id):
        with self._lock:
            previous = self._load()["installed"].get(plugin_id, {}).get("previous_version")
            if not previous:
                raise ValueError("没有可回退的已安装版本。")
            return self.install(plugin_id, previous)

    def prepare(self, ids=None):
        if ids is not None and (not isinstance(ids, list) or len(ids) > 16 or any(not isinstance(i, str) for i in ids)):
            raise ValueError("插件选择无效。")
        with self._lock:
            state, catalog = self._load(), self._catalog()
            selected = list(dict.fromkeys(ids)) if ids is not None else [
                item["id"] for item in self.list() if item["can_use"]]
            plugins, instructions = [], []
            for plugin_id in selected:
                if plugin_id not in catalog or not self._present(catalog[plugin_id], state["installed"])["can_use"]:
                    raise ValueError("所选插件未安装、已禁用、缺少依赖或文件校验失败。")
                version = state["installed"][plugin_id]["version"]
                directory, manifest = self._package(catalog[plugin_id], version)
                skills = [{"id": plugin_id + ":" + item["id"], "name": item["name"],
                           "path": str(directory / item["path"])} for item in manifest["skills"]]
                plugins.append({"id": plugin_id, "version": version, "skills": skills})
                instructions.append("890 插件 " + catalog[plugin_id]["name"] + " (" + version + ")")
                for skill in skills:
                    instructions.append(skill["id"] + ": " + skill["path"])
                    if ids is not None:
                        instructions.append(Path(skill["path"]).read_text(encoding="utf-8"))
            if plugins:
                instructions.insert(0, "以下插件已为本轮固定版本。按任务需要读取对应技能；插件不改变用户授权或计划模式。")
                instructions.append("共享 Python 插件入口：" + str(self.root / "tools/local_agent/plugin_python.py") +
                    "。使用工作台 python.exe -X utf8 -B 运行该入口，再传脚本路径或 --module 模块名；不安装第二套 Python。")
            return {"plugins": plugins, "instructions": "\n\n".join(instructions)}
