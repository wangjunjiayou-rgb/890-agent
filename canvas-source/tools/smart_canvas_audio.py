"""Persist APIMart audio receipts separately from singer projects."""
import asyncio
import hashlib
import json
import math
import mimetypes
import os
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path
from uuid import UUID

import httpx
from fastapi import HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from typing import Literal
from tools.workspace_state import atomic_json
from tools.canvas_voice import VoiceLibrary, local_voice_id
from tools.smart_canvas_timeline import media_tool


class AudioRequest(BaseModel):
    prompt: str = Field(max_length=4000)
    images: list[str] = Field(default_factory=list, max_length=8)
    mode: Literal["speech", "music", "sounds"]
    voice: str = Field(default="alloy", pattern=r"^(alloy|nova|onyx|voice_[0-9a-f]{32})$")
    speed: float = Field(default=1, ge=0.25, le=4)
    pitch: int = Field(default=0, ge=-12, le=12)
    volume: float = Field(default=1, ge=0.5, le=2)
    speech_format: Literal["wav", "mp3", "ogg_opus"] | None = None
    sample_rate: Literal[8000, 16000, 24000, 48000] | None = None
    client_request_id: UUID


class PhraseRequest(BaseModel):
    source: str


def speech_effects_tool():
    return shutil.which(str(media_tool("ffmpeg")))


def adjust_new_speech(file, pitch, volume, target=None, sample_rate=None):
    target = target or file
    if pitch == 0 and volume == 1 and sample_rate is None and file.suffix == target.suffix:
        if file != target:
            os.replace(file, target)
        return
    binary = speech_effects_tool()
    if not binary:
        raise HTTPException(422, "处理配音参数需要可用的 FFmpeg")
    filters = []
    if pitch:
        factor = 2 ** (pitch / 12)
        filters += ["aresample=48000", f"asetrate={round(48000*factor)}", "aresample=48000", f"atempo={1/factor:.9f}"]
    if volume != 1:
        filters.append(f"volume={volume}")
    encoding = ["-af", ",".join(filters)] if filters else []
    if sample_rate:
        encoding += ["-ar", str(sample_rate)]
    if target.suffix == ".ogg":
        encoding += ["-c:a", "libopus"]
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        processed = Path(temp) / ("speech"+target.suffix)
        try:
            result = subprocess.run([binary, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", str(file),
                                     "-map", "0:a:0", *encoding, str(processed)], capture_output=True,
                                    timeout=180, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode or not processed.is_file():
                raise HTTPException(422, "FFmpeg 未能按所选参数输出配音")
            os.replace(processed, target)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(422, "本机配音处理未完成") from exc


def register(app, data_dir, runtime, destination, output_url, describe_images):
    from tools.smart_canvas_sound_tools import register as register_sound_tools
    register_sound_tools(app, data_dir, runtime, destination, output_url)
    root = Path(data_dir) / "smart_canvas_audio"
    root.mkdir(parents=True, exist_ok=True)
    locks = {}
    workers = {}
    voices = VoiceLibrary(data_dir, runtime, destination, output_url)
    voices.register(app, speech_effects_tool)

    def path(key):
        return root / (str(key) + ".json")

    def read(key):
        if not path(key).exists():
            raise HTTPException(404, "未找到音频任务回执")
        return json.loads(path(key).read_bytes())

    @app.get("/api/canvas-voices/{voice_id}/preview")
    async def speech_preview(voice_id: str, pitch: int = Query(0,ge=-12,le=12), volume: float = Query(1,ge=.5,le=2)):
        if voice_id in {"alloy", "nova", "onyx"}:
            source = Path(__file__).resolve().parents[1] / "static" / "audio" / "smart-canvas" / (voice_id+".mp3")
        elif local_voice_id(voice_id):
            source = runtime.local_file(voices.read(voice_id)["sample"])
        else:
            raise HTTPException(404, "未找到这个音色")
        if not source or not Path(source).is_file():
            raise HTTPException(404, "本机找不到这个音色的试听")
        source = Path(source)
        with tempfile.TemporaryDirectory() as temp:
            copy = Path(temp) / ("sample"+source.suffix)
            await asyncio.to_thread(shutil.copyfile,source,copy)
            await asyncio.to_thread(adjust_new_speech,copy,pitch,volume)
            return Response(copy.read_bytes(),media_type=mimetypes.guess_type(copy.name)[0] or "audio/wav")

    @app.post("/api/canvas-audio-phrases")
    async def phrases(payload: PhraseRequest):
        file = runtime.local_file(payload.source)
        if not file or file.suffix.lower() not in {".mp3",".mp4",".mpeg",".mpga",".m4a",".wav",".webm"}:
            raise HTTPException(422,"请选择已保存在工作区的音频文件")
        if file.stat().st_size > 25*1024*1024:
            raise HTTPException(422,"Whisper 音频上限为 25 MB")
        content = file.read_bytes()
        cache = root/("phrases-"+hashlib.sha256(content).hexdigest()+".json")
        async with locks.setdefault(cache.name,asyncio.Lock()):
            if cache.is_file():
                return json.loads(cache.read_bytes())
            provider,secret = runtime.workbench_provider()
            url = runtime.music_root(provider).rsplit("/music",1)[0]+"/audio/transcriptions"
            try:
                async with httpx.AsyncClient(timeout=180) as client:
                    response = await client.post(url,headers={"Authorization":"Bearer "+secret},data={"model":"whisper-1","response_format":"verbose_json"},
                        files={"file":(file.name,content,mimetypes.guess_type(file.name)[0] or "application/octet-stream")})
                response.raise_for_status()
                segments = []
                for row in response.json().get("segments",[]):
                    start,end=float(row["start"]),float(row["end"])
                    text=str(row["text"]).strip()
                    if text and math.isfinite(start) and math.isfinite(end) and 0<=start<end:
                        segments.append({"start":start,"end":end,"text":text})
            except (httpx.HTTPError, ValueError, TypeError, KeyError) as error:
                raise HTTPException(502,"语句识别未返回可用结果") from error
            if not segments:
                raise HTTPException(422,"未识别到可切分的歌词或对白")
            result={"segments":sorted(segments,key=lambda v:v["start"])}
            atomic_json(str(cache),result)
            return result

    @app.post("/api/canvas-audio-tasks")
    async def create(payload: AudioRequest):
        key = str(payload.client_request_id)
        args = payload.model_dump(mode="json", exclude_none=True)
        if not payload.images:
            args.pop("images")
            if not payload.prompt.strip():
                raise HTTPException(422, "请先填写提示词或连接参考图片")
        if payload.speed == 1:
            args.pop("speed")  # Preserve the identity of receipts from earlier releases.
        elif payload.mode != "speech":
            raise HTTPException(422, "仅配音支持语速")
        if payload.pitch == 0:
            args.pop("pitch")
        if payload.volume == 1:
            args.pop("volume")
        effects = "pitch" in args or "volume" in args
        specs = payload.speech_format is not None or payload.sample_rate is not None
        if specs and payload.mode != "speech":
            raise HTTPException(422, "采样率和输出格式只用于配音")
        if effects and payload.mode != "speech":
            raise HTTPException(422, "声调和音量只用于配音")
        if path(key).exists():
            if read(key)["input"] != args:
                raise HTTPException(409, "此请求标识已提交其他音频")
            return {"task_id": key}
        if effects and not speech_effects_tool():
            raise HTTPException(422, "调节配音声调和音量需要可用的 FFmpeg")
        if specs and not speech_effects_tool():
            raise HTTPException(422, "调整配音采样率和输出格式需要安装媒体组件")
        if local_voice_id(payload.voice):
            if payload.mode!="speech":
                raise HTTPException(422,"自定义音色只用于配音")
            voices.read(payload.voice)
        task = {"id": key, "input": args, "status": "submission_unknown"}
        atomic_json(str(path(key)), task)
        workers[key] = asyncio.create_task(submit(payload, key, task))
        workers[key].add_done_callback(lambda done: workers.pop(key, None))
        return {"task_id":key}

    async def save_speech(payload, key, prompt, content=None):
        suffix = {"ogg_opus": "ogg"}.get(payload.speech_format, payload.speech_format or "wav")
        name = "canvas_speech_" + key + "." + suffix
        target = Path(destination(name, "output"))
        rate = payload.sample_rate or (24000 if speech_effects_tool() else None)
        with tempfile.TemporaryDirectory(dir=target.parent) as temp:
            source = Path(temp) / "source.wav"
            if content is None:
                await voices.synthesize(payload.voice, prompt, payload.speed, key, output_file=source)
            else:
                if content[:4] not in (b"RIFF", b"RF64") or content[8:12] != b"WAVE":
                    raise HTTPException(502, "语音服务没有返回请求的 WAV 音频")
                source.write_bytes(content)
            if rate is None:
                try:
                    with wave.open(str(source), "rb") as wav:
                        frame_size = wav.getnchannels()*wav.getsampwidth()
                        frames = wav.getnframes()
                        if frames == 0xffffffff // frame_size:
                            # Streaming RIFF writers leave the data length unknown until EOF.
                            total = 0
                            while chunk := wav.readframes(max(1, 65536 // frame_size)):
                                total += len(chunk)
                            if not total or total % frame_size:
                                raise wave.Error("incomplete streaming WAV")
                        else:
                            if not frames:
                                raise wave.Error("empty WAV")
                            wav.setpos(frames-1)
                            if len(wav.readframes(1)) != frame_size:
                                raise wave.Error("truncated WAV")
                except (wave.Error, EOFError, OSError, RuntimeError) as exc:
                    raise HTTPException(422, "配音 WAV 缺少可读取的采样数据") from exc
            await asyncio.to_thread(adjust_new_speech, source, payload.pitch, payload.volume, target, rate)
        return output_url(name, "output")

    async def submit(payload, key, task):
        prompt = payload.prompt
        if payload.images and (payload.mode != "speech" or not prompt.strip()):
            try:
                prompt = await describe_images(payload.mode, prompt, payload.images)
            except Exception as exc:
                task.update(status="failed", error=str(exc.detail) if isinstance(exc, HTTPException) else "未能读取画面参考，请检查图片后重试")
                atomic_json(str(path(key)), task)
                return
        if local_voice_id(payload.voice):
            try:
                url=await save_speech(payload,key,prompt)
                task.update(status="succeeded",result={"audios":[url]})
            except (HTTPException, OSError, asyncio.TimeoutError) as exc:
                task.update(status="failed",error=str(exc.detail) if isinstance(exc,HTTPException) else "本地语音合成未完成，请重试")
            atomic_json(str(path(key)),task)
            return
        try:
            provider, secret = runtime.workbench_provider()
            music_root = runtime.music_root(provider)
            async with httpx.AsyncClient(timeout=180) as client:
                if payload.mode == "speech":
                    url = music_root.rsplit("/music", 1)[0] + "/audio/speech"
                    body = {"model":"gpt-4o-mini-tts", "input":prompt, "voice":payload.voice, "response_format":"wav"}
                    if payload.speed != 1:
                        body["speed"] = payload.speed
                else:
                    url = music_root + "/generations" + ("/sounds" if payload.mode == "sounds" else "")
                    body = {"model":"suno","version":"v6","prompt":prompt}
                    if payload.mode == "music":
                        body.update(custom=False, instrumental=True)
                response = await client.post(url, json=body, headers={"Authorization":"Bearer "+secret})
            if not response.is_success:
                task.update(status="failed" if response.status_code < 500 else "submission_unknown", error=f"音频服务返回 HTTP {response.status_code}")
            elif payload.mode == "speech":
                try:
                    if not response.content or "json" in response.headers.get("content-type", "").lower():
                        raise HTTPException(502, "语音服务没有返回请求的 WAV 音频")
                    url=await save_speech(payload,key,prompt,response.content)
                    task.update(status="succeeded", result={"audios":[url]})
                except (HTTPException, OSError) as exc:
                    task.update(status="failed",error=exc.detail if isinstance(exc,HTTPException) else "本机配音文件写入失败")
            else:
                receipt = runtime.normalize_music_task(response.json())
                if not receipt["upstream_task_id"]:
                    raise ValueError("音乐服务没有返回任务号")
                task.update(status="running", upstream=receipt["upstream_task_id"])
        except (httpx.HTTPError, ValueError, OSError, HTTPException) as exc:
            task["error"] = str(exc.detail) if isinstance(exc, HTTPException) else "音频提交回执异常，请先核对原任务。"
        atomic_json(str(path(key)), task)

    @app.get("/api/canvas-audio-tasks/by-request/{key}")
    @app.get("/api/canvas-audio-tasks/{key}")
    async def status(key: UUID):
        k = str(key)
        lock = locks.setdefault(k, asyncio.Lock())
        async with lock:
            task = read(k)
            if k in workers and task["status"] == "submission_unknown":
                return {**task,"status":"submitting"}
            if task["status"] != "running":
                locks.pop(k, None)
                return task
            update = await runtime.query_music(task["upstream"])
            if update["status"] == "failed":
                task.update(status="failed", error=update.get("error") or "音乐生成失败")
            elif update["status"] == "completed":
                tracks = [track for track in update["tracks"] if track.get("audio_url")]
                if not tracks:
                    raise HTTPException(502, "音乐服务尚未返回可下载的音轨")
                urls = []
                with tempfile.TemporaryDirectory() as tmp:
                    for i, track in enumerate(tracks):
                        name = f"canvas_music_{k}_{i}.mp3"
                        dest = Path(destination(name, "output"))
                        if not dest.is_file():
                            source = await runtime.materialize_audio(track["audio_url"], Path(tmp))
                            partial = dest.with_suffix(".part")
                            shutil.copyfile(source, partial)
                            os.replace(partial, dest)
                        urls.append(output_url(name, "output"))
                task.update(status="succeeded", result={"audios":urls})
            atomic_json(str(path(k)), task)
            return task

    return create

