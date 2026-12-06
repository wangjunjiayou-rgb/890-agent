"""Local frame inspection, region edits and title cards for smart-canvas video tools."""
import base64
import json
import math
import os
import re
import subprocess
import tempfile
import uuid
from fractions import Fraction
from pathlib import Path
from typing import Literal

from fastapi import HTTPException
from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, Field

from tools.smart_canvas_timeline import claim_export, finish_export, h264_encoder, media_tool, probe_media


class NormalizedRegion(BaseModel):
    x: float = Field(ge=0, lt=1)
    y: float = Field(ge=0, lt=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)


class VideoFeatureRequest(BaseModel):
    action: Literal["capture-first", "capture-last", "crop", "trim", "opening", "inspect", "depth", "matting", "restore-background", "check-result", "align-duration"]
    source_url: str
    region: NormalizedRegion | None = None
    end_region: NormalizedRegion | None = None
    time: float = Field(default=0, ge=0, allow_inf_nan=False)
    end_time: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    title: str = Field(default="", max_length=100)
    color: str = Field(default="#ffffff", pattern=r"^#[0-9a-fA-F]{6}$")
    motion: Literal["fade", "rise", "still"] = "fade"
    duration: float = Field(default=3, ge=1, le=8)
    resolution: Literal["480p", "720p"] = "480p"


def ffmpeg(args, *, verbose=False, cwd=None):
    command = [media_tool("ffmpeg"), "-nostdin", "-hide_banner", "-loglevel",
               "info" if verbose else "error", "-y", *args]
    try:
        return subprocess.run(command, check=True, capture_output=True, timeout=300, cwd=cwd)
    except (subprocess.SubprocessError, OSError) as exc:
        raise HTTPException(422, "处理视频失败，请检查素材及本机 FFmpeg 组件。") from exc


def frame_input(path, seconds):
    return ["-protocol_whitelist", "file", "-ss", f"{seconds:.6f}", "-i", str(path)]


def video_size(stream):
    width, height = stream["width"], stream["height"]
    rotation = next((item["rotation"] for item in stream.get("side_data_list", []) if "rotation" in item), 0)
    return (height, width) if round(rotation) % 180 == 90 else (width, height)


def video_packet_times(path):
    # Packet PTS retain VFR timing and B-frame presentation order without decoding the movie.
    try:
        data = subprocess.run([media_tool("ffprobe"), "-v", "error", "-protocol_whitelist", "file",
                               "-select_streams", "V:0", "-show_packets", "-show_entries",
                               "packet=pts,duration:stream=time_base:stream_side_data=rotation:format=start_time,duration", "-of", "json", str(path)],
                              check=True, capture_output=True, timeout=45)
        info = json.loads(data.stdout)
        timebase = Fraction(info["streams"][0]["time_base"])
        packets = [(int(p["pts"]), int(p.get("duration") or 0)) for p in info["packets"] if "pts" in p]
        if not packets or timebase <= 0:
            raise ValueError("missing packet timing")
        return packets, timebase, info.get("format", {}), info["streams"][0]
    except (ValueError, ZeroDivisionError, KeyError, IndexError, OSError, subprocess.SubprocessError) as exc:
        raise HTTPException(422, "无法读取源视频的帧时间码。") from exc


def trim_clip(path, output, start, end, streams=None):
    packets, timebase, _, stream = video_packet_times(path)
    rotated = any(round(item.get("rotation", 0)) % 360 for item in stream.get("side_data_list", []))
    # The clip editor estimates cadence from at least 120 consecutive packets, including reordering.
    low, high, count = math.inf, -math.inf, 0
    for pts, span in packets:
        if count >= 120 and pts >= high:
            break
        low, high, count = min(low, pts), max(high, pts + span), count + 1
    if high <= low:
        raise HTTPException(422, "无法读取截取片段所需的源时间码。")
    rate = min(60, max(24, count / float((high - low) * timebase)))
    rate = round(rate) if abs(rate - round(rate)) <= .05 else round(rate, 3)

    seconds = end - start
    display_seconds = math.floor(seconds * 100 + .5) / 100
    length = max(seconds, display_seconds) if display_seconds-seconds <= .005000001 else seconds
    cutoff = max(end, start + (math.ceil((length - 1e-9) * rate) + 1 - 1e-6) / rate)
    ordered = sorted(packets)
    output_frames = []
    previous = None
    last_slot = -1
    for index, (pts, span) in enumerate(ordered):
        # The editor restores decoded sample times to the source track's time base.
        timestamp = float(pts * timebase)
        if timestamp >= cutoff:
            break
        if span <= 0:
            span = ordered[index+1][0] - pts if index+1 < len(ordered) else max(1, round(1/(rate*timebase)))
        frame_duration = float(span * timebase)
        if timestamp+frame_duration <= start+1e-9:
            continue
        relative = max(0, timestamp-start)
        slot = math.floor(relative * rate)
        if slot > last_slot:
            if previous is not None:
                # The rotation renderer has already painted the incoming frame when filling a gap.
                output_frames.extend([pts if rotated else previous] * (slot-last_slot-1))
            output_frames.append(pts)
        last_slot, previous = slot, pts
        final_slot = math.floor((relative+frame_duration) * rate)
    if not output_frames:
        raise HTTPException(422, "选定时间范围没有视频帧，请调整入点和出点。")
    output_frames.extend([previous] * (final_slot-last_slot-1))
    tick = 1 / Fraction(str(rate))
    if streams is None:
        streams = probe_media(path, "stream=index,codec_type:stream_disposition=default")["streams"]
    # Canvas players use the first track; keep alternate audio behind the preferred one.
    audio = sorted((s for s in streams if s["codec_type"] == "audio"),
                   key=lambda s: not s.get("disposition", {}).get("default"))
    audio_maps = [arg for s in audio for arg in ("-map", f"0:{s['index']}")]
    with tempfile.TemporaryDirectory() as directory:
        mapping = Path(directory) / "frames.map"
        mapping.write_text("".join(f"{pts} {round(i*tick/timebase)} {timebase.numerator}/{timebase.denominator}\n"
                                   for i, pts in enumerate(output_frames)), encoding="ascii")
        ffmpeg(["-protocol_whitelist", "file", "-copyts", "-i", str(Path(path).resolve()),
                "-map", "0:V:0", *audio_maps, "-vf",
                f"fsync=file=frames.map,tpad=stop_mode=clone:stop=2,fps={rate},trim=end_frame={len(output_frames)}",
                "-af", f"atrim=start={start}:end={cutoff},asetpts=PTS-STARTPTS,asetnsamples=n=1024:p=1", "-fps_mode", "cfr",
                "-enc_time_base:v", f"{tick.numerator}/{tick.denominator}", "-r", str(rate),
                *h264_encoder(media_tool("ffmpeg")), "-c:a", "aac", "-movie_timescale", "1000000", "-movflags", "+faststart",
                str(Path(output).resolve())], cwd=directory)


def region_pixels(region, width, height):
    if region is None or region.x + region.width > 1.000001 or region.y + region.height > 1.000001:
        raise HTTPException(422, "请在视频画面内框选区域。")
    x, y = int(region.x * width) // 2 * 2, int(region.y * height) // 2 * 2
    w = min(width - x, round(region.width * width)) // 2 * 2
    h = min(height - y, round(region.height * height)) // 2 * 2
    if w < 4 or h < 4:
        raise HTTPException(422, "所选区域太小，请重新框选。")
    return x, y, w, h


def inspection_times(path, length):
    count = min(8, max(2, math.ceil(length)))
    uniform = [length * (index + .5) / count for index in range(count)]
    # Short clips can contain several cuts between two evenly spaced samples.
    if length > 120:
        return uniform
    scan = ffmpeg([*frame_input(path, 0), "-map", "0:v:0", "-an", "-vf",
                   "scale=160:-2,select='gt(scene,0.30)',metadata=print:key=lavfi.scene_score",
                   "-fps_mode", "vfr", "-f", "null", "-"], verbose=True)
    hits = re.findall(rb"pts_time:\s*([\d.]+)[^\r\n]*\r?\n[^\r\n]*lavfi\.scene_score=([\d.]+)", scan.stderr)
    candidates = sorted(((float(score), float(at)) for at, score in hits), reverse=True)
    cuts = []
    for _, at in candidates:
        if .06 < at < length-.06 and all(abs(at-prior) > .06 for prior in cuts):
            cuts.append(at)
            if len(cuts) == 7:
                break
    if not cuts:
        return uniform
    boundaries = [0, *sorted(cuts), length]
    times = [(a+b)/2 for a,b in zip(boundaries,boundaries[1:])]
    while len(times) < count:
        unused = [t for t in uniform if t not in times]
        times.append(max(unused, key=lambda t: min(abs(t-sample) for sample in times)))
    return sorted(times)


def inspect_video(path, length, stream, audio):
    times = inspection_times(path, length)
    frames = []
    for at in times:
        image = ffmpeg([*frame_input(path, at), "-map", "0:v:0", "-frames:v", "1",
                        "-vf", "scale=640:640:force_original_aspect_ratio=decrease", "-c:v", "mjpeg",
                        "-f", "image2pipe", "pipe:1"]).stdout
        if image:
            frames.append({"time": round(at, 3), "image": "data:image/jpeg;base64," + base64.b64encode(image).decode("ascii")})
    if not frames:
        raise HTTPException(422, "未能从视频读出可分析的画面。")
    sound = "原片无音轨。"
    if audio:
        measurements = []
        for at in times[::2]:
            result = ffmpeg([*frame_input(path, at), "-t", str(min(2, length - at)), "-map", "0:a:0",
                             "-af", "volumedetect", "-f", "null", "-"], verbose=True)
            match = re.search(rb"mean_volume:\s*([-\d.]+) dB", result.stderr)
            if match:
                measurements.append(f"{at:.1f} 秒 {match[1].decode()} dBFS")
        sound = f"原片有 {audio.get('channels', 1)} 声道音轨。"
        if measurements:
            sound += "分时段实测平均响度（" + "，".join(measurements) + "）。"
    return {"duration": length, "frames": frames, "sound": sound, "size": video_size(stream)}


def title_overlay(text, color, width, height, output):
    font_paths = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / name
                  for name in ("msyhbd.ttc", "msyh.ttc", "simhei.ttf")]
    font_paths += [Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
                   Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")]
    path = next((p for p in font_paths if p.is_file()), None)
    if not path:
        raise HTTPException(422, "片头需要本机可用的标题字体。")
    layer = Image.new("RGBA", (width, height))
    draw = ImageDraw.Draw(layer)
    size = max(12, round(min(width, height) * .115))
    font = ImageFont.truetype(str(path), size)
    measured = draw.textlength(text, font=font)
    if measured > width * .9:
        font = ImageFont.truetype(str(path), max(1, int(size * width * .9 / measured)))
    draw.text((width / 2, height / 2), text, font=font, fill=color, anchor="mm",
              stroke_width=max(1, round(font.size / 20)), stroke_fill=(0, 0, 0, 180))
    layer.save(output)


def render_opening(path, output, payload, length):
    title = " ".join(payload.title.split())
    if not title:
        raise HTTPException(422, "请先填写片名。")
    packets, timebase, container, _ = video_packet_times(path)
    # Browser capture shows the active frame, holding it through gaps and up to the next PTS.
    duration = float(container.get("duration") or length)
    at = min(payload.time, max(0, duration - .05))
    tick = math.floor(Fraction(str(round(at, 6))) / timebase)
    chosen = max((pts for pts, _ in packets if pts <= tick), default=min(p[0] for p in packets))
    # Input seeking is relative to the container start. Bias down one microsecond before rounding.
    seek = max(0, float(chosen * timebase) - float(container.get("start_time") or 0) - .000001)
    with tempfile.TemporaryDirectory() as tmp:
        still, lettering = Path(tmp) / "frame.png", Path(tmp) / "title.png"
        ffmpeg([*frame_input(path, seek), "-map", "0:V:0", "-frames:v", "1", str(still)])
        if not still.is_file():
            raise HTTPException(422, "未能读取选定帧，请向前移动时间指针。")
        with Image.open(still) as frame:
            width, height = frame.size
        title_overlay(title, payload.color, width, height, lettering)
        alpha = ",fade=t=in:d=0.65:alpha=1" if payload.motion == "fade" else ""
        y = "max(0,1-t/0.65)*H*0.15" if payload.motion == "rise" else "0"
        filters = f"[1:v]format=rgba{alpha}[title];[0:v][title]overlay=x=0:y='{y}',pad=ceil(iw/2)*2:ceil(ih/2)*2"
        ffmpeg(["-loop", "1", "-framerate", "25", "-i", str(still),
                "-loop", "1", "-framerate", "25", "-i", str(lettering), "-filter_complex", filters,
                "-t", str(payload.duration), *h264_encoder(media_tool("ffmpeg")),
                "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(output)])


def background_color_lut(original, edited, start, end, length, size, directory):
    """Match recurring background colours. Leave colours unique to the edited object alone."""
    w = 96
    h = max(8, min(96, round(w * size[1] / size[0])))
    sample = f"setpts=PTS-STARTPTS,fps={12 / length:.9f},scale={w}:{h},setsar=1,format=rgb24"
    pixels = ffmpeg([*frame_input(original, 0), *frame_input(edited, 0), "-filter_complex",
                     f"[0:v:0]{sample}[a];[1:v:0]{sample}[b];[a][b]hstack=shortest=1[v]",
                     "-map", "[v]", "-frames:v", "12", "-f", "rawvideo", "pipe:1"]).stdout
    stride = w * h * 6
    buckets = {}
    for frame in range(len(pixels) // stride):
        t = (frame + .5) / 12
        left, top, width, height = [getattr(start, k) * (1 - t) + getattr(end, k) * t
                                    for k in ("x", "y", "width", "height")]
        for y in range(h):
            for x in range(w):
                if left*w-2 <= x <= (left+width)*w+2 and top*h-2 <= y <= (top+height)*h+2:
                    continue
                i = frame * stride + (2 * w * y + x) * 3
                before, after = pixels[i:i+3], pixels[i+w*3:i+w*3+3]
                key = tuple(v // 12 for v in after)
                buckets.setdefault(key, []).append((*after, *(a-b for a, b in zip(before, after))))
    # A background colour with conflicting corrections across the shot is not a reliable reference.
    accum = {}
    for samples in buckets.values():
        if len(samples) < 6:
            continue
        channels = [sorted(values) for values in zip(*samples)]
        n = len(samples)
        if any(v[3*n//4] - v[n//4] > 24 for v in channels[3:]):
            continue
        rgb = [v[n//2] for v in channels[:3]]
        delta = [v[n//2] for v in channels[3:]]
        ranges = [range(max(0, math.ceil((v-40)*16/255)), min(16, math.floor((v+40)*16/255))+1) for v in rgb]
        for r in ranges[0]:
            for g in ranges[1]:
                for b in ranges[2]:
                    distance = math.dist([v*255/16 for v in (r,g,b)], rgb)
                    if distance >= 40:
                        continue
                    confidence = min(1, (40-distance)/24)
                    weight = confidence / (64 + distance**2)
                    entry = accum.setdefault((r,g,b), [0,0,0,0,0])
                    entry[0] += weight
                    entry[1] = max(entry[1], confidence)
                    for c in range(3):
                        entry[2+c] += weight * delta[c]
    lut = Path(directory) / "background.cube"
    with lut.open("w", encoding="ascii") as f:
        f.write("LUT_3D_SIZE 17\n")
        for b in range(17):
            for g in range(17):
                for r in range(17):
                    key = (r,g,b)
                    entry = accum.get(key)
                    values = [v/16 + (entry[2+c] * entry[1] / entry[0] / 255 if entry else 0)
                              for c,v in enumerate(key)]
                    f.write(" ".join(f"{max(0,min(1,v)):.6f}" for v in values) + "\n")


def restore_background(graph, source, edited_path, output, payload, resolve, length, size):
    operation = source.get("videoOperation") or {}
    parent = next((node for node in graph.get("nodes", []) if node["id"] == operation.get("sourceId")), {})
    linked = any(edge["from"] == parent.get("id") and edge["to"] == source["id"] for edge in graph.get("connections", []))
    if operation.get("type") != "edit" or not linked or not parent.get("url") or parent["url"] != operation.get("sourceUrl"):
        raise HTTPException(409, "原片或引用关系已变化，请重新选择。")
    original = resolve(parent["url"])
    if not original or not Path(original).is_file():
        raise HTTPException(422, "无法读取编辑前的原片。")
    info = probe_media(original, "format=duration:stream=codec_type,duration,width,height:stream_side_data=rotation:stream_disposition=attached_pic")
    stream = next((v for v in info["streams"] if v["codec_type"] == "video" and not v.get("disposition", {}).get("attached_pic")), None)
    if not stream:
        raise HTTPException(422, "原片缺少视频轨。")
    width, height = size
    ow, oh = video_size(stream)
    if abs(ow / oh - width / height) > .015 or abs(float(stream.get("duration") or info["format"]["duration"]) - length) > .10:
        raise HTTPException(422, "原片与结果的比例或时长不同，不能准确保留背景。")
    start, end = payload.region, payload.end_region
    region_pixels(start, width, height)
    region_pixels(end, width, height)
    def boundary(a, b):
        return f"({a:.7f}+({b-a:.7f})*clip(T/{length:.7f},0,1))"
    left, right = boundary(start.x, end.x), boundary(start.x+start.width, end.x+end.width)
    top, bottom = boundary(start.y, end.y), boundary(start.y+start.height, end.y+end.height)
    # Use each plane's own W/H so the chroma mask follows the luma mask.
    inside = f"min(min(X/W-{left},{right}-X/W),min(Y/H-{top},{bottom}-Y/H))"
    blend = f"A+(B-A)*clip(({inside})/0.012,0,1)"
    original, edited_path, output = (Path(path).resolve() for path in (original, edited_path, output))
    with tempfile.TemporaryDirectory() as tmp:
        background_color_lut(original, edited_path, start, end, length, size, tmp)
        filters = (f"[0:v:0]scale={width}:{height},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[base];"
                   "[1:v:0]setsar=1,format=rgb24,lut3d=file=background.cube,format=yuv420p,setpts=PTS-STARTPTS[edit];"
                   f"[base][edit]blend=all_expr='{blend}'[out]")
        ffmpeg([*frame_input(original, 0), *frame_input(edited_path, 0), "-filter_complex", filters,
                "-map", "[out]", "-map", "0:a:0?", *h264_encoder(media_tool("ffmpeg")), "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-movflags", "+faststart", "-t", str(length), str(output)], cwd=tmp)


def process_saved_vision(runtime, canvas_id, node_id, payload):
    lock = runtime["CANVAS_LOCK"]
    resolve = runtime["output_file_from_url"]
    render_args = (resolve, runtime["output_path_for"], runtime["output_url_for"])
    run_id = (canvas_id, node_id)
    is_depth = payload.action == "depth"
    draft_field, result_field, error_field = (("depthMapRefDraft", "depthMapRefResult", "depthError") if is_depth
                                               else ("mattingInput", "mattingResult", "mattingError"))
    source_params = {"sourceUrl": payload.source_url}
    if is_depth:
        source_params["resolution"] = payload.resolution

    def target(graph):
        return next((n for n in graph["nodes"] if n["id"] == node_id and n.get("type") == "video"), {})

    with lock:
        graph = runtime["load_canvas"](canvas_id)
        node = target(graph)
        receipt = node.get(result_field) or {}
        if (all(receipt.get(k) == v for k, v in source_params.items())
                and receipt.get("url") and receipt["url"] == node.get("url") and resolve(receipt["url"])):
            return {"type": "video", "url": receipt["url"], "persisted": True}
        draft = node.get(draft_field)
        if draft is not None:
            if (not isinstance(draft, dict) or graph.get("kind") != "smart" or node.get("url") or draft.get("sourceUrl") != payload.source_url
                    or (is_depth and draft.get("resolution", "480p") != payload.resolution)):
                raise HTTPException(409, "提取任务已变化，请核对后重试")
            draft = dict(draft)
            created = node.get("createdAt")
            key = (payload.action, created, json.dumps(draft, sort_keys=True))
            future, owner = claim_export(run_id, key, "前一次提取正在处理，请稍后重试")
    if draft is None:
        return process(graph, node_id, payload, *render_args)
    if not owner:
        return future.result()

    def matches(node):
        return node.get("createdAt") == created and not node.get("url") and node.get(draft_field) == draft

    result = None
    try:
        result = process(graph, node_id, payload, *render_args)
        with lock:
            latest = runtime["load_canvas"](canvas_id)
            node = target(latest)
            if not matches(node):
                raise HTTPException(409, "提取节点已变化，本次结果已舍弃")
            url = result["url"]
            node.update(url=url, outputs=[url], videoHistory=[{"url": url, "time": runtime["now_ms"](), "generated": True}])
            node[result_field] = {**source_params, "url": url}
            if not is_depth and draft.get("sourceId"):
                node[result_field]["sourceId"] = draft["sourceId"]
            del node[draft_field]
            node.pop(error_field, None)
            runtime["save_canvas"](latest)
            result = {**result, "persisted": True}
            future.set_result(result)
            return result
    except Exception as error:
        try:
            with lock:
                try:
                    latest = runtime["load_canvas"](canvas_id)
                except HTTPException as missing:
                    if missing.status_code != 404:
                        raise
                    latest = {"nodes": []}
                if result and json.dumps(result["url"]) not in json.dumps(latest):
                    discarded = resolve(result["url"])
                    if discarded:
                        Path(discarded).unlink(missing_ok=True)
                node = target(latest)
                if matches(node):
                    node[error_field] = str(error.detail if isinstance(error, HTTPException) else error)
                    runtime["save_canvas"](latest)
        finally:
            future.set_exception(error)
        raise
    finally:
        with lock:
            finish_export(run_id)


def process(graph, node_id, payload, resolve, destination, public_url):
    source = next((n for n in graph.get("nodes", []) if n["id"] == node_id), {})
    source_url = source.get("url")
    if payload.action in {"depth", "matting"} and source.get("type") == "video" and not source_url:
        draft = source.get("depthMapRefDraft" if payload.action == "depth" else "mattingInput")
        if isinstance(draft, dict):
            source_url = draft.get("sourceUrl")
    if graph.get("kind") != "smart" or source.get("type") not in {"video", "edit"} or source_url != payload.source_url:
        raise HTTPException(409, "来源视频已变化，请重新选择。")
    path = resolve(payload.source_url)
    if not path or not Path(path).is_file():
        raise HTTPException(422, "未找到本地视频。")
    info = probe_media(path, "format=duration:stream=index,codec_type,codec_name,duration,width,height,channels:stream_side_data=rotation:stream_disposition=attached_pic,default")
    stream = next((s for s in info["streams"] if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not stream:
        raise HTTPException(422, "素材不含可用画面。")
    length = float(stream.get("duration") or info["format"]["duration"])
    if not math.isfinite(length) or length <= 0:
        raise HTTPException(422, "无法确认视频时长。")
    action = payload.action
    if action == "trim":
        end = min(payload.end_time or 0, length)
        if payload.end_time is None or payload.end_time > length + .1 or end - payload.time < min(1, length) - .00001:
            raise HTTPException(422, "请在原片范围内选择至少一秒，短于一秒的素材可截取全片。")
        if length > 600 or min(video_size(stream)) > 1080:
            raise HTTPException(422, "片段截取支持 10 分钟内、短边不超过 1080px 的视频。")
    if action in {"check-result","align-duration"}:
        from tools.smart_canvas_video_result import check, pad
        quality = check(graph,source,path,resolve,ffmpeg,align=action=="align-duration")
        if action=="check-result":
            return quality
    if action == "inspect":
        audio = next((s for s in info["streams"] if s["codec_type"] == "audio"), None)
        return inspect_video(path, length, stream, audio)
    width, height = video_size(stream)
    capture = action.startswith("capture-")
    extension = "png" if capture else "webm" if action == "matting" else "mp4"
    name = f"canvas_{action}_{uuid.uuid4().hex}.{extension}"
    output = Path(destination(name, "output"))
    try:
        if capture:
            at = max(0, length - 1) if action == "capture-last" else 0
            how_many = ["-update", "1", "-fps_mode", "passthrough"] if action == "capture-last" else ["-frames:v", "1"]
            ffmpeg([*frame_input(path, at), "-map", "0:v:0", *how_many, str(output)])
            if not output.is_file() and at:
                ffmpeg([*frame_input(path, 0), "-map", "0:v:0", *how_many, str(output)])
        elif action == "trim":
            trim_clip(path, output, payload.time, end, info["streams"])
        elif action == "align-duration":
            pad(path,output,quality["framesToAdd"],quality["sourceDuration"],ffmpeg)
        elif action == "restore-background":
            restore_background(graph, source, path, output, payload, resolve, length, (width, height))
        elif action in {"depth", "matting"}:
            from tools.smart_canvas_video_vision import render
            render(path, output, payload, width, height, length)
        elif action == "opening":
            render_opening(path, output, payload, length)
        elif action == "crop":
            rect = payload.region
            if not rect or rect.x + rect.width > 1.000001 or rect.y + rect.height > 1.000001:
                raise HTTPException(422, "请在视频画面内框选区域。")
            x = min(width - 1, math.floor(rect.x * width + .5))
            y = min(height - 1, math.floor(rect.y * height + .5))
            w = min(width - x, max(16, math.floor(rect.width * width + .5)))
            h = min(height - y, max(16, math.floor(rect.height * height + .5)))
            out_w, out_h = max(16, w) // 2 * 2, max(16, h) // 2 * 2
            # The canvas samples the first frame at or after each output instant, holding the last frame until the end.
            sampling = "tpad=stop_mode=clone:stop=1,settb=AVTB,setpts='if(eq(N,0),0,PREV_INPTS-STARTPTS+1)',fps=30:round=up"
            filters = (f"crop={w}:{h}:{x}:{y}:exact=1,scale={out_w}:{out_h},setsar=1,{sampling},"
                       f"tpad=stop_mode=clone:stop=-1,trim=duration={length:.9f}")
            audio = next((s for s in info["streams"] if s["codec_type"] == "audio"), {})
            audio_codec = "copy" if audio.get("codec_name") == "aac" else "aac"
            encoder = h264_encoder(media_tool("ffmpeg"))
            quality = ["-crf", "16"] if "libx264" in encoder else []
            ffmpeg([*frame_input(path, 0), "-map", "0:v:0", "-vf", filters, "-map", "0:a:0?",
                    *encoder, *quality, "-pix_fmt", "yuv420p",
                    "-c:a", audio_codec, "-movflags", "+faststart", str(output)])
        if not output.is_file() or output.stat().st_size == 0:
            raise HTTPException(422, "视频工具没有输出有效文件。")
        result = {"type": "image" if capture else "video", "url": public_url(name, "output")}
        if action == "align-duration":
            result["title"] = f"对齐原片时长（补尾 {quality['framesToAdd']} 帧）"
        return result
    except Exception:
        output.unlink(missing_ok=True)
        raise
