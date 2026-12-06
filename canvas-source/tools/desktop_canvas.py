"""Local entry point for the canvas window embedded in the 890 desktop client."""
import asyncio
import hmac
import json
import os
from pathlib import Path
import socket
import sys
import threading
import re
import secrets

import uvicorn
from starlette.responses import HTMLResponse, PlainTextResponse

CANVAS_FRAME = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>890 Agent · 智能画布</title><style>html,body,iframe{border:0;margin:0;width:100%;height:100%;display:block}</style></head>
<body><iframe id="frame-canvas" data-890-canvas title="画布" src="/static/smart-canvas-projects.html"></iframe></body></html>"""

def permitted(path, method):
    if path.startswith(("/static/", "/assets/", "/output/")):
        return method in {"GET", "HEAD"}
    name = path.removeprefix("/api/").split("/", 1)[0]
    if path.startswith("/api/") and (name.startswith("canvas-") or name in {
        "canvases", "canvas", "smart-canvas", "asset-library", "media-preview", "upload",
        "conversations", "history", "prompt-libraries", "image-tools", "online-image",
        "image-task-query", "cloud-video", "download-output", "local-assets",
    }):
        return True
    if path in {"/api/config", "/api/models", "/api/local-agent/status", "/api/storage/usage"}:
        return method == "GET"
    if path in {"/api/ai/upload", "/api/ai/upload-base64"}:
        return method == "POST"
    if path == "/api/chat/skills" or path.startswith("/api/chat/skills/"):
        return method == "GET" or (method == "PUT" and path.endswith("/favorite"))
    if path == "/api/local-agent/skills/catalog" or path == "/api/ai-singer-b/media-runtime":
        return method == "GET"
    return path == "/ws/stats" or any(path == p or path.startswith(p + "/") for p in (
        "/api/local-agent/smart-canvases", "/api/local-agent/tasks",
        "/api/local-agent/attachments/upload", "/api/local-agent/select-attachments",
        "/api/workspace/drafts", "/api/workspace/files", "/api/storage/exports",
    ))

class CanvasWindow:
    def __init__(self, app, address, token, root, identity):
        self.app, self.address, self.token = app, address, token.encode("ascii")
        self.marker, self.identity = root / ".890-canvas-id", identity

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        authorized = (
            headers.get(b"host") == self.address.encode("ascii")
            and hmac.compare_digest(headers.get(b"x-890-canvas", b""), self.token)
            and headers.get(b"origin") in (None, ("http://" + self.address).encode("ascii"))
        )
        path, method = scope["path"], scope.get("method", "")
        if authorized and path.startswith("/api/"):
            try:
                available = self.marker.read_text(encoding="utf-8") == self.identity
            except OSError:
                available = False
            if not available:
                return await PlainTextResponse("请重新连接保存画布的磁盘。", status_code=503)(scope, receive, send)
        if authorized and path == "/" and method == "GET":
            return await HTMLResponse(CANVAS_FRAME)(scope, receive, send)
        if authorized and permitted(path, method):
            return await self.app(scope, receive, send)
        if scope["type"] == "websocket":
            return await send({"type": "websocket.close", "code": 1008})
        return await PlainTextResponse("", status_code=404 if authorized else 403)(scope, receive, send)


def serve():
    settings = json.loads(sys.stdin.readline())
    token = settings["token"]
    if len(token) < 32:
        raise ValueError("缺少画布窗口凭据。")
    root = Path(os.environ["AGENT890_CANVAS_WORKSPACE"])
    if (root / ".890-canvas-id").read_text(encoding="utf-8") != settings["id"]:
        raise ValueError("画布所在磁盘已更改。")
    temporary = root / "临时文件"
    temporary.mkdir(exist_ok=True)
    for key in ("TMP", "TEMP", "TMPDIR"):
        os.environ[key] = str(temporary)
    import tempfile
    tempfile.tempdir = str(temporary)
    if settings.get("gatewayToken"):
        gateway = os.environ["AGENT890_CANVAS_GATEWAY"]
        if not re.fullmatch(r"http://127\.0\.0\.1:[1-9][0-9]{0,4}/v1", gateway):
            raise ValueError("画布模型服务地址无效。")
        os.environ["API_PROVIDER_PROMO890_KEY"] = settings["gatewayToken"]
    import main
    main.DESKTOP_CANVAS_SKILLS = {
        row["id"]: {k: v for k, v in row.items() if k != "path"} |
        {"category": "桌面技能", "source": "desktop", "input_mode": "text",
         "instructions": Path(row["path"]).read_text(encoding="utf-8-sig")}
        for row in settings.get("skills", []) if Path(row["path"]).is_file()
    }

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        # Some machines allocate low ephemeral ports that Chromium blocks (e.g. 6697).
        for _ in range(64):
            try:
                sock.bind(("127.0.0.1", 49152 + secrets.randbelow(16384)))
                break
            except OSError:
                continue
        else:
            raise RuntimeError("无法分配画布的本机端口。")
        port = sock.getsockname()[1]
        os.environ["PORT"] = str(port)
        address = "127.0.0.1:" + str(port)
        server = uvicorn.Server(uvicorn.Config(CanvasWindow(main.app, address, token, root, settings["id"]),
            access_log=False, log_level="warning", ws_ping_interval=None, proxy_headers=False))
        def watch_parent():
            sys.stdin.buffer.read()
            server.should_exit = True
        threading.Thread(target=watch_parent, daemon=True).start()
        async def start():
            task = asyncio.create_task(server.serve(sockets=[sock]))
            while not server.started and not task.done():
                await asyncio.sleep(0.05)
            if server.started:
                print("890-CANVAS " + str(port), flush=True)
            await task
        asyncio.run(start())


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    serve()

