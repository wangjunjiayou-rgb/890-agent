"""Unified gateway for WeChat Channels and Douyin video downloads."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager, nullcontext
import json
import uuid
from typing import Dict, Literal

from fastapi import APIRouter, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

from tools.douyin_downloader import DOWNLOAD_TTL_SECONDS, DouyinDownloaderRuntime, extract_share_url as extract_douyin_url
from tools.wechat_channel import WechatChannelRuntime, extract_share_url as extract_wechat_url


class ParseRequest(BaseModel):
    text: str = Field(default="", min_length=1, max_length=8000)
    platform: Literal["wechat_channel", "douyin", ""] = ""


class ChatVideoDownloadRequest(BaseModel):
    conversation_id: str = Field(default="", max_length=160)
    message: str = Field(min_length=1, max_length=8000)
    skill_id: str = Field(min_length=1, max_length=100)
    skill_version: str = Field(default="", max_length=64)
    idempotency_key: str = Field(min_length=8, max_length=160, pattern=r"^[A-Za-z0-9_.:-]+$")
    retry_message_id: str = Field(default="", max_length=160)
    reference_images: list = Field(default_factory=list, max_length=20)


def detect_platform(text: str) -> str:
    found = []
    for platform, extractor in (
        ("wechat_channel", extract_wechat_url),
        ("douyin", extract_douyin_url),
    ):
        try:
            extractor(text)
        except HTTPException as exc:
            if exc.status_code != 400:
                raise
        else:
            found.append(platform)

    if len(found) > 1:
        raise HTTPException(400, "一次只能提交一个视频链接，请保留微信视频号或抖音链接中的一个。")
    if not found:
        raise HTTPException(400, "未识别到微信视频号或抖音视频链接，请粘贴分享文案或链接。")
    return found[0]


class VideoDownloaderRuntime:
    def __init__(
        self,
        wechat_runtime: WechatChannelRuntime,
        douyin_runtime: DouyinDownloaderRuntime,
    ):
        self.wechat_runtime = wechat_runtime
        self.douyin_runtime = douyin_runtime
        self.chat_pending = {}
        self.chat_active_records = {}

    async def parse(self, text: str, expected_platform: str = "") -> Dict:
        platform = detect_platform(text)
        if expected_platform and platform != expected_platform:
            label = "微信视频号" if expected_platform == "wechat_channel" else "抖音"
            raise HTTPException(400, f"当前选择的是{label}下载，请粘贴{label}链接，或切换到对应技能。")
        if platform == "wechat_channel":
            result = await self.wechat_runtime.parse(text)
            platform_label = "微信视频号"
        else:
            result = await self.douyin_runtime.parse(text)
            platform_label = "抖音"

        data = dict(result.get("data") or {})
        data.update(
            {
                "platform": platform,
                "platform_label": platform_label,
                "watermark_status": data.get("watermark_status") if platform == "douyin" else None,
                "expires_in": DOWNLOAD_TTL_SECONDS,
            }
        )
        return {"ok": True, "data": data}

    async def health(self) -> Dict:
        return {
            "ok": True,
            "platforms": {
                "wechat_channel": await self.wechat_runtime.health(),
                "douyin": await self.douyin_runtime.health(),
            },
        }

    async def chat(self, payload, skill, user, *, load, save, create, now, lock, admission=None):
        """Persist a deterministic download turn without invoking a model."""
        if payload.reference_images:
            raise HTTPException(400, "视频下载技能只需要分享链接，请移除附件后发送。")
        execution = skill.get("execution") or {}
        if execution.get("type") != "video_download":
            raise HTTPException(400, "请选择微信视频号 / 抖音视频下载技能。")
        fingerprint = json.dumps([payload.conversation_id, payload.message, skill["id"], payload.retry_message_id])
        key = (user, payload.idempotency_key)
        prior = self.chat_pending.get(key)
        if prior:
            if prior[0] != fingerprint:
                raise HTTPException(409, "同一请求编号不能用于不同下载，请重新发送。")
            return await asyncio.shield(prior[1])

        async def perform():
            conversation_id = payload.conversation_id or uuid.uuid5(
                uuid.NAMESPACE_URL, f"890-video-download:{user}:{payload.idempotency_key}").hex
            with admission(user, conversation_id) if admission else lock:
                try:
                    conversation = load(user, conversation_id)
                except HTTPException as exc:
                    if payload.conversation_id or exc.status_code != 404:
                        raise
                    conversation = create(user, payload.message[:80], persist=False)
                    conversation["id"] = conversation_id
                if conversation.get("archived"):
                    raise HTTPException(409, "此任务已归档，请先恢复任务后再执行。")
                messages = conversation.setdefault("messages", [])
                reply = None
                if payload.retry_message_id:
                    reply = next((item for item in messages if item.get("id") == payload.retry_message_id
                                  and item.get("role") == "assistant" and item.get("type") == "video_download"), None)
                    if not reply:
                        raise HTTPException(404, "下载记录已不存在，请重新发送链接。")
                    if (user, conversation_id, reply["id"]) in self.chat_active_records:
                        raise HTTPException(409, "该视频正在重新获取，请等待完成。")
                    source = next((item for item in messages if item.get("id") == reply.get("reply_to")), {})
                    if source.get("content") != payload.message or (source.get("skill") or {}).get("id") != skill["id"]:
                        raise HTTPException(409, "重新获取须使用原下载记录中的链接和技能。")
                else:
                    source = next((item for item in messages if item.get("video_download_request_key") == payload.idempotency_key
                                   and item.get("role") == "user"), None)
                    if source:
                        if source.get("content") != payload.message or (source.get("skill") or {}).get("id") != skill["id"]:
                            raise HTTPException(409, "同一请求编号不能用于不同下载，请重新发送。")
                        reply = next((item for item in messages if item.get("reply_to") == source["id"]
                                      and item.get("type") == "video_download"), None)
                    else:
                        source = {"id": uuid.uuid4().hex, "role": "user", "content": payload.message,
                                  "created_at": now(), "attachments": [], "mode": "chat",
                                  "skill": {name: skill[name] for name in ("id", "title", "version")},
                                  "video_download_request_key": payload.idempotency_key}
                        messages.append(source)
                if reply and reply.get("video_download_request_key") == payload.idempotency_key and reply.get("status") in {"completed", "failed"}:
                    return self._chat_result(conversation, reply)
                if reply is None:
                    reply = {"id": uuid.uuid4().hex, "role": "assistant", "type": "video_download",
                             "reply_to": source["id"], "created_at": now(), "status": "running",
                             "content": "正在获取视频…"}
                    messages.append(reply)
                reply_id = reply["id"]
                self.chat_active_records[(user, conversation_id, reply_id)] = key
                reply["video_download_request_key"] = payload.idempotency_key
                reply["video_download_refreshing"] = True
                reply["video_download"] = {**(reply.get("video_download") or {}),
                    "platform": execution["platform"], "source_text": payload.message,
                    "skill_id": skill["id"], "skill_version": skill["version"]}
                conversation["updated_at"] = now()
                save(user, conversation)
            try:
                parsed = await self.parse(payload.message, execution["platform"])
                result = {**parsed["data"], "source_text": payload.message,
                          "skill_id": skill["id"], "skill_version": skill["version"], "resolved_at": now()}
                content, error = "已获取视频，点击下载。", False
            except HTTPException as exc:
                result, content, error = None, str(exc.detail), True
            except Exception:
                result, content, error = None, "视频获取失败，请重新获取。", True
            with lock:
                # Reload so a completed download cannot overwrite a newer chat turn.
                conversation = load(user, conversation_id)
                reply = next((item for item in conversation["messages"] if item.get("id") == reply_id), None)
                if not reply:
                    raise HTTPException(409, "下载记录已变更，请重新发送链接。")
                reply.update(status="failed" if error else "completed", error=content if error else "", content=content,
                             video_download_refreshing=False, video_download_request_key=payload.idempotency_key)
                if result is not None:
                    reply["video_download"] = result
                else:
                    reply["video_download"].pop("download_url", None)
                conversation["updated_at"] = now()
                save(user, conversation)
            return self._chat_result(conversation, reply)

        task = asyncio.create_task(perform())
        self.chat_pending[key] = (fingerprint, task)
        def finished(task):
            self.chat_pending.pop(key, None)
            for record, owner in list(self.chat_active_records.items()):
                if owner == key:
                    self.chat_active_records.pop(record, None)
            if not task.cancelled():
                task.exception()  # Observe a failed task even if its HTTP client disconnected.
        task.add_done_callback(finished)
        return await asyncio.shield(task)

    @staticmethod
    def _chat_result(conversation, message):
        return {"ok": not bool(message.get("error")), "conversation": conversation, "message": message,
                **({"detail": message["content"]} if message.get("error") else {})}


def register_video_downloader(
    app: FastAPI,
    wechat_runtime: WechatChannelRuntime,
    douyin_runtime: DouyinDownloaderRuntime,
) -> VideoDownloaderRuntime:
    runtime = VideoDownloaderRuntime(wechat_runtime, douyin_runtime)
    router = APIRouter(tags=["video-downloader"])

    @router.post("/api/video-downloader/parse")
    async def parse(payload: ParseRequest) -> Dict:
        return await runtime.parse(payload.text, payload.platform)

    @router.get("/api/video-downloader/health")
    async def health() -> Dict:
        return await runtime.health()

    app.include_router(router)
    return runtime


def register_chat_video_download(app, runtime, namespace):
    @contextmanager
    def admission(user, conversation_id):
        from tools.local_agent.manager import ManagerBusyError
        check = namespace.get("workbench_request_admission")
        detail = check("/api/chat/video-download", "POST") if check else ""
        if detail:
            raise HTTPException(409, detail)
        agent = namespace.get("local_agent_runtime")
        with agent.lock if agent else nullcontext():
            manager = agent.managers.get(user) if agent else None
            with manager._lock if manager else nullcontext():
                if manager:
                    try:
                        manager._guard(conversation_id)
                    except ManagerBusyError as exc:
                        raise HTTPException(409, str(exc)) from exc
                with namespace["CONVERSATION_LOCK"]:
                    yield

    @app.post("/api/chat/video-download")
    async def chat_download(payload: ChatVideoDownloadRequest, request: Request, x_user_id: str = Header(default="")):
        # Historical result cards keep their original snapshot version. A refresh
        # uses the current builtin implementation but still validates the source
        # message and skill identity inside chat().
        skill = namespace["CHAT_SKILL_STORE"].resolve(payload.skill_id, "" if payload.retry_message_id else payload.skill_version)
        user = namespace["safe_user_id"](x_user_id, request)
        return await runtime.chat(payload, skill, user, load=namespace["load_conversation"],
            save=namespace["save_conversation"], create=namespace["new_conversation"],
            now=namespace["now_ms"], lock=namespace["CONVERSATION_LOCK"], admission=admission)
