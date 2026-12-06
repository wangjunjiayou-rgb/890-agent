"""Local duration and repetition checks for an existing cloud edit or continuation."""
from fractions import Fraction
from pathlib import Path

from fastapi import HTTPException
from PIL import Image, ImageChops, ImageStat

from tools.smart_canvas_timeline import h264_encoder, media_tool, probe_media


def video_stats(path):
    info = probe_media(path, "format=duration:stream=codec_type,avg_frame_rate,r_frame_rate,duration,nb_frames:stream_disposition=attached_pic")
    video = next((s for s in info["streams"] if s["codec_type"] == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not video:
        raise HTTPException(422, "未找到视频轨。")
    length = float(video.get("duration") or info["format"]["duration"])
    try:
        fps = Fraction(video["avg_frame_rate"])
        declared = Fraction(video["r_frame_rate"])
        frames = int(video["nb_frames"])
        constant = 1 <= fps <= 120 and fps == declared and abs(float(fps)*length-frames) < .06
    except (KeyError, ValueError, ZeroDivisionError):
        fps, frames, constant = 0, 0, False
    return length, fps, frames, constant


def replay_check(original, result, original_length, result_length, ffmpeg):
    if not (1 <= original_length <= 31 and 1 <= result_length <= 31):
        return None
    size = 96, 54
    def read(path):
        raw = ffmpeg(["-protocol_whitelist", "file", "-i", str(path), "-an", "-map", "0:V:0",
                      "-vf", "fps=24:start_time=0,scale=96:54:flags=area", "-frames:v", "744",
                      "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]).stdout
        stride = size[0]*size[1]*3
        return [Image.frombytes("RGB", size, raw[i:i+stride]) for i in range(0, len(raw), stride)]
    src, out = read(original), read(result)
    if min(len(src),len(out)) < 24:
        return None
    def diff(a,b):
        return ImageChops.difference(a,b).convert("L")
    def at(frames, t):
        return frames[min(len(frames)-1, max(0, round(t*(len(frames)-1))))]
    # Compare only pixels that genuinely change in the source. A still or nearly
    # static input cannot establish chronological replay.
    start, end = src[0], src[-1]
    movement = diff(start,end)
    for t in (.2,.4,.6,.8):
        movement = ImageChops.lighter(movement, diff(start,at(src,t)))
    mask = movement.point(lambda value: 255 if value >= 20 else 0)
    if mask.histogram()[255] < 20:
        return None
    def dist(a,b):
        return ImageStat.Stat(diff(a,b),mask).mean[0]
    span = dist(start,end)
    if span < 18 or dist(out[0],end) > min(20,span*.4):
        return None
    reset = next((i for i in range(1,7) if dist(out[i],start)<min(20,span*.4)
                  and dist(out[i],end)>span*.65 and dist(out[0],out[i])>span*.6), None)
    if reset is None:
        return None
    # Evidence of a return to the beginning alone could be a cut. Check that
    # several later moments also retrace distinguishable original images.
    matches = 0
    for t in (.22,.34,.46,.58,.7,.82):
        frame = at(out,t)
        expected = [at(src,t+d) for d in (-.08,-.04,0,.04,.08)]
        moving = [s for s in expected if min(dist(s,start),dist(s,end))>max(9,span*.2)]
        if moving and min(dist(frame,s) for s in moving)<min(18,span*.35):
            matches += 1
    return round(reset/24,3) if matches >= 3 else None


def check(graph, node, result, resolve, ffmpeg, *, align=False):
    operation = node.get("videoOperation") or {}
    kind = operation.get("type")
    parent = next((n for n in graph.get("nodes",[]) if n["id"]==operation.get("sourceId")), {})
    linked = any(e["from"]==parent.get("id") and e["to"]==node["id"] and e.get("role")=="video" for e in graph.get("connections",[]))
    if kind not in {"edit","extend"} or not linked or not parent.get("url") or parent["url"] != operation.get("sourceUrl"):
        raise HTTPException(409, "原片或引用关系已变化，请重新选择。")
    original = resolve(parent["url"])
    if not original or not Path(original).is_file():
        raise HTTPException(422, "未找到本地原片。")
    target, source_fps, source_frames, source_cfr = video_stats(original)
    length, fps, frames, cfr = video_stats(result)
    info = {"sourceUrl":parent["url"], "resultUrl":node["url"], "sourceDuration":target, "resultDuration":length,
            "framesToAdd":0, "returnTime":None}
    if kind == "extend":
        if align:
            raise HTTPException(422, "续写使用独立时长。")
        info["returnTime"] = replay_check(original,result,target,length,ffmpeg)
    elif source_cfr and cfr and fps == source_fps and 0 < target-length <= min(.5,target*.15):
        info["framesToAdd"] = max(0,source_frames-frames)
    return info


def pad(result, output, count, target, ffmpeg):
    if not count:
        raise HTTPException(422, "仅支持为轻微缩短的同帧率结果补尾。")
    encoder = h264_encoder(media_tool("ffmpeg"))
    if "libx264" in encoder:
        encoder = [*encoder,"-crf","16"]
    # Copy all result audio packets. Only the video receives additional frames.
    ffmpeg(["-protocol_whitelist","file","-i",str(result),"-map","0:V:0","-map","0:a?",
            "-vf",f"tpad=stop_mode=clone:stop={count}","-fps_mode","passthrough",
            *encoder,"-pix_fmt","yuv420p","-c:a","copy","-movflags","+faststart",str(output)])
    if abs(video_stats(output)[0]-target)>.003:
        raise HTTPException(422, "副本视频轨未能准确对齐原片时长。")
