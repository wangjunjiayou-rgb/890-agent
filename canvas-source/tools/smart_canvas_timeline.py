"""Render the connected local clips of a smart canvas using FFmpeg."""
from concurrent.futures import Future
from functools import lru_cache
import hashlib
from html import escape
import json
import math
import os
import re
import tempfile
from pathlib import Path
import subprocess
import uuid

from fastapi import HTTPException


_exports = {}  # Guarded by the application's CANVAS_LOCK.
_media_runtime = None


def use_media_runtime(runtime):
    global _media_runtime
    _media_runtime = runtime


def media_tool(name):
    if _media_runtime is None:
        return os.environ.get(name.upper() + "_PATH") or name
    return _media_runtime.ffprobe_path() if name == "ffprobe" else _media_runtime.ffmpeg_path()


@lru_cache(maxsize=8)
def h264_encoder(binary):
    available = subprocess.run([binary, "-hide_banner", "-encoders"], check=True,
                               capture_output=True, timeout=15).stdout.decode(errors="replace")
    if re.search(r"\blibx264\s", available):
        return ["-c:v", "libx264", "-preset", "veryfast"]
    if re.search(r"\blibopenh264\s", available):
        return ["-c:v", "libopenh264", "-b:v", "3M"]
    raise HTTPException(422, "此 FFmpeg 未提供 H.264 编码器，请选用工作台媒体组件。")


def active_exports(canvas_id=None):
    return [node_id for cid, node_id in _exports if canvas_id is None or cid == canvas_id]


def claim_export(run_id, key, conflict):
    """Join an identical render or register its owner while holding CANVAS_LOCK."""
    pending = _exports.get(run_id)
    if pending:
        if pending[0] != key:
            raise HTTPException(409, conflict)
        return pending[1], False
    future = Future()
    _exports[run_id] = (key, future)
    return future, True


def finish_export(run_id):
    _exports.pop(run_id, None)


def is_single_video_trim(target, nodes):
    clips = target.get("clips") or []
    if target.get("type") != "edit" or len(clips) != 1 or target.get("subtitles") or target.get("cropRatio"):
        return False
    clip = clips[0]
    source = nodes.get(clip.get("source"), {})
    if source.get("type") not in {"video", "edit"} or clip.get("speed", 1) != 1:
        return False
    # Before timelineMode was saved, this action named its node after its source.
    legacy_name = "片段截取 · " + (source.get("title") or "")
    return target.get("timelineMode") == "video-trim" or target.get("title") == legacy_name


def export_inputs(graph, node_id):
    nodes = {node["id"]: node for node in graph["nodes"]}
    target = nodes.get(node_id, {})
    if graph.get("kind") != "smart" or target.get("type") not in {"edit", "audio"}:
        raise HTTPException(400, "请选择剪辑或音频节点")
    connected = {edge["from"] for edge in graph["connections"] if edge["to"] == node_id}
    sources = []
    for clip in target.get("clips") or []:
        source = clip.get("source")
        item = nodes.get(source, {})
        own_audio = source == node_id and target["type"] == "audio"
        url = (item.get("sourceUrl") if own_audio else "") or item.get("url")
        sources.append([source in connected or own_audio, url])
    inputs = [target["type"], target.get("clips"), sources, target.get("ratio"), target.get("cropRatio")]
    if is_single_video_trim(target, nodes):
        inputs.append("source-timed-video-trim")
    if target.get("subtitles"):
        inputs.extend([target["subtitles"], target.get("subtitleStyle")])
    key = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    return target, key


def export_saved_timeline(runtime, canvas_id, node_id, revision=None):
    lock = runtime["CANVAS_LOCK"]
    resolve = runtime["output_file_from_url"]
    run_id = (canvas_id, node_id)
    with lock:
        graph = runtime["load_canvas"](canvas_id)
        node, key = export_inputs(graph, node_id)
        if revision is not None and revision != graph["updated_at"]:
            raise HTTPException(409, "画布已更新，请核对最新时间线后导出")
        cached = node.get("timelineExport") or {}
        if cached.get("key") == key and cached.get("url") and node.get("url") == cached["url"] and resolve(cached["url"]):
            if node.pop("exportError", None):
                runtime["save_canvas"](graph)
            return cached
        if node["type"] == "edit" and not is_single_video_trim(node, {item["id"]: item for item in graph["nodes"]}):
            raise HTTPException(410, "旧剪辑草稿仅支持查看和下载已有成品")
        if node["type"] == "audio" and len({clip.get("source") for clip in node.get("clips") or []}) > 1:
            raise HTTPException(410, "旧多素材音频草稿仅支持查看和下载已有成品")
        future, owner = claim_export(run_id, key, "上一版正在导出，请稍后按新版时间线导出")
    if not owner:
        return future.result()
    try:
        result = render_timeline(graph, node_id, resolve, runtime["output_path_for"], runtime["output_url_for"])
        with lock:
            latest = runtime["load_canvas"](canvas_id)
            try:
                node, current_key = export_inputs(latest, node_id)
            except HTTPException:
                current_key = None
            if current_key != key:
                discarded = resolve(result["url"])
                if discarded:
                    Path(discarded).unlink(missing_ok=True)
                raise HTTPException(409, "时间线已修改，请按新版重新导出")
            if node["type"] == "audio" and node.get("url") and not node.get("sourceUrl"):
                node["sourceUrl"] = node["url"]
            node.update(url=result["url"], timelineExport={**result, "key": key})
            node.pop("exportError", None)
            runtime["save_canvas"](latest)
            future.set_result(node["timelineExport"])
            return future.result()
    except Exception as exc:
        future.set_exception(exc)
        if isinstance(exc, HTTPException) and exc.status_code in (400, 422):
            with lock:
                latest = runtime["load_canvas"](canvas_id)
                node, current_key = export_inputs(latest, node_id)
                if current_key == key:
                    node["exportError"] = str(exc.detail)
                    runtime["save_canvas"](latest)
        raise
    finally:
        with lock:
            finish_export(run_id)


def probe_media(path, entries="format=duration:stream=codec_type"):
    try:
        probe = subprocess.run([media_tool("ffprobe"), "-v", "error", "-protocol_whitelist", "file", "-show_entries",
                                entries, "-of", "json", path],
                               check=True, capture_output=True, timeout=20)
        return json.loads(probe.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise HTTPException(422, "无法读取媒体，请检查文件与 FFprobe") from exc


def checked_times(clip, length, index, title):
    start, end = clip.get("start", 0), clip.get("end") or length
    if not (all(isinstance(v, (float, int)) and math.isfinite(v) for v in (start, end))
            and 0 <= start < min(end, length) and end <= length + .06):
        raise HTTPException(400, f"第 {index} 段「{title}」的素材长 {length:.2f} 秒，所填范围 {start}–{end} 秒超出素材或为空。请填写素材内的入点和出点。")
    return float(start), min(float(end), length)


def subtitle_track(target, duration):
    cues = target.get("subtitles") or []
    if not isinstance(cues, list) or len(cues) > 2000:
        raise HTTPException(400, "字幕轨最多支持 2000 条字幕")

    def timestamp(seconds):
        ms = round(seconds * 1000)
        return f"{ms//3600000:02d}:{ms//60000%60:02d}:{ms//1000%60:02d},{ms%1000:03d}"

    lines = []
    for index, cue in enumerate(cues, 1):
        if not isinstance(cue, dict):
            raise HTTPException(400, f"第 {index} 条字幕格式错误")
        start, end, text = cue.get("start"), cue.get("end"), cue.get("text")
        if not (all(type(v) in (int, float) and math.isfinite(v) for v in (start,end)) and
                0 <= start < end <= duration + .05 and isinstance(text, str) and text.strip() and len(text) <= 2000):
            raise HTTPException(400, f"第 {index} 条字幕需要有效文字，起止时间须在成片内")
        # SRT accepts markup and blank-line-separated records. Keep authored text literal.
        clean = "\n".join(escape(line, quote=False) for line in text.splitlines() if line.strip())
        clean = clean.replace("{", "｛").replace("}", "｝")
        lines.append(f"{index}\n{timestamp(start)} --> {timestamp(end)}\n{clean}\n")
    style = target.get("subtitleStyle") or {}
    if not isinstance(style, dict):
        raise HTTPException(400, "字幕样式无效")
    size, color = style.get("size", 22), style.get("color", "#ffffff")
    if type(size) is not int or not 10 <= size <= 60 or not isinstance(color, str) or not re.fullmatch("#[0-9a-fA-F]{6}", color):
        raise HTTPException(400, "字幕字号或颜色无效")
    alignment = {"bottom": 2, "top": 8, "center": 5}.get(style.get("position", "bottom"))
    if not alignment:
        raise HTTPException(400, "字幕位置无效")
    bgr = color[5:7] + color[3:5] + color[1:3]
    return "\n".join(lines), f"FontName=Microsoft YaHei,FontSize={size},PrimaryColour=&H00{bgr},Alignment={alignment},Outline=1"


def trim_source_video(file, start, end, volume, destination, public_url):
    binary = media_tool("ffmpeg")
    name = "canvas_cut_" + uuid.uuid4().hex + ".mp4"
    output = Path(destination(name, "output"))
    # Use source presentation timestamps and retain each existing audio track.
    # The cut includes frames with start <= PTS < end, including VFR inputs.
    seek = max(0, math.floor(start) - 1)
    offset = start - seek
    bounds = f"start={offset}:end={end-seek}"
    try:
        subprocess.run([binary, "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-ss", str(seek), "-i", str(file),
                        "-map", "0:V:0", "-map", "0:a?", "-vf", f"trim={bounds},setpts=PTS-{offset}/TB",
                        "-af", f"atrim={bounds},asetpts=PTS-{offset}/TB,volume={volume}",
                        *h264_encoder(binary), "-fps_mode:v", "passthrough", "-enc_time_base:v", "demux",
                        "-c:a", "aac", "-movflags", "+faststart", str(output)],
                       check=True, capture_output=True, timeout=max(90, int((end-start)*3)))
        info = probe_media(output, "format=duration:stream=codec_type")
        if not any(s.get("codec_type") == "video" for s in info["streams"]):
            raise HTTPException(422, "选定时间范围没有视频帧，请调整入点和出点。")
        return {"url": public_url(name, "output"), "duration": float(info["format"]["duration"])}
    except HTTPException:
        output.unlink(missing_ok=True)
        raise
    except (OSError, subprocess.SubprocessError, KeyError, ValueError) as exc:
        output.unlink(missing_ok=True)
        raise HTTPException(422, "无法截取此片段，请检查视频和时间码。") from exc


def render_timeline(graph, node_id, resolve, destination, public_url):
    nodes = {item["id"]: item for item in graph["nodes"]}
    target = nodes.get(node_id, {})
    if graph.get("kind") != "smart" or target.get("type") not in {"edit", "audio"}:
        raise HTTPException(400, "请选择剪辑或音频节点")
    source_ids = {e["from"] for e in graph["connections"] if e["to"] == node_id}
    clips = target.get("clips") or []
    audio_only = target["type"] == "audio"
    if not 1 <= len(clips) <= 60:
        raise HTTPException(400, "请在时间线上选择 1 至 60 段素材")

    def value(number, low, high):
        if not isinstance(number, (int, float)) or not math.isfinite(number) or not low <= number <= high:
            raise HTTPException(400, "时间码、音量或播放速度超出范围")
        return float(number)

    inputs, filters, segments, music, video_parts = [], [], [], [], []
    outputs = {"16:9": (854,480), "9:16": (480,854), "1:1": (480,480), "4:3": (640,480), "3:4": (480,640)}
    crop_ratio = target.get("cropRatio")
    if crop_ratio and crop_ratio not in outputs:
        raise HTTPException(400, "画面裁切比例无效")
    width, height = outputs.get(crop_ratio or target.get("ratio"), (854,480))
    total = 0
    for i, clip in enumerate(clips):
        src = nodes.get(clip.get("source"), {})
        if src.get("id") not in source_ids and not (audio_only and src.get("id") == node_id):
            raise HTTPException(400, "请重新连接素材来源")
        file = resolve((src.get("sourceUrl") if src.get("id") == node_id else "") or src.get("url") or "")
        if not file or not Path(file).is_file() or Path(file).suffix.lower() not in {".mp4", ".mov", ".m4v", ".webm", ".mp3", ".m4a", ".aac", ".ogg", ".flac", ".wav"}:
            raise HTTPException(400, "无法读取本地音视频素材")
        info = probe_media(file)
        length = float(info["format"]["duration"])
        start, end = checked_times(clip, length, i+1, src.get("title") or "素材")
        speed = value(clip.get("speed", 1), .5, 2)
        volume = value(clip.get("volume", 1), 0, 2)
        duration = (min(end, length) - start) / speed
        if duration < .04:
            raise HTTPException(400, "片段时长过短")
        total += duration
        if total > 3600:
            raise HTTPException(400, "一次导出最长 60 分钟")
        if is_single_video_trim(target, nodes):
            return trim_source_video(file, start, end, volume, destination, public_url)
        inputs += ["-protocol_whitelist", "file", "-ss", str(start), "-t", str(end-start), "-i", str(Path(file).resolve())]
        streams = {s.get("codec_type") for s in info["streams"]}
        if "audio" in streams:
            filters.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=stereo,atempo={speed},volume={volume},apad,atrim=duration={duration},asetpts=PTS-STARTPTS[a{i}]")
        else:
            filters.append(f"anullsrc=r=48000:cl=stereo,atrim=duration={duration}[a{i}]")
        if audio_only:
            segments.append(f"[a{i}]")
        elif "video" in streams:
            fit = (f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}" if crop_ratio else
                   f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2")
            filters.append(f"[{i}:v]setpts=(PTS-STARTPTS)/{speed},{fit},setsar=1,fps=25,format=yuv420p,settb=AVTB[v{i}]")
            segments.append(f"[v{i}][a{i}]")
            transition = value(clip.get("fadeIn", 0), 0, 10) if video_parts else 0
            if transition and transition >= min(duration, video_parts[-1][1] - video_parts[-1][2]):
                raise HTTPException(400, f"第 {i+1} 段淡化时间须短于相邻两段可用时长")
            video_parts.append((i, duration, transition))
        else:
            delay = round(1000*value(clip.get("timelineStart", 0), 0, 3600))
            if delay:
                filters.append(f"[a{i}]adelay={delay}:all=1[m{i}]")
            music.append(f"[m{i}]" if delay else f"[a{i}]")
    if not segments:
        raise HTTPException(400, "请至少连接一段视频")
    if any(fade for _, _, fade in video_parts):
        first, offset, _ = video_parts[0]
        v, a = f"v{first}", f"a{first}"
        for index, duration, fade in video_parts[1:]:
            if fade:
                filters.append(f"[{v}][v{index}]xfade=duration={fade}:offset={offset-fade}[cv{index}]")
                filters.append(f"[{a}][a{index}]acrossfade=d={fade}[ca{index}]")
            else:
                filters.append(f"[{v}][{a}][v{index}][a{index}]concat=n=2:v=1:a=1[cv{index}][ca{index}]")
            v, a = f"cv{index}", f"ca{index}"
            offset += duration - fade
        filters.extend([f"[{v}]format=yuv420p[v]", f"[{a}]anull[a]"])
    else:
        concat = "".join(segments) + f"concat=n={len(segments)}:"
        filters.append(concat + ("v=0:a=1[a]" if audio_only else "v=1:a=1[v][a]"))
    if music:
        filters.append("[a]" + "".join(music) + f"amix=inputs={len(music)+1}:duration=first:normalize=0[mix]")
    name = "canvas_cut_" + uuid.uuid4().hex + (".m4a" if audio_only else ".mp4")
    target_file = destination(name, "output")
    cues, style = subtitle_track(target, sum(d-f for _, d, f in video_parts)) if not audio_only and target.get("subtitles") else ("", "")
    if cues:
        filters.append(f"[v]subtitles=captions.srt:force_style='{style}'[captioned]")
    try:
        binary = media_tool("ffmpeg")
        params = [] if audio_only else ["-map", "[captioned]" if cues else "[v]", *h264_encoder(binary), "-movflags", "+faststart"]
        with tempfile.TemporaryDirectory(prefix="canvas_edit_") as scratch:
            if cues:
                (Path(scratch)/"captions.srt").write_text(cues, encoding="utf-8")
            subprocess.run([binary, "-nostdin", "-v", "error", *inputs, "-filter_complex_threads", "2", "-filter_complex",
                            ";".join(filters), *params, "-map", "[mix]" if music else "[a]", "-c:a", "aac", str(Path(target_file).resolve())],
                           cwd=scratch, check=True, capture_output=True, timeout=max(90, int(total*3)))
    except (OSError, subprocess.SubprocessError) as exc:
        if os.path.isfile(target_file):
            os.unlink(target_file)
        raise HTTPException(422, "FFmpeg 导出失败，请检查片段编码和时间码") from exc
    info = probe_media(target_file)
    duration = float(info["format"]["duration"])
    kind = "audio" if audio_only else "video"
    if not math.isfinite(duration) or duration <= 0 or not any(s.get("codec_type") == kind for s in info["streams"]):
        raise HTTPException(422, "导出文件缺少可播放轨道")
    return {"url": public_url(name, "output"), "duration": duration}


def video_segment(graph, node_id, source_url, start, end, operation, resolve, destination, public_url):
    source = next((node for node in graph["nodes"] if node["id"] == node_id), {})
    if graph.get("kind") != "smart" or source.get("type") not in {"video", "edit"} or source.get("url") != source_url:
        raise HTTPException(409, "来源视频已变化，请重新选择片段。")
    path = resolve(source_url)
    if not path or not Path(path).is_file():
        raise HTTPException(400, "找不到本地视频")
    length = float(probe_media(path)["format"]["duration"])
    if end <= start:
        raise HTTPException(400, "出点必须在入点之后。")
    start, end = checked_times({"start":start, "end":end}, length, 1, source.get("title") or "视频")
    minimum = 4 if operation == "edit" else 2
    if not minimum <= end - start <= 30:
        raise HTTPException(400, f"请选择 {minimum}–30 秒的视频片段。")
    if start == 0 and abs(end - length) < .002:
        return {"url":source_url}
    name = "canvas_segment_" + uuid.uuid4().hex + ".mp4"
    output = destination(name, "output")
    try:
        binary = media_tool("ffmpeg")
        subprocess.run([binary, "-nostdin", "-v", "error", "-protocol_whitelist", "file",
                        "-ss", str(start), "-i", path, "-t", str(end-start), "-map", "0:v:0", "-map", "0:a:0?",
                        *h264_encoder(binary), "-pix_fmt", "yuv420p", "-c:a", "aac",
                        "-movflags", "+faststart", output], check=True, capture_output=True, timeout=180)
    except (OSError, subprocess.SubprocessError) as exc:
        Path(output).unlink(missing_ok=True)
        raise HTTPException(422, "无法截取此片段，请检查视频和 FFmpeg。") from exc
    return {"url":public_url(name, "output")}


def separate_tracks(graph, node_id, resolve, destination, public_url):
    source = next((node for node in graph["nodes"] if node["id"] == node_id), {})
    if graph.get("kind") != "smart" or source.get("type") not in {"video","edit"}:
        raise HTTPException(400, "请选择视频")
    path = resolve(source.get("url") or "")
    if not path or not Path(path).is_file():
        raise HTTPException(400, "找不到本地视频")
    stem = "canvas_tracks_" + uuid.uuid4().hex
    video, audio = stem + ".mp4", stem + ".m4a"
    files = [destination(name, "output") for name in (video,audio)]
    try:
        binary = media_tool("ffmpeg")
        subprocess.run([binary,"-nostdin","-v","error","-protocol_whitelist","file","-i",path,
            "-map","0:v:0","-an",*h264_encoder(binary),"-pix_fmt","yuv420p",files[0],
            "-map","0:a:0","-vn","-c:a","aac",files[1]],check=True,timeout=1200,capture_output=True)
    except (OSError, subprocess.SubprocessError) as exc:
        for file in files:
            Path(file).unlink(missing_ok=True)
        raise HTTPException(422,"请确认视频包含音轨，且 FFmpeg 可用。") from exc
    return {"video":public_url(video,"output"),"audio":public_url(audio,"output")}

