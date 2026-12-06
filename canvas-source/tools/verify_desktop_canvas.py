"""Exercise the installed canvas service in a clean profile, including a restart."""
import argparse
import contextlib
import json
import os
import platform
from pathlib import Path
import queue
import secrets
import subprocess
import tempfile
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import urllib.error
import urllib.request

@contextlib.contextmanager
def start(binary, root, identity, gateway=None):
    token = secrets.token_hex(32)
    target = "win32-x64" if os.name == "nt" else "darwin-" + ("arm64" if platform.machine() == "arm64" else "x64")
    exe = "codex.exe" if os.name == "nt" else "codex"
    engine = binary.parent.parent / "agent890-engine" / target / "bin" / exe
    env = {**os.environ, "AGENT890_CANVAS_WORKSPACE": str(root),
           "AGENT890_DESKTOP_AGENT": os.environ.get("AGENT890_DESKTOP_AGENT", str(engine))}
    settings = {"id": identity, "token": token}
    if gateway:
        env["AGENT890_CANVAS_GATEWAY"], settings["gatewayToken"] = gateway
    child = subprocess.Popen([str(binary)], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, encoding="utf8", errors="replace")
    ready = queue.Queue()
    def collect():
        for line in child.stdout:
            if line.startswith("890-CANVAS "):
                ready.put(int(line.split()[1]))
        ready.put(None)
    threading.Thread(target=collect, daemon=True).start()
    try:
        child.stdin.write(json.dumps(settings) + "\n")
        child.stdin.flush()
        port = ready.get(timeout=90)
        if not port:
            raise RuntimeError("Installed canvas service exited before startup")
        origin = f"http://127.0.0.1:{port}"
        def request(path, body=None, agent_token=None, *, method=None, encoded=None, content_type=None, raw=False):
            headers = {"X-890-Canvas": token, "Origin": origin}
            if agent_token:
                headers["X-Local-Agent-Token"] = agent_token
            if body is not None:
                headers["Content-Type"] = "application/json"
                encoded = json.dumps(body).encode()
            if content_type:
                headers["Content-Type"] = content_type
            req = urllib.request.Request(origin + path, encoded, headers, method=method)
            with urllib.request.urlopen(req, timeout=45) as response:
                return response.read() if raw else json.load(response)
        yield request
    finally:
        child.stdin.close()
        try:
            child.wait(timeout=20)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
            raise RuntimeError("Installed canvas service did not shut down cleanly")

@contextlib.contextmanager
def test_model():
    from local_agent.chat_completions_adapter import iter_responses_sse

    key = secrets.token_hex(32)
    received = threading.Event()
    class Model(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            if self.path != "/v1/responses" or self.headers.get("Authorization") != "Bearer " + key:
                self.send_error(403)
                return
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if request.get("model") != "gpt-6-luna":
                self.send_error(400)
                return
            body = b"".join(iter_responses_sse({
                "id": "resp_canvas_test", "object": "response", "created_at": int(time.time()),
                "model": request["model"], "status": "completed", "output": [{
                    "id": "msg_canvas_test", "type": "message", "role": "assistant", "status": "completed",
                    "content": [{"type": "output_text", "text": "Canvas ready", "annotations": []}],
                }],
            }))
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            received.set()

    with ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
        threading.Thread(target=model.serve_forever, daemon=True).start()
        try:
            yield (f"http://127.0.0.1:{model.server_port}/v1", key), received
        finally:
            model.shutdown()


def verify_agent_turn(api, chat, agent_token, received):
    receipt = api("/api/local-agent/tasks", {
        "message": "Confirm the canvas is ready.", "conversation_id": chat,
        "idempotency_key": str(uuid.uuid4()), "execution_mode": "execute",
        "model": "gpt-6-luna", "reasoning_effort": "high", "canvas_generation_mode": "manual",
    }, agent_token)
    path = "/api/local-agent/tasks/" + receipt["task"]["id"]
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        status = api(path, agent_token=agent_token)["task"]["status"]
        if status in {"completed", "succeeded"} and received.is_set():
            return
        if status in {"failed", "cancelled", "interrupted", "error"}:
            raise RuntimeError(f"Smart canvas agent turn ended with {status}")
        time.sleep(0.5)
    raise RuntimeError("Smart canvas agent did not finish the local model turn")


def verify(binary):
    with tempfile.TemporaryDirectory(prefix="890-canvas-") as directory:
        root = Path(directory)
        identity = secrets.token_hex(16)
        (root / ".890-canvas-id").write_text(identity, encoding="utf8")
        with test_model() as (gateway, received), start(binary, root, identity, gateway) as api:
            smart = api("/api/smart-canvas/projects", {"name": "验收智能画布"})["canvas"]["id"]
            classic = api("/api/canvases", {"title": "验收普通画布", "kind": "classic"})["canvas"]["id"]
            status = api("/api/local-agent/status")
            if not status.get("available"):
                raise RuntimeError("Packaged canvas engine unavailable")
            chat = api(f"/api/local-agent/smart-canvases/{smart}/conversation", {}, status["token"])["id"]
            # A small SVG-free, valid one-pixel PNG verifies the same upload route as the editor.
            import base64
            image = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQcMAAAAASUVORK5CYII=")
            upload = (b'--canvas-qa\r\nContent-Disposition: form-data; name="files"; filename="qa.png"\r\n'
                      b'Content-Type: image/png\r\n\r\n' + image + b'\r\n--canvas-qa--\r\n')
            asset = api("/api/ai/upload", encoded=upload, content_type="multipart/form-data; boundary=canvas-qa")["files"][0]["url"]
            assert api("/api/chat/skills?canvas=true")["skills"]
            for canvas in (smart, classic):
                path = "/api/canvases/" + canvas
                saved = api(path)["canvas"]
                api(path, {"title": saved["title"], "nodes": [{"id": "qa-reference", "type": "image", "data": {"url": asset}}],
                           "client_id": "qa", "base_updated_at": saved["updated_at"]}, method="PUT")
            verify_agent_turn(api, chat, status["token"], received)
        with start(binary, root, identity) as api:
            assert api(asset, raw=True) == image
            for canvas in (smart, classic):
                if api("/api/canvases/" + canvas)["canvas"]["nodes"][0]["data"]["url"] != asset:
                    raise RuntimeError("Saved canvas could not be reopened")
            status = api("/api/local-agent/status")
            if chat != api(f"/api/local-agent/smart-canvases/{smart}/conversation", {}, status["token"])["id"]:
                raise RuntimeError("Saved canvas conversation changed after restart")
    print("Verified both canvas types, reference upload, agent task completion and project persistence.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    verify(parser.parse_args().binary.resolve())

