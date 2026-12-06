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
        def request(path, body=None, agent_token=None):
            headers = {"X-890-Canvas": token, "Origin": origin}
            if agent_token:
                headers["X-Local-Agent-Token"] = agent_token
            if body is not None:
                headers["Content-Type"] = "application/json"
            req = urllib.request.Request(origin + path, None if body is None else json.dumps(body).encode(), headers)
            with urllib.request.urlopen(req, timeout=45) as response:
                return json.load(response)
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
        with start(binary, root, identity) as api:
            for canvas in (smart, classic):
                if canvas not in json.dumps(api("/api/canvases/" + canvas)):
                    raise RuntimeError("Saved canvas could not be reopened")
            status = api("/api/local-agent/status")
            if chat != api(f"/api/local-agent/smart-canvases/{smart}/conversation", {}, status["token"])["id"]:
                raise RuntimeError("Saved canvas conversation changed after restart")
    print("Verified both canvas types, native engine, conversation and project persistence.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    verify(parser.parse_args().binary.resolve())

