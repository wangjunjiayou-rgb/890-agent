"""Native 890 gateway for WeChat Channels link parsing and MP4 downloads."""

from __future__ import annotations

import asyncio
import re
import secrets
import time
import urllib.parse
from typing import Callable, Dict, List, Tuple

import httpx
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field


DEFAULT_PARSER_URLS = (
    "https://api.bugpk.com/api/wxsph",
    "https://api.bugpk.com/api/svparse",
    "https://api.bugpk.com/api/short_videos",
    "https://spqsy.kcucu.com/api/parse.php",
)
PUBLIC_STATUS_URL = "https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info"
SHARE_URL_RE = re.compile(r"https?://[^\s<>\"'，。；：！？）】》」]+", re.I)
TRAILING_PUNCTUATION_RE = re.compile(r"[\.,;:!?\)\]\}，。；：！？）】》」]+$")
DOWNLOAD_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{24,160}")
DOWNLOAD_TTL_SECONDS = 30 * 60
ALLOWED_VIDEO_HOST_SUFFIXES = (".video.qq.com",)


class ParseRequest(BaseModel):
    text: str = Field(default="", max_length=8000)


def extract_share_url(text: str) -> str:
    for match in SHARE_URL_RE.finditer(str(text or "")):
        candidate = TRAILING_PUNCTUATION_RE.sub("", match.group(0))
        parsed = urllib.parse.urlsplit(candidate)
        if (
            parsed.scheme.lower() == "https"
            and (parsed.hostname or "").lower() == "weixin.qq.com"
            and parsed.path.startswith("/sph/")
            and len(parsed.path) > 5
            and not parsed.username
            and not parsed.password
        ):
            return urllib.parse.urlunsplit(("https", "weixin.qq.com", parsed.path, parsed.query, ""))
    raise HTTPException(400, "没有找到有效的视频号分享链接，请粘贴 https://weixin.qq.com/sph/... 或完整分享文案。")


def _safe_media_url(value: object) -> str:
    raw = str(value or "").strip()
    parsed = urllib.parse.urlsplit(raw)
    hostname = (parsed.hostname or "").lower()
    if (
        parsed.scheme != "https"
        or not hostname
        or parsed.username
        or parsed.password
        or not any(hostname.endswith(suffix) for suffix in ALLOWED_VIDEO_HOST_SUFFIXES)
    ):
        raise HTTPException(502, "解析服务返回了不安全的视频地址。")
    return raw


def _safe_filename(title: object) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", str(title or "视频号视频")).strip(" .")
    return f"{(cleaned or '视频号视频')[:120]}.mp4"


class WechatChannelRuntime:
    def __init__(self, read_env: Callable[[str], str]):
        self.read_env = read_env
        self.downloads: Dict[str, Dict[str, object]] = {}

    def parser_urls(self) -> List[str]:
        configured = str(self.read_env("WECHAT_CHANNEL_PARSER_URLS") or "").strip()
        legacy = str(self.read_env("WECHAT_CHANNEL_PARSER_URL") or "").strip()
        if configured:
            candidates = re.split(r"[,;\r\n]+", configured)
        elif legacy:
            candidates = [legacy]
        else:
            candidates = list(DEFAULT_PARSER_URLS)

        result: List[str] = []
        for candidate in candidates:
            raw = str(candidate or "").strip()
            if not raw or raw in result:
                continue
            parsed = urllib.parse.urlsplit(raw)
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                raise HTTPException(503, "视频号解析源地址配置无效。")
            result.append(raw)
        if not result:
            raise HTTPException(503, "没有配置可用的视频号解析源。")
        return result

    @staticmethod
    def _payload_video_url(payload: Dict) -> str:
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        nested = data.get("data") if isinstance(data.get("data"), dict) else {}
        feed = nested.get("feedInfo") if isinstance(nested.get("feedInfo"), dict) else {}
        return str(
            data.get("url")
            or data.get("videoUrl")
            or data.get("video_url")
            or feed.get("videoUrl")
            or ""
        ).strip()

    async def _public_unavailable_message(self, client: httpx.AsyncClient, share_url: str) -> str:
        short_uri = urllib.parse.urlsplit(share_url).path.rsplit("/", 1)[-1]
        try:
            response = await client.post(
                PUBLIC_STATUS_URL,
                json={"baseReq": {"generalToken": ""}, "shortUri": short_uri},
                headers={
                    "Origin": "https://channels.weixin.qq.com",
                    "Referer": f"https://channels.weixin.qq.com/finder-preview/pages/sph?id={short_uri}",
                },
            )
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            return ""
        data = payload.get("data") if isinstance(payload, dict) and isinstance(payload.get("data"), dict) else {}
        error = data.get("errMsg") if isinstance(data.get("errMsg"), dict) else {}
        if int(error.get("type") or 0) == 0:
            return ""
        return str(error.get("title") or "该视频当前无法通过分享链接播放。").strip()

    async def _request_parser(self, share_url: str) -> Tuple[Dict, str]:
        errors: List[str] = []
        saw_overload = False
        async with httpx.AsyncClient(timeout=45, follow_redirects=True) as client:
            for parser_url in self.parser_urls():
                for attempt in range(2):
                    try:
                        response = await client.get(parser_url, params={"url": share_url})
                    except httpx.TimeoutException:
                        errors.append("响应超时")
                        break
                    except httpx.HTTPError:
                        errors.append("无法连接")
                        break

                    try:
                        raw_payload = response.json()
                    except ValueError:
                        errors.append("返回格式错误")
                        break
                    payload = raw_payload if isinstance(raw_payload, dict) else {}
                    try:
                        code = int(payload.get("code") or response.status_code or 0)
                    except (TypeError, ValueError):
                        code = response.status_code

                    if code == 429 or response.status_code == 429:
                        saw_overload = True
                        if attempt == 0:
                            retry_data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
                            retry_after = retry_data.get("retry_after", 1)
                            await asyncio.sleep(min(max(float(retry_after or 1), 1), 3))
                            continue
                        errors.append(str(payload.get("message") or payload.get("msg") or "请求满载"))
                        break

                    if response.status_code >= 400 or code != 200:
                        errors.append(str(payload.get("message") or payload.get("msg") or f"解析失败（{code}）"))
                        break

                    raw_video_url = self._payload_video_url(payload)
                    if not raw_video_url:
                        errors.append("没有返回视频地址")
                        break
                    try:
                        video_url = _safe_media_url(raw_video_url)
                    except HTTPException:
                        errors.append("返回了不安全的视频地址")
                        break
                    return payload, video_url

            unavailable = await self._public_unavailable_message(client, share_url)

        if unavailable:
            raise HTTPException(422, f"{unavailable}，可能已删除、转为私密或限制了分享访问。")
        if saw_overload:
            raise HTTPException(503, "多个免费解析源当前都比较繁忙，请稍后重试。")
        message = errors[-1] if errors else "没有解析源返回可下载的视频地址"
        raise HTTPException(502, f"多个免费解析源均未成功：{message}。")

    def _remember_download(self, video_url: str, filename: str) -> str:
        now = time.monotonic()
        self.downloads = {
            key: value
            for key, value in self.downloads.items()
            if float(value.get("expires_at") or 0) > now
        }
        token = secrets.token_urlsafe(32)
        self.downloads[token] = {
            "url": video_url,
            "filename": filename,
            "expires_at": now + DOWNLOAD_TTL_SECONDS,
        }
        return token

    async def parse(self, text: str) -> Dict:
        share_url = extract_share_url(text)
        payload, video_url = await self._request_parser(share_url)
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        nested = data.get("data") if isinstance(data.get("data"), dict) else {}
        feed = nested.get("feedInfo") if isinstance(nested.get("feedInfo"), dict) else {}
        author_info = nested.get("authorInfo") if isinstance(nested.get("authorInfo"), dict) else {}
        author = data.get("author") if isinstance(data.get("author"), dict) else {}
        title = str(data.get("title") or data.get("desc") or "视频号视频").strip()
        if title == "视频号视频" and feed:
            title = str(feed.get("description") or title).strip()
        filename = _safe_filename(title)
        token = self._remember_download(video_url, filename)
        return {
            "ok": True,
            "data": {
                "title": title,
                "author": str(author.get("name") or author_info.get("nickname") or ""),
                "avatar_url": str(author.get("avatar") or author_info.get("headImgUrl") or ""),
                "cover_url": str(data.get("cover") or feed.get("coverUrl") or ""),
                "filename": filename,
                "download_url": f"/api/wechat-channel/download/{token}",
            },
        }

    async def download(self, token: str) -> StreamingResponse:
        clean = str(token or "").strip()
        entry = self.downloads.get(clean) if DOWNLOAD_TOKEN_RE.fullmatch(clean) else None
        if not entry or float(entry.get("expires_at") or 0) <= time.monotonic():
            self.downloads.pop(clean, None)
            raise HTTPException(404, "下载链接无效或已过期，请重新解析。")

        client = httpx.AsyncClient(timeout=httpx.Timeout(60, read=None), follow_redirects=True)
        try:
            request = client.build_request(
                "GET",
                str(entry["url"]),
                headers={"User-Agent": "Mozilla/5.0", "Referer": "https://channels.weixin.qq.com/"},
            )
            upstream = await client.send(request, stream=True)
        except httpx.HTTPError as exc:
            await client.aclose()
            raise HTTPException(502, "视频文件暂时无法下载，请重新解析后再试。") from exc
        if upstream.status_code not in (200, 206):
            await upstream.aclose()
            await client.aclose()
            raise HTTPException(502, f"视频文件下载失败（{upstream.status_code}）。")

        async def stream_body():
            try:
                async for chunk in upstream.aiter_bytes():
                    yield chunk
            finally:
                await upstream.aclose()
                await client.aclose()

        headers = {
            "Content-Disposition": "attachment; filename*=UTF-8''" + urllib.parse.quote(str(entry["filename"])),
            "Cache-Control": "private, no-store",
        }
        if upstream.headers.get("Content-Length"):
            headers["Content-Length"] = upstream.headers["Content-Length"]
        return StreamingResponse(stream_body(), media_type="video/mp4", headers=headers)

    async def health(self) -> Dict:
        parser_count = len(self.parser_urls())
        return {
            "ok": True,
            "parser_configured": True,
            "parser_mode": "free_source",
            "authorization_status": "not_required",
            "parser_count": parser_count,
        }


def register_wechat_channel(app: FastAPI, read_env: Callable[[str], str]) -> WechatChannelRuntime:
    runtime = WechatChannelRuntime(read_env)
    router = APIRouter(tags=["wechat-channel"])

    @router.post("/api/wechat-channel/parse")
    async def parse(payload: ParseRequest) -> Dict:
        return await runtime.parse(payload.text)

    @router.get("/api/wechat-channel/download/{token}")
    async def download(token: str) -> StreamingResponse:
        return await runtime.download(token)

    @router.get("/api/wechat-channel/health")
    async def health() -> Dict:
        return await runtime.health()

    app.include_router(router)
    return runtime
