"""Import a local song into Flow Music and recover its vocal and accompaniment tracks."""
import asyncio
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from time import time
from typing import Literal
from uuid import UUID
import zipfile

import httpx
from fastapi import HTTPException
from pydantic import BaseModel

from tools.smart_canvas_timeline import media_tool, probe_media
from tools.workspace_state import atomic_json


class StemRequest(BaseModel):
    source: str
    client_request_id: UUID
    engine: Literal["demucs"] = "demucs"


def demucs_runtime(data_dir):
    config = Path(data_dir) / "runtime" / "demucs.json"
    command = shutil.which("demucs")
    cache = Path(os.environ.get("TORCH_HOME") or Path.home() / ".cache" / "torch")
    if config.is_file():
        try:
            settings = json.loads(config.read_bytes())
            python = Path(settings["python"])
            cache = Path(settings["torch_home"])
            if not python.is_absolute() or not python.is_file() or not cache.is_absolute():
                return None
            command = [str(python), "-B", "-m", "demucs.separate"]
        except (ValueError, TypeError, KeyError, OSError):
            return None
    elif command:
        command = [command]
    weights = ("f7e0c4bc-ba3fe64a", "d12395a8-e57c48e6", "92cfc3b6-ef3bcb9c", "04573f0d-f3cf25b2")
    if command and all((cache / "hub" / "checkpoints" / (w + ".th")).is_file() for w in weights):
        return command, cache
    return None


def save_pair(tracks, key, source_duration, destination, output_url):
    if set(tracks) != {"vocal", "instrumental"}:
        raise ValueError("未取得可辨认的人声和伴奏两轨")
    urls = []
    for local in tracks.values():
        info = probe_media(str(local))
        duration = float(info["format"]["duration"])
        if not any(s["codec_type"] == "audio" for s in info["streams"]) or abs(duration - source_duration) > max(2, source_duration * .03):
            raise ValueError("分轨时长与原音频不符")
    for tag in ("vocal", "instrumental"):
        local = tracks[tag]
        name = f"canvas_stems_{key}_{tag}{local.suffix.lower()}"
        target = Path(destination(name, "output"))
        partial = target.with_suffix(".part")
        shutil.copyfile(local, partial)
        os.replace(partial, target)
        urls.append(output_url(name, "output"))
    return {"audios": urls}


def separate_locally(runtime,source,directory,key,duration,destination,output_url):
    command,cache=runtime
    env={**os.environ,"TORCH_HOME":str(cache),"OMP_NUM_THREADS":"4","MKL_NUM_THREADS":"4","PYTHONIOENCODING":"utf-8"}
    ffmpeg=shutil.which(media_tool("ffmpeg"))
    if ffmpeg:env["PATH"]=str(Path(ffmpeg).parent)+os.pathsep+env.get("PATH","")
    subprocess.run([*command,"-n","htdemucs_ft","-d","cpu","--shifts","0","--two-stems","vocals",
                    "--filename","{stem}.{ext}","-o",str(directory),str(source)],env=env,cwd=directory,check=True,
                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    extracted=directory/"htdemucs_ft"
    return save_pair({"vocal":extracted/"vocals.wav","instrumental":extracted/"no_vocals.wav"},key,duration,destination,output_url)


def video_audio_input(source, key, destination, output_url):
    name = f"canvas_stems_{key}_input.mp3"
    target = Path(destination(name, "output"))
    if not target.is_file():
        with tempfile.TemporaryDirectory(dir=target.parent) as folder:
            encoded = Path(folder) / name
            subprocess.run([media_tool("ffmpeg"), "-nostdin", "-v", "error", "-protocol_whitelist", "file",
                            "-i", str(source), "-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-b:a", "192k",
                            str(encoded)], check=True, timeout=300, capture_output=True,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            os.replace(encoded, target)
    return output_url(name, "output")


def save_tracks(archive, directory, key, source_duration, destination, output_url):
    tracks = {}
    with zipfile.ZipFile(archive) as bundle:
        for item in bundle.infolist():
            filename = Path(item.filename)
            if filename.suffix.lower() not in {".mp3", ".wav", ".flac", ".m4a", ".ogg"} or "__MACOSX" in filename.parts:
                continue
            name = re.sub(r"[_\-]+", " ", filename.stem.lower())
            if any(label in name for label in ("instrumental", "accompaniment", "no vocal", "伴奏", "music only")):
                tag = "instrumental"
            elif "vocal" in name or "人声" in name:
                tag = "vocal"
            else:
                continue
            if tag in tracks or not 0 < item.file_size <= 256*1024*1024:
                raise ValueError("分轨包的音轨数量或大小异常")
            out = f"canvas_stems_{key}_{tag}{filename.suffix.lower()}"
            local = directory / out
            with bundle.open(item) as src, local.open("wb") as dst:
                shutil.copyfileobj(src, dst)
            tracks[tag] = local
    return save_pair(tracks,key,source_duration,destination,output_url)


def register(app,data_dir,runtime,upload,resolve,destination,output_url):
    root = Path(data_dir) / "smart_canvas_stems"
    root.mkdir(parents=True,exist_ok=True)
    workers = {}
    local_slot=asyncio.Semaphore(1)

    @app.get("/api/canvas-stem-tools")
    def available():
        return {"demucs":bool(demucs_runtime(data_dir))}

    def store(task):
        if task["status"] in {"failed", "succeeded"}:
            task.pop("delayed", None)
        atomic_json(str(root/(task["id"]+".json")),task)

    def read(key):
        file = root/(str(key)+".json")
        if not file.is_file():
            raise HTTPException(404,"未找到分轨任务")
        return json.loads(file.read_bytes())

    async def advance(task):
        key = task["id"]
        try:
            audio_source = task["source"]
            if task.get("video_input") and task["stage"] == "local":
                audio_source = await asyncio.to_thread(video_audio_input, resolve(task["source"]), key, destination, output_url)
                task["duration"] = float(probe_media(str(resolve(audio_source)))["format"]["duration"])
            if task["stage"]=="local":
                installed=demucs_runtime(data_dir)
                if not installed:raise ValueError("本地 Demucs 或 htdemucs_ft 权重已不可用")
                async with local_slot:
                    with tempfile.TemporaryDirectory() as folder:
                        result=await asyncio.to_thread(separate_locally,installed,resolve(audio_source),Path(folder),key,task["duration"],destination,output_url)
                task.update(status="succeeded",result=result);store(task);return
            provider,secret = runtime.workbench_provider()
            api = runtime.music_root(provider)
            headers = {"Authorization":"Bearer "+secret}
            async with httpx.AsyncClient(timeout=120) as client:
                task["last_checked_at"] = time()
                response = await client.get(api+"/tasks/"+task["upstream"],headers=headers)
                if response.status_code in (400, 404, 410):
                    try:
                        error = response.json().get("error") or {}
                    except (ValueError, AttributeError):
                        error = {}
                    if isinstance(error, dict) and (
                        error.get("code") in {"task_not_found", "task_expired"}
                        or str(error.get("message") or "").strip().rstrip(".").lower() == "task not found or has expired"
                    ):
                        task.update(status="failed", error="供应商已找不到该任务或任务已过期")
                        store(task)
                        return
                response.raise_for_status()
                data = response.json()["data"]
                task.pop("error",None)
                if data["status"]=="expired":
                    task.update(status="failed",error="供应商任务已过期")
                elif data["status"] in {"failed","cancelled","canceled"}:
                    task.update(status="failed",error="人声伴奏分轨失败")
                elif data["status"]=="completed":
                    row = data["result"]["music"][0]
                    with tempfile.TemporaryDirectory() as temp:
                        directory = Path(temp)
                        archive = await runtime.materialize_audio(row.get("file_url") or row["url"],directory)
                        result = await asyncio.to_thread(save_tracks,archive,directory,key,task["duration"],destination,output_url)
                        task.update(status="succeeded",result=result)
                else:
                    task["progress"] = int(data.get("progress") or 0)
                    task["upstream_created"] = float(data.get("created") or task.get("upstream_created") or time())
                    task["upstream_estimated_time"] = float(data.get("estimated_time") or task.get("upstream_estimated_time") or 0)
                    threshold = max(30 * 60, 3 * task["upstream_estimated_time"])
                    task["delayed"] = data["status"] == "processing" and time() - task["upstream_created"] >= threshold
        except (httpx.HTTPError, HTTPException) as exc:
            if isinstance(exc,HTTPException) and exc.status_code < 500:
                task["status"]="failed"
            task["error"] = "分轨服务暂时无法连接" if isinstance(exc,httpx.HTTPError) else str(exc.detail)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            task.update(status="failed",error="无法处理音轨，请检查素材中的声音、FFmpeg 或本地分轨环境")
        except (ValueError, KeyError,IndexError,OSError,zipfile.BadZipFile) as exc:
            if task["status"]!="submission_unknown":
                task["status"]="failed"
            task["error"] = str(exc) if isinstance(exc,ValueError) else "分轨服务返回了无法读取的任务或媒体"
        store(task)

    def start(task):
        # Only poll a separation the supplier already accepted; an old import must never submit a new cloud job.
        if task["status"] == "running" and task.get("engine", "flow") == "flow" and (
                task["stage"] != "separate" or not task.get("upstream")):
            task.update(status="failed", error="云端分轨已下架，可从来源素材重新选择本地分轨。")
            store(task)
            return
        key = task["id"]
        interval = 60 if task.get("delayed") else 4
        if key not in workers and task["status"]=="running" and time() >= task.get("last_checked_at",0) + interval:
            job=asyncio.create_task(advance(task));workers[key]=job
            job.add_done_callback(lambda _:workers.pop(key,None))

    @app.post("/api/canvas-stem-tasks")
    async def create(payload: StemRequest):
        key = str(payload.client_request_id)
        if (root/(key+".json")).exists():
            task=read(key)
            if task["source"]!=payload.source or task.get("engine","flow")!=payload.engine:
                raise HTTPException(409,"此任务标识已用于其他音频或分离方式")
        else:
            local = resolve(payload.source)
            suffix = Path(local).suffix.lower() if local else ""
            video_input = suffix in {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
            if not local or (not video_input and suffix not in {".mp3",".wav"}):
                raise HTTPException(422,"请选择已保存在工作区的 MP3、WAV 或含音轨的视频")
            if not demucs_runtime(data_dir):
                raise HTTPException(422,"本机未配置可用的 Demucs 和 htdemucs_ft 权重")
            info = probe_media(str(local))
            if not any(s["codec_type"]=="audio" for s in info.get("streams",[])):
                raise HTTPException(422,"文件中没有可分离的音轨")
            duration = float(info.get("format",{}).get("duration") or 0)
            if duration<=0:raise HTTPException(422,"无法读取音频时长")
            task={"id":key,"source":payload.source,"duration":duration,"stage":"local","status":"running","engine":payload.engine}
            if video_input:task["video_input"] = True
            store(task)
        start(task)
        return {"task_id":key}

    @app.get("/api/canvas-stem-tasks/{key}")
    @app.get("/api/canvas-stem-tasks/by-request/{key}")
    async def status(key: UUID):
        task=read(key);start(task)
        if task["status"]=="submission_unknown" and str(key) in workers:
            task["status"]="submitting"
        if task.get("engine", "flow") == "flow":
            task["delayed"] = bool(task.get("delayed") and task["status"] == "running")
            task["poll_after_seconds"] = 60 if task["delayed"] else 4
        return task
