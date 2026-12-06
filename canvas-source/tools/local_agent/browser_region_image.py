"""Exact region-only PNGs in the owning chat's private browser storage."""
import base64
import hashlib
import io
import os
import re
import uuid
from pathlib import Path

from PIL import Image

from .browser_runtime import plain_path
from .mcp import McpError


def _folder(service, conversation):
    if not isinstance(conversation, str) or not 1 <= len(conversation) <= 200:
        raise ValueError("网页截图所属聊天无效。")
    return plain_path(service.directory / "annotation-images" / hashlib.sha256(conversation.encode()).hexdigest())


def _dimensions(raw):
    if len(raw) > 32 * 1024 * 1024:
        raise ValueError("选区截图过大，请缩小范围。")
    try:
        with Image.open(io.BytesIO(raw)) as image:
            width, height = image.size
            if image.format != "PNG" or not (0 < width <= 8192 and 0 < height <= 8192 and width * height <= 8_000_000):
                raise ValueError("网页截图大小无效。")
            image.verify()
    except (OSError, Image.DecompressionBombError) as error:
        raise ValueError("网页截图无法读取。") from error
    return width, height


def read(service, conversation, digest):
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("网页截图标识无效。")
    path = plain_path(_folder(service, conversation) / (digest + ".png"))
    try:
        if path.stat().st_size > 32 * 1024 * 1024:
            raise ValueError("网页截图过大。")
        raw = path.read_bytes()
    except OSError:
        raise ValueError("找不到此聊天的网页截图，请重新框选。") from None
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("网页截图已变化，请重新框选。")
    return raw


def data_url(raw):
    return "data:image/png;base64," + base64.b64encode(raw).decode("ascii")


def for_turn(service, owner, conversation, annotations):
    refs = [a["source"] for a in annotations if a["source"].get("image")]
    if not refs:
        return []
    browser = service.browser(owner)
    items = []
    total_bytes = 0
    for ref in refs:
        if ref["conversation_id"] != conversation:
            raise ValueError("网页截图来自另一聊天，请在当前聊天中重新框选。")
        capture = ref["image"]
        raw = read(browser, conversation, capture["sha256"])
        total_bytes += len(raw)
        if total_bytes > 32 * 1024 * 1024:
            raise ValueError("本次网页截图合计过大，请分批发送。")
        if _dimensions(raw) != (capture["width"], capture["height"]):
            raise ValueError("网页截图尺寸已变化，请重新框选。")
        items.append({"type": "image", "url": data_url(raw)})
    return items


def append_chat_images(service, owner, conversation, annotations, messages):
    images = for_turn(service, owner, conversation, annotations)
    if not images:
        return
    if not messages or messages[-1].get("role") != "user":
        raise ValueError("未找到网页截图所属的用户消息。")
    previous = messages[-1]["content"]
    content = list(previous) if isinstance(previous, list) else [{"type": "text", "text": previous}]
    content.extend({"type": "image_url", "image_url": {"url": item["url"]}} for item in images)
    messages[-1]["content"] = content


def purge(service, owner, conversation):
    from .browser import BrowserService
    browser = getattr(service, "browser_services", {}).get(owner)
    if browser is not None:
        folder = _folder(browser, conversation)
    else:
        base = os.environ.get("LOCALAPPDATA")
        if not base or not Path(base).is_absolute() or not isinstance(getattr(service, "state", None), (str, Path)):
            return
        owner_dir = BrowserService.owner_directory(service.state, owner, base)
        folder = plain_path(owner_dir / "annotation-images" / hashlib.sha256(conversation.encode()).hexdigest())
    try:
        for path in folder.iterdir():
            if re.fullmatch(r"(?:[0-9a-f]{64}\.png|[0-9a-f]{32}\.tmp)", path.name):
                plain_path(path).unlink(missing_ok=True)
        if not any(folder.iterdir()):
            folder.rmdir()
    except FileNotFoundError:
        pass


def capture(session, identifier, source, page):
    if page(session, "capture", identifier).get("state") != "capturing":
        raise ValueError("页面已变化或选区含表单，请重新框选。")
    # The MCP file has a reserved temporary suffix also excluded by artifact collection.
    temporary = plain_path(session.output / (".890-region-" + uuid.uuid4().hex + ".tmp"))
    try:
        reply = session.client.call_tool("browser_take_screenshot", {"target": "#wb-crop-" + identifier, "type": "png",
            "scale": "css", "filename": temporary.name})
        if reply.get("isError") or not temporary.is_file() or temporary.stat().st_size > 32 * 1024 * 1024:
            raise ValueError("该网页的框选截图未完成，请重试。")
        raw = temporary.read_bytes()
    except McpError:
        raise ValueError("该网页的框选截图未完成，请重试。") from None
    finally:
        temporary.unlink(missing_ok=True)
        after = page(session, "release", identifier)
    if after.get("state") != "captured":
        raise ValueError("截图期间页面已变化，请重新框选。")
    width, height = _dimensions(raw)
    if (width,height) != (source["bounds"]["width"],source["bounds"]["height"]):
        raise ValueError("截图尺寸与所选区域不符，请重新框选。")
    folder = _folder(session.service, session.conversation_id)
    folder.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(raw).hexdigest()
    path = plain_path(folder / (digest + ".png"))
    stage = plain_path(folder / (uuid.uuid4().hex + ".tmp"))
    try:
        with stage.open("xb") as file:
            file.write(raw)
        os.replace(stage, path)
    finally:
        stage.unlink(missing_ok=True)
    return {"sha256": digest, "width": width, "height": height}
