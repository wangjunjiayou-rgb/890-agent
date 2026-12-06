"""Exercise the installed canvas service in a clean profile, including a restart."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import queue
import secrets
import subprocess
import tempfile
import threading
import urllib.error
import urllib.request

@contextlib.contextmanager
def start(binary, root, identity):
    token = secrets.token_hex(32)
    exe = "codex-app-server.exe" if os.name == "nt" else "codex-app-server"
    env = {**os.environ, "AGENT890_CANVAS_WORKSPACE": str(root),
           "AGENT890_CANVAS_ENGINE": str(binary.parent / "canvas-engine/bin" / exe)}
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
        child.stdin.write(json.dumps({"id": identity, "token": token}) + "\n")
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

def verify(binary):
    with tempfile.TemporaryDirectory(prefix="890-canvas-") as directory:
        root = Path(directory)
        identity = secrets.token_hex(16)
        (root / ".890-canvas-id").write_text(identity, encoding="utf8")
        with start(binary, root, identity) as api:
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
        with start(binary, root, identity) as api:
            assert api(asset, raw=True) == image
            for canvas in (smart, classic):
                if api("/api/canvases/" + canvas)["canvas"]["nodes"][0]["data"]["url"] != asset:
                    raise RuntimeError("Saved canvas could not be reopened")
            status = api("/api/local-agent/status")
            if chat != api(f"/api/local-agent/smart-canvases/{smart}/conversation", {}, status["token"])["id"]:
                raise RuntimeError("Saved canvas conversation changed after restart")
    print("Verified both canvas types, native engine, conversation and project persistence.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    verify(parser.parse_args().binary.resolve())

