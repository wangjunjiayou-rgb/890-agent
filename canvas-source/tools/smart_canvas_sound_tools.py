import asyncio
import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import unquote, urlsplit
from uuid import UUID

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field

from tools.smart_canvas_timeline import media_tool
from tools.workspace_state import atomic_json


_SOURCE = "https://raw.githubusercontent.com/ailia-ai/ailia-models/c208a060b8e4112691d31f93d09811d36448c0bd/audio_processing/audiosep/"
_MODELS = "https://storage.googleapis.com/ailia-models/audiosep/"
_FILES = {
    "audiosep_text.onnx": (_MODELS, 501433356, "f3cb68423900435937ff5c139f1c867ef8d1b0c05e5023c64f3446a24c08d3de"),
    "audiosep_resunet.onnx": (_MODELS, 102583411, "030b1ff2af237e753ed5441c3a11358defaf2a706d7e037af681e4282b0ec179"),
    "tokenizer.json": (_SOURCE+"tokenizer/", 1355863, "847bbeab6174d66a88898f729d52fa8d355fafe1bea101cf960dd404581df70e"),
    "LICENSE.txt": (_SOURCE, 1126, "f38c0f36eebc626636decda302388054a78c0e89af440d3936ba626e0db05ead"),
}
_FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class Extraction(BaseModel):
    client_request_id: UUID
    source: str = Field(min_length=1, max_length=2000)
    prompt: str = Field(min_length=1, max_length=300)


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as inp:
        for block in iter(lambda: inp.read(1024*1024), b""):
            h.update(block)
    return h.hexdigest()


def install(root):
    root.mkdir(parents=True, exist_ok=True)
    for name, (url, size, sha) in _FILES.items():
        final = root / name
        if final.is_file() and final.stat().st_size == size and digest(final) == sha:
            continue
        with tempfile.NamedTemporaryFile(dir=root, suffix=".part", delete=False) as fp:
            partial = Path(fp.name)
        try:
            with httpx.stream("GET", url + name, follow_redirects=True, timeout=90) as reply, partial.open("wb") as out:
                reply.raise_for_status()
                for block in reply.iter_bytes(1024*1024):
                    out.write(block)
            if partial.stat().st_size != size or digest(partial) != sha:
                raise ValueError("下载文件校验失败")
            os.replace(partial, final)
        finally:
            partial.unlink(missing_ok=True)
    packages = root / "packages"
    probe = [sys.executable, "-B", "-c", "import sys;sys.path.insert(0,sys.argv[1]);import numpy,onnxruntime,tokenizers;assert (numpy.__version__,onnxruntime.__version__,tokenizers.__version__)==('1.26.4','1.22.1','0.21.4')", str(packages)]
    if not packages.is_dir() or subprocess.run(probe, capture_output=True, creationflags=_FLAGS).returncode:
        subprocess.run([sys.executable, "-B", "-m", "pip", "install", "--disable-pip-version-check", "--no-input",
                        "--only-binary=:all:", "--no-compile", "--upgrade", "--index-url", "https://pypi.org/simple",
                        "--target", str(packages), "numpy==1.26.4", "onnxruntime==1.22.1", "tokenizers==0.21.4"],
                       check=True, timeout=900, capture_output=True, creationflags=_FLAGS)
        subprocess.run(probe, check=True, capture_output=True, creationflags=_FLAGS)
    (root / "installed").touch()


def register(app, data_dir, runtime, destination, output_url):
    root = Path(data_dir) / "sound-tools" / "audiosep-v1"
    receipts = Path(data_dir) / "sound-extractions"
    receipts.mkdir(parents=True, exist_ok=True)
    installing = None
    problem = ""
    active = {}
    cpu = asyncio.Semaphore(1)

    def ready():
        if not (root / "installed").is_file():
            return False
        models = all((root / n).is_file() and (root / n).stat().st_size == size for n, (_,size,_) in _FILES.items())
        return models and all((root / "packages" / pkg).is_dir() for pkg in ("onnxruntime", "tokenizers", "numpy"))

    def audio_file(url):
        path = runtime.local_file(url)
        if not path and url.startswith(("/static/audio/smart-canvas/", "/static/media/canvas-examples/")):
            directory = Path(__file__).resolve().parents[1] / "static"
            candidate = (directory / unquote(urlsplit(url).path)[8:]).resolve()
            if candidate.is_relative_to(directory) and candidate.is_file():
                path = candidate
        if path and path.suffix.lower() in {".wav", ".mp3", ".flac", ".ogg", ".aac", ".m4a", ".aiff", ".webm"}:
            return path

    @app.get("/api/canvas-sound-tools")
    def status():
        return {"installed": ready(), "installing": installing is not None and not installing.done(), "error": problem}

    @app.post("/api/canvas-sound-tools/install")
    async def install_tool():
        nonlocal installing, problem
        async def run():
            nonlocal problem
            try:
                await asyncio.to_thread(install, root)
            except (httpx.HTTPError, OSError, ValueError, subprocess.SubprocessError) as exc:
                problem = "AudioSep 安装未完成，请检查网络与可用空间后重试（"+type(exc).__name__+"）"
        if not ready() and (installing is None or installing.done()):
            problem = ""
            installing = asyncio.create_task(run())
        return status()

    def start_task(key, task):
        async def run():
            name = f"canvas_sound_{key}.wav"
            try:
                dest = Path(destination(name, "output"))
                async with cpu:
                    source = audio_file(task["input"]["source"])
                    if not source or not source.is_file():
                        raise ValueError("原音频已移除")
                    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
                        partial = Path(temp) / "audio.wav"
                        await asyncio.to_thread(subprocess.run, [sys.executable, "-B", str(Path(__file__).with_name("smart_canvas_audiosep.py")),
                            str(root), str(source), str(partial), task["input"]["prompt"], str(media_tool("ffmpeg"))],
                            check=True, timeout=3600, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=_FLAGS)
                        os.replace(partial, dest)
                task.update(status="succeeded", result={"audios":[output_url(name, "output")]})
            except (OSError, ValueError, subprocess.SubprocessError, HTTPException):
                task.update(status="failed", error="未能提取声源，请检查原音频、FFmpeg 和 AudioSep 模型。")
            finally:
                atomic_json(str(receipts / (key+".json")), task)
                active.pop(key, None)
        active[key] = asyncio.create_task(run())

    @app.get("/api/canvas-sound-extractions/by-request/{request_id}")
    @app.get("/api/canvas-sound-extractions/{request_id}")
    async def read(request_id: UUID):
        key = str(request_id); file = receipts / (key+".json")
        if not file.is_file():
            raise HTTPException(404, "未找到声源提取任务")
        task = json.loads(file.read_bytes())
        if task["status"] == "running" and key not in active:
            start_task(key, task)
        return task

    @app.post("/api/canvas-sound-extractions")
    async def create(body: Extraction):
        if not ready():
            raise HTTPException(409, "请先安装本地 AudioSep")
        key = str(body.client_request_id); file = receipts / (key+".json")
        args = {"source":body.source, "prompt":body.prompt.strip()}
        if file.is_file():
            if json.loads(file.read_bytes())["input"] != args:
                raise HTTPException(409, "此任务号已用于其他声源")
            await read(body.client_request_id)
        else:
            if not args["prompt"] or not audio_file(body.source):
                raise HTTPException(422, "请选择本地音频并填写需要提取的声音")
            task = {"id":key, "input":args, "status":"running", "model":"AudioSep"}
            atomic_json(str(file), task)
            start_task(key, task)
        return {"task_id":key}
