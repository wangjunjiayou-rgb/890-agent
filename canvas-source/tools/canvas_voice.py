"""Local voice design, reference enrollment and reuse through the audio task endpoint."""
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, Field
from tools.workspace_state import atomic_json


def local_voice_id(value):
    return bool(re.fullmatch(r"voice_[0-9a-f]{32}", value or ""))


class VoiceInput(BaseModel):
    client_request_id: UUID
    mode: Literal["design", "clone"]
    name: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=500)
    text: str = Field(min_length=2, max_length=500)
    source: str = ""


class VoiceLibrary:
    def __init__(self, data_dir, runtime, destination, output_url):
        self.root = Path(data_dir) / "voice-runtime"
        self.voices = self.root / "voices"
        self.voices.mkdir(parents=True, exist_ok=True)
        self.runtime, self.destination, self.output_url = runtime, destination, output_url
        self.lock = asyncio.Lock()
        self.installation = None

    def settings(self):
        config = self.root / "config.json"
        values = json.loads(config.read_bytes()) if config.is_file() else {}
        scoped = (self.root / "packages.ready").is_file()
        configured = Path(values.get("python") or "")
        external = configured.is_absolute() and configured.is_file()
        python = configured if external and not scoped else Path(sys.executable)
        models = self.root / "models"
        ready = python.is_file() and (external or scoped)
        ready = ready and all((models / part / "model.safetensors").is_file() and
                              (models / part / "speech_tokenizer/model.safetensors").is_file() for part in ("design", "base"))
        return python, models, ready

    def read(self, key):
        if not local_voice_id(key) or not (self.voices / (key+".json")).is_file():
            raise HTTPException(404, "本机找不到这个自定义音色")
        return json.loads((self.voices / (key+".json")).read_bytes())

    async def run(self, mode, output, **data):
        python, models, ready = self.settings()
        if not ready:
            raise HTTPException(503, "请先安装本地音色模型")
        spec = dict(data, mode=mode, root=str(self.root), packages=(self.root/"packages.ready").is_file(),
                    model=str(models / ("design" if mode=="design" else "base")), output=str(output))
        cmd = [str(python), "-I", "-B", str(Path(__file__).with_name("canvas_voice_worker.py"))]
        try:
            proc = await asyncio.to_thread(subprocess.run, cmd, input=json.dumps(spec).encode(), timeout=900,
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),
                env={**os.environ, "PYTHONIOENCODING":"utf-8", "HF_HUB_OFFLINE":"1", "TOKENIZERS_PARALLELISM":"false"})
        except subprocess.TimeoutExpired as exc:
            raise HTTPException(503, "本地语音合成超时，请缩短台词后重试") from exc
        if proc.returncode or not output.is_file():
            tail=proc.stderr.decode("utf8",errors="replace")
            (self.root/"last-error.log").write_text(tail[-5000:],encoding="utf8")
            reason="显存不足" if "out of memory" in tail.lower() else "请检查本地依赖与模型文件"
            raise HTTPException(503, "本地语音合成失败，"+reason)

    async def synthesize(self, voice, text, speed, task_id, output_file=None):
        item = self.read(voice)
        name = "canvas_speech_"+task_id+".wav"
        source = self.voices / item["reference_file"]
        if not source.is_file():
            raise HTTPException(404, "音色参考文件已移除")
        async with self.lock:
            await self.run("clone", output_file or Path(self.destination(name,"output")), text=text, speed=speed,
                           reference=str(source), reference_text=item["text"])
        return output_file or self.output_url(name,"output")

    def register(self, app, speech_effects_tool):
        @app.get("/api/canvas-voices")
        def catalog():
            items = [json.loads(path.read_bytes()) for path in sorted(self.voices.glob("voice_*.json"),key=lambda p:p.stat().st_mtime,reverse=True)]
            return {"available":self.settings()[2], "speech_effects":bool(speech_effects_tool()), "voices":[{**{k:i[k] for k in ("id","name","sample")},
                        "mode":i["request"]["mode"]} for i in items]}

        @app.post("/api/canvas-voices/install")
        async def install():
            if self.settings()[2]:
                return {"available":True}
            if self.installation is None or self.installation.done():
                self.installation=asyncio.create_task(self.install())
            await asyncio.shield(self.installation)
            return {"available":self.settings()[2]}

        @app.post("/api/canvas-voices")
        async def save(payload: VoiceInput):
            key="voice_"+payload.client_request_id.hex
            record=payload.model_dump(mode="json")
            async with self.lock:
                target=self.voices/(key+".json")
                if target.is_file():
                    prior=self.read(key)
                    if prior["request"]!=record:
                        raise HTTPException(409, "同一请求已用于其他音色")
                    return {k:prior[k] for k in ("id","name","sample")}
                name=payload.name.strip()
                text=payload.text.strip()
                if not name or len(text)<2:
                    raise HTTPException(422,"请填写音色名称和参考台词")
                output_name="canvas_"+key+".wav"
                output=Path(self.destination(output_name,"output"))
                sample=self.output_url(output_name,"output")
                if payload.mode=="design":
                    if not payload.description.strip():
                        raise HTTPException(422,"请描述音色")
                    await self.run("design",output,text=text,description=payload.description.strip())
                    ref_file=key+"-reference.wav"
                    shutil.copyfile(output,self.voices/ref_file)
                else:
                    source=self.runtime.local_file(payload.source)
                    if not source or not Path(source).is_file() or Path(source).suffix.lower() not in {".mp3",".wav",".flac",".ogg",".m4a"}:
                        raise HTTPException(422,"请选择已导入工作区的参考人声")
                    if Path(source).stat().st_size>25*1024*1024:
                        raise HTTPException(422,"参考人声应小于 25 MB")
                    suffix=Path(source).suffix.lower()
                    ref_file=key+"-reference"+(".wav" if suffix==".m4a" else suffix)
                    ref=self.voices/ref_file
                    try:
                        if suffix==".m4a":
                            from tools.smart_canvas_timeline import media_tool
                            cmd=[media_tool("ffmpeg"),"-nostdin","-y","-v","error","-protocol_whitelist","file","-i",str(source),
                                 "-map","0:a:0","-ar","24000","-ac","1",str(ref)]
                            result=await asyncio.to_thread(subprocess.run,cmd,capture_output=True,timeout=120,
                                creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
                            if result.returncode:
                                raise HTTPException(422,"无法读取这段参考人声")
                        else:
                            shutil.copyfile(source,ref)
                        await self.run("clone",output,text="这是这款音色的试听。",reference=str(ref),reference_text=text)
                    except Exception:
                        ref.unlink(missing_ok=True)
                        raise
                item={"id":key,"name":name,"sample":sample,"reference_file":ref_file,"text":text,"request":record}
                atomic_json(str(target),item)
                return {k:item[k] for k in ("id","name","sample")}

    async def install(self):
        script=Path(__file__).parent/"setup"/"canvas_voice.py"
        with (self.root/"install.log").open("wb") as log:
            process=await asyncio.to_thread(subprocess.run,[sys.executable,"-B",str(script),str(self.root)],
                stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
            if process.returncode or not self.settings()[2]:
                raise HTTPException(503,"本地音色安装未完成，请检查磁盘空间及模型下载连接后重试")
