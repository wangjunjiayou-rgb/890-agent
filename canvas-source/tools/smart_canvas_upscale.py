"""PicWish upscaling for image nodes. Persist the provider receipt before polling."""
import asyncio
import json
from pathlib import Path
from typing import Literal
from uuid import UUID

import httpx
from fastapi import HTTPException
from PIL import Image
from pydantic import BaseModel, Field

from tools.workspace_state import atomic_json


class UpscaleRequest(BaseModel):
    client_request_id: UUID
    source: str = Field(min_length=1, max_length=8192)
    scale: Literal[1, 2, 4, 6] = 2
    mode: Literal["clean", "photo", "art", "ultra", "text"] = "clean"


def provider_options(inputs):
    mode = inputs.get("mode", "clean")
    if mode in {"ultra", "text"}:
        return "scale-pro", {"type": "2" if mode == "text" else "0"}
    if mode in {"photo", "art"}:
        return "advanced-scale", {"style": mode, "scale_factor": "1" if inputs["scale"] <= 2 else "2",
                                  "noise": "2" if mode == "photo" else "0"}
    return "scale", {"type": "clean", "scale_factor": str(min(inputs["scale"], 4))}


def delivered_image(runtime, task, enhanced_url):
    """Keep the provider's enhanced result and fulfill the chosen output dimensions."""
    def oriented_size(path):
        with Image.open(path) as image:
            width, height = image.size
            return (height, width) if image.getexif().get(274, 1) in (5, 6, 7, 8) else (width, height)

    source_size = task.get("source_size") or oriented_size(runtime["output_file_from_url"](task["input"]["source"]))
    scale = task["input"]["scale"]
    wanted = tuple(edge * scale for edge in source_size)
    path = runtime["output_file_from_url"](enhanced_url)
    received = oriented_size(path)
    adjusted = received != wanted
    output = enhanced_url
    if adjusted:
        filename = f"picwish_hd_{task['id']}_{scale}x{Path(path).suffix}"
        destination = runtime["output_path_for"](filename, "input")
        runtime["resize_image_file_exact"](path, destination, *wanted)
        output = runtime["output_url_for"](filename, "input")
    return {"images": [output], "enhanced_size": received, "size": wanted, "size_adjusted": adjusted}


def register(app, runtime):
    root = Path(runtime["DATA_DIR"]) / "smart_canvas_upscale"
    endpoint = runtime["PICWISH_API_BASE"] + "/api/tasks/visual/"
    workers = {}

    def save(task, **fields):
        task.update(fields)
        atomic_json(str(root / (task["id"] + ".json")), task)

    def read(key):
        path = root / (str(key) + ".json")
        return json.loads(path.read_bytes()) if path.is_file() else None

    def start(key, operation):
        workers[key] = asyncio.create_task(operation)
        workers[key].add_done_callback(lambda _: workers.pop(key, None))

    async def update(task, data):
        if data.get("task_id"):
            save(task, upstream_task_id=str(data["task_id"]), status="running")
        if int(data.get("state") or 0) < 0:
            save(task, status="failed", error=str(data.get("state_detail") or "高清处理失败"))
            return
        remote = runtime["picwish_result_image"](data)
        if remote:
            save(task, status="running", result_url=remote, phase="save_result")
        if task.get("result_url") or task.get("enhanced_url"):
            if not task.get("enhanced_url"):
                url = await asyncio.to_thread(runtime["download_remote_image_to_output"], task["result_url"], "picwish_hd_", "input", False)
                save(task, enhanced_url=url)
            result = await asyncio.to_thread(delivered_image, runtime, task, task["enhanced_url"])
            task.pop("result_url", None)
            save(task, status="succeeded", result=result, error="")
        elif int(data.get("state") or 0) == 1:
            save(task, status="failed", error="高清服务处理结束，但未返回结果图片。")
        elif not task.get("upstream_task_id"):
            save(task, status="submission_unknown", error="高清服务没有返回任务号，请核对原任务")
        elif task["status"] != "running":
            save(task, status="running", error="")

    def interrupted(task):
        confirmed = bool(task.get("upstream_task_id") or task.get("result_url"))
        save(task, status="recoverable" if confirmed else "submission_unknown",
             error="正在重新查询高清任务" if confirmed else "尚未确认高清提交回执，请核对原任务")

    async def poll(task):
        try:
            data = {}
            if not task.get("result_url") and not task.get("enhanced_url"):
                route, _ = provider_options(task["input"])
                response = await runtime["picwish_request"]("GET", endpoint + route + "/" + task["upstream_task_id"],
                    httpx.Timeout(60, connect=20), headers={"X-API-KEY": runtime["picwish_api_key"]()})
                if response.status_code in (404, 410):
                    save(task, status="failed", error="高清服务未找到原任务或回执已过期。")
                    return
                response.raise_for_status()
                payload = response.json()
                if int(payload.get("status") or response.status_code) != 200:
                    interrupted(task)
                    return
                data = payload.get("data") or {}
            await update(task, data)
        except Exception:
            interrupted(task)

    @app.post("/api/canvas-upscale-tasks")
    async def create(payload: UpscaleRequest):
        key = str(payload.client_request_id)
        inputs = payload.model_dump(exclude={"client_request_id"})
        old = read(key)
        if not old:
            raise HTTPException(410, "智能画布图片高清已下架")
        if {"mode": "clean", **old["input"]} != inputs:
            raise HTTPException(409, "相同请求标识的高清参数已变更")
        return {"task_id": key, "status": old["status"]}

    @app.get("/api/canvas-upscale-tasks/by-request/{key}")
    @app.get("/api/canvas-upscale-tasks/{key}")
    async def status(key: UUID):
        key = str(key)
        task = read(key)
        if not task:
            raise HTTPException(404, "未找到原高清任务")
        if key not in workers:
            if task["status"] == "succeeded" and "size" not in task["result"]:
                save(task, enhanced_url=task["result"]["images"][0], status="running", phase="save_result")
            if task["status"] in ("running", "recoverable"):
                start(key, poll(task))
            elif task["status"] == "submitting":
                interrupted(task)
        return {field: value for field, value in task.items() if field != "result_url"}

    return create, status
