"""Native 890 gateway for public Douyin video parsing and MP4 downloads."""

from __future__ import annotations

import asyncio
import ipaddress
import re
import secrets
import socket
import time
import urllib.parse
from typing import Callable, Dict, List, Tuple

import httpx
from fastapi import APIRouter, FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field


DEFAULT_PARSER_URLS = (
    "https://api.bugpk.com/api/douyin",
    "https://api.bugpk.com/api/svparse",
    "https://api.bugpk.com/api/short_videos",
)
NO_WATERMARK_PARSER_URLS = frozenset({"https://api.bugpk.com/api/douyin"})
SHARE_URL_RE = re.compile(r"https?://[^\s<>\"'，。；：！？）】》」]+", re.I)
TRAILING_PUNCTUATION_RE = re.compile(r"[\.,;:!?\)\]\}，。；：！？）】》」]+$")
CANONICAL_VIDEO_PATH_RE = re.compile(r"^/video/\d+/?$")
DOWNLOAD_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{24,160}")
DOWNLOAD_TTL_SECONDS = 30 * 60
PARSER_TIMEOUT_SECONDS = 12
MAX_MEDIA_REDIRECTS = 5
ALLOWED_MEDIA_HOST_SUFFIXES = (".douyinvod.com", ".zjcdn.com", ".365yg.com")
ALLOWED_MEDIA_HOSTS = frozenset({"aweme.snssdk.com"})
UNSUPPORTED_CONTENT_TYPES = frozenset(
    {"image", "images", "photo", "album", "live", "live_photo", "gallery", "图文", "实况", "直播"}
)
REDIRECT_STATUS_CODES = frozenset({301, 302, 303, 307, 308})


class ParseRequest(BaseModel):
    text: str = Field(default="", min_length=1, max_length=8000)


def extract_share_url(text: str) -> str:
    for match in SHARE_URL_RE.finditer(str(text or "")):
        candidate = TRAILING_PUNCTUATION_RE.sub("", match.group(0))
        try:
            parsed = urllib.parse.urlsplit(candidate)
            port = parsed.port
        except ValueError:
            continue
        hostname = (parsed.hostname or "").lower()
        valid_path = (
            (hostname == "v.douyin.com" and len(parsed.path) > 1)
            or (hostname == "www.douyin.com" and CANONICAL_VIDEO_PATH_RE.fullmatch(parsed.path))
        )
        if (
            parsed.scheme.lower() == "https"
            and valid_path
            and port in (None, 443)
            and not parsed.username
            and not parsed.password
        ):
            return urllib.parse.urlunsplit(("https", hostname, parsed.path, parsed.query, ""))
    raise HTTPException(
        400,
        "没有找到有效的抖音视频链接，请粘贴 v.douyin.com 短链接、标准视频链接或完整分享文案。",
    )


def _media_url_parts(value: object) -> Tuple[str, str]:
    raw = str(value or "").strip()
    try:
        parsed = urllib.parse.urlsplit(raw)
        port = parsed.port
    except ValueError as exc:
        raise HTTPException(502, "解析服务返回了不安全的视频地址。") from exc
    hostname = (parsed.hostname or "").lower()
    allowed_host = hostname in ALLOWED_MEDIA_HOSTS or any(
        hostname == suffix.lstrip(".") or hostname.endswith(suffix)
        for suffix in ALLOWED_MEDIA_HOST_SUFFIXES
    )
    if (
        parsed.scheme.lower() != "https"
        or not hostname
        or not allowed_host
        or port not in (None, 443)
        or parsed.username
        or parsed.password
    ):
        raise HTTPException(502, "解析服务返回了不安全的视频地址。")
    return raw, hostname


def _resolved_addresses_are_public(hostname: str) -> bool:
    try:
        records = socket.getaddrinfo(hostname, 443, type=socket.SOCK_STREAM)
    except OSError:
        return False
    addresses = {record[4][0] for record in records if record[4]}
    if not addresses:
        return False
    try:
        return all(ipaddress.ip_address(address).is_global for address in addresses)
    except ValueError:
        return False


async def _safe_public_media_url(value: object) -> str:
    raw, hostname = _media_url_parts(value)
    is_public = await asyncio.to_thread(_resolved_addresses_are_public, hostname)
    if not is_public:
        raise HTTPException(502, "解析服务返回了不安全的视频地址。")
    return raw


def _safe_filename(title: object) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", str(title or "抖音视频")).strip(" .")
    return f"{(cleaned or '抖音视频')[:120]}.mp4"


def _dict_scopes(payload: Dict) -> List[Dict]:
    scopes: List[Dict] = []
    current = payload
    for _ in range(4):
        if not isinstance(current, dict) or current in scopes:
            break
        scopes.append(current)
        nested = current.get("data")
        if not isinstance(nested, dict):
            break
        current = nested
    return scopes


def _watermark_status(container: Dict, field_name: str, parser_url: str) -> str:
    field = field_name.lower()
    if any(marker in field for marker in ("no_watermark", "nowatermark", "nowm", "nwm")):
        return "none"
    if "watermark" in field and "no_watermark" not in field:
        return "present"

    raw_status = str(container.get("watermark_status") or "").strip().lower()
    if raw_status in {"none", "no", "false", "0", "unwatermarked", "no_watermark"}:
        return "none"
    if raw_status in {"present", "yes", "true", "1", "watermarked", "watermark"}:
        return "present"
    for key in ("has_watermark", "is_watermark", "watermark"):
        value = container.get(key)
        if isinstance(value, bool):
            return "present" if value else "none"
    no_watermark = container.get("no_watermark")
    if isinstance(no_watermark, bool):
        return "none" if no_watermark else "unknown"
    return "none" if parser_url in NO_WATERMARK_PARSER_URLS else "unknown"


def _quality_score(container: Dict) -> float:
    width = container.get("width") or 0
    height = container.get("height") or 0
    bitrate = container.get("bitrate") or container.get("bit_rate") or 0
    try:
        pixels = float(width) * float(height)
    except (TypeError, ValueError):
        pixels = 0
    try:
        bitrate_value = float(bitrate)
    except (TypeError, ValueError):
        bitrate_value = 0
    quality = str(container.get("quality") or container.get("resolution") or "").lower()
    quality_bonus = 0
    for label, score in (("4k", 4_000_000), ("2160", 4_000_000), ("1080", 2_000_000), ("720", 1_000_000)):
        if label in quality:
            quality_bonus = score
            break
    return pixels + bitrate_value + quality_bonus


def _candidate_items(payload: Dict, parser_url: str) -> List[Tuple[str, str, float]]:
    candidates: List[Tuple[str, str, float]] = []
    direct_fields = (
        "no_watermark_url",
        "noWatermarkUrl",
        "nwm_url",
        "nowm_url",
        "url",
        "video_url",
        "videoUrl",
        "play_url",
        "playUrl",
        "download_url",
        "watermark_url",
    )
    list_fields = ("video_backup", "videoBackup", "backup_urls", "backupUrls", "videos")

    def add_candidate(value: object, container: Dict, field_name: str) -> None:
        if isinstance(value, str):
            candidates.append((value.strip(), _watermark_status(container, field_name, parser_url), _quality_score(container)))
            return
        if not isinstance(value, dict):
            return
        for nested_name in ("url", "video_url", "videoUrl", "play_url", "playUrl", "src"):
            nested_url = value.get(nested_name)
            if isinstance(nested_url, str) and nested_url.strip():
                candidates.append(
                    (nested_url.strip(), _watermark_status(value, nested_name, parser_url), _quality_score(value))
                )

    for scope in _dict_scopes(payload):
        for field_name in direct_fields:
            add_candidate(scope.get(field_name), scope, field_name)
        for field_name in list_fields:
            values = scope.get(field_name)
            if isinstance(values, (list, tuple)):
                for value in values:
                    add_candidate(value, scope, field_name)
            else:
                add_candidate(values, scope, field_name)
    unique: Dict[str, Tuple[str, str, float]] = {}
    status_rank = {"none": 2, "unknown": 1, "present": 0}
    for candidate in candidates:
        if not candidate[0]:
            continue
        previous = unique.get(candidate[0])
        if previous is None or (status_rank[candidate[1]], candidate[2]) > (status_rank[previous[1]], previous[2]):
            unique[candidate[0]] = candidate
    return sorted(unique.values(), key=lambda item: (status_rank[item[1]], item[2]), reverse=True)


def _content_type(payload: Dict) -> str:
    for scope in reversed(_dict_scopes(payload)):
        value = scope.get("type") or scope.get("content_type") or scope.get("aweme_type")
        if value is not None:
            return str(value).strip().lower()
    return ""


def _metadata(payload: Dict) -> Tuple[str, str, str]:
    title = ""
    author = ""
    cover = ""
    for scope in reversed(_dict_scopes(payload)):
        title = title or str(scope.get("title") or scope.get("desc") or scope.get("description") or "").strip()
        cover = cover or str(scope.get("cover") or scope.get("cover_url") or scope.get("coverUrl") or "").strip()
        author_value = scope.get("author")
        if isinstance(author_value, dict):
            author = author or str(
                author_value.get("name") or author_value.get("nickname") or author_value.get("nick_name") or ""
            ).strip()
        else:
            author = author or str(author_value or scope.get("nickname") or "").strip()
    return title or "抖音视频", author, cover


class DouyinDownloaderRuntime:
    def __init__(self, read_env: Callable[[str], str]):
        self.read_env = read_env
        self.downloads: Dict[str, Dict[str, object]] = {}

    def parser_urls(self) -> List[str]:
        configured = str(self.read_env("DOUYIN_PARSER_URLS") or "").strip()
        legacy = str(self.read_env("DOUYIN_PARSER_URL") or "").strip()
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
            try:
                parsed = urllib.parse.urlsplit(raw)
                port = parsed.port
            except ValueError as exc:
                raise HTTPException(503, "抖音解析源地址配置无效。") from exc
            if (
                parsed.scheme.lower() != "https"
                or not parsed.hostname
                or port not in (None, 443)
                or parsed.username
                or parsed.password
            ):
                raise HTTPException(503, "抖音解析源地址配置无效。")
            result.append(raw)
        if not result:
            raise HTTPException(503, "没有配置可用的抖音解析源。")
        return result

    async def _request_parser(self, share_url: str) -> Tuple[Dict, str, str]:
        errors: List[str] = []
        saw_overload = False
        saw_unsupported = False
        timeout = httpx.Timeout(PARSER_TIMEOUT_SECONDS)
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=True, trust_env=False) as client:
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
                            try:
                                delay = float(retry_after or 1)
                            except (TypeError, ValueError):
                                delay = 1
                            await asyncio.sleep(min(max(delay, 1), 3))
                            continue
                        errors.append(str(payload.get("message") or payload.get("msg") or "请求满载"))
                        break

                    if response.status_code >= 400 or code != 200:
                        errors.append(str(payload.get("message") or payload.get("msg") or f"解析失败（{code}）"))
                        break

                    if _content_type(payload) in UNSUPPORTED_CONTENT_TYPES:
                        saw_unsupported = True
                        errors.append("不是公开单条视频")
                        break

                    candidates = _candidate_items(payload, parser_url)
                    if not candidates:
                        errors.append("没有返回视频地址")
                        break
                    for raw_video_url, watermark_status, _quality in candidates:
                        try:
                            video_url = await _safe_public_media_url(raw_video_url)
                        except HTTPException:
                            continue
                        return payload, video_url, watermark_status
                    errors.append("返回了不安全的视频地址")
                    break

        if saw_unsupported:
            raise HTTPException(422, "该链接不是第一版支持的公开单条视频，图文、实况和直播暂不支持。")
        if saw_overload:
            raise HTTPException(503, "多个免费抖音解析源当前都比较繁忙，请稍后重试。")
        message = errors[-1] if errors else "没有解析源返回可下载的视频地址"
        raise HTTPException(502, f"多个免费抖音解析源均未成功：{message}。")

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
        payload, video_url, watermark_status = await self._request_parser(share_url)
        title, author, cover_url = _metadata(payload)
        filename = _safe_filename(title)
        token = self._remember_download(video_url, filename)
        return {
            "ok": True,
            "data": {
                "title": title,
                "author": author,
                "cover_url": cover_url,
                "filename": filename,
                "watermark_status": watermark_status,
                "download_url": f"/api/douyin-video/download/{token}",
            },
        }

    async def download(self, token: str) -> StreamingResponse:
        clean = str(token or "").strip()
        entry = self.downloads.get(clean) if DOWNLOAD_TOKEN_RE.fullmatch(clean) else None
        if not entry or float(entry.get("expires_at") or 0) <= time.monotonic():
            self.downloads.pop(clean, None)
            raise HTTPException(404, "下载链接无效或已过期，请重新解析。")

        client = httpx.AsyncClient(timeout=httpx.Timeout(60, read=None), follow_redirects=False, trust_env=False)
        upstream = None
        current_url = str(entry["url"])
        try:
            for redirect_count in range(MAX_MEDIA_REDIRECTS + 1):
                current_url = await _safe_public_media_url(current_url)
                request = client.build_request(
                    "GET",
                    current_url,
                    headers={"User-Agent": "Mozilla/5.0", "Referer": "https://www.douyin.com/"},
                )
                upstream = await client.send(request, stream=True)
                if upstream.status_code not in REDIRECT_STATUS_CODES:
                    break
                location = str(upstream.headers.get("Location") or "").strip()
                await upstream.aclose()
                upstream = None
                if not location or redirect_count >= MAX_MEDIA_REDIRECTS:
                    raise HTTPException(502, "视频文件重定向异常，请重新解析后再试。")
                current_url = urllib.parse.urljoin(current_url, location)
        except HTTPException:
            if upstream is not None:
                await upstream.aclose()
            await client.aclose()
            raise
        except httpx.HTTPError as exc:
            if upstream is not None:
                await upstream.aclose()
            await client.aclose()
            raise HTTPException(502, "视频文件暂时无法下载，请重新解析后再试。") from exc

        if upstream is None or upstream.status_code not in (200, 206):
            status_code = upstream.status_code if upstream is not None else 502
            if upstream is not None:
                await upstream.aclose()
            await client.aclose()
            raise HTTPException(502, f"视频文件下载失败（{status_code}）。")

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
        upstream_type = str(upstream.headers.get("Content-Type") or "")
        media_type = upstream_type.split(";", 1)[0] if upstream_type.startswith("video/") else "video/mp4"
        return StreamingResponse(stream_body(), media_type=media_type, headers=headers)

    async def health(self) -> Dict:
        parser_count = len(self.parser_urls())
        return {
            "ok": True,
            "parser_configured": True,
            "parser_mode": "free_source",
            "authorization_status": "not_required",
            "parser_count": parser_count,
        }


def register_douyin_downloader(app: FastAPI, read_env: Callable[[str], str]) -> DouyinDownloaderRuntime:
    runtime = DouyinDownloaderRuntime(read_env)
    router = APIRouter(tags=["douyin-video"])

    @router.post("/api/douyin-video/parse")
    async def parse(payload: ParseRequest) -> Dict:
        return await runtime.parse(payload.text)

    @router.get("/api/douyin-video/download/{token}")
    async def download(token: str) -> StreamingResponse:
        return await runtime.download(token)

    @router.get("/api/douyin-video/health")
    async def health() -> Dict:
        return await runtime.health()

    app.include_router(router)
    return runtime
