"""Durable Seedream layer decomposition; recovery never repeats a paid POST."""
from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
from io import BytesIO
import json
import math
import os
import re
from pathlib import Path
import threading
import time
from typing import Literal
import uuid

import httpx
from fastapi import HTTPException
from PIL import Image, ImageOps
from pydantic import BaseModel, Field, model_validator

from tools.workspace_state import atomic_json, durable_media_write


MODEL = "seedream-5-0-pro"
ENDPOINT = "https://api.apimart.ai/v1/images/generations"
TASK_ENDPOINT = "https://api.apimart.ai/v1/tasks/"
MAX_BYTES = 50 * 1024 * 1024
MAX_PIXELS = 32 * 1024 * 1024
MAX_INPUT_BYTES = 30 * 1024 * 1024
UNKNOWN = "暂时无法确认云端是否已受理，请保留此任务并核对服务记录，不要重复生成。"
RECOVERABLE = "云端结果已保留，本地保存尚未完成；稍后查询此任务即可继续保存。"
POLL_RECOVERABLE = "云端任务已受理，暂时无法查询结果；稍后将继续查询，不会重复生成。"


class LayerRegion(BaseModel):
    x: float = Field(ge=0, le=1, allow_inf_nan=False)
    y: float = Field(ge=0, le=1, allow_inf_nan=False)
    w: float = Field(gt=0, le=1, allow_inf_nan=False)
    h: float = Field(gt=0, le=1, allow_inf_nan=False)

    @model_validator(mode="after")
    def inside_image(self):
        if self.x + self.w > 1.000001 or self.y + self.h > 1.000001:
            raise ValueError("框选区域应位于图片内")
        return self


class CanvasLayerRequest(BaseModel):
    url: str = Field(min_length=1, max_length=MAX_BYTES * 2)
    mode: Literal["auto", "custom"] = "auto"
    prompt: str = Field(default="", max_length=4000)
    regions: list[LayerRegion] = Field(default_factory=list, max_length=16)
    client_request_id: str = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def valid_input(self):
        self.url = self.url.strip()
        self.prompt = self.prompt.strip()
        self.client_request_id = self.client_request_id.strip()
        if not self.client_request_id or not self.url.startswith(("/assets/", "/output/", "https://", "http://", "data:image/")):
            raise ValueError("请选择有效图片后再提交")
        if self.mode == "custom" and not (self.prompt or self.regions):
            raise ValueError("请描述要拆分的内容或框选区域")
        if self.mode == "auto" and (self.prompt or self.regions):
            raise ValueError("自动拆分不接受自定义描述或框选")
        return self


def request_body(params, image):
    body = {"model": MODEL, "image_urls": [image], "size": "auto", "layer_decomposition": True,
            "output_format": "png", "watermark": False}
    if params["mode"] == "custom":
        boxes = []
        for region in params["regions"]:
            # The gateway accepts normalized coordinates including the image edge at 1000.
            left, top = min(999, math.floor(region["x"] * 1000 + .5)), min(999, math.floor(region["y"] * 1000 + .5))
            right = min(1000, max(left + 1, math.floor((region["x"] + region["w"]) * 1000 + .5)))
            bottom = min(1000, max(top + 1, math.floor((region["y"] + region["h"]) * 1000 + .5)))
            boxes.append(f"<bbox>{left} {top} {right} {bottom}</bbox>")
        body["prompt"] = "\n".join(part for part in (
            params["prompt"], "请将以下区域内的元素拆分为独立图层：" + "、".join(boxes) if boxes else "") if part)
    return body


class InputImageError(ValueError):
    """Safe, actionable validation errors from local image preparation."""


class UpstreamTaskFailed(Exception):
    """An explicitly rejected submission or terminal failed cloud task."""


def submitted_task_id(raw):
    if isinstance(raw, dict) and (raw.get("error") or raw.get("code", 200) not in (200, "200")):
        raise UpstreamTaskFailed()
    data = raw.get("data") if isinstance(raw, dict) else None
    task_id = data[0].get("task_id") if isinstance(data, list) and len(data) == 1 and isinstance(data[0], dict) else None
    if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", task_id):
        raise ValueError("服务未返回有效任务编号")
    return task_id


def response_layers(raw):
    # Old official-provider tasks with saved results remain recoverable locally.
    if isinstance(raw, dict) and isinstance(raw.get("data"), list):
        return raw["data"]
    task = raw.get("data", raw) if isinstance(raw, dict) else None
    images = task.get("result", {}).get("images") if isinstance(task, dict) and isinstance(task.get("result"), dict) else None
    if not isinstance(images, list) or len(images) != 1 or not isinstance(images[0], dict):
        raise ValueError("分层结果缺少图片")
    image = images[0]
    urls, layers = image.get("url"), image.get("layers")
    if not isinstance(urls, list) or not isinstance(layers, list) or len(urls) != len(layers):
        raise ValueError("分层图片与位置数量不一致")
    if any(not isinstance(layer, dict) for layer in layers):
        raise ValueError("分层位置信息无效")
    return [dict(layer, url=url) for layer, url in zip(layers, urls)]


def prepare_input_png(content):
    if not content or len(content) > MAX_BYTES:
        raise InputImageError("图片为空或超过 50 MB，请压缩图片后重新选择。")
    try:
        with Image.open(BytesIO(content)) as source:
            width, height = source.size
            if width * height < 262144:
                raise InputImageError("图片总像素不足 262144（如 512×512），请选择更大的原图。")
            if width * height > MAX_PIXELS:
                raise InputImageError("图片总像素超过本机 33554432 上限，请缩小图片后重试。")
            if not 1 / 16 <= width / height <= 16:
                raise InputImageError("图片宽高比须在 1:16 到 16:1 之间，请裁剪图片后重试。")
            source.load()
            buffer = BytesIO()
            ImageOps.exif_transpose(source).convert("RGBA").save(buffer, format="PNG")
    except InputImageError:
        raise
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise InputImageError("无法读取图片，请重新保存为 PNG 或 JPEG 后再试。") from exc
    content = buffer.getvalue()
    if len(content) > MAX_INPUT_BYTES:
        raise InputImageError("图片转为 PNG 后超过接口 30 MB 上限，请缩小图片尺寸后重试。")
    return content


def image_from_bytes(content, require_alpha=False):
    if not content or len(content) > MAX_BYTES:
        raise ValueError("图片文件过大或为空")
    with Image.open(BytesIO(content)) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("图片像素过大")
        if require_alpha and (source.format != "PNG" or not ("A" in source.getbands() or "transparency" in source.info)):
            raise ValueError("图层缺少 PNG 透明通道")
        source.load()
        return ImageOps.exif_transpose(source).convert("RGBA")


def layer_box(item, width, height):
    bounds = item.get("bounding_box") or {}
    if not isinstance(bounds, dict):
        raise ValueError("分层结果缺少有效位置")
    values = bounds.get("absolute")
    normalized = values is None
    if values is None:
        values = bounds.get("normalized")
    if not isinstance(values, list) or len(values) != 4 or any(
            isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) for value in values):
        raise ValueError("分层结果缺少有效位置")
    if normalized:
        values = [value * scale / 1000 for value, scale in zip(values, (width, height, width, height))]
    if values[0] < 0 or values[1] < 0 or values[2] > width or values[3] > height:
        raise ValueError("分层结果位置超出底图")
    left, top, right, bottom = [round(value) for value in values]
    if left < 0 or top < 0 or right > width or bottom > height or right <= left or bottom <= top:
        raise ValueError("分层结果位置超出底图")
    return left, top, right - left, bottom - top


class CanvasLayerRuntime:
    def __init__(self, base_dir, storage, credentials, *, tasks=None, lock=None, start=None,
                 connection=None, client_options=None, media_client_options=None, read_remote_image=None):
        self.directory = Path(base_dir) / "data" / "canvas_layers"
        self.storage = storage
        self.credentials = credentials
        self.connection = connection or (lambda: {"submit_url": ENDPOINT, "task_url": TASK_ENDPOINT})
        self.client_options = client_options or (lambda _url: {})
        self.media_client_options = media_client_options
        self.read_remote_image = read_remote_image
        self.tasks = tasks if tasks is not None else {}
        self.lock = lock if lock is not None else threading.RLock()
        self.start = start or (lambda _id, coroutine: asyncio.create_task(coroutine))
        self.workers = {}
        self.semaphore = asyncio.Semaphore(2)
        for path in self.directory.glob("canvas_layers_*.json"):
            task = json.loads(path.read_text(encoding="utf-8-sig"))
            if task.get("type") != "layers" or task.get("id") != path.stem:
                continue
            if task.get("provider") == "apimart" and not task.get("upstream_task_id") and task.get("submission_response"):
                try:
                    task["upstream_task_id"] = submitted_task_id(task["submission_response"])
                except (ValueError, UpstreamTaskFailed):
                    pass
            if task.get("status") in {"queued", "running", "interrupted"}:
                if task.get("upstream_response"):
                    task.update(status="recoverable", error=RECOVERABLE)
                elif task.get("provider") == "apimart" and task.get("upstream_task_id"):
                    task.update(status="recoverable", error=POLL_RECOVERABLE)
                elif task.get("submission_started"):
                    task.update(status="submission_unknown", error=UNKNOWN)
                else:
                    task.update(status="failed", error="任务在提交前停止，未发送生成请求。")
                atomic_json(path, task)
            self.tasks[task["id"]] = task

    def _save(self, task):
        atomic_json(self.directory / (task["id"] + ".json"), task)

    def _update(self, task_id, **fields):
        with self.lock:
            task = self.tasks[task_id]
            task.update(fields, updated_at=time.time())
            self._save(task)
            return task

    def _public(self, task):
        return {"task": copy.deepcopy({key: task[key] for key in (
            "id", "status", "client_request_id", "created_at", "updated_at", "error", "result",
            "phase", "progress", "retry_after") if key in task})}

    def _launch(self, task_id, recovery=False):
        worker = self.start(task_id, self._run(task_id, recovery))
        self.workers[task_id] = worker
        worker.add_done_callback(lambda done: self.workers.pop(task_id, None))

    async def create(self, payload):
        params = payload.model_dump()
        fingerprint = hashlib.sha256(json.dumps(params, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        with self.lock:
            existing = next((task for task in self.tasks.values() if task.get("type") == "layers"
                             and task.get("client_request_id") == payload.client_request_id), None)
            if existing:
                if existing.get("fingerprint") != fingerprint:
                    raise HTTPException(409, "此请求编号已用于不同参数，请恢复原任务。")
                return self._public(existing)
            self.credentials()  # Fail before recording or scheduling a paid request.
            connection = self.connection()
            task_id = "canvas_layers_" + uuid.uuid4().hex
            task = {"id": task_id, "type": "layers", "provider": "apimart", "status": "queued", "params": params,
                    "client_request_id": payload.client_request_id, "fingerprint": fingerprint,
                    "created_at": time.time(), "updated_at": time.time(), "error": "",
                    "connection": {key: connection[key] for key in ("submit_url", "task_url")}}
            self._save(task)
            self.tasks[task_id] = task
        self._launch(task_id)
        return self._public(task)

    async def get(self, task_id):
        with self.lock:
            task = self.tasks.get(task_id)
            if not task or task.get("type") != "layers":
                raise HTTPException(404, "未找到此分层任务")
            recover = task.get("status") == "recoverable" and (task.get("upstream_response") or
                       (task.get("provider") == "apimart" and task.get("upstream_task_id"))) and task_id not in self.workers and time.time() >= task.get("retry_after", 0)
            if recover:
                task.update(status="running", error="")
                self._save(task)
        if recover:
            self._launch(task_id, recovery=True)
        return self._public(task)

    async def by_request(self, request_id):
        with self.lock:
            task = next((task for task in self.tasks.values() if task.get("type") == "layers"
                         and task.get("client_request_id") == request_id), None)
        if not task:
            raise HTTPException(404, "未找到此分层任务")
        return await self.get(task["id"])

    async def _read_image(self, url):
        if url.startswith("data:image/"):
            return base64.b64decode(url.split(";base64,", 1)[1], validate=True)
        local = self.storage.resolve(url)
        if local:
            if Path(local).stat().st_size > MAX_BYTES:
                raise InputImageError("图片超过 50 MB，请压缩图片后重新选择。")
            return await asyncio.to_thread(Path(local).read_bytes)
        if not url.startswith(("https://", "http://")):
            raise InputImageError("未找到本地原图文件，请将原图重新导入画布后再拆分。")
        if self.read_remote_image is not None:
            return await asyncio.to_thread(self.read_remote_image, url, max_bytes=MAX_BYTES)
        options = (self.media_client_options or self.client_options)(url)
        # Downloads are safe to retry. Never apply this fallback to a paid POST.
        direct = {key: value for key, value in options.items() if key != "proxy"}
        direct["trust_env"] = False
        async def download(client_options):
            content = bytearray()
            async with httpx.AsyncClient(timeout=httpx.Timeout(20, connect=10), follow_redirects=True,
                                         **client_options) as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    async for chunk in response.aiter_bytes():
                        content.extend(chunk)
                        if len(content) > MAX_BYTES:
                            raise InputImageError("图片超过 50 MB，请压缩图片后重新选择。")
            return bytes(content)
        for attempt, client_options in enumerate((options, direct)):
            try:
                return await asyncio.wait_for(download(client_options), timeout=45)
            except (httpx.TransportError, TimeoutError):
                if attempt:
                    raise
                await asyncio.sleep(.5)

    async def _submit(self, body, headers, *, connection):
        endpoint = connection["submit_url"]
        async with httpx.AsyncClient(timeout=httpx.Timeout(connect=20, read=1800, write=120, pool=20),
                                     **self.client_options(endpoint)) as client:
            response = await client.post(endpoint, headers=headers, json=body)
            response.raise_for_status()
            return response.json()

    async def _poll(self, task):
        upstream_id = task["upstream_task_id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,256}", upstream_id):
            raise ValueError("服务任务编号无效")
        headers = self.credentials()
        deadline = time.monotonic() + 1800
        # Legacy accepted tasks must keep querying the service that received their POST.
        endpoint = task.get("connection", {}).get("task_url", TASK_ENDPOINT) + upstream_id
        async with httpx.AsyncClient(timeout=60, **self.client_options(endpoint)) as client:
            while time.monotonic() < deadline:
                response = await client.get(endpoint, headers=headers)
                response.raise_for_status()
                raw = response.json()
                value = raw.get("data", raw) if isinstance(raw, dict) else None
                status = value.get("status") if isinstance(value, dict) else None
                if status in {"success", "completed"}:
                    return raw
                if status in {"failed", "cancelled"}:
                    raise UpstreamTaskFailed()
                if status not in {"pending", "processing", "submitted", "queued", "running"}:
                    raise ValueError("任务查询返回了无效状态")
                await asyncio.sleep(5)
        raise TimeoutError("等待分层任务结果超时")

    async def _run(self, task_id, recovery=False):
        async with self.semaphore:
            await self._execute(task_id, recovery)

    async def _execute(self, task_id, recovery=False):
        task = self.tasks[task_id]
        stage = "prepare_source"
        try:
            if not recovery:
                if task.get("status") != "queued":
                    return
                self._update(task_id, status="running", phase=stage)
                headers = self.credentials()
                content = await self._read_image(task["params"]["url"])
                content = await asyncio.to_thread(prepare_input_png, content)
                with Image.open(BytesIO(content)) as source:
                    source_size = list(source.size)
                image = "data:image/png;base64," + base64.b64encode(content).decode("ascii")
                body = request_body(task["params"], image)
                self._update(task_id, submission_started=True, source_size=source_size, requested_size=body["size"])
                stage = "submit"
                self._update(task_id, phase=stage)
                raw = await self._submit(body, headers, connection=task.get("connection") or
                                         {"submit_url": ENDPOINT, "task_url": TASK_ENDPOINT})
                # Save the acknowledgement before polling; recovery must never repeat this POST.
                self._update(task_id, submission_response=raw)
                upstream_id = submitted_task_id(raw)
                self._update(task_id, upstream_task_id=upstream_id)
                del content, image, body
            if not task.get("upstream_response"):
                stage = "poll"
                self._update(task_id, phase=stage)
                raw = await self._poll(task)
                self._update(task_id, upstream_response=raw)
            stage = "save_result"
            self._update(task_id, phase=stage)
            result = await self._materialize(task)
            self._update(task_id, status="completed", result={"document": result}, error="", diagnostic=None, retry_after=0)
        except asyncio.CancelledError:
            if task.get("status") == "interrupted":
                self._update(task_id, status="interrupted")
                raise
            accepted = task.get("upstream_response") or task.get("upstream_task_id")
            self._update(task_id, status="recoverable" if accepted else
                         "submission_unknown" if task.get("submission_started") else "failed",
                         error=(RECOVERABLE if task.get("upstream_response") else POLL_RECOVERABLE) if accepted else
                         UNKNOWN if task.get("submission_started") else "任务在提交前停止。")
            raise
        except Exception as exc:
            if isinstance(exc, UpstreamTaskFailed):
                status, message = "failed", "云端分层任务失败或已取消，请检查可用额度与图片内容后重试。"
            elif isinstance(exc, InputImageError) and not task.get("submission_started"):
                status, message = "failed", str(exc)
            elif task.get("upstream_response") is not None and isinstance(exc, ValueError):
                status, message = "failed", "云端返回的图层或位置信息无效，已保留原任务记录。"
            elif task.get("upstream_response") is not None:
                status, message = "recoverable", RECOVERABLE
            elif task.get("upstream_task_id"):
                status, message = "recoverable", POLL_RECOVERABLE
            elif isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code < 500:
                status, message = "failed", "生成服务拒绝了请求，请检查平台配置、权限或可用额度。"
            elif isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)):
                status, message = "failed", ("无法连接生成服务，任务尚未提交。请检查这台电脑的网络或代理设置。"
                                             if stage == "submit" else "无法下载原图，请检查这台电脑的网络后重新导入图片。")
            elif isinstance(exc, PermissionError) and not task.get("submission_started"):
                status, message = "failed", "无法读取本地原图，请检查素材目录的读取权限后重试。"
            elif task.get("submission_started") and not isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout)):
                status, message = "submission_unknown", UNKNOWN
            else:
                status, message = "failed", "未能提交分层任务，请检查图片文件、网络与平台配置。"
            # Keep support evidence without exposing keys, signed URLs or raw response text.
            diagnostic = {"stage": stage, "exception": type(exc).__name__}
            if isinstance(exc, httpx.HTTPStatusError):
                diagnostic["http_status"] = exc.response.status_code
            self._update(task_id, status=status, error=message, diagnostic=diagnostic,
                         retry_after=time.time() + 15 if status == "recoverable" else 0)

    @durable_media_write
    def _write_png(self, path, image):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(path.name + ".part")
        try:
            image.save(temporary, format="PNG")
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)
        self.storage.invalidate()

    async def _materialize(self, task):
        raw = task.get("upstream_response")
        items = response_layers(raw)
        if not isinstance(items, list) or not 2 <= len(items) <= 17:
            raise ValueError("分层结果缺少底图或图层")
        if any(not isinstance(item, dict) or not isinstance(item.get("z_index"), int) or
               isinstance(item.get("z_index"), bool) or item["z_index"] < 0 or not isinstance(item.get("url"), str)
               for item in items):
            raise ValueError("分层结果格式无效")
        items = sorted(items, key=lambda item: item["z_index"])
        if items[0]["z_index"] != 0 or len({item["z_index"] for item in items}) != len(items):
            raise ValueError("分层结果层序无效")
        root = self.storage.directory("output") / "canvas-layers" / task["id"]
        saved = dict(task.get("saved_assets") or {})
        self._update(task["id"], progress={"completed": 0, "total": len(items)})
        layers = []
        composite = None
        for index, item in enumerate(items):
            raw_path = root / f"original-{index}.png"
            image = None
            saved_url = saved.get(str(index))
            if saved_url:
                path = self.storage.resolve(saved_url)
                if path:
                    image = await asyncio.to_thread(image_from_bytes, await asyncio.to_thread(Path(path).read_bytes))
            if image is None:
                image = await asyncio.to_thread(image_from_bytes, await self._read_image(item["url"]), index > 0)
                await asyncio.to_thread(self._write_png, raw_path, image)
                saved[str(index)] = self.storage.url_for_path(raw_path)
                self._update(task["id"], saved_assets=saved)
            if index == 0:
                base_width, base_height = image.size
                width, height = task.get("source_size", image.size)
                composite = Image.new("RGBA", (width, height))
                left, top, layer_width, layer_height = 0, 0, width, height
            else:
                left, top, layer_width, layer_height = layer_box(item, base_width, base_height)
                if (width, height) != (base_width, base_height):
                    right = min(width, round((left + layer_width) * width / base_width))
                    bottom = min(height, round((top + layer_height) * height / base_height))
                    left = min(width - 1, round(left * width / base_width))
                    top = min(height - 1, round(top * height / base_height))
                    layer_width, layer_height = max(1, right - left), max(1, bottom - top)
            # Map every layer and its bounds to the same original-image coordinate system.
            if image.size != (layer_width, layer_height):
                image = await asyncio.to_thread(image.resize, (layer_width, layer_height), Image.Resampling.LANCZOS)
            layer_path = root / f"layer-{index}.png"
            await asyncio.to_thread(self._write_png, layer_path, image)
            await asyncio.to_thread(composite.alpha_composite, image, (left, top))
            layers.append({"id": f"{task['id']}-layer-{index}", "name": str(item.get("name") or ("背景" if index == 0 else f"图层 {index}"))[:200],
                           "url": self.storage.url_for_path(layer_path), "width": layer_width, "height": layer_height,
                           "left": left, "top": top, "zIndex": item["z_index"], "visible": True, "opacity": 1})
            self._update(task["id"], materialized_layers=layers, progress={"completed": len(layers), "total": len(items)})
        composite_path = root / "composite.png"
        await asyncio.to_thread(self._write_png, composite_path, composite)
        return {"schemaVersion": 1, "id": task["id"], "width": width, "height": height,
                "sourceUrl": task["params"]["url"], "mode": task["params"]["mode"], "size": task.get("requested_size", "1.5K"),
                "compositeUrl": self.storage.url_for_path(composite_path), "layers": layers}
