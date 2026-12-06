"""Convert a bundled animated effect preview to an accepted video reference."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

from fastapi import HTTPException
from PIL import Image

from tools.smart_canvas_timeline import h264_encoder, media_tool


def effect_reference(effect_id, static_dir, uploads_dir):
    static = Path(static_dir)
    catalog = json.loads((static / "data" / "smart-canvas-effects.json").read_text(encoding="utf-8"))
    item = next((row for row in catalog if row["id"] == effect_id), None)
    if not item:
        raise HTTPException(404, "没有找到此特效")
    source = static / item["url"].removeprefix("/static/")
    stamp = hashlib.sha256(b"reference-640-v1:" + source.read_bytes()).hexdigest()[:24]
    target = Path(uploads_dir) / f"canvas-effect-{stamp}.mp4"
    if not target.is_file():
        binary = media_tool("ffmpeg")
        with tempfile.TemporaryDirectory(dir=uploads_dir) as tmp:
            work = Path(tmp)
            frames = []
            duration_ms = 0
            with Image.open(source) as animation:
                if not getattr(animation, "is_animated", False):
                    raise HTTPException(422, "该素材没有动态画面")
                for index in range(animation.n_frames):
                    animation.seek(index)
                    name = f"{index}.png"
                    animation.convert("RGB").resize((640, 640), Image.Resampling.LANCZOS).save(work / name)
                    ms = max(1, int(animation.info.get("duration") or 40))
                    frames.extend((f"file '{name}'", f"duration {ms / 1000:.3f}"))
                    duration_ms += ms
                    if duration_ms >= 15000:
                        break
            frames.append(f"file '{name}'")
            (work / "frames.txt").write_text("\n".join(frames), encoding="ascii")
            encoded = work / "reference.mp4"
            duration = min(15, max(2, duration_ms / 1000))
            args = [binary, "-v", "error", "-f", "concat", "-safe", "1", "-i", "frames.txt",
                    "-t", f"{duration:.3f}", "-an", "-vf", "fps=25,tpad=stop_mode=clone:stop_duration=2",
                    *h264_encoder(binary), "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(encoded)]
            result = subprocess.run(args, cwd=work, capture_output=True, timeout=180)
            if result.returncode or not encoded.is_file():
                raise HTTPException(422, "动态特效素材转换失败")
            os.replace(encoded, target)
    return {"url": "/assets/uploads/" + target.name, "name": item["name"], "kind": "video"}
