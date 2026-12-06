"""Mureka comparison edition of the native AI singer studio."""

from __future__ import annotations

import asyncio
import base64
import datetime as dt
import hashlib
import io
import json
import mimetypes
import os
import platform
import re
import shutil
import subprocess
import tempfile
import threading
import urllib.parse
import uuid
import zipfile
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import httpx
from fastapi import APIRouter, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

from tools.ai_singer import (
    AiSingerRuntime,
    ProjectCreate,
    ProjectUpdate,
    SkillFactoryProviderUpdate,
    deep_value,
    first_text,
    now_iso,
    safe_id,
)


MUREKA_BASE_URL = "https://api.mureka.cn"
MUREKA_MODELS = {"mureka-9", "mureka-9.5"}
MUREKA_GENERATION_MODES = {"fixed_voice", "melody_first"}
MUREKA_FINAL_STATUSES = {"completed", "failed", "interrupted"}
MUREKA_AUDIO_LIMIT = 10 * 1024 * 1024
MUREKA_OUTPUT_LIMIT = 220 * 1024 * 1024
VOICE_PACKAGE_SCHEMA = "890.mureka-voice"
VOICE_PACKAGE_VERSION = 1
VOICE_PACKAGE_MAX_BYTES = 64 * 1024
MEDIA_RUNTIME_ARCHIVE_NAME = "ffmpeg-n8.1.2-50-g1a748fe2cd-win64-lgpl-shared-8.1.zip"
MEDIA_RUNTIME_REPO_PATH = f"runtime/ffmpeg/windows-x64/{MEDIA_RUNTIME_ARCHIVE_NAME}"
MEDIA_RUNTIME_SOURCE_URL = (
    "https://modelscope.cn/api/v1/models/Jackliulei/agent-workbench-update/repo"
    f"?Revision=master&FilePath={urllib.parse.quote(MEDIA_RUNTIME_REPO_PATH, safe='/')}"
)
MEDIA_RUNTIME_UPSTREAM_URL = (
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/"
    "ffmpeg-n8.1-latest-win64-lgpl-shared-8.1.zip"
)
MEDIA_RUNTIME_SHA256 = "9d3862ba32ffd9d4eff4f8e338f0e3033b7f8f9e37087a3073938620bf12a607"
MEDIA_RUNTIME_DOWNLOAD_BYTES = 70_830_527
MEDIA_RUNTIME_BINARY_FILES = (
    "ffmpeg.exe",
    "ffprobe.exe",
    "avcodec-62.dll",
    "avdevice-62.dll",
    "avfilter-11.dll",
    "avformat-62.dll",
    "avutil-60.dll",
    "swresample-6.dll",
    "swscale-9.dll",
)
MEDIA_RUNTIME_FILES = (*MEDIA_RUNTIME_BINARY_FILES, "LICENSE.txt", "SOURCE.txt")
MEDIA_INSTALL_ACTIVE_STATES = {"queued", "downloading", "verifying", "installing"}


class MurekaProjectUpdate(ProjectUpdate):
    model: Optional[str] = None
    generation_mode: Optional[str] = None
    style_prompt: Optional[str] = None


class MurekaLyricsRequest(BaseModel):
    project_id: str
    prompt: str


class MurekaSongRequest(BaseModel):
    project_id: str
    singer_id: str = ""
    reference_id: str
    lyrics: str
    model: str = "mureka-9"
    generation_mode: str = "fixed_voice"
    style_prompt: str = ""
    label: str = "Mureka 固定音色演唱"


def clean_name(value: str, fallback: str, limit: int = 80) -> str:
    return (re.sub(r"\s+", " ", str(value or "").strip())[:limit] or fallback)


def mureka_error_message(status: int, payload: Any) -> str:
    trace_id = first_text(payload, "trace_id", "traceId", "request_id", "requestId")
    raw = first_text(payload, "message", "msg", "error", "detail") or f"HTTP {status}"
    lowered = raw.lower()
    if "vocal" in lowered and re.search(r"not found|invalid|does not exist|belong|permission|access", lowered):
        message = "该音色不存在或不属于当前 Mureka 账号，请检查导入来源"
    elif status == 404:
        message = "Mureka 接口不存在，请更新工作台后重试"
    elif status == 401:
        message = "Mureka API Key 无效，请前往 API 设置重新保存"
    elif status == 402:
        message = "Mureka 账户余额或额度不足"
    elif status == 403:
        message = "Mureka 当前账号没有该接口权限"
    elif status == 429:
        message = "Mureka 请求过于频繁，请稍后手动重试"
    elif status == 451:
        message = "素材未通过 Mureka 内容审核，请更换已授权且合规的声音或歌曲片段"
    elif status in {500, 502, 503, 504}:
        message = "Mureka 服务暂时不可用，请稍后重新查询或手动重试"
    else:
        message = f"Mureka 返回错误：{raw}"
    return f"{message}（追踪号：{trace_id}）" if trace_id else message


def trace_from_error(message: str) -> str:
    match = re.search(r"追踪号：([^）]+)", str(message or ""))
    return match.group(1).strip() if match else ""


class AiSingerBRuntime(AiSingerRuntime):
    def __init__(
        self,
        base_dir: Path,
        read_env: Callable[[str], str],
        update_env: Callable[[Dict[str, str]], None],
        mask_secret: Callable[[str], str],
        provider_resolver: Callable[[str], Dict[str, Any]],
        provider_key_value: Callable[[str], str],
        volc_signer: Callable[..., Dict[str, str]],
    ) -> None:
        super().__init__(base_dir, read_env, update_env, mask_secret, provider_resolver, provider_key_value, volc_signer, namespace="ai-singer-b")
        self.media_runtime_dir = self.base_dir / "data" / "runtime" / "ffmpeg" / "windows-x64"
        self._media_state_lock = threading.Lock()
        self._media_install_thread: Optional[threading.Thread] = None
        self._media_install_state: Dict[str, Any] = {
            "install_state": "idle",
            "progress": 0,
            "message": "",
        }

    @staticmethod
    def _resolved_command(value: str) -> str:
        resolved = shutil.which(str(value or ""))
        if resolved:
            return resolved
        path = Path(str(value or ""))
        return str(path.resolve()) if path.is_file() else ""

    def ffmpeg_path(self) -> str:
        configured = self.read_env("FFMPEG_PATH") or os.getenv("FFMPEG_PATH", "") or "ffmpeg"
        resolved = self._resolved_command(configured)
        if resolved:
            return resolved
        bundled = self.media_runtime_dir / "ffmpeg.exe"
        return str(bundled) if bundled.is_file() else configured

    def ffprobe_path(self) -> str:
        configured = self.read_env("FFPROBE_PATH") or os.getenv("FFPROBE_PATH", "")
        if configured:
            resolved = self._resolved_command(configured)
            if resolved:
                return resolved
        ffmpeg = self.ffmpeg_path()
        derived = re.sub(r"ffmpeg(\.exe)?$", r"ffprobe\1", ffmpeg, flags=re.I)
        resolved = self._resolved_command(derived)
        if resolved:
            return resolved
        bundled = self.media_runtime_dir / "ffprobe.exe"
        return str(bundled) if bundled.is_file() else (configured or derived)

    def _set_media_install_state(self, install_state: str, progress: int, message: str = "") -> None:
        with self._media_state_lock:
            self._media_install_state = {
                "install_state": install_state,
                "progress": max(0, min(100, int(progress))),
                "message": str(message or ""),
            }

    def media_runtime_status(self) -> Dict[str, Any]:
        ffmpeg = self._resolved_command(self.ffmpeg_path())
        ffprobe = self._resolved_command(self.ffprobe_path())
        ready = bool(ffmpeg and ffprobe)
        bundled_root = str(self.media_runtime_dir.resolve()).lower()
        source = "bundled" if ready and ffmpeg.lower().startswith(bundled_root) else ("system" if ready else "missing")
        machine = platform.machine().lower()
        supported = os.name == "nt" and machine in {"amd64", "x86_64"}
        with self._media_state_lock:
            state = dict(self._media_install_state)
        if ready:
            state.update({"install_state": "ready", "progress": 100, "message": "媒体组件已就绪"})
        return {
            "ready": ready,
            "source": source,
            "platform_supported": supported,
            "can_install": supported and not ready,
            "download_bytes": MEDIA_RUNTIME_DOWNLOAD_BYTES,
            "download_mb": round(MEDIA_RUNTIME_DOWNLOAD_BYTES / 1024 / 1024, 1),
            "install_dir": "data/runtime/ffmpeg/windows-x64",
            "license": "LGPL-3.0-or-later",
            **state,
        }

    def start_media_runtime_install(self) -> Dict[str, Any]:
        status = self.media_runtime_status()
        if status["ready"]:
            return status
        if not status["platform_supported"]:
            raise HTTPException(400, "当前仅支持在 Windows 64 位系统内自动安装媒体组件")
        with self._media_state_lock:
            if self._media_install_state.get("install_state") not in MEDIA_INSTALL_ACTIVE_STATES:
                self._media_install_state = {"install_state": "queued", "progress": 1, "message": "正在准备下载"}
                self._media_install_thread = threading.Thread(target=self._install_media_runtime, name="ai-singer-b-ffmpeg-install", daemon=True)
                self._media_install_thread.start()
        return self.media_runtime_status()

    def _download_media_archive(self, target: Path) -> None:
        last_error: Optional[Exception] = None
        for trust_env in (False, True):
            try:
                total = 0
                with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(300, connect=30), trust_env=trust_env) as client:
                    with client.stream("GET", MEDIA_RUNTIME_SOURCE_URL, headers={"User-Agent": "890-Agent-Workbench-Media-Installer"}) as response:
                        if response.status_code != 200:
                            raise RuntimeError(f"HTTP {response.status_code}")
                        expected = int(response.headers.get("content-length") or MEDIA_RUNTIME_DOWNLOAD_BYTES)
                        if expected > 100 * 1024 * 1024:
                            raise RuntimeError("下载文件超过安全限制")
                        with target.open("wb") as handle:
                            for chunk in response.iter_bytes():
                                if not chunk:
                                    continue
                                total += len(chunk)
                                if total > 100 * 1024 * 1024:
                                    raise RuntimeError("下载文件超过安全限制")
                                handle.write(chunk)
                                progress = 5 + int(min(1, total / max(expected, 1)) * 72)
                                self._set_media_install_state("downloading", progress, "正在下载媒体组件")
                if total == 0:
                    raise RuntimeError("下载内容为空")
                return
            except Exception as exc:
                last_error = exc
                target.unlink(missing_ok=True)
        raise RuntimeError("无法从国内镜像下载媒体组件，请检查网络后重试") from last_error

    def _extract_media_archive(self, archive_path: Path, target: Path) -> None:
        target.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive_path) as bundle:
            members = [item for item in bundle.infolist() if not item.is_dir()]
            for filename in MEDIA_RUNTIME_BINARY_FILES:
                member = next((item for item in members if item.filename.replace("\\", "/").endswith(f"/bin/{filename}")), None)
                if not member:
                    raise RuntimeError(f"媒体组件压缩包缺少 {filename}")
                if member.file_size > 80 * 1024 * 1024:
                    raise RuntimeError(f"媒体组件文件 {filename} 超过安全限制")
                (target / filename).write_bytes(bundle.read(member))
            license_member = next((item for item in members if item.filename.replace("\\", "/").endswith("/LICENSE.txt")), None)
            if not license_member or license_member.file_size > 1024 * 1024:
                raise RuntimeError("媒体组件压缩包缺少有效 LICENSE.txt")
            (target / "LICENSE.txt").write_bytes(bundle.read(license_member))
        (target / "SOURCE.txt").write_text(
            "FFmpeg runtime for 890 Agent Workbench\n"
            f"Upstream: {MEDIA_RUNTIME_UPSTREAM_URL}\n"
            f"Mirror: {MEDIA_RUNTIME_SOURCE_URL}\n"
            f"Archive SHA-256: {MEDIA_RUNTIME_SHA256}\n"
            "Build: BtbN FFmpeg n8.1 win64 LGPL shared\n",
            encoding="utf-8",
        )

    def _validate_media_install_dir(self, directory: Path) -> None:
        missing = [name for name in MEDIA_RUNTIME_FILES if not (directory / name).is_file()]
        if missing:
            raise RuntimeError(f"媒体组件安装不完整：{', '.join(missing)}")
        license_text = (directory / "LICENSE.txt").read_text(encoding="utf-8", errors="replace")[:4000].lower()
        if "lesser general public license" not in license_text:
            raise RuntimeError("媒体组件许可证校验失败")
        for executable in ("ffmpeg.exe", "ffprobe.exe"):
            result = subprocess.run(
                [str(directory / executable), "-version"],
                capture_output=True,
                text=True,
                timeout=20,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            if result.returncode != 0 or "ffmpeg" not in (result.stdout or "").lower():
                raise RuntimeError(f"{executable} 无法正常运行")

    def _install_media_runtime(self) -> None:
        parent = self.media_runtime_dir.parent
        parent.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(prefix="ffmpeg-install-", dir=parent))
        archive_path = work / MEDIA_RUNTIME_ARCHIVE_NAME
        staged = work / "runtime"
        backup = self.media_runtime_dir.with_name(f"{self.media_runtime_dir.name}.previous")
        try:
            self._set_media_install_state("downloading", 5, "正在下载媒体组件")
            self._download_media_archive(archive_path)
            self._set_media_install_state("verifying", 82, "正在校验下载文件")
            digest_builder = hashlib.sha256()
            with archive_path.open("rb") as handle:
                for block in iter(lambda: handle.read(1024 * 1024), b""):
                    digest_builder.update(block)
            digest = digest_builder.hexdigest()
            if digest.lower() != MEDIA_RUNTIME_SHA256:
                raise RuntimeError("媒体组件校验失败，下载文件可能不完整")
            self._set_media_install_state("installing", 90, "正在安装媒体组件")
            self._extract_media_archive(archive_path, staged)
            self._validate_media_install_dir(staged)
            if backup.exists():
                shutil.rmtree(backup, ignore_errors=True)
            if self.media_runtime_dir.exists():
                os.replace(self.media_runtime_dir, backup)
            os.replace(staged, self.media_runtime_dir)
            shutil.rmtree(backup, ignore_errors=True)
            self._set_media_install_state("ready", 100, "媒体组件已安装")
        except Exception as exc:
            if not self.media_runtime_dir.exists() and backup.exists():
                os.replace(backup, self.media_runtime_dir)
            self._set_media_install_state("failed", 0, str(exc) or "媒体组件安装失败")
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def export_singer_package(self, singer_id: str) -> Dict[str, Any]:
        singer = self._read("singer", safe_id(singer_id, "歌手"))
        vocal_id = str(singer.get("vocal_id") or "").strip()
        if singer.get("status") != "ready" or not vocal_id:
            raise HTTPException(409, "只有可使用的固定音色才能导出")
        return {
            "schema": VOICE_PACKAGE_SCHEMA,
            "version": VOICE_PACKAGE_VERSION,
            "provider": "mureka",
            "name": clean_name(str(singer.get("name") or ""), "未命名音色", 60),
            "vocal_id": vocal_id,
            "exported_at": now_iso(),
        }

    @staticmethod
    def _validate_voice_package(payload: bytes) -> Dict[str, str]:
        if not payload:
            raise HTTPException(400, "音色包不能为空")
        if len(payload) > VOICE_PACKAGE_MAX_BYTES:
            raise HTTPException(413, "音色包不能超过 64KB")
        try:
            data = json.loads(payload.decode("utf-8-sig"))
        except Exception as exc:
            raise HTTPException(400, "音色包不是有效的 890 音色文件") from exc
        if not isinstance(data, dict):
            raise HTTPException(400, "音色包格式无效")
        if data.get("schema") != VOICE_PACKAGE_SCHEMA or data.get("version") != VOICE_PACKAGE_VERSION:
            raise HTTPException(400, "音色包版本不受支持")
        if str(data.get("provider") or "").lower() != "mureka":
            raise HTTPException(400, "该文件不是 Mureka 固定音色包")
        name = clean_name(str(data.get("name") or ""), "", 60)
        vocal_id = str(data.get("vocal_id") or "").strip()
        exported_at = str(data.get("exported_at") or "").strip()
        if not name:
            raise HTTPException(400, "音色包缺少音色名称")
        if not re.fullmatch(r"[^\s\x00-\x1f\x7f]{1,256}", vocal_id):
            raise HTTPException(400, "音色包中的 vocal_id 无效")
        try:
            dt.datetime.fromisoformat(exported_at.replace("Z", "+00:00"))
        except Exception as exc:
            raise HTTPException(400, "音色包导出时间无效") from exc
        return {"name": name, "vocal_id": vocal_id, "exported_at": exported_at}

    def import_singer_package(self, payload: bytes, authorized: bool) -> tuple[Dict[str, Any], bool]:
        if not authorized:
            raise HTTPException(400, "请先确认团队拥有该声音及音色的使用授权")
        package = self._validate_voice_package(payload)
        for singer in self._list("singer"):
            if str(singer.get("vocal_id") or "") == package["vocal_id"]:
                return singer, True
        stamp = now_iso()
        singer = {
            "id": uuid.uuid4().hex,
            "name": package["name"],
            "source_url": "",
            "source_filename": "",
            "status": "ready",
            "enrollment_stage": "ready",
            "vocal_id": package["vocal_id"],
            "gender": "female",
            "vocal_start_s": 0,
            "vocal_end_s": 0,
            "isolate_voice": False,
            "authorized_at": stamp,
            "record_source": "imported",
            "source_exported_at": package["exported_at"],
            "imported_at": stamp,
            "enrollment_task_id": "",
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        return self._write("singer", singer), False

    def skill_provider(self) -> Dict[str, Any]:
        key = self.read_env("MUREKA_API_KEY")
        video_ready = bool(self.read_env("VOLCENGINE_ACCESS_KEY_ID") and self.read_env("VOLCENGINE_SECRET_ACCESS_KEY"))
        return {
            "id": "ai-singer-b",
            "name": "AI歌手工坊 B API",
            "ready": bool(key),
            "base_url": MUREKA_BASE_URL,
            "shared_video_ready": video_ready,
            "shared_video_label": "人物视频复用 AI歌手工坊的火山引擎配置",
            "fields": [
                {
                    "id": "mureka_api_key",
                    "label": "Mureka API Key",
                    "secret": True,
                    "configured": bool(key),
                    "preview": self.mask_secret(key),
                    "env": "MUREKA_API_KEY",
                }
            ],
        }

    def save_skill_provider(self, payload: SkillFactoryProviderUpdate) -> Dict[str, Any]:
        if payload.provider != "ai-singer-b":
            raise HTTPException(404, "未知技能 API")
        valid = {"mureka_api_key"}
        invalid = (set(payload.values) | set(payload.clear_fields)) - valid
        if invalid:
            raise HTTPException(400, f"不支持的配置字段：{', '.join(sorted(invalid))}")
        updates: Dict[str, str] = {}
        value = str(payload.values.get("mureka_api_key") or "").strip()
        if value:
            updates["MUREKA_API_KEY"] = value
        if "mureka_api_key" in payload.clear_fields:
            updates["MUREKA_API_KEY"] = ""
        if not updates:
            raise HTTPException(400, "请填写要保存或清空的 Mureka API Key")
        self.update_env(updates)
        return self.skill_provider()

    def health(self) -> Dict[str, Any]:
        media_runtime = self.media_runtime_status()
        return {
            "music_configured": bool(self.read_env("MUREKA_API_KEY")),
            "avatar_configured": bool(self.read_env("VOLCENGINE_ACCESS_KEY_ID") and self.read_env("VOLCENGINE_SECRET_ACCESS_KEY")),
            "ffmpeg_configured": media_runtime["ready"],
            "models": ["mureka-9", "mureka-9.5"],
            "default_model": "mureka-9",
            "n": 1,
            "base_url": MUREKA_BASE_URL,
            "settings_url": "/static/api-settings.html#skill-factory-api",
        }

    def create_project(self, payload: ProjectCreate) -> Dict[str, Any]:
        project = super().create_project(payload)
        project["model"] = "mureka-9"
        project["generation_mode"] = "fixed_voice"
        project["style_prompt"] = ""
        return self._write("project", project)

    def update_project(self, item_id: str, payload: MurekaProjectUpdate) -> Dict[str, Any]:
        project = self._read("project", item_id)
        updates = payload.dict(exclude_none=True)
        if "model" in updates and updates["model"] not in MUREKA_MODELS:
            raise HTTPException(400, "Mureka 模型仅支持 V9 或 V9.5")
        if "generation_mode" in updates and updates["generation_mode"] not in MUREKA_GENERATION_MODES:
            raise HTTPException(400, "生成模式无效")
        if len(str(updates.get("style_prompt") or "")) > 1024:
            raise HTTPException(400, "风格补充不能超过 1024 个字符")
        extended = {"model", "generation_mode", "style_prompt"}
        common = ProjectUpdate(**{key: value for key, value in updates.items() if key not in extended})
        project = super().update_project(item_id, common)
        for key in extended:
            if key in updates:
                project[key] = str(updates[key] or "")
        if any(key in updates for key in extended):
            project["updated_at"] = now_iso()
        project.setdefault("model", "mureka-9")
        project.setdefault("generation_mode", "fixed_voice")
        project.setdefault("style_prompt", "")
        return self._write("project", project)

    def mureka_key(self) -> str:
        key = self.read_env("MUREKA_API_KEY").strip()
        if not key:
            raise HTTPException(400, "未配置 AI歌手工坊 B 的 Mureka API Key，请前往 API 设置")
        return key

    async def mureka_request(
        self,
        method: str,
        path: str,
        *,
        json_body: Optional[Dict[str, Any]] = None,
        data: Optional[Dict[str, str]] = None,
        files: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        headers = {"Authorization": f"Bearer {self.mureka_key()}"}
        url = f"{MUREKA_BASE_URL}{path}"
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=300) as client:
                response = await client.request(method, url, headers=headers, json=json_body, data=data, files=files)
        except httpx.HTTPError as exc:
            raise HTTPException(502, "无法连接 Mureka，请检查网络后重试") from exc
        try:
            body = response.json()
        except Exception:
            body = {"message": response.text[:300]}
        if response.status_code not in {200, 201, 202}:
            raise HTTPException(response.status_code if response.status_code < 500 else 502, mureka_error_message(response.status_code, body))
        return body if isinstance(body, dict) else {"data": body}

    def _new_task(self, operation: str, label: str, project_id: str = "", **extra: Any) -> Dict[str, Any]:
        stamp = now_iso()
        task = {
            "id": uuid.uuid4().hex,
            "kind": "music",
            "operation": operation,
            "project_id": project_id,
            "label": label,
            "status": "preparing",
            "provider_status": "preparing",
            "progress": 5,
            "provider_task_id": "",
            "trace_id": "",
            "failed_reason": "",
            "error": "",
            "tracks": [],
            "input": {},
            "created_at": stamp,
            "updated_at": stamp,
        }
        task.update(extra)
        return self._write("task", task)

    def _local_upload_path(self, uploaded: Dict[str, Any]) -> Path:
        path = self.local_file(str(uploaded.get("url") or ""))
        if not path:
            raise HTTPException(400, "上传素材不存在或已被删除")
        return path

    def _convert_clip(self, source: Path, target: Path, start: float, duration: float) -> None:
        self.run_command(
            [self.ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-ss", str(start), "-i", str(source), "-t", str(duration), "-vn", "-ac", "2", "-ar", "44100", "-b:a", "192k", "-y", str(target)],
            "当前电脑未找到 FFmpeg，无法处理 Mureka 音频",
        )
        if not target.is_file() or not target.stat().st_size:
            raise HTTPException(500, "音频转码结果为空")
        if target.stat().st_size >= MUREKA_AUDIO_LIMIT:
            raise HTTPException(413, "提交 Mureka 的 MP3 必须小于 10MB")

    async def _download_bytes(self, url: str, max_bytes: int = 100 * 1024 * 1024) -> bytes:
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=300) as client:
                async with client.stream("GET", url) as response:
                    if response.status_code != 200:
                        raise HTTPException(502, f"无法下载 Mureka 人声分离结果（HTTP {response.status_code}）")
                    result = bytearray()
                    async for chunk in response.aiter_bytes():
                        result.extend(chunk)
                        if len(result) > max_bytes:
                            raise HTTPException(413, "Mureka 人声分离结果过大")
                    return bytes(result)
        except httpx.HTTPError as exc:
            raise HTTPException(502, "无法下载 Mureka 人声分离结果") from exc

    async def _separate_vocal(self, source: Path, directory: Path) -> Path:
        encoded = base64.b64encode(source.read_bytes()).decode("ascii")
        payload = await self.mureka_request("POST", "/v1/song/stem", json_body={"url": f"data:audio/mp3;base64,{encoded}", "model": "audio-separation-3"})
        zip_url = first_text(payload, "zip_url", "zipUrl", "url")
        if not zip_url.startswith(("http://", "https://")):
            raise HTTPException(502, "Mureka 没有返回人声分离文件")
        archive = await self._download_bytes(zip_url)
        try:
            with zipfile.ZipFile(io.BytesIO(archive)) as bundle:
                members = [item for item in bundle.infolist() if not item.is_dir() and Path(item.filename).suffix.lower() in {".mp3", ".wav", ".m4a", ".flac"}]
                if not members:
                    raise HTTPException(502, "Mureka 人声分离包内没有音频")
                member = next((item for item in members if re.search(r"vocal|voice|人声", item.filename, re.I)), members[0])
                if member.file_size > 100 * 1024 * 1024:
                    raise HTTPException(413, "Mureka 人声文件过大")
                raw_path = directory / f"separated{Path(member.filename).suffix.lower()}"
                raw_path.write_bytes(bundle.read(member))
        except zipfile.BadZipFile as exc:
            raise HTTPException(502, "Mureka 人声分离结果不是有效压缩包") from exc
        vocal_path = directory / "vocal.mp3"
        self._convert_clip(raw_path, vocal_path, 0, min(30, self.media_duration(raw_path)))
        return vocal_path

    async def create_singer_from_upload(
        self,
        name: str,
        authorized: bool,
        vocal_start_s: float,
        vocal_end_s: float,
        isolate_voice: bool,
        file: UploadFile,
    ) -> Dict[str, Any]:
        if not authorized:
            raise HTTPException(400, "请先确认声音属于本人或已获得明确授权")
        name = clean_name(name, "未命名歌手", 60)
        clip_duration = round(float(vocal_end_s) - float(vocal_start_s), 1)
        if float(vocal_start_s) < 0 or not 10 <= clip_duration <= 30:
            raise HTTPException(400, "请选择 10–30 秒的连续单人人声片段")
        uploaded = await self.save_upload(file, "audio")
        source = self._local_upload_path(uploaded)
        duration = self.media_duration(source)
        if vocal_end_s > duration + 0.05:
            raise HTTPException(400, "所选人声片段超过素材时长")
        stamp = now_iso()
        singer = {
            "id": uuid.uuid4().hex,
            "name": name,
            "source_url": uploaded["url"],
            "source_filename": uploaded["filename"],
            "status": "extracting" if isolate_voice else "cloning",
            "enrollment_stage": "separating" if isolate_voice else "cloning",
            "vocal_id": "",
            "gender": "female",
            "vocal_start_s": round(float(vocal_start_s), 1),
            "vocal_end_s": round(float(vocal_end_s), 1),
            "isolate_voice": bool(isolate_voice),
            "authorized_at": stamp,
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._write("singer", singer)
        task = self._new_task("vocal_clone", f"克隆音色 · {name}", singer_id=singer["id"], isolate_voice=bool(isolate_voice))
        singer["enrollment_task_id"] = task["id"]
        self._write("singer", singer)
        directory = Path(tempfile.mkdtemp(prefix="ai-singer-b-vocal-"))
        try:
            clip_path = directory / "clip.mp3"
            self._convert_clip(source, clip_path, float(vocal_start_s), clip_duration)
            vocal_path = await self._separate_vocal(clip_path, directory) if isolate_voice else clip_path
            singer.update({"status": "cloning", "enrollment_stage": "cloning", "updated_at": now_iso()})
            self._write("singer", singer)
            content = vocal_path.read_bytes()
            payload = await self.mureka_request(
                "POST",
                "/v1/song/vocal-clone",
                files={"file": ("vocal.mp3", content, "audio/mpeg")},
            )
            vocal_id = first_text(payload, "vocal_id", "vocalId", "id")
            if not vocal_id:
                raise HTTPException(502, "Mureka 没有返回 vocal_id")
            trace_id = first_text(payload, "trace_id", "traceId")
            singer.update({"status": "ready", "enrollment_stage": "ready", "vocal_id": vocal_id, "error": "", "updated_at": now_iso()})
            task.update({"status": "completed", "provider_status": "succeeded", "progress": 100, "vocal_id": vocal_id, "trace_id": trace_id, "updated_at": now_iso()})
            self._write("task", task)
            return self._write("singer", singer)
        except HTTPException as exc:
            message = str(exc.detail)
            singer.update({"status": "failed", "enrollment_stage": "failed", "error": message, "updated_at": now_iso()})
            task.update({"status": "failed", "provider_status": "failed", "progress": 100, "trace_id": trace_from_error(message), "failed_reason": message, "error": message, "updated_at": now_iso()})
            self._write("singer", singer)
            self._write("task", task)
            raise
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    def delete_singer(self, singer_id: str) -> None:
        singer_id = safe_id(singer_id, "歌手")
        self._read("singer", singer_id)
        for task in self._list("task"):
            if task.get("singer_id") == singer_id and task.get("operation") == "vocal_clone":
                self.delete_record("task", str(task["id"]))
        for project in self._list("project"):
            if project.get("singer_id") == singer_id:
                project["singer_id"] = ""
                project["updated_at"] = now_iso()
                self._write("project", project)
        self.delete_record("singer", singer_id)

    async def create_reference_from_upload(self, name: str, authorized: bool, clip_start_s: float, file: UploadFile) -> Dict[str, Any]:
        if not authorized:
            raise HTTPException(400, "请先确认拥有参考歌曲的合法使用权")
        if float(clip_start_s) < 0:
            raise HTTPException(400, "开始时间不能小于 0")
        uploaded = await self.save_upload(file, "audio")
        source = self._local_upload_path(uploaded)
        duration = self.media_duration(source)
        if duration < 30 or float(clip_start_s) + 30 > duration + 0.05:
            raise HTTPException(400, "参考歌曲素材及所选片段必须完整覆盖 30 秒")
        stamp = now_iso()
        reference = {
            "id": uuid.uuid4().hex,
            "name": clean_name(name, uploaded["filename"] or "参考歌曲", 100),
            "source_url": uploaded["url"],
            "source_filename": uploaded["filename"],
            "status": "uploading",
            "reference_id": "",
            "clip_start_s": round(float(clip_start_s), 1),
            "clip_end_s": round(float(clip_start_s) + 30, 1),
            "authorized_at": stamp,
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._write("reference", reference)
        task = self._new_task("reference_upload", f"上传参考歌曲 · {reference['name']}", reference_id=reference["id"])
        reference["task_id"] = task["id"]
        self._write("reference", reference)
        directory = Path(tempfile.mkdtemp(prefix="ai-singer-b-reference-"))
        try:
            clip_path = directory / "reference.mp3"
            self._convert_clip(source, clip_path, float(clip_start_s), 30)
            content = clip_path.read_bytes()
            payload = await self.mureka_request(
                "POST",
                "/v1/files/upload",
                data={"purpose": "reference"},
                files={"file": ("reference.mp3", content, "audio/mpeg")},
            )
            reference_id = first_text(payload, "reference_id", "referenceId", "file_id", "fileId", "id")
            if not reference_id:
                raise HTTPException(502, "Mureka 没有返回 reference_id")
            trace_id = first_text(payload, "trace_id", "traceId")
            reference.update({"status": "ready", "reference_id": reference_id, "error": "", "updated_at": now_iso()})
            task.update({"status": "completed", "provider_status": "succeeded", "progress": 100, "reference_id": reference_id, "trace_id": trace_id, "updated_at": now_iso()})
            self._write("task", task)
            return self._write("reference", reference)
        except HTTPException as exc:
            message = str(exc.detail)
            reference.update({"status": "failed", "error": message, "updated_at": now_iso()})
            task.update({"status": "failed", "provider_status": "failed", "progress": 100, "trace_id": trace_from_error(message), "failed_reason": message, "error": message, "updated_at": now_iso()})
            self._write("reference", reference)
            self._write("task", task)
            raise
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    async def ensure_reference_melody_id(self, reference: Dict[str, Any]) -> str:
        melody_id = str(reference.get("melody_id") or "").strip()
        if melody_id:
            return melody_id
        source = self.local_file(str(reference.get("source_url") or ""))
        if not source:
            raise HTTPException(400, "参考歌曲原始文件不存在，无法建立旋律控制，请重新上传")
        start = max(0.0, float(reference.get("clip_start_s") or 0))
        end = max(start + 5, float(reference.get("clip_end_s") or start + 30))
        duration = min(60.0, end - start)
        directory = Path(tempfile.mkdtemp(prefix="ai-singer-b-melody-"))
        try:
            clip_path = directory / "melody.mp3"
            self._convert_clip(source, clip_path, start, duration)
            payload = await self.mureka_request(
                "POST",
                "/v1/files/upload",
                data={"purpose": "melody"},
                files={"file": ("melody.mp3", clip_path.read_bytes(), "audio/mpeg")},
            )
            melody_id = first_text(payload, "melody_id", "melodyId", "file_id", "fileId", "id")
            if not melody_id:
                raise HTTPException(502, "Mureka 没有返回 melody_id")
            reference.update({
                "melody_id": melody_id,
                "melody_trace_id": first_text(payload, "trace_id", "traceId"),
                "updated_at": now_iso(),
            })
            self._write("reference", reference)
            return melody_id
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    def delete_reference(self, reference_id: str) -> None:
        reference_id = safe_id(reference_id, "参考歌曲")
        self._read("reference", reference_id)
        for task in self._list("task"):
            if task.get("reference_id") == reference_id and task.get("operation") == "reference_upload":
                self.delete_record("task", str(task["id"]))
        for project in self._list("project"):
            if project.get("reference_id") == reference_id:
                project["reference_id"] = ""
                project["updated_at"] = now_iso()
                self._write("project", project)
        self.delete_record("reference", reference_id)

    @staticmethod
    def _recognized_lyrics_text(value: Any) -> str:
        if isinstance(value, str):
            return value.strip()
        if isinstance(value, list):
            parts = [AiSingerBRuntime._recognized_lyrics_text(item) for item in value]
            return "\n".join(part for part in parts if part)
        if not isinstance(value, dict):
            return ""
        for key in ("lyrics", "text", "content"):
            if key in value:
                text = AiSingerBRuntime._recognized_lyrics_text(value[key])
                if text:
                    return text
        for key in ("lines", "sentences", "segments", "items"):
            if key in value:
                text = AiSingerBRuntime._recognized_lyrics_text(value[key])
                if text:
                    return text
        return ""

    async def recognize_reference_lyrics(self, reference_id: str) -> Dict[str, Any]:
        reference = self._read("reference", safe_id(reference_id, "参考歌曲"))
        if reference.get("status") != "ready":
            raise HTTPException(400, "请选择可使用的参考歌曲")
        source = self.local_file(str(reference.get("source_url") or ""))
        if not source:
            raise HTTPException(400, "参考歌曲原始文件不存在，请重新上传后再识别")
        duration = self.media_duration(source)
        directory = Path(tempfile.mkdtemp(prefix="ai-singer-b-recognize-"))
        try:
            audio_path = directory / "reference-song.mp3"
            self._convert_clip(source, audio_path, 0, duration)
            upload = await self.mureka_request(
                "POST",
                "/v1/files/upload",
                data={"purpose": "audio"},
                files={"file": ("reference-song.mp3", audio_path.read_bytes(), "audio/mpeg")},
            )
            upload_audio_id = first_text(upload, "upload_audio_id", "uploadAudioId", "file_id", "fileId", "id")
            if not upload_audio_id:
                raise HTTPException(502, "Mureka 没有返回歌曲上传编号")
            result = await self.mureka_request(
                "POST",
                "/v1/song/recognize",
                json_body={"upload_audio_id": upload_audio_id},
            )
            sections = deep_value(result, {"lyrics_sections", "lyricsSections"})
            if isinstance(sections, list):
                parts = [self._recognized_lyrics_text(section) for section in sections]
                lyrics = "\n\n".join(part for part in parts if part)
            else:
                lyrics = self._recognized_lyrics_text(sections)
            if not lyrics:
                raise HTTPException(502, "Mureka 没有识别出歌词，请确认参考歌曲包含清晰人声")
            return {
                "lyrics": lyrics,
                "duration": result.get("duration") or round(duration * 1000),
                "reference_id": reference["id"],
            }
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    async def create_lyrics_task(self, payload: MurekaLyricsRequest) -> Dict[str, Any]:
        self._read("project", payload.project_id)
        prompt = str(payload.prompt or "").strip()
        if not prompt:
            raise HTTPException(400, "请输入歌词主题或创作要求")
        task = self._new_task("lyrics", f"生成歌词 · {prompt[:24]}", project_id=payload.project_id, input={"prompt": prompt})
        try:
            result = await self.mureka_request("POST", "/v1/lyrics/generate", json_body={"prompt": prompt})
            lyrics = first_text(result, "lyrics", "text")
            title = first_text(result, "title", "name")
            if not lyrics:
                raise HTTPException(502, "Mureka 没有返回歌词")
            task.update({"status": "completed", "provider_status": "succeeded", "progress": 100, "lyrics": lyrics, "title": title, "trace_id": first_text(result, "trace_id", "traceId"), "updated_at": now_iso()})
            return self._write("task", task)
        except HTTPException as exc:
            message = str(exc.detail)
            task.update({"status": "failed", "provider_status": "failed", "progress": 100, "trace_id": trace_from_error(message), "failed_reason": message, "error": message, "updated_at": now_iso()})
            self._write("task", task)
            raise

    @staticmethod
    def _duration_ms(value: Any) -> int:
        try:
            duration = max(0.0, float(value or 0))
        except (TypeError, ValueError):
            return 0
        return int(round(duration if duration >= 1000 else duration * 1000))

    @staticmethod
    def _choice_tracks(payload: Any) -> List[Dict[str, Any]]:
        raw_choices = deep_value(payload, {"choices", "songs", "tracks"})
        if isinstance(raw_choices, dict):
            raw_choices = [raw_choices]
        tracks: List[Dict[str, Any]] = []
        for raw in raw_choices if isinstance(raw_choices, list) else []:
            if not isinstance(raw, dict):
                continue
            audio_url = str(raw.get("audio_url") or raw.get("wav_url") or raw.get("flac_url") or raw.get("url") or "")
            duration = raw.get("duration") or 0
            tracks.append({
                "music_id": str(raw.get("id") or raw.get("song_id") or raw.get("songId") or ""),
                "audio_url": audio_url,
                "image_url": str(raw.get("image_url") or raw.get("cover_url") or ""),
                "title": str(raw.get("title") or raw.get("name") or "Mureka 演唱"),
                "duration": duration,
                "original_duration_ms": AiSingerBRuntime._duration_ms(duration),
                "lyrics": str(raw.get("lyrics") or ""),
            })
        return [track for track in tracks if track["audio_url"]]

    @staticmethod
    def normalize_song_task(payload: Dict[str, Any], fallback_id: str = "") -> Dict[str, Any]:
        provider_status = first_text(payload, "status", "task_status", "state").lower() or "submitted"
        if provider_status in {"success", "succeeded", "done", "completed"}:
            status, progress = "completed", 100
        elif provider_status in {"failure", "failed", "error", "timeout", "timeouted", "cancelled", "canceled"}:
            status, progress = "failed", 100
        elif provider_status == "reviewing":
            status, progress = "reviewing", 75
        elif provider_status in {"running", "streaming"}:
            status, progress = "pending", 45
        else:
            status, progress = "submitted", 12
        failed_reason = first_text(payload, "failed_reason", "failedReason", "error", "message") if status == "failed" else ""
        tracks = AiSingerBRuntime._choice_tracks(payload)
        return {
            "status": status,
            "provider_status": provider_status,
            "progress": progress,
            "provider_task_id": first_text(payload, "task_id", "taskId", "id") or fallback_id,
            "trace_id": first_text(payload, "trace_id", "traceId"),
            "failed_reason": failed_reason,
            "error": failed_reason,
            "tracks": tracks,
            "original_duration_ms": max((int(track.get("original_duration_ms") or 0) for track in tracks), default=0),
        }

    async def create_song_task(self, payload: MurekaSongRequest) -> Dict[str, Any]:
        project = self._read("project", payload.project_id)
        reference = self._read("reference", payload.reference_id)
        if reference.get("status") != "ready" or not reference.get("reference_id"):
            raise HTTPException(400, "请选择已上传完成的 30 秒参考歌曲")
        lyrics = str(payload.lyrics or "").strip()
        if not lyrics:
            raise HTTPException(400, "请先填写歌词")
        if payload.model not in MUREKA_MODELS:
            raise HTTPException(400, "Mureka 模型仅支持 V9 或 V9.5")
        generation_mode = str(payload.generation_mode or "fixed_voice").strip()
        if generation_mode not in MUREKA_GENERATION_MODES:
            raise HTTPException(400, "生成模式无效")
        style_prompt = re.sub(r"\s+", " ", str(payload.style_prompt or "").strip())[:1024]
        singer: Optional[Dict[str, Any]] = None
        clean = {
            "lyrics": lyrics,
            "gender": "female",
            "model": payload.model,
            "n": 1,
        }
        if generation_mode == "fixed_voice":
            singer = self._read("singer", payload.singer_id)
            if singer.get("status") != "ready" or not singer.get("vocal_id"):
                raise HTTPException(400, "请选择可使用的 Mureka 固定音色")
            clean.update({
                "vocal_id": str(singer["vocal_id"]),
                "reference_id": str(reference["reference_id"]),
            })
            if style_prompt:
                clean["prompt"] = style_prompt
        else:
            clean["melody_id"] = await self.ensure_reference_melody_id(reference)
        clip_start = max(0.0, float(reference.get("clip_start_s") or 0))
        clip_end = max(clip_start, float(reference.get("clip_end_s") or clip_start + 30))
        target_duration_ms = int(round(max(1.0, clip_end - clip_start) * 1000))
        default_label = "Mureka 固定音色演唱" if generation_mode == "fixed_voice" else "Mureka 旋律优先演唱"
        label = clean_name(payload.label, default_label)
        if generation_mode == "melody_first" and label == "Mureka 固定音色演唱":
            label = default_label
        task = self._new_task(
            "song_generate",
            label,
            project_id=payload.project_id,
            singer_id=payload.singer_id if singer else "",
            reference_id=payload.reference_id,
            model=payload.model,
            generation_mode=generation_mode,
            voice_gender="female",
            style_prompt=style_prompt if generation_mode == "fixed_voice" else "",
            target_duration_ms=target_duration_ms,
            main_audio_variant="reference-length",
            input=clean,
        )
        try:
            result = await self.mureka_request("POST", "/v1/song/generate", json_body=clean)
            normalized = self.normalize_song_task(result)
            task.update(normalized)
            task["updated_at"] = now_iso()
            if task["status"] == "reviewing":
                task["review_started_at"] = task["updated_at"]
            self._write("task", task)
            project.update({
                "selected_performance_task_id": task["id"],
                "singer_id": payload.singer_id if singer else str(project.get("singer_id") or ""),
                "reference_id": payload.reference_id,
                "lyrics": lyrics[:16000],
                "model": payload.model,
                "generation_mode": generation_mode,
                "style_prompt": style_prompt,
                "status": "singing",
                "updated_at": now_iso(),
            })
            self._write("project", project)
            return task
        except HTTPException as exc:
            message = str(exc.detail)
            task.update({"status": "failed", "provider_status": "failed", "progress": 100, "trace_id": trace_from_error(message), "failed_reason": message, "error": message, "updated_at": now_iso()})
            self._write("task", task)
            raise

    async def query_song(self, provider_task_id: str) -> Dict[str, Any]:
        provider_task_id = safe_id(provider_task_id, "Mureka 任务")
        return await self.mureka_request("GET", f"/v1/song/query/{provider_task_id}")

    @staticmethod
    def _review_minutes(value: str) -> float:
        if not value:
            return 0
        try:
            stamp = dt.datetime.fromisoformat(value)
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=dt.timezone.utc)
            return max(0, (dt.datetime.now(dt.timezone.utc) - stamp.astimezone(dt.timezone.utc)).total_seconds() / 60)
        except Exception:
            return 0

    async def refresh_task(self, task_id: str) -> Dict[str, Any]:
        task = self._read("task", task_id)
        if task.get("kind") == "avatar":
            if task.get("status") in MUREKA_FINAL_STATUSES:
                return task
            return await self.refresh_avatar(task)
        if task.get("operation") != "song_generate" or task.get("status") in MUREKA_FINAL_STATUSES:
            return task
        result = await self.query_song(str(task.get("provider_task_id") or ""))
        normalized = self.normalize_song_task(result, str(task.get("provider_task_id") or ""))
        was_reviewing = task.get("status") == "reviewing"
        task.update(normalized)
        task["updated_at"] = now_iso()
        if task["status"] == "reviewing":
            task.setdefault("review_started_at", task["updated_at"])
            minutes = self._review_minutes(str(task.get("review_started_at") or ""))
            task["review_delayed"] = minutes >= 10
            task["review_timeout"] = minutes >= 30
            task["review_message"] = "审核超时，可重新查询或手动重试" if minutes >= 30 else "审核时间较久，请稍后重新查询" if minutes >= 10 else "审核中"
        elif was_reviewing:
            task["review_finished_at"] = task["updated_at"]
        if task["status"] == "completed":
            project = self._read("project", str(task.get("project_id") or ""))
            project.update({"status": "performed", "selected_performance_task_id": task["id"], "updated_at": now_iso()})
            self._write("project", project)
        return self._write("task", task)

    @staticmethod
    def _audio_suffix(path: Path, source_url: str = "") -> str:
        try:
            with path.open("rb") as handle:
                header = handle.read(16)
        except OSError:
            header = b""
        if header.startswith(b"RIFF") and (header[8:12] == b"WAVE" or Path(urllib.parse.urlparse(source_url).path).suffix.lower() == ".wav"):
            return ".wav"
        if header.startswith(b"fLaC"):
            return ".flac"
        if header.startswith(b"OggS"):
            return ".ogg"
        if header.startswith(b"ID3") or (len(header) >= 2 and header[0] == 0xFF and header[1] & 0xE0 == 0xE0):
            return ".mp3"
        if len(header) >= 12 and header[4:8] == b"ftyp":
            return ".m4a"
        suffix = Path(urllib.parse.urlparse(source_url).path).suffix.lower()
        return suffix if suffix in {".wav", ".mp3", ".m4a", ".flac", ".ogg"} else ".bin"

    def _transcode_mp3(self, source: Path, target: Path, duration_s: Optional[float] = None, fade_out_s: float = 0) -> None:
        partial = target.with_name(f"{target.stem}.part.mp3")
        args = [self.ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-i", str(source), "-vn"]
        if duration_s is not None:
            duration_s = max(0.1, float(duration_s))
            filters = [f"apad=pad_dur={duration_s:.3f}"]
            if fade_out_s > 0:
                fade_out_s = min(float(fade_out_s), duration_s)
                filters.append(f"afade=t=out:st={max(0, duration_s - fade_out_s):.3f}:d={fade_out_s:.3f}")
            args.extend(["-af", ",".join(filters), "-t", f"{duration_s:.3f}"])
        args.extend(["-ac", "2", "-ar", "44100", "-b:a", "192k", "-y", str(partial)])
        try:
            self.run_command(args, "当前电脑未找到 FFmpeg，无法生成标准 MP3 音频")
            if not partial.is_file() or not partial.stat().st_size:
                raise HTTPException(500, "音频转码结果为空")
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)

    async def _cached_source_audio(self, task_id: str, track_index: int, audio_url: str) -> Path:
        prefix = f"{task_id}-{track_index}-source"
        for suffix in (".wav", ".mp3", ".m4a", ".flac", ".ogg", ".bin"):
            existing = self.audio_cache_dir / f"{prefix}{suffix}"
            if existing.is_file() and existing.stat().st_size:
                return existing
        legacy = self.audio_cache_dir / f"{task_id}-{track_index}.mp3"
        if legacy.is_file() and legacy.stat().st_size:
            source = self.audio_cache_dir / f"{prefix}{self._audio_suffix(legacy, audio_url)}"
            os.replace(legacy, source)
            return source
        partial = self.audio_cache_dir / f"{prefix}.part"
        partial.parent.mkdir(parents=True, exist_ok=True)
        local = self.local_file(audio_url)
        if local:
            shutil.copyfile(local, partial)
        else:
            self.validate_remote_url(audio_url)
            total = 0
            try:
                async with httpx.AsyncClient(follow_redirects=True, timeout=300) as client:
                    async with client.stream("GET", audio_url) as response:
                        if response.status_code != 200:
                            raise HTTPException(502, f"无法下载演唱音频（HTTP {response.status_code}）")
                        self.validate_remote_url(str(response.url))
                        with partial.open("wb") as handle:
                            async for chunk in response.aiter_bytes():
                                total += len(chunk)
                                if total > MUREKA_OUTPUT_LIMIT:
                                    raise HTTPException(413, "演唱音频不能超过 220MB")
                                handle.write(chunk)
                if not total:
                    raise HTTPException(502, "演唱音频内容为空")
            except HTTPException:
                partial.unlink(missing_ok=True)
                raise
            except httpx.HTTPError as exc:
                partial.unlink(missing_ok=True)
                raise HTTPException(502, "演唱音频下载失败，请稍后重试") from exc
        try:
            source = self.audio_cache_dir / f"{prefix}{self._audio_suffix(partial, audio_url)}"
            os.replace(partial, source)
            return source
        except OSError as exc:
            partial.unlink(missing_ok=True)
            raise HTTPException(500, "演唱音频缓存失败，请检查磁盘空间") from exc

    async def cached_track_audio(self, task_id: str, track_index: int, variant: str = "full") -> Path:
        if variant not in {"full", "reference-length"}:
            raise HTTPException(400, "音频版本无效")
        task = self._read("task", task_id)
        if task.get("status") != "completed":
            raise HTTPException(409, "演唱任务尚未完成")
        tracks = task.get("tracks") if isinstance(task.get("tracks"), list) else []
        if track_index < 0 or track_index >= len(tracks):
            raise HTTPException(404, "演唱音轨不存在")
        track = tracks[track_index] if isinstance(tracks[track_index], dict) else {}
        audio_url = str(track.get("audio_url") or "").strip()
        if not audio_url:
            raise HTTPException(404, "演唱音频不存在")
        target_duration_ms = int(task.get("target_duration_ms") or 0)
        if variant == "reference-length" and target_duration_ms <= 0:
            raise HTTPException(404, "该旧任务没有参考等长版本")
        full_path = self.audio_cache_dir / f"{task_id}-{track_index}-full.mp3"
        reference_path = self.audio_cache_dir / f"{task_id}-{track_index}-reference.mp3"
        lock = self.audio_cache_locks.setdefault(f"b-audio:{task_id}:{track_index}", asyncio.Lock())
        async with lock:
            source = await self._cached_source_audio(task_id, track_index, audio_url)
            if not full_path.is_file() or not full_path.stat().st_size:
                self._transcode_mp3(source, full_path)
            if variant == "reference-length" and (not reference_path.is_file() or not reference_path.stat().st_size):
                duration_s = target_duration_ms / 1000
                self._transcode_mp3(full_path, reference_path, duration_s, min(0.8, duration_s / 4))
            original_duration_ms = int(track.get("original_duration_ms") or self._duration_ms(track.get("duration")) or self._duration_ms(self.media_duration(full_path)))
            reference_duration_ms = self._duration_ms(self.media_duration(reference_path)) if reference_path.is_file() else 0
            track.update({
                "original_duration_ms": original_duration_ms,
                "full_audio_format": "mp3",
                "source_audio_format": source.suffix.lstrip(".") or "unknown",
            })
            if reference_duration_ms:
                track["reference_duration_ms"] = reference_duration_ms
            tracks[track_index] = track
            task.update({
                "tracks": tracks,
                "original_duration_ms": original_duration_ms,
                "reference_duration_ms": reference_duration_ms or int(task.get("reference_duration_ms") or 0),
                "updated_at": now_iso(),
            })
            self._write("task", task)
        return reference_path if variant == "reference-length" else full_path

    async def retry_task(self, task_id: str) -> Dict[str, Any]:
        failed = self._read("task", task_id)
        if failed.get("status") != "failed":
            raise HTTPException(400, "只有失败任务可以手动重试")
        if failed.get("kind") == "avatar":
            return await super().retry_task(task_id)
        if failed.get("operation") != "song_generate":
            raise HTTPException(400, "该记录请删除后重新上传素材")
        clean = dict(failed.get("input") or {})
        request = MurekaSongRequest(
            project_id=str(failed.get("project_id") or ""),
            singer_id=str(failed.get("singer_id") or ""),
            reference_id=str(failed.get("reference_id") or ""),
            lyrics=str(clean.get("lyrics") or ""),
            model=str(clean.get("model") or "mureka-9"),
            generation_mode=str(failed.get("generation_mode") or "fixed_voice"),
            style_prompt=str(failed.get("style_prompt") or clean.get("prompt") or ""),
            label=f"{failed.get('label') or 'Mureka 演唱'} · 手动重试",
        )
        return await self.create_song_task(request)


def register_ai_singer_b(
    app: FastAPI,
    base_dir: str | Path,
    read_env: Callable[[str], str],
    update_env: Callable[[Dict[str, str]], None],
    mask_secret: Callable[[str], str],
    provider_resolver: Callable[[str], Dict[str, Any]],
    provider_key_value: Callable[[str], str],
    volc_signer: Callable[..., Dict[str, str]],
) -> AiSingerBRuntime:
    runtime = AiSingerBRuntime(Path(base_dir), read_env, update_env, mask_secret, provider_resolver, provider_key_value, volc_signer)
    router = APIRouter(prefix="/api/ai-singer-b", tags=["ai-singer-b"])

    @router.get("/health")
    async def health() -> Dict[str, Any]:
        return runtime.health()

    @router.get("/projects")
    async def list_projects() -> Dict[str, Any]:
        return {"projects": runtime._list("project")}

    @router.post("/projects")
    async def create_project(payload: ProjectCreate) -> Dict[str, Any]:
        return {"project": runtime.create_project(payload)}

    @router.get("/projects/{project_id}")
    async def get_project(project_id: str) -> Dict[str, Any]:
        return {"project": runtime._read("project", project_id)}

    @router.put("/projects/{project_id}")
    async def update_project(project_id: str, payload: MurekaProjectUpdate) -> Dict[str, Any]:
        return {"project": runtime.update_project(project_id, payload)}

    @router.delete("/projects/{project_id}")
    async def delete_project(project_id: str) -> Dict[str, bool]:
        runtime.delete_record("project", project_id)
        return {"ok": True}

    @router.get("/singers")
    async def list_singers() -> Dict[str, Any]:
        return {"singers": runtime._list("singer")}

    @router.post("/singers")
    async def create_singer(
        name: str = Form(...),
        authorized: bool = Form(False),
        vocal_start_s: float = Form(0),
        vocal_end_s: float = Form(20),
        isolate_voice: bool = Form(True),
        file: UploadFile = File(...),
    ) -> Dict[str, Any]:
        return {"singer": await runtime.create_singer_from_upload(name, authorized, vocal_start_s, vocal_end_s, isolate_voice, file)}

    @router.get("/singers/{singer_id}/export")
    async def export_singer(singer_id: str) -> Response:
        package = runtime.export_singer_package(singer_id)
        encoded = json.dumps(package, ensure_ascii=False, indent=2).encode("utf-8") + b"\n"
        download_name = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", package["name"]).strip(" .")[:60] or "mureka-voice"
        utf8_name = urllib.parse.quote(f"{download_name}.890voice")
        return Response(
            content=encoded,
            media_type="application/vnd.890.voice+json",
            headers={"Content-Disposition": f"attachment; filename=\"mureka-voice.890voice\"; filename*=UTF-8''{utf8_name}"},
        )

    @router.post("/singers/import")
    async def import_singer(authorized: bool = Form(False), file: UploadFile = File(...)) -> Dict[str, Any]:
        if Path(str(file.filename or "")).suffix.lower() != ".890voice":
            raise HTTPException(400, "请选择 .890voice 音色包")
        payload = await file.read(VOICE_PACKAGE_MAX_BYTES + 1)
        singer, existing = runtime.import_singer_package(payload, authorized)
        return {"singer": singer, "existing": existing, "needs_api_key": not bool(runtime.read_env("MUREKA_API_KEY"))}

    @router.delete("/singers/{singer_id}")
    async def delete_singer(singer_id: str) -> Dict[str, bool]:
        runtime.delete_singer(singer_id)
        return {"ok": True}

    @router.get("/media-runtime")
    async def media_runtime() -> Dict[str, Any]:
        return runtime.media_runtime_status()

    @router.post("/media-runtime/install", status_code=202)
    async def install_media_runtime() -> Dict[str, Any]:
        return runtime.start_media_runtime_install()

    @router.get("/references")
    async def list_references() -> Dict[str, Any]:
        return {"references": runtime._list("reference")}

    @router.post("/references")
    async def create_reference(
        name: str = Form(...),
        authorized: bool = Form(False),
        clip_start_s: float = Form(0),
        file: UploadFile = File(...),
    ) -> Dict[str, Any]:
        return {"reference": await runtime.create_reference_from_upload(name, authorized, clip_start_s, file)}

    @router.delete("/references/{reference_id}")
    async def delete_reference(reference_id: str) -> Dict[str, bool]:
        runtime.delete_reference(reference_id)
        return {"ok": True}

    @router.post("/references/{reference_id}/recognize-lyrics")
    async def recognize_reference_lyrics(reference_id: str) -> Dict[str, Any]:
        return await runtime.recognize_reference_lyrics(reference_id)

    @router.post("/lyrics")
    async def create_lyrics(payload: MurekaLyricsRequest) -> Dict[str, Any]:
        return {"task": await runtime.create_lyrics_task(payload)}

    @router.post("/performances")
    async def create_performance(payload: MurekaSongRequest) -> Dict[str, Any]:
        return {"task": await runtime.create_song_task(payload)}

    @router.get("/tasks")
    async def list_tasks(project_id: str = "") -> Dict[str, Any]:
        tasks = runtime._list("task")
        if project_id:
            tasks = [task for task in tasks if task.get("project_id") == project_id]
        return {"tasks": tasks}

    @router.get("/tasks/{task_id}")
    async def get_task(task_id: str) -> Dict[str, Any]:
        return {"task": await runtime.refresh_task(task_id)}

    @router.get("/tasks/{task_id}/tracks/{track_index}/audio")
    async def track_audio(task_id: str, track_index: int, variant: str = "full") -> FileResponse:
        path = await runtime.cached_track_audio(task_id, track_index, variant)
        return FileResponse(path, media_type=mimetypes.guess_type(path.name)[0] or "audio/mpeg", filename=path.name, content_disposition_type="inline")

    @router.get("/tasks/{task_id}/tracks/{track_index}/cache")
    async def cache_track(task_id: str, track_index: int) -> Dict[str, str]:
        task = runtime._read("task", task_id)
        variant = "reference-length" if task.get("main_audio_variant") == "reference-length" else "full"
        path = await runtime.cached_track_audio(task_id, track_index, variant)
        return {"url": runtime.media_storage.url_for_path(path), "variant": variant}

    @router.delete("/tasks/{task_id}")
    async def dismiss_task(task_id: str) -> Dict[str, Any]:
        return {"task": runtime.dismiss_task(task_id)}

    @router.post("/tasks/{task_id}/retry")
    async def retry_task(task_id: str) -> Dict[str, Any]:
        return {"task": await runtime.retry_task(task_id)}

    @router.post("/avatar-tasks")
    async def create_avatar_task(
        project_id: str = Form(...),
        label: str = Form("人物演唱视频"),
        audio_url: str = Form(...),
        clip_start_s: float = Form(0),
        clip_end_s: Optional[float] = Form(None),
        image: UploadFile = File(...),
    ) -> Dict[str, Any]:
        return {"task": await runtime.create_avatar_task(project_id, label, image, audio_url, clip_start_s, clip_end_s)}

    @router.get("/artifacts/{task_id}")
    async def artifact(task_id: str) -> FileResponse:
        task = runtime._read("task", task_id)
        path = runtime.local_file(str(task.get("local_video_url") or ""))
        if not path:
            raise HTTPException(404, "本地视频文件不存在")
        return FileResponse(path, filename=f"ai-singer-b-{task_id}.mp4", media_type="video/mp4")

    app.include_router(router)
    return runtime
