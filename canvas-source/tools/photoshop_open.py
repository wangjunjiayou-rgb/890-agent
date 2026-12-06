"""Store generated layer documents and ask the local Photoshop to open them."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import threading
import time
from urllib.parse import urlsplit
import uuid

from fastapi import File, Form, HTTPException, Request, UploadFile
from PIL import Image

from tools.workspace_state import atomic_json, durable_media_write


MAX_PSD_BYTES = 128 * 1024 * 1024
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


def require_local_request(request, *, mutation=False):
    try:
        target = urlsplit(str(request.url))
        origin = request.headers.get("origin", "")
        source = urlsplit(origin)
    except ValueError as error:
        raise HTTPException(403, "请从本机工作台页面操作。") from error
    if (not request.client or request.client.host not in {"127.0.0.1", "::1"}
            or target.hostname not in LOCAL_HOSTS):
        raise HTTPException(403, "请在安装工作台的电脑上使用 Photoshop 打开。")
    if not origin and not mutation:
        return
    if (source.scheme not in {"http", "https"} or source.hostname not in LOCAL_HOSTS
            or source.scheme != target.scheme or source.netloc != target.netloc):
        raise HTTPException(403, "请从本机工作台页面操作。")


def find_photoshop():
    if os.name != "nt":
        return None
    import winreg
    candidates = []
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\Photoshop.exe",
                                    0, winreg.KEY_READ | view) as key:
                    candidates.append(Path(str(winreg.QueryValueEx(key, "")[0]).strip('"')))
            except OSError:
                pass
    for variable in ("ProgramFiles", "ProgramFiles(x86)"):
        if os.environ.get(variable):
            folder = Path(os.environ[variable]) / "Adobe"
            candidates.extend(sorted(folder.glob("Adobe Photoshop*/Photoshop.exe"), reverse=True))
    return next((path for path in candidates if path.name.lower() == "photoshop.exe" and path.is_file()), None)


def validate_psd(path):
    try:
        with open(path, "rb") as stream:
            header = stream.read(26)
        signature, version, reserved, channels, height, width, depth, mode = struct.unpack(">4sH6sHIIHH", header)
        if (signature != b"8BPS" or version != 1 or reserved != b"\0" * 6
                or channels not in {3, 4} or depth != 8 or mode != 3
                or min(width, height) < 1 or max(width, height) > 30000
                or width * height > 32_000_000):
            raise ValueError("unsupported document")
        # Decode the composite as well to catch header-only or truncated output.
        with Image.open(path) as image:
            if image.format != "PSD" or image.size != (width, height):
                raise ValueError("invalid document")
            image.load()
        return width, height
    except (OSError, ValueError, struct.error, Image.DecompressionBombError) as error:
        raise HTTPException(400, "PSD 文件无效或不完整，请重新导出。") from error


def file_digest(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class PhotoshopDocuments:
    def __init__(self, base_dir, output_path_for, output_url_for, detector=find_photoshop, launcher=subprocess.Popen):
        self.index_path = Path(base_dir) / "data" / "canvas_layer_psd.json"
        self.output_path_for = output_path_for
        self.output_url_for = output_url_for
        self.detector = detector
        self.launcher = launcher
        self.lock = threading.Lock()

    def read_index(self):
        if not self.index_path.exists():
            return {}
        try:
            value = json.loads(self.index_path.read_text(encoding="utf-8"))
            if isinstance(value, dict):
                return value
        except (OSError, ValueError):
            pass
        raise HTTPException(500, "PSD 保存记录无法读取，请稍后重试。")

    async def store(self, upload, document_id):
        if not re.fullmatch(r"[\w-]{1,128}", document_id):
            raise HTTPException(400, "图层文档标识无效。")
        temporary = Path(self.output_path_for("layer-psd-" + uuid.uuid4().hex + ".tmp"))
        digest = hashlib.sha256()
        length = 0
        try:
            with temporary.open("wb") as stream:
                while chunk := await upload.read(1024 * 1024):
                    length += len(chunk)
                    if length > MAX_PSD_BYTES:
                        raise HTTPException(413, "PSD 文件超过 128 MB，请减少图层后重试。")
                    digest.update(chunk)
                    stream.write(chunk)
                stream.flush()
                os.fsync(stream.fileno())
            finalizer = asyncio.create_task(asyncio.to_thread(self._finalize, temporary, digest.hexdigest(), document_id, length))
            try:
                return await asyncio.shield(finalizer)
            except asyncio.CancelledError:
                # The worker may still hold the temporary file or be committing the index.
                # Drain it before cleanup; durable_media_write keeps maintenance aware of it.
                await finalizer
                raise
        finally:
            temporary.unlink(missing_ok=True)
            await upload.close()

    @durable_media_write
    def _finalize(self, temporary, artifact_id, document_id, length):
        width, height = validate_psd(temporary)
        filename = "layers-" + artifact_id + ".psd"
        record = {"id": artifact_id, "file": filename, "url": self.output_url_for(filename),
                  "document_id": document_id, "width": width, "height": height,
                  "bytes": length, "created_at": time.time()}
        with self.lock:
            index = self.read_index()
            target = Path(self.output_path_for(filename))
            if target.is_symlink():
                raise HTTPException(409, "PSD 保存位置异常，请检查文件后重新导出。")
            existed = target.exists()
            if not existed or file_digest(target) != artifact_id:
                os.replace(temporary, target)
            index[artifact_id] = record
            try:
                atomic_json(self.index_path, index)
            except Exception:
                if not existed:
                    target.unlink(missing_ok=True)
                raise
        return record

    def open(self, artifact_id):
        if not re.fullmatch(r"[a-f0-9]{64}", artifact_id):
            raise HTTPException(404, "找不到这份 PSD，请重新导出。")
        with self.lock:
            record = self.read_index().get(artifact_id)
        filename = "layers-" + artifact_id + ".psd"
        if not isinstance(record, dict) or record.get("id") != artifact_id or record.get("file") != filename:
            raise HTTPException(404, "找不到这份 PSD，请重新导出。")
        path = Path(self.output_path_for(filename))
        if path.is_symlink() or not path.is_file():
            raise HTTPException(404, "PSD 文件已不存在，请重新导出。")
        if file_digest(path) != artifact_id:
            raise HTTPException(409, "PSD 文件已变化或损坏，请重新导出。")
        validate_psd(path)
        path = path.resolve()
        executable = self.detector()
        if not executable:
            raise HTTPException(409, "未找到 Photoshop。请先安装并启动一次，或下载 PSD 后手动打开。")
        try:
            self.launcher([str(executable), str(path)], shell=False)
        except OSError as error:
            raise HTTPException(500, "无法启动 Photoshop，请下载 PSD 后手动打开。") from error
        return {"status": "requested", "message": "已请求 Photoshop 打开 PSD。"}


def register_photoshop_open(app, base_dir, output_path_for, output_url_for):
    runtime = PhotoshopDocuments(base_dir, output_path_for, output_url_for)

    @app.get("/api/canvas-layer-psd/photoshop")
    async def photoshop_status(request: Request):
        require_local_request(request)
        available = bool(await asyncio.to_thread(runtime.detector))
        return {"available": available}

    @app.post("/api/canvas-layer-psd")
    async def store_layer_psd(request: Request, file: UploadFile = File(...), document_id: str = Form(...)):
        require_local_request(request, mutation=True)
        return await runtime.store(file, document_id)

    @app.post("/api/canvas-layer-psd/{artifact_id}/open-in-photoshop")
    async def open_layer_psd(artifact_id: str, request: Request):
        require_local_request(request, mutation=True)
        return await asyncio.to_thread(runtime.open, artifact_id)

    return runtime
