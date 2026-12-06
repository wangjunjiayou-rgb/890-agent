"""Bounded browser attachment imports; uploaded folders are managed copies."""
from __future__ import annotations

import asyncio
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import stat
import uuid
from urllib.parse import quote

from fastapi import HTTPException
from python_multipart.exceptions import MultipartParseError
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_TOTAL_BYTES = 200 * 1024 * 1024
MAX_FILES = 1000
MAX_DIRECTORIES = 1000
MAX_ROOTS = 20
MAX_MANIFEST_BYTES = 1024 * 1024
_RESERVED = re.compile(r"^(CON|CONIN\$|CONOUT\$|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)", re.I)
_MEDIA = {
    "image": {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif"},
    "video": {".mp4", ".webm", ".mov", ".m4v", ".flv"},
    "audio": {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"},
}


class UploadLimitError(MultiPartException):
    pass


class AttachmentParser(MultiPartParser):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.total_bytes = 0
        self.part_bytes = 0
        self.finished = False

    def on_part_begin(self):
        super().on_part_begin()
        self.part_bytes = 0

    def on_part_data(self, data, start, end):
        if self._current_part.file is not None:
            self.part_bytes += end - start
            self.total_bytes += end - start
            if self.part_bytes > MAX_FILE_BYTES:
                raise UploadLimitError("单个附件不能超过 50 MB。")
            if self.total_bytes > MAX_TOTAL_BYTES:
                raise UploadLimitError("一次上传的附件总大小不能超过 200 MB。")
        super().on_part_data(data, start, end)

    def on_end(self):
        self.finished = True


def _path(value):
    if not isinstance(value, str) or not value or len(value) > 1024:
        raise ValueError("附件路径无效或过长。")
    parts = value.split("/")
    if len(parts) > 32 or any(
        not part or part in {".", ".."} or len(part) > 255 or part.endswith((" ", "."))
        or re.search(r'[<>:"\\|?*\x00-\x1f\x7f]', part) or _RESERVED.match(part)
        for part in parts
    ):
        raise ValueError("附件名称包含不支持的路径或字符，请重命名后重试。")
    return value


def validate_manifest(raw, uploads):
    try:
        manifest = json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError("附件目录信息无效，请重新拖入。") from None
    if not isinstance(manifest, dict) or set(manifest) - {"files", "directories", "appshot"}:
        raise ValueError("附件目录信息无效，请重新拖入。")
    files, directories = manifest.get("files", []), manifest.get("directories", [])
    if not isinstance(files, list) or not isinstance(directories, list) or len(files) != len(uploads):
        raise ValueError("附件数量与目录信息不一致，请重新拖入。")
    if len(files) > MAX_FILES or len(directories) > MAX_DIRECTORIES:
        raise HTTPException(413, "一次最多上传 1000 个文件和 1000 个文件夹。")
    paths, entries, roots = [], {}, {}

    def add(path, kind):
        key = path.casefold()
        previous = entries.get(key)
        if previous and (previous != (path, kind) or kind == "file"):
            raise ValueError("附件中存在同名文件或文件夹冲突，请分开上传或重命名。")
        entries[key] = (path, kind)

    for item in files:
        if not isinstance(item, dict) or set(item) != {"path"}:
            raise ValueError("附件目录信息无效，请重新拖入。")
        path = _path(item["path"])
        paths.append(path)
        add(path, "file")
    for item in directories:
        add(_path(item), "directory")
    for path, _ in list(entries.values()):
        parts = path.split("/")
        for index in range(1, len(parts)):
            add("/".join(parts[:index]), "directory")
    for path, kind in entries.values():
        if "/" not in path:
            roots[path] = kind
    if not roots:
        raise ValueError("没有可添加的文件或文件夹。")
    if len(roots) > MAX_ROOTS:
        raise HTTPException(413, "一次最多添加 20 个文件或文件夹。")
    all_directories = [path for path, kind in entries.values() if kind == "directory"]
    if len(all_directories) > MAX_DIRECTORIES:
        raise HTTPException(413, "一次最多上传 1000 个文件夹（含子文件夹）。")
    appshot = None
    if 'appshot' in manifest:
        from .appshot_attachment import AppshotMetadata
        try:
            appshot = AppshotMetadata.model_validate(manifest['appshot']).model_dump(exclude_none=True)
        except ValueError:
            raise ValueError('应用快照描述无效，请重新添加。') from None
        if paths != [appshot['imageName']] or all_directories or not paths[0].lower().endswith('.png'):
            raise ValueError('应用快照和图片附件不匹配，请重新添加。')
    return paths, all_directories, roots, appshot


def _linked(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def _save(namespace, paths, directories, roots, uploads, receipt_dir=None, appshot=None):
    input_root = Path(namespace["output_path_for"]("", "input")).resolve()
    container = input_root / "agent_attachments"
    container.mkdir(exist_ok=True)
    if _linked(container) or not container.is_dir():
        raise ValueError("附件存储目录不可用，请检查本地素材存储设置。")
    batch_id = uuid.uuid4().hex
    staging, destination = container / (".upload-" + batch_id), container / batch_id
    staging.mkdir()
    receipts = []
    try:
        for path in directories:
            (staging / path).mkdir(parents=True, exist_ok=True)
        for path, upload in zip(paths, uploads):
            target = staging / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as handle:
                shutil.copyfileobj(upload.file, handle, 1024 * 1024)
        files, attachments = [], []
        for path, kind in roots.items():
            if kind == "directory":
                attachments.append({"name": path, "kind": "directory", "path": str(destination / path)})
                continue
            upload = uploads[paths.index(path)]
            ext = Path(path).suffix.lower()
            media_kind = next((name for name, extensions in _MEDIA.items() if ext in extensions), "file")
            files.append({"name": path, "kind": media_kind,
                          "mime": mimetypes.guess_type(path)[0] or upload.content_type or "application/octet-stream",
                          "url": namespace["output_url_for"](f"agent_attachments/{batch_id}/{quote(path)}", "input")})
            if appshot:
                with (staging / path).open('rb') as image:
                    if image.read(8) != b'\x89PNG\r\n\x1a\n':
                        raise ValueError('无法读取应用快照图片。')
                files[-1]['appshot'] = appshot
            if receipt_dir is not None:
                from .artifact_access import file_identity
                from tools.workspace_state import atomic_json
                with (staging / path).open('rb') as file:
                    checksum=hashlib.sha256()
                    for part in iter(lambda:file.read(1024*1024),b''):
                        checksum.update(part)
                    digest=checksum.hexdigest()
                    identity = file_identity(os.fstat(file.fileno()))
                token = uuid.uuid4().hex
                files[-1]['attachment_id'] = token
                receipt = receipt_dir / (token + '.json')
                atomic_json(receipt,dict(batch=batch_id,sha256=digest,identity=identity,ref=files[-1]))
                receipts.append(receipt)
        os.replace(staging, destination)
        return {"files": files, "attachments": attachments}
    except BaseException:
        # This uniquely created staging directory is never a user-selected path.
        shutil.rmtree(staging, ignore_errors=True)
        for receipt in receipts:
            receipt.unlink(missing_ok=True)
        raise


async def upload_attachments(request, namespace, *, receipt_dir=None):
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise HTTPException(400, "请使用文件上传方式添加附件。")
    request_limit = MAX_TOTAL_BYTES + 2 * MAX_MANIFEST_BYTES
    length = request.headers.get("content-length", "")
    if length:
        if not length.isdigit():
            raise HTTPException(400, "附件上传长度无效。")
        if int(length) > request_limit:
            raise HTTPException(413, "一次上传的附件总大小不能超过 200 MB。")

    async def bounded_stream():
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > request_limit:
                raise UploadLimitError("一次上传的附件总大小不能超过 200 MB。")
            yield chunk

    parser = AttachmentParser(request.headers, bounded_stream(), max_files=MAX_FILES,
                              max_fields=1, max_part_size=MAX_MANIFEST_BYTES)
    try:
        form = await parser.parse()
        if not parser.finished:
            raise ValueError("附件上传中断，请重新拖入。")
        if any(key not in {"manifest", "files"} for key, _ in form.multi_items()):
            raise ValueError("附件上传参数无效。")
        manifests, uploads = form.getlist("manifest"), form.getlist("files")
        if len(manifests) != 1 or not isinstance(manifests[0], str) or not all(isinstance(item, UploadFile) for item in uploads):
            raise ValueError("附件目录信息无效，请重新拖入。")
        paths, directories, roots, appshot = validate_manifest(manifests[0], uploads)
        if receipt_dir is not None and directories:
            raise ValueError('WSL 聊天请逐个添加文件。')
        options = {'receipt_dir':receipt_dir} if receipt_dir is not None else {}
        if appshot:
            options['appshot'] = appshot
        saving = asyncio.create_task(asyncio.to_thread(_save, namespace, paths, directories, roots, uploads, **options))
        try:
            return await asyncio.shield(saving)
        except asyncio.CancelledError:
            # Keep the spooled files open until the atomic save has finished.
            await saving
            raise
    except UploadLimitError as error:
        raise HTTPException(413, error.message) from None
    except MultiPartException:
        if parser._current_files > MAX_FILES:
            raise HTTPException(413, "一次最多上传 1000 个文件。") from None
        raise HTTPException(400, "附件上传格式无效或文件数量过多，请重新选择。") from None
    except MultipartParseError:
        raise HTTPException(400, "附件上传格式无效，请重新选择。") from None
    finally:
        for handle in parser._files_to_close_on_error:
            handle.close()
