"""Native AI singer studio: projects, reusable singers, APIMart music and Volcengine avatar video."""

from __future__ import annotations

import asyncio
import ast
import datetime as dt
import ipaddress
import json
import math
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import httpx
from fastapi import APIRouter, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field


MUSIC_OPERATIONS = {"lyrics", "upload", "vox", "personaSource", "persona", "cover"}
MUSIC_ENDPOINTS = {
    "lyrics": "/lyrics",
    "upload": "/uploadTask",
    "vox": "/vox",
    "personaSource": "",
    "persona": "/persona",
    "cover": "/coverSong",
}
MUSIC_ALLOWED_FIELDS = {
    "lyrics": {"prompt", "lyrics_model"},
    "upload": {"audioFilePath"},
    "vox": {"task_id", "audio_index", "vocal_start_s", "vocal_end_s"},
    "personaSource": set(),
    "persona": {"task_id", "audio_index", "name", "styles", "vox_audio_id", "vocal_start_s", "vocal_end_s"},
    "cover": {"task_id", "audio_index", "version", "custom", "prompt", "title", "tags", "negative_tags", "style_weight", "weirdness_constraint", "audio_weight", "persona_id"},
}
MAX_AVATAR_SECONDS = 34.0
MAX_REMOTE_BYTES = 220 * 1024 * 1024
AVATAR_PROMPT = "人物面对镜头自然演唱，口型严格匹配音频，保持人物身份、脸型、发型、服装和背景稳定，只做自然眨眼以及轻微的头部和肩部节奏摆动，不做大幅动作，不转身，不移动镜头。"
VOLC_VISUAL_HOST = "visual.volcengineapi.com"
VOLC_VISUAL_SERVICE = "cv"
VOLC_VISUAL_REGION = "cn-beijing"
VOLC_VISUAL_VERSION = "2024-06-06"
VOLC_AVATAR_REQ_KEY = "jimeng_realman_avatar_picture_omni_v15"


class SkillFactoryProviderUpdate(BaseModel):
    provider: str = "ai-singer"
    values: Dict[str, str] = Field(default_factory=dict)
    clear_fields: List[str] = Field(default_factory=list)


class ProjectCreate(BaseModel):
    title: str = "未命名作品"


class ProjectUpdate(BaseModel):
    title: Optional[str] = None
    current_step: Optional[int] = None
    singer_id: Optional[str] = None
    reference_id: Optional[str] = None
    lyrics: Optional[str] = None
    selected_performance_task_id: Optional[str] = None
    selected_avatar_task_id: Optional[str] = None
    status: Optional[str] = None


class SingerCreate(BaseModel):
    name: str
    source_url: str
    source_filename: str = ""
    authorized: bool = False
    vocal_start_s: float = 0
    vocal_end_s: float = 20
    isolate_voice: bool = True


class SingerUpdate(BaseModel):
    name: Optional[str] = None
    status: Optional[str] = None
    enrollment_stage: Optional[str] = None
    enrollment_task_id: Optional[str] = None
    source_task_id: Optional[str] = None
    vox_audio_id: Optional[str] = None
    persona_id: Optional[str] = None
    error: Optional[str] = None


class ReferenceCreate(BaseModel):
    name: str
    source_url: str
    source_filename: str = ""


class ReferenceUpdate(BaseModel):
    name: Optional[str] = None
    status: Optional[str] = None
    task_id: Optional[str] = None
    error: Optional[str] = None


class LyricsRequest(BaseModel):
    project_id: str
    prompt: str
    lyrics_model: str = "classic"


class PerformanceRequest(BaseModel):
    project_id: str
    operation: str
    label: str = ""
    payload: Dict[str, Any] = Field(default_factory=dict)
    singer_id: str = ""
    reference_id: str = ""


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec="seconds")


def safe_id(value: str, label: str = "记录") -> str:
    value = str(value or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]+", value):
        raise HTTPException(400, f"{label}编号无效")
    return value


def deep_value(value: Any, keys: set[str]) -> Any:
    if isinstance(value, list):
        for item in value:
            found = deep_value(item, keys)
            if found not in (None, ""):
                return found
    elif isinstance(value, dict):
        for key in keys:
            if value.get(key) not in (None, ""):
                return value[key]
        for child in value.values():
            found = deep_value(child, keys)
            if found not in (None, ""):
                return found
    return None


def first_text(value: Any, *keys: str) -> str:
    found = deep_value(value, set(keys))
    return str(found) if found not in (None, "") else ""


def extracted_vox_audio_id(value: Any) -> str:
    if isinstance(value, dict):
        source_clip_id = value.get("source_clip_id") or value.get("sourceClipId")
        if source_clip_id and value.get("id") not in (None, ""):
            return str(value["id"])
        for child in value.values():
            found = extracted_vox_audio_id(child)
            if found:
                return found
    elif isinstance(value, list):
        for child in value:
            found = extracted_vox_audio_id(child)
            if found:
                return found
    return ""


def normalize_music_error(message: Any, status: int = 0) -> str:
    raw_text = str(message or "").strip()
    parsed: Any = message
    if isinstance(message, str) and raw_text[:1] in {"{", "["}:
        for parser in (json.loads, ast.literal_eval):
            try:
                parsed = parser(raw_text)
                break
            except (ValueError, SyntaxError, json.JSONDecodeError):
                continue
    code = first_text(parsed, "code", "error_code", "errorCode", "type") if isinstance(parsed, (dict, list)) else ""
    text = first_text(parsed, "message", "detail", "error") if isinstance(parsed, (dict, list)) else raw_text
    text = text.strip() or raw_text
    lowered = f"{code} {text}".lower()
    translations = {
        "voices_sound_different": "检测到音频中的人声前后不一致，请使用同一个人连续录制的 20–30 秒单人演唱。",
        "voice_not_found": "固定歌手音色不存在或已失效，请重新建立歌手档案。",
        "persona_not_found": "固定歌手音色不存在或已失效，请重新建立歌手档案。",
        "audio_too_short": "声音片段太短，请使用 10–30 秒连续单人人声。",
        "audio_too_long": "声音片段太长，请截取 10–30 秒连续单人人声。",
        "invalid_audio": "音频无法识别，请确认文件有效后重新上传。",
    }
    for key, translation in translations.items():
        if key in lowered:
            return translation
    if re.search(r"public figures?|minors?|audio copyright|content policy|copyright protected|copyrighted audio", lowered):
        return "素材可能涉及公众人物、未成年人或受版权保护录音，请使用原创或已获授权素材。"
    if "source task" in lowered and "no resolvable music_id" in lowered:
        return "源音频尚未产生可用音轨，请稍后再次刷新。"
    if "provider account is temporarily restricted" in lowered:
        return "音乐服务提供方账号暂时受限，当前无法创建固定歌手。请稍后重试；若持续出现，请联系智能体工作台 API 服务商解除限制。"
    if re.search(r"vox[_ -]?audio[_ -]?id", lowered) and re.search(r"invalid|not found|expired|missing", lowered):
        return "人声编号无效或已失效，请重新提取人声并建立歌手档案。"
    if re.search(r"persona[_ -]?id|persona", lowered) and re.search(r"invalid|not found|expired|missing", lowered):
        return "固定歌手音色无效或已失效，请重新建立歌手档案。"
    if re.search(r"account.*(disabled|suspended|restricted|limited)|permission denied", lowered):
        return "音乐服务账号当前受限，请稍后重试或联系智能体工作台 API 服务商。"
    if re.search(r"invalid.*audio|audio.*invalid|unsupported.*audio|decode.*audio", lowered):
        return "音频无法识别，请确认文件完整且格式受支持后重新上传。"
    defaults = {
        400: "音乐请求参数无效",
        401: "智能体工作台 API Key 无效或已过期",
        402: "音乐服务账户余额不足",
        403: "当前智能体工作台 API Key 没有音乐服务权限",
        429: "音乐请求过于频繁，请稍后重试",
        500: "音乐服务内部错误",
        502: "音乐服务暂时不可用",
    }
    if not text:
        return defaults.get(status, "音乐服务请求失败")
    if re.search(r"[\u4e00-\u9fff]", text):
        return re.sub(r"APIMart|Suno", "音乐服务", text, flags=re.I)
    safe_code = re.sub(r"[^A-Za-z0-9_.-]", "", code)[:48]
    fallback = defaults.get(status, "音乐服务请求失败")
    return f"{fallback}（错误码：{safe_code}）" if safe_code else fallback


def normalize_avatar_error(message: str) -> str:
    text = str(message or "人物视频生成失败").strip()
    lowered = text.lower()
    if re.search(r"50400|access denied|ecauth", lowered):
        return "火山引擎已收到请求，但当前账号尚未开通 OmniHuman 1.5 API 权限，请先在即梦控制台开通后重试（错误码 50400）。"
    if re.search(r"credential|signature|unauthorized|100009", lowered):
        return f"火山引擎 AK/SK 无效，请在技能工厂 API 中重新检查（{text}）。"
    if re.search(r"quota|balance|insufficient|billing", lowered):
        return f"火山引擎额度不足（{text}）。"
    if re.search(r"35|time.*long|audio.*long|50214", lowered):
        return f"音频超过限制，请选择最长 34 秒的片段（{text}）。"
    if re.search(r"subject|person|face|image.*invalid|50215", lowered):
        return f"没有识别到清晰的正面人物，请更换图片（{text}）。"
    if re.search(r"risk|audit|sensitive|60208|5041[1-3]|5051[12]", lowered):
        return f"人物图片或音频未通过内容审核（{text}）。"
    return f"人物视频服务返回错误（{text}）。"


class AiSingerRuntime:
    def __init__(
        self,
        base_dir: Path,
        read_env: Callable[[str], str],
        update_env: Callable[[Dict[str, str]], None],
        mask_secret: Callable[[str], str],
        provider_resolver: Callable[[str], Dict[str, Any]],
        provider_key_value: Callable[[str], str],
        volc_signer: Callable[..., Dict[str, str]],
        namespace: str = "ai-singer",
    ) -> None:
        self.base_dir = base_dir
        self.read_env = read_env
        self.update_env = update_env
        self.mask_secret = mask_secret
        self.provider_resolver = provider_resolver
        self.provider_key_value = provider_key_value
        self.volc_signer = volc_signer
        self.namespace = safe_id(namespace, "存储命名空间")
        self.data_dir = base_dir / "data" / self.namespace
        from tools.media_storage import get_media_storage
        self.media_storage = get_media_storage(base_dir)
        self.assets_dir = base_dir / "assets"
        self.upload_dir = self.media_storage.directory("uploads") / self.namespace
        self.output_dir = self.media_storage.directory("output") / self.namespace
        self.audio_cache_dir = self.output_dir / "audio-cache"
        self.projects_dir = self.data_dir / "projects"
        self.singers_dir = self.data_dir / "singers"
        self.references_dir = self.data_dir / "references"
        self.tasks_dir = self.data_dir / "tasks"
        for directory in (self.upload_dir, self.output_dir, self.audio_cache_dir, self.projects_dir, self.singers_dir, self.references_dir, self.tasks_dir):
            directory.mkdir(parents=True, exist_ok=True)
        self.audio_cache_locks: Dict[str, asyncio.Lock] = {}
        self.task_write_lock = threading.RLock()

    def _path(self, kind: str, item_id: str) -> Path:
        safe_id(item_id)
        directory = {
            "project": self.projects_dir,
            "singer": self.singers_dir,
            "reference": self.references_dir,
            "task": self.tasks_dir,
        }[kind]
        return directory / f"{item_id}.json"

    def _write(self, kind: str, item: Dict[str, Any]) -> Dict[str, Any]:
        path = self._path(kind, item["id"])
        from tools.media_storage import atomic_json
        with self.task_write_lock:
            update_check = getattr(self, "update_interruption", None)
            operation_id = update_check() if kind == "task" and update_check else ""
            if operation_id and item.get("status") in {"preparing", "queued", "running", "pending", "submitted", "processing", "reviewing"}:
                item.update(status="interrupted", interrupted_by_update=operation_id, interrupted_at=now_iso(),
                            error="已因软件升级停止本地跟踪；远端任务可能继续执行，已保留任务编号和结果。")
            if kind == "task" and path.exists():
                previous = self._read(kind, item["id"])
                if previous.get("status") == "interrupted":
                    item.update({key: previous[key] for key in ("status", "interrupted_by_update", "interrupted_at", "error") if key in previous})
            atomic_json(path, item)
        if kind == "task" and item.get("status") in {"completed", "succeeded", "success"}:
            self.media_storage.invalidate()
        return item

    def interrupt_for_update(self, operation_id: str) -> List[str]:
        interrupted = []
        with self.task_write_lock:
            for task in self._list("task"):
                if task.get("status") not in {"preparing", "queued", "running", "pending", "submitted", "processing", "reviewing"}:
                    continue
                task.update(status="interrupted", interrupted_by_update=operation_id, interrupted_at=now_iso(),
                            error="已因软件升级停止本地跟踪；远端任务可能继续执行，已保留任务编号和结果。")
                self._write("task", task)
                interrupted.append(task["id"])
        return interrupted

    def _read(self, kind: str, item_id: str) -> Dict[str, Any]:
        path = self._path(kind, item_id)
        if not path.exists():
            raise HTTPException(404, "记录不存在")
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except Exception as exc:
            raise HTTPException(500, "本地记录损坏") from exc

    def _list(self, kind: str) -> List[Dict[str, Any]]:
        directory = {
            "project": self.projects_dir,
            "singer": self.singers_dir,
            "reference": self.references_dir,
            "task": self.tasks_dir,
        }[kind]
        records: List[Dict[str, Any]] = []
        for path in directory.glob("*.json"):
            try:
                records.append(json.loads(path.read_text(encoding="utf-8-sig")))
            except Exception:
                continue
        return sorted(records, key=lambda item: item.get("updated_at") or item.get("created_at") or "", reverse=True)

    def create_project(self, payload: ProjectCreate) -> Dict[str, Any]:
        item_id = uuid.uuid4().hex
        stamp = now_iso()
        item = {
            "id": item_id,
            "title": re.sub(r"\s+", " ", payload.title.strip())[:80] or "未命名作品",
            "current_step": 1,
            "singer_id": "",
            "reference_id": "",
            "lyrics": "",
            "selected_performance_task_id": "",
            "selected_avatar_task_id": "",
            "status": "draft",
            "created_at": stamp,
            "updated_at": stamp,
        }
        return self._write("project", item)

    def update_project(self, item_id: str, payload: ProjectUpdate) -> Dict[str, Any]:
        item = self._read("project", item_id)
        updates = payload.dict(exclude_none=True)
        if "title" in updates:
            updates["title"] = re.sub(r"\s+", " ", str(updates["title"]).strip())[:80] or item["title"]
        if "current_step" in updates:
            updates["current_step"] = max(1, min(4, int(updates["current_step"])))
        if "lyrics" in updates:
            updates["lyrics"] = str(updates["lyrics"])[:16000]
        item.update(updates)
        item["updated_at"] = now_iso()
        return self._write("project", item)

    def create_singer(self, payload: SingerCreate) -> Dict[str, Any]:
        if not payload.authorized:
            raise HTTPException(400, "请先确认声音属于本人或已获得明确授权")
        name = re.sub(r"\s+", " ", payload.name.strip())[:60]
        if not name:
            raise HTTPException(400, "请输入歌手名称")
        if payload.vocal_end_s <= payload.vocal_start_s or not 10 <= payload.vocal_end_s - payload.vocal_start_s <= 30:
            raise HTTPException(400, "请选择 10–30 秒的连续单人人声片段")
        stamp = now_iso()
        item = {
            "id": uuid.uuid4().hex,
            "name": name,
            "source_url": payload.source_url,
            "source_filename": payload.source_filename,
            "status": "draft",
            "authorized_at": stamp,
            "vocal_start_s": round(payload.vocal_start_s, 1),
            "vocal_end_s": round(payload.vocal_end_s, 1),
            "isolate_voice": True,
            "enrollment_stage": "",
            "enrollment_task_id": "",
            "source_task_id": "",
            "vox_audio_id": "",
            "persona_id": "",
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        return self._write("singer", item)

    def update_singer(self, item_id: str, payload: SingerUpdate) -> Dict[str, Any]:
        item = self._read("singer", item_id)
        updates = payload.dict(exclude_none=True)
        if "name" in updates:
            updates["name"] = re.sub(r"\s+", " ", str(updates["name"]).strip())[:60] or item["name"]
        item.update(updates)
        item["updated_at"] = now_iso()
        return self._write("singer", item)

    def create_reference(self, payload: ReferenceCreate) -> Dict[str, Any]:
        name = re.sub(r"\s+", " ", payload.name.strip())[:100] or payload.source_filename or "参考歌曲"
        stamp = now_iso()
        item = {
            "id": uuid.uuid4().hex,
            "name": name,
            "source_url": payload.source_url,
            "source_filename": payload.source_filename,
            "status": "draft",
            "task_id": "",
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        return self._write("reference", item)

    def update_reference(self, item_id: str, payload: ReferenceUpdate) -> Dict[str, Any]:
        item = self._read("reference", item_id)
        updates = payload.dict(exclude_none=True)
        item.update(updates)
        item["updated_at"] = now_iso()
        return self._write("reference", item)

    def delete_record(self, kind: str, item_id: str) -> None:
        path = self._path(kind, item_id)
        if not path.exists():
            raise HTTPException(404, "记录不存在")
        path.unlink()

    def delete_singer(self, singer_id: str) -> None:
        singer_id = safe_id(singer_id, "歌手")
        self._read("singer", singer_id)
        for task in self._list("task"):
            if task.get("singer_id") == singer_id and task.get("operation") != "cover":
                self.delete_record("task", str(task["id"]))
        for project in self._list("project"):
            if project.get("singer_id") == singer_id:
                project["singer_id"] = ""
                project["updated_at"] = now_iso()
                self._write("project", project)
        self.delete_record("singer", singer_id)

    def skill_provider(self) -> Dict[str, Any]:
        ak = self.read_env("VOLCENGINE_ACCESS_KEY_ID")
        sk = self.read_env("VOLCENGINE_SECRET_ACCESS_KEY")
        workbench_key = self.provider_key_value("promo890")
        return {
            "id": "ai-singer",
            "name": "AI歌手工坊 API",
            "ready": bool(ak and sk),
            "shared_workbench_ready": bool(workbench_key),
            "shared_workbench_label": "音乐与歌词复用智能体工作台 API",
            "fields": [
                {"id": "volcengine_access_key_id", "label": "Access Key ID", "secret": True, "configured": bool(ak), "preview": self.mask_secret(ak), "env": "VOLCENGINE_ACCESS_KEY_ID"},
                {"id": "volcengine_secret_access_key", "label": "Secret Access Key", "secret": True, "configured": bool(sk), "preview": self.mask_secret(sk), "env": "VOLCENGINE_SECRET_ACCESS_KEY"},
            ],
        }

    def save_skill_provider(self, payload: SkillFactoryProviderUpdate) -> Dict[str, Any]:
        if payload.provider != "ai-singer":
            raise HTTPException(404, "未知技能 API")
        field_env = {
            "volcengine_access_key_id": "VOLCENGINE_ACCESS_KEY_ID",
            "volcengine_secret_access_key": "VOLCENGINE_SECRET_ACCESS_KEY",
        }
        invalid = (set(payload.values) | set(payload.clear_fields)) - set(field_env)
        if invalid:
            raise HTTPException(400, f"不支持的配置字段：{', '.join(sorted(invalid))}")
        updates: Dict[str, str] = {}
        for field_id, value in payload.values.items():
            if str(value).strip():
                updates[field_env[field_id]] = str(value).strip()
        for field_id in payload.clear_fields:
            updates[field_env[field_id]] = ""
        if not updates:
            raise HTTPException(400, "请填写要保存或清空的凭证")
        self.update_env(updates)
        return self.skill_provider()

    def workbench_provider(self) -> tuple[Dict[str, Any], str]:
        try:
            provider = self.provider_resolver("promo890")
        except Exception as exc:
            raise HTTPException(400, "智能体工作台 API 平台不存在，请先在 API 设置中保存") from exc
        key = self.provider_key_value("promo890")
        if not key:
            raise HTTPException(400, "未配置智能体工作台 API Key，请先前往 API 设置保存")
        return provider, key

    @staticmethod
    def music_root(provider: Dict[str, Any]) -> str:
        base = str(provider.get("base_url") or "https://api.aiuxu.com").strip().rstrip("/")
        if base.endswith("/v1/music"):
            return base
        if base.endswith("/v1"):
            return f"{base}/music"
        return f"{base}/v1/music"

    def local_file(self, url: str) -> Optional[Path]:
        resolved = self.media_storage.resolve(url)
        if resolved:
            return resolved
        text = str(url or "").split("?", 1)[0]
        if text.startswith("/assets/"):
            candidate = (self.assets_dir / text[len("/assets/"):]).resolve()
            root = self.assets_dir.resolve()
        elif text.startswith("/output/"):
            root = (self.base_dir / "output").resolve()
            candidate = (root / text[len("/output/"):]).resolve()
        else:
            return None
        try:
            candidate.relative_to(root)
        except ValueError as exc:
            raise HTTPException(400, "素材路径无效") from exc
        return candidate if candidate.is_file() else None

    async def upload_audio_to_apimart(self, client: httpx.AsyncClient, provider: Dict[str, Any], key: str, url: str) -> str:
        if str(url).startswith(("http://", "https://")):
            return str(url)
        path = self.local_file(url)
        if not path:
            raise HTTPException(400, "本地音频不存在或已被删除")
        content_type = mimetypes.guess_type(path.name)[0] or "audio/mpeg"
        return await self.cloud_upload(path, content_type)

    def sanitize_music_payload(self, operation: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        if operation not in MUSIC_OPERATIONS:
            raise HTTPException(400, "不支持的音乐操作")
        clean = {"model": "suno"}
        for field in MUSIC_ALLOWED_FIELDS[operation]:
            if payload.get(field) not in (None, ""):
                clean[field] = payload[field]
        if operation == "lyrics":
            if not str(clean.get("prompt") or "").strip():
                raise HTTPException(400, "请输入歌词主题")
            if clean.get("lyrics_model") not in (None, "classic", "remi"):
                raise HTTPException(400, "歌词模型仅支持经典或创意")
        if operation == "personaSource":
            clean.update({"custom": False, "instrumental": False, "version": "v5.5", "prompt": "pop song with clear solo vocal"})
        if operation in {"cover", "vox", "persona"}:
            if not str(clean.get("task_id") or "").strip():
                raise HTTPException(400, "请选择源任务")
            clean["audio_index"] = max(1, int(clean.get("audio_index") or 1))
        if operation == "vox":
            start = float(clean.get("vocal_start_s") or 0)
            end = float(clean.get("vocal_end_s") or 0)
            if end <= start or not 10 <= end - start <= 30:
                raise HTTPException(400, "人声片段必须为 10–30 秒")
            clean["vocal_start_s"] = round(start, 1)
            clean["vocal_end_s"] = round(end, 1)
        if operation == "persona":
            if not str(clean.get("name") or "").strip():
                raise HTTPException(400, "请输入歌手名称")
            clean["styles"] = str(clean.get("styles") or "pop")
        if operation == "cover":
            if not str(clean.get("persona_id") or "").strip():
                raise HTTPException(400, "请选择已就绪的固定歌手")
            clean.update({"custom": True, "version": "v5.5"})
            weight_defaults = {"audio_weight": 0.85, "weirdness_constraint": 0.15, "style_weight": 0.5}
            for field, default in weight_defaults.items():
                value = clean.get(field, default)
                try:
                    number = float(value)
                except (TypeError, ValueError) as exc:
                    raise HTTPException(400, "翻唱参数必须是 0 到 1 之间的数字") from exc
                if not math.isfinite(number) or not 0 <= number <= 1:
                    raise HTTPException(400, "翻唱参数必须在 0 到 1 之间")
                clean[field] = round(number, 2)
        return clean

    def normalize_music_task(self, payload: Any, fallback_id: str = "") -> Dict[str, Any]:
        raw_status = first_text(payload, "status", "task_status", "state").lower() or "submitted"
        if raw_status in {"success", "succeeded", "done", "complete", "completed"}:
            status = "completed"
        elif raw_status in {"failure", "failed", "error", "cancelled", "canceled"}:
            status = "failed"
        elif raw_status in {"submitted", "queued"}:
            status = "submitted"
        else:
            status = "pending"
        upstream_id = first_text(payload, "task_id", "taskId") or fallback_id
        raw_tracks = deep_value(payload, {"music", "tracks"})
        tracks: List[Dict[str, Any]] = []
        if isinstance(raw_tracks, list):
            for raw in raw_tracks:
                if not isinstance(raw, dict):
                    continue
                tracks.append({
                    "music_id": first_text(raw, "music_id", "musicId", "audio_id", "audioId", "id"),
                    "audio_url": first_text(raw, "audio_url", "audioUrl", "url"),
                    "image_url": first_text(raw, "image_url", "imageUrl", "cover_url"),
                    "video_url": first_text(raw, "video_url", "videoUrl"),
                    "title": first_text(raw, "title", "name"),
                    "duration": deep_value(raw, {"duration"}) or 0,
                    "lyrics": first_text(raw, "lyrics", "lyric", "prompt"),
                })
        lyrics_raw = deep_value(payload, {"lyrics"})
        if isinstance(lyrics_raw, list):
            sections = []
            for entry in lyrics_raw:
                if isinstance(entry, str):
                    sections.append(entry)
                elif isinstance(entry, dict):
                    body = first_text(entry, "prompt", "lyrics", "text")
                    title = first_text(entry, "title")
                    if body:
                        sections.append(f"《{title}》\n\n{body}" if title else body)
            lyrics = "\n\n──────────\n\n".join(sections)
        else:
            lyrics = str(lyrics_raw or first_text(payload, "text"))
        progress_value = deep_value(payload, {"progress", "percent"})
        try:
            progress = int(float(progress_value))
        except Exception:
            progress = 100 if status == "completed" else 10
        error = first_text(payload, "error", "message", "msg") if status == "failed" else ""
        return {
            "upstream_task_id": upstream_id,
            "status": status,
            "progress": max(0, min(100, progress)),
            "tracks": tracks,
            "lyrics": lyrics,
            "persona_id": first_text(payload, "persona_id", "personaId", "voice_id", "voiceId"),
            "vox_audio_id": first_text(payload, "vox_audio_id", "voxAudioId") or extracted_vox_audio_id(payload),
            "error": normalize_music_error(error) if error else "",
        }

    async def submit_music(self, operation: str, payload: Dict[str, Any]) -> Dict[str, Any]:
        provider, key = self.workbench_provider()
        clean = self.sanitize_music_payload(operation, payload)
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
        async with httpx.AsyncClient(follow_redirects=True, timeout=180) as client:
            if operation == "upload":
                clean["audioFilePath"] = await self.upload_audio_to_apimart(client, provider, key, str(clean.get("audioFilePath") or ""))
            url = f"{self.music_root(provider)}/generations{MUSIC_ENDPOINTS[operation]}"
            try:
                response = await client.post(url, headers=headers, json=clean)
            except httpx.HTTPError as exc:
                raise HTTPException(502, "无法连接音乐服务，请检查网络后重试") from exc
        try:
            body = response.json()
        except Exception:
            body = {}
        if response.status_code not in (200, 201, 202):
            message = first_text(body, "message", "error")
            raise HTTPException(response.status_code if response.status_code < 500 else 502, normalize_music_error(message, response.status_code))
        return self.normalize_music_task(body)

    async def query_music(self, upstream_task_id: str) -> Dict[str, Any]:
        provider, key = self.workbench_provider()
        url = f"{self.music_root(provider)}/tasks/{urllib.parse.quote(upstream_task_id, safe='')}"
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=90) as client:
                response = await client.get(url, headers={"Authorization": f"Bearer {key}"})
        except httpx.HTTPError as exc:
            raise HTTPException(502, "音乐任务查询失败，请稍后重试") from exc
        try:
            body = response.json()
        except Exception:
            body = {}
        if response.status_code != 200:
            raise HTTPException(502, normalize_music_error(first_text(body, "message", "error"), response.status_code))
        return self.normalize_music_task(body, upstream_task_id)

    async def create_music_task(self, project_id: str, operation: str, label: str, payload: Dict[str, Any], singer_id: str = "", reference_id: str = "") -> Dict[str, Any]:
        self._read("project", project_id)
        normalized = {"status": "preparing", "progress": 5, "upstream_task_id": "", "tracks": [],
                      "lyrics": "", "persona_id": "", "vox_audio_id": "", "error": ""}
        local_id = uuid.uuid4().hex
        stamp = now_iso()
        task = {
            "id": local_id,
            "kind": "music",
            "operation": operation,
            "project_id": project_id,
            "singer_id": singer_id,
            "reference_id": reference_id,
            "label": label or MUSIC_ENDPOINTS[operation].strip("/") or "准备歌手建档",
            "status": normalized["status"],
            "progress": normalized["progress"],
            "upstream_task_id": normalized["upstream_task_id"],
            "tracks": normalized["tracks"],
            "lyrics": normalized["lyrics"],
            "persona_id": normalized["persona_id"],
            "vox_audio_id": normalized["vox_audio_id"],
            "error": normalized["error"],
            "input": payload,
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._write("task", task)
        try:
            task.update(await self.submit_music(operation, payload))
            task["updated_at"] = now_iso()
            return self._write("task", task)
        except asyncio.CancelledError:
            task.update(status="interrupted", error="已停止本地请求；已提交的远端任务可能继续执行。")
            self._write("task", task)
            raise
        except Exception as exc:
            task.update(status="failed", error=str(getattr(exc, "detail", "") or exc))
            self._write("task", task)
            raise

    async def refresh_task(self, task_id: str) -> Dict[str, Any]:
        task = self._read("task", task_id)
        if task.get("status") in {"completed", "failed", "interrupted"}:
            return task
        if task.get("kind") == "avatar":
            return await self.refresh_avatar(task)
        normalized = await self.query_music(str(task.get("upstream_task_id") or ""))
        for key in ("status", "progress", "tracks", "lyrics", "persona_id", "vox_audio_id", "error"):
            task[key] = normalized[key]
        task["updated_at"] = now_iso()
        return self._write("task", task)

    async def retry_task(self, task_id: str) -> Dict[str, Any]:
        failed = self._read("task", task_id)
        if failed.get("status") != "failed":
            raise HTTPException(400, "只有失败任务可以重试")
        if failed.get("kind") == "avatar":
            image_path = self.local_file(str(failed.get("source_image_url") or ""))
            if not image_path:
                raise HTTPException(400, "原人物图片已丢失，请重新选择图片后提交")
            with image_path.open("rb") as handle:
                retried = await self.create_avatar_task(
                    str(failed.get("project_id") or ""),
                    str(failed.get("label") or "人物演唱视频"),
                    UploadFile(file=handle, filename=image_path.name),
                    str(failed.get("source_audio_url") or ""),
                    float(failed.get("clip_start_s") or 0),
                    failed.get("clip_end_s"),
                )
            self.update_project(str(failed.get("project_id") or ""), ProjectUpdate(selected_avatar_task_id=retried["id"], status="rendering"))
            return retried
        retried = await self.create_music_task(
            str(failed.get("project_id") or ""),
            str(failed.get("operation") or ""),
            str(failed.get("label") or "重试任务"),
            dict(failed.get("input") or {}),
            str(failed.get("singer_id") or ""),
            str(failed.get("reference_id") or ""),
        )
        singer_id = str(failed.get("singer_id") or "")
        if singer_id:
            self.update_singer(singer_id, SingerUpdate(status="creating", enrollment_task_id=retried["id"], error=""))
        reference_id = str(failed.get("reference_id") or "")
        if reference_id:
            self.update_reference(reference_id, ReferenceUpdate(status="importing", task_id=retried["id"], error=""))
        return retried

    def dismiss_task(self, task_id: str) -> Dict[str, Any]:
        task = self._read("task", safe_id(task_id, "任务"))
        if task.get("status") not in {"completed", "failed"}:
            raise HTTPException(409, "任务仍在进行中，完成或失败后才能从历史记录移除")
        task["dismissed"] = True
        task["updated_at"] = now_iso()
        return self._write("task", task)

    async def save_upload(self, upload: UploadFile, kind: str) -> Dict[str, Any]:
        kind = kind if kind in {"audio", "video", "image"} else "audio"
        filename = Path(upload.filename or f"upload-{uuid.uuid4().hex}").name
        suffix = Path(filename).suffix.lower()
        allowed = {
            "audio": {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"},
            "video": {".mp4", ".mov", ".webm", ".mkv"},
            "image": {".jpg", ".jpeg", ".png", ".webp"},
        }[kind]
        if suffix not in allowed:
            raise HTTPException(400, f"不支持的{kind}文件格式")
        max_bytes = 10 * 1024 * 1024 if kind == "image" else MAX_REMOTE_BYTES
        target_name = f"{uuid.uuid4().hex}{suffix}"
        target = self.upload_dir / target_name
        target.parent.mkdir(parents=True, exist_ok=True)
        total = 0
        try:
            with target.open("wb") as handle:
                while True:
                    chunk = await upload.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise HTTPException(413, "文件大小超过限制")
                    handle.write(chunk)
        except Exception:
            target.unlink(missing_ok=True)
            raise
        if total == 0:
            target.unlink(missing_ok=True)
            raise HTTPException(400, "上传文件不能为空")
        self.media_storage.invalidate()
        return {"url": f"/assets/uploads/{self.namespace}/{target_name}", "filename": filename, "bytes": total, "kind": kind}

    def ffmpeg_path(self) -> str:
        return self.read_env("FFMPEG_PATH") or os.getenv("FFMPEG_PATH", "") or "ffmpeg"

    def ffprobe_path(self) -> str:
        configured = self.read_env("FFPROBE_PATH") or os.getenv("FFPROBE_PATH", "")
        if configured:
            return configured
        return re.sub(r"ffmpeg(\.exe)?$", r"ffprobe\1", self.ffmpeg_path(), flags=re.I)

    @staticmethod
    def run_command(args: List[str], missing_message: str) -> str:
        try:
            result = subprocess.run(args, capture_output=True, text=True, timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except FileNotFoundError as exc:
            raise HTTPException(503, missing_message) from exc
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(504, "本地媒体处理超时") from exc
        if result.returncode != 0:
            raise HTTPException(500, f"媒体处理失败：{(result.stderr or result.stdout)[-600:]}")
        return result.stdout.strip()

    def media_duration(self, path: Path) -> float:
        output = self.run_command([self.ffprobe_path(), "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(path)], "当前电脑未找到 FFprobe，无法读取素材时长")
        try:
            duration = float(output)
        except Exception as exc:
            raise HTTPException(400, "无法读取素材时长，请更换有效素材") from exc
        if duration <= 0:
            raise HTTPException(400, "无法读取素材时长，请更换有效素材")
        return duration

    def trim_audio(self, source: Path, target: Path, start: float, end: Optional[float]) -> tuple[float, float, float]:
        duration = self.media_duration(source)
        start = round(max(0, min(float(start), max(0, duration - 1))), 1)
        resolved_end = min(duration, start + MAX_AVATAR_SECONDS) if end is None else min(duration, float(end), start + MAX_AVATAR_SECONDS)
        resolved_end = round(resolved_end, 1)
        clip_duration = round(resolved_end - start, 1)
        if clip_duration < 1:
            raise HTTPException(400, "人物视频片段至少需要 1 秒")
        self.run_command([self.ffmpeg_path(), "-hide_banner", "-loglevel", "error", "-ss", str(start), "-i", str(source), "-t", str(clip_duration), "-vn", "-ac", "2", "-ar", "44100", "-b:a", "192k", "-y", str(target)], "当前电脑未找到 FFmpeg，无法处理人物视频音频")
        return start, resolved_end, clip_duration

    @staticmethod
    def validate_remote_url(url: str) -> str:
        try:
            parsed = urllib.parse.urlparse(url)
        except Exception as exc:
            raise HTTPException(400, "歌曲地址无效") from exc
        if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.hostname.lower() == "localhost":
            raise HTTPException(400, "歌曲地址必须是可访问的 HTTP 或 HTTPS 直链")
        try:
            for result in socket.getaddrinfo(parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80)):
                address = ipaddress.ip_address(result[4][0])
                if address.is_private or address.is_loopback or address.is_link_local or address.is_reserved:
                    raise HTTPException(400, "歌曲地址不能指向本机或内网")
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(400, "歌曲地址无法安全访问") from exc
        return url

    async def materialize_audio(self, url: str, directory: Path) -> Path:
        directory.mkdir(parents=True, exist_ok=True)
        local = self.local_file(url)
        target = directory / "source-media"
        if local:
            shutil.copyfile(local, target)
            return target
        self.validate_remote_url(url)
        total = 0
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=300) as client:
                async with client.stream("GET", url) as response:
                    if response.status_code != 200:
                        raise HTTPException(502, f"无法下载远程歌曲（HTTP {response.status_code}）")
                    with target.open("wb") as handle:
                        async for chunk in response.aiter_bytes():
                            total += len(chunk)
                            if total > MAX_REMOTE_BYTES:
                                raise HTTPException(413, "远程素材不能超过 220MB")
                            handle.write(chunk)
        except httpx.HTTPError as exc:
            raise HTTPException(502, "无法下载远程歌曲") from exc
        return target

    async def cached_track_audio(self, task_id: str, track_index: int) -> Path:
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
        local = self.local_file(audio_url)
        if local:
            return local

        target = self.audio_cache_dir / f"{task_id}-{track_index}.mp3"
        if target.is_file() and target.stat().st_size:
            return target
        lock_key = f"{task_id}:{track_index}"
        lock = self.audio_cache_locks.setdefault(lock_key, asyncio.Lock())
        async with lock:
            if target.is_file() and target.stat().st_size:
                return target
            self.validate_remote_url(audio_url)
            partial = target.with_suffix(".part")
            partial.parent.mkdir(parents=True, exist_ok=True)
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
                                if total > MAX_REMOTE_BYTES:
                                    raise HTTPException(413, "演唱音频不能超过 220MB")
                                handle.write(chunk)
                if not total:
                    raise HTTPException(502, "演唱音频内容为空")
                os.replace(partial, target)
            except HTTPException:
                partial.unlink(missing_ok=True)
                raise
            except httpx.HTTPError as exc:
                partial.unlink(missing_ok=True)
                raise HTTPException(502, "演唱音频下载失败，请稍后重试") from exc
            except OSError as exc:
                partial.unlink(missing_ok=True)
                raise HTTPException(500, "演唱音频缓存失败，请检查磁盘空间") from exc
        return target

    async def cloud_upload(self, path: Path, content_type: str) -> str:
        public_base = self.read_env("PUBLIC_MEDIA_BASE_URL") or self.read_env("PUBLIC_BASE_URL")
        try:
            relative = path.resolve().relative_to(self.assets_dir.resolve()).as_posix()
        except ValueError:
            relative = ""
        if public_base and relative:
            return f"{public_base.rstrip('/')}/assets/{urllib.parse.quote(relative, safe='/')}"
        content = path.read_bytes()
        failures: List[str] = []
        async with httpx.AsyncClient(follow_redirects=True, timeout=600) as client:
            try:
                response = await client.post("https://uguu.se/upload.php", files={"files[]": (path.name, content, content_type)})
                payload = response.json() if response.status_code == 200 else {}
                url = first_text(payload, "url")
                if url.startswith(("http://", "https://")):
                    return url
                failures.append(f"Uguu 返回 {response.status_code}")
            except Exception as exc:
                failures.append(f"Uguu：{exc}")
            try:
                response = await client.post("https://litterbox.catbox.moe/resources/internals/api.php", data={"reqtype": "fileupload", "time": "72h"}, files={"fileToUpload": (path.name, content, content_type)})
                url = response.text.strip().splitlines()[0] if response.status_code == 200 else ""
                if url.startswith(("http://", "https://")):
                    return url
                failures.append(f"Litterbox 返回 {response.status_code}")
            except Exception as exc:
                failures.append(f"Litterbox：{exc}")
        raise HTTPException(502, f"公网素材上传失败：{'；'.join(failures)}")

    async def volc_call(self, action: str, body: Dict[str, Any]) -> Dict[str, Any]:
        ak = self.read_env("VOLCENGINE_ACCESS_KEY_ID")
        sk = self.read_env("VOLCENGINE_SECRET_ACCESS_KEY")
        if not ak or not sk:
            raise HTTPException(400, "未配置 AI歌手工坊视频 AK/SK，请前往 API 设置的技能工厂 API")
        body_str = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
        headers = self.volc_signer(ak, sk, action, body_str, service=VOLC_VISUAL_SERVICE, region=VOLC_VISUAL_REGION, version=VOLC_VISUAL_VERSION, host=VOLC_VISUAL_HOST)
        url = f"https://{VOLC_VISUAL_HOST}/?Action={urllib.parse.quote(action, safe='')}&Version={VOLC_VISUAL_VERSION}"
        try:
            async with httpx.AsyncClient(timeout=180) as client:
                response = await client.post(url, headers=headers, content=body_str.encode("utf-8"))
        except httpx.HTTPError as exc:
            raise HTTPException(502, "无法连接人物视频服务") from exc
        try:
            payload = response.json()
        except Exception:
            raise HTTPException(502, f"人物视频服务返回非 JSON（HTTP {response.status_code}）")
        metadata_error = (payload.get("ResponseMetadata") or {}).get("Error") if isinstance(payload, dict) else None
        if isinstance(metadata_error, dict):
            raise HTTPException(502, normalize_avatar_error(f"{metadata_error.get('Code') or ''} {metadata_error.get('Message') or ''}".strip()))
        code_text = first_text(payload, "code")
        if code_text and code_text not in {"0", "200", "10000"}:
            raise HTTPException(502, normalize_avatar_error(first_text(payload, "message", "msg", "code")))
        if response.status_code not in (200, 201):
            raise HTTPException(502, normalize_avatar_error(first_text(payload, "message", "msg") or str(response.status_code)))
        return payload

    async def create_avatar_task(self, project_id: str, label: str, image: UploadFile, audio_url: str, clip_start_s: float, clip_end_s: Optional[float]) -> Dict[str, Any]:
        self._read("project", project_id)
        if Path(image.filename or "").suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            raise HTTPException(400, "人物图片仅支持 JPG 或 PNG")
        task_id = uuid.uuid4().hex
        stamp = now_iso()
        task = {
            "id": task_id,
            "kind": "avatar",
            "operation": "avatar",
            "project_id": project_id,
            "label": label or "人物演唱视频",
            "status": "preparing",
            "progress": 5,
            "provider_task_id": "",
            "clip_start_s": float(clip_start_s or 0),
            "clip_end_s": clip_end_s,
            "clip_duration_s": 0,
            "source_audio_url": audio_url,
            "source_image_url": "",
            "video_url": "",
            "local_video_url": "",
            "error": "",
            "created_at": stamp,
            "updated_at": stamp,
        }
        self._write("task", task)
        directory = Path(tempfile.mkdtemp(prefix="ai-singer-avatar-"))
        try:
            image_suffix = Path(image.filename or "avatar.jpg").suffix.lower() or ".jpg"
            local_image = self.upload_dir / f"{task_id}{image_suffix}"
            local_image.parent.mkdir(parents=True, exist_ok=True)
            total = 0
            with local_image.open("wb") as handle:
                while True:
                    chunk = await image.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > 10 * 1024 * 1024:
                        raise HTTPException(413, "人物图片不能超过 10MB")
                    handle.write(chunk)
            if total == 0:
                raise HTTPException(400, "人物图片不能为空")
            task.update({"source_image_url": f"/assets/uploads/{self.namespace}/{local_image.name}", "updated_at": now_iso()})
            self._write("task", task)
            from tools.workspace_state import mark_current_request_generation
            mark_current_request_generation()
            if task.get("status") == "interrupted":
                raise asyncio.CancelledError("workbench-update")
            source = await self.materialize_audio(audio_url, directory)
            clip_path = directory / "singing-clip.mp3"
            start, end, duration = await asyncio.to_thread(self.trim_audio, source, clip_path, clip_start_s, clip_end_s)
            image_url, clip_url = await asyncio.gather(
                self.cloud_upload(local_image, mimetypes.guess_type(local_image.name)[0] or "image/jpeg"),
                self.cloud_upload(clip_path, "audio/mpeg"),
            )
            payload = await self.volc_call("JimengRealmanAvatarPictureOmniV15SubmitTask", {
                "req_key": VOLC_AVATAR_REQ_KEY,
                "image_url": image_url,
                "audio_url": clip_url,
                "prompt": AVATAR_PROMPT,
                "output_resolution": 720,
                "pe_fast_mode": False,
            })
            provider_task_id = first_text(payload, "task_id", "taskId", "id")
            if not provider_task_id:
                raise HTTPException(502, "火山引擎没有返回视频任务编号")
            task.update({
                "status": "submitted",
                "progress": 12,
                "provider_task_id": provider_task_id,
                "clip_start_s": start,
                "clip_end_s": end,
                "clip_duration_s": duration,
                "updated_at": now_iso(),
            })
            return self._write("task", task)
        except asyncio.CancelledError:
            task.update(status="interrupted", error="已因软件升级停止本地请求，已上传的图片和任务记录已保留。")
            self._write("task", task)
            raise
        except HTTPException as exc:
            task.update({"status": "failed", "progress": 100, "error": str(exc.detail), "updated_at": now_iso()})
            self._write("task", task)
            raise
        except Exception as exc:
            message = normalize_avatar_error(str(exc))
            task.update({"status": "failed", "progress": 100, "error": message, "updated_at": now_iso()})
            self._write("task", task)
            raise HTTPException(502, message) from exc
        finally:
            shutil.rmtree(directory, ignore_errors=True)

    async def download_video_artifact(self, task: Dict[str, Any], url: str) -> str:
        target = self.output_dir / f"{task['id']}.mp4"
        target.parent.mkdir(parents=True, exist_ok=True)
        total = 0
        try:
            async with httpx.AsyncClient(follow_redirects=True, timeout=600) as client:
                async with client.stream("GET", url) as response:
                    if response.status_code != 200:
                        return ""
                    with target.open("wb") as handle:
                        async for chunk in response.aiter_bytes():
                            total += len(chunk)
                            if total > 500 * 1024 * 1024:
                                target.unlink(missing_ok=True)
                                return ""
                            handle.write(chunk)
            self.media_storage.invalidate()
            return f"/assets/output/{self.namespace}/{target.name}" if total else ""
        except Exception:
            target.unlink(missing_ok=True)
            return ""

    async def refresh_avatar(self, task: Dict[str, Any]) -> Dict[str, Any]:
        provider_task_id = safe_id(str(task.get("provider_task_id") or ""), "视频任务")
        payload = await self.volc_call("JimengRealmanAvatarPictureOmniV15GetResult", {"req_key": VOLC_AVATAR_REQ_KEY, "task_id": provider_task_id})
        video_url = first_text(payload, "video_url", "videoUrl", "output_url", "outputUrl", "url")
        status_text = first_text(payload, "task_status", "status", "state").lower()
        message = first_text(payload, "message", "msg", "error")
        if video_url:
            task.update({"status": "completed", "progress": 100, "video_url": video_url, "local_video_url": await self.download_video_artifact(task, video_url), "error": ""})
        elif re.search(r"fail|error|cancel", status_text) or (message and re.search(r"fail|error|risk", message, re.I)):
            task.update({"status": "failed", "progress": 100, "error": normalize_avatar_error(message or status_text)})
        else:
            progress_raw = deep_value(payload, {"progress", "percent"})
            try:
                progress = int(float(progress_raw))
            except Exception:
                progress = 35
            task.update({"status": "pending", "progress": max(12, min(95, progress))})
        task["updated_at"] = now_iso()
        return self._write("task", task)

    def health(self) -> Dict[str, Any]:
        return {
            "workbench_api_configured": bool(self.provider_key_value("promo890")),
            "avatar_configured": bool(self.read_env("VOLCENGINE_ACCESS_KEY_ID") and self.read_env("VOLCENGINE_SECRET_ACCESS_KEY")),
            "ffmpeg_configured": bool(shutil.which(self.ffmpeg_path()) or Path(self.ffmpeg_path()).is_file()),
            "max_avatar_seconds": MAX_AVATAR_SECONDS,
        }


def register_ai_singer(
    app: FastAPI,
    base_dir: str | Path,
    read_env: Callable[[str], str],
    update_env: Callable[[Dict[str, str]], None],
    mask_secret: Callable[[str], str],
    provider_resolver: Callable[[str], Dict[str, Any]],
    provider_key_value: Callable[[str], str],
    volc_signer: Callable[..., Dict[str, str]],
    additional_provider_runtimes: Optional[List[Any]] = None,
) -> AiSingerRuntime:
    runtime = AiSingerRuntime(Path(base_dir), read_env, update_env, mask_secret, provider_resolver, provider_key_value, volc_signer)
    router = APIRouter(tags=["ai-singer"])

    @router.get("/api/skill-factory/providers")
    async def skill_factory_providers() -> Dict[str, Any]:
        providers = [runtime.skill_provider()]
        providers.extend(item.skill_provider() for item in (additional_provider_runtimes or []))
        return {"providers": providers}

    @router.put("/api/skill-factory/providers")
    async def save_skill_factory_provider(payload: SkillFactoryProviderUpdate) -> Dict[str, Any]:
        for item in additional_provider_runtimes or []:
            if payload.provider == item.skill_provider()["id"]:
                return {"provider": item.save_skill_provider(payload)}
        return {"provider": runtime.save_skill_provider(payload)}

    @router.get("/api/ai-singer/health")
    async def health() -> Dict[str, Any]:
        return runtime.health()

    @router.get("/api/ai-singer/projects")
    async def list_projects() -> Dict[str, Any]:
        return {"projects": runtime._list("project")}

    @router.post("/api/ai-singer/projects")
    async def create_project(payload: ProjectCreate) -> Dict[str, Any]:
        return {"project": runtime.create_project(payload)}

    @router.get("/api/ai-singer/projects/{project_id}")
    async def get_project(project_id: str) -> Dict[str, Any]:
        return {"project": runtime._read("project", project_id)}

    @router.put("/api/ai-singer/projects/{project_id}")
    async def update_project(project_id: str, payload: ProjectUpdate) -> Dict[str, Any]:
        return {"project": runtime.update_project(project_id, payload)}

    @router.delete("/api/ai-singer/projects/{project_id}")
    async def delete_project(project_id: str) -> Dict[str, bool]:
        runtime.delete_record("project", project_id)
        return {"ok": True}

    @router.get("/api/ai-singer/singers")
    async def list_singers() -> Dict[str, Any]:
        return {"singers": runtime._list("singer")}

    @router.post("/api/ai-singer/singers")
    async def create_singer(payload: SingerCreate) -> Dict[str, Any]:
        return {"singer": runtime.create_singer(payload)}

    @router.put("/api/ai-singer/singers/{singer_id}")
    async def update_singer(singer_id: str, payload: SingerUpdate) -> Dict[str, Any]:
        return {"singer": runtime.update_singer(singer_id, payload)}

    @router.delete("/api/ai-singer/singers/{singer_id}")
    async def delete_singer(singer_id: str) -> Dict[str, bool]:
        runtime.delete_singer(singer_id)
        return {"ok": True}

    @router.get("/api/ai-singer/references")
    async def list_references() -> Dict[str, Any]:
        return {"references": runtime._list("reference")}

    @router.post("/api/ai-singer/references")
    async def create_reference(payload: ReferenceCreate) -> Dict[str, Any]:
        return {"reference": runtime.create_reference(payload)}

    @router.put("/api/ai-singer/references/{reference_id}")
    async def update_reference(reference_id: str, payload: ReferenceUpdate) -> Dict[str, Any]:
        return {"reference": runtime.update_reference(reference_id, payload)}

    @router.delete("/api/ai-singer/references/{reference_id}")
    async def delete_reference(reference_id: str) -> Dict[str, bool]:
        runtime.delete_record("reference", reference_id)
        return {"ok": True}

    @router.post("/api/ai-singer/uploads")
    async def upload(file: UploadFile = File(...), kind: str = Form("audio")) -> Dict[str, Any]:
        return await runtime.save_upload(file, kind)

    @router.post("/api/ai-singer/lyrics")
    async def create_lyrics(payload: LyricsRequest) -> Dict[str, Any]:
        task = await runtime.create_music_task(payload.project_id, "lyrics", f"歌词 · {payload.prompt[:24]}", {"prompt": payload.prompt, "lyrics_model": payload.lyrics_model})
        return {"task": task}

    @router.post("/api/ai-singer/performances")
    async def create_performance(payload: PerformanceRequest) -> Dict[str, Any]:
        if payload.operation == "lyrics":
            raise HTTPException(400, "歌词请使用专用接口")
        task = await runtime.create_music_task(payload.project_id, payload.operation, payload.label, payload.payload, payload.singer_id, payload.reference_id)
        return {"task": task}

    @router.get("/api/ai-singer/tasks")
    async def list_tasks(project_id: str = "") -> Dict[str, Any]:
        tasks = runtime._list("task")
        if project_id:
            tasks = [task for task in tasks if task.get("project_id") == project_id]
        return {"tasks": tasks}

    @router.get("/api/ai-singer/tasks/{task_id}")
    async def get_task(task_id: str) -> Dict[str, Any]:
        return {"task": await runtime.refresh_task(task_id)}

    @router.get("/api/ai-singer/tasks/{task_id}/tracks/{track_index}/audio")
    async def track_audio(task_id: str, track_index: int) -> FileResponse:
        path = await runtime.cached_track_audio(task_id, track_index)
        media_type = mimetypes.guess_type(path.name)[0] or "audio/mpeg"
        return FileResponse(path, media_type=media_type, filename=path.name, content_disposition_type="inline")

    @router.delete("/api/ai-singer/tasks/{task_id}")
    async def dismiss_task(task_id: str) -> Dict[str, Any]:
        return {"task": runtime.dismiss_task(task_id)}

    @router.post("/api/ai-singer/tasks/{task_id}/retry")
    async def retry_task(task_id: str) -> Dict[str, Any]:
        return {"task": await runtime.retry_task(task_id)}

    @router.post("/api/ai-singer/avatar-tasks")
    async def create_avatar_task(
        project_id: str = Form(...),
        label: str = Form("人物演唱视频"),
        audio_url: str = Form(...),
        clip_start_s: float = Form(0),
        clip_end_s: Optional[float] = Form(None),
        image: UploadFile = File(...),
    ) -> Dict[str, Any]:
        return {"task": await runtime.create_avatar_task(project_id, label, image, audio_url, clip_start_s, clip_end_s)}

    @router.get("/api/ai-singer/artifacts/{task_id}")
    async def artifact(task_id: str) -> FileResponse:
        task = runtime._read("task", task_id)
        local_url = str(task.get("local_video_url") or "")
        path = runtime.local_file(local_url) if local_url else None
        if not path:
            raise HTTPException(404, "本地视频文件不存在")
        return FileResponse(path, filename=f"ai-singer-{task_id}.mp4", media_type="video/mp4")

    app.include_router(router)
    return runtime
