"""Offline CPU depth maps and portrait mattes for workspace videos."""
import hashlib
import math
import os
import platform
import subprocess
import sys
import tempfile
import threading
from collections import deque
from fractions import Fraction
from pathlib import Path

import requests
from fastapi import HTTPException


ROOT = Path(__file__).resolve().parents[1] / "data" / "runtime" / "canvas-vision" / "v1"
SITE = ROOT / f"{sys.platform}-{platform.machine()}-py{sys.version_info.major}{sys.version_info.minor}" / "site"
NANODET_SOURCE = "https://huggingface.co/opencv/object_detection_nanodet/resolve/5bfd47077350a726ad440dd7bd1e1e35e8ebcfb2/"
MODELS = {
    "depth": ("depth.onnx", "https://github.com/isl-org/MiDaS/releases/download/v2_1/model-small.onnx",
              "2d8c6cb8f415229daf1eb041024208e2608c9f98e17c81cc7c6ecb449c56fd58"),
    "matting": ("human.onnx", "https://huggingface.co/opencv/human_segmentation_pphumanseg/resolve/e876e63603f6c65c1a22576bfd5fc7c07ecf9eb9/human_segmentation_pphumanseg_2023mar.onnx",
                "552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24"),
    "person_license": ("NanoDet-LICENSE.txt", NANODET_SOURCE + "LICENSE",
                       "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"),
    "person_detector": ("nanodet.onnx", NANODET_SOURCE + "object_detection_nanodet_2022nov.onnx",
                        "4b82da9944b88577175ee23a459dce2e26e6e4be573def65b1055dc2d9720186"),
}
_install_lock = threading.Lock()


def prepare(action):
    name, url, digest = MODELS[action]
    model = ROOT / name
    # New machines rebuild the runtime against their own Python, OS and CPU architecture.
    with _install_lock:
        ROOT.mkdir(parents=True, exist_ok=True)
        try:
            if not (SITE / ".installed").is_file():
                SITE.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(dir=SITE.parent) as tmp:
                    fresh = Path(tmp) / "site"
                    numpy = "2.2.6" if sys.version_info >= (3, 13) else "1.26.4"
                    subprocess.run([sys.executable, "-m", "pip", "--isolated", "install", "--no-input", "--no-deps",
                                    "--disable-pip-version-check", "--only-binary=:all:", "--index-url", "https://pypi.org/simple",
                                    "--target", str(fresh), "opencv-python-headless==4.10.0.84", "numpy==" + numpy],
                                   capture_output=True, check=True, timeout=240)
                    (fresh / ".installed").touch()
                    try:
                        fresh.rename(SITE)
                    except OSError:
                        if not (SITE / ".installed").is_file():
                            raise
            if not model.is_file() or hashlib.sha256(model.read_bytes()).hexdigest() != digest:
                with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
                    fresh = Path(tmp) / name
                    hasher = hashlib.sha256()
                    with requests.get(url, stream=True, timeout=(12, 90)) as response, fresh.open("wb") as out:
                        response.raise_for_status()
                        for chunk in response.iter_content(256 * 1024):
                            hasher.update(chunk)
                            out.write(chunk)
                    if hasher.hexdigest() != digest:
                        raise ValueError("model checksum mismatch")
                    os.replace(fresh, model)
        except (subprocess.SubprocessError, requests.RequestException, OSError, ValueError) as exc:
            raise HTTPException(503, "本地视觉组件未就绪，请确认网络可访问 PyPI、OpenCV 或 MiDaS 模型下载后重试。") from exc
    return model


def render(path, output, payload, width, height, length):
    from tools.smart_canvas_timeline import h264_encoder, media_tool, probe_media

    action = payload.action
    if action == "depth":
        if length > 180.05 or (payload.resolution == "720p" and length > 30.05):
            raise HTTPException(422, "深度视频最长 3 分钟，720 P 最长 30 秒。")
        short_side = int(payload.resolution[:-1])
        factor = short_side / min(width, height)
        width, height = (max(2, round(n * factor / 2) * 2) for n in (width, height))
    if width * height > 4096 * 2160:
        raise HTTPException(422, "当前视频画幅超出本地 4K 处理范围。")
    info = probe_media(str(path), "stream=codec_type,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic")
    stream = next(s for s in info["streams"] if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic"))
    try:
        fps = Fraction(stream.get("avg_frame_rate", "0/0"))
    except (ValueError, ZeroDivisionError):
        fps = Fraction(stream.get("r_frame_rate", "25/1"))
    if not 0 < fps <= 240:
        raise HTTPException(422, "无法确定视频帧率。")
    model = prepare(action)
    binary = media_tool("ffmpeg")
    options = h264_encoder(binary) if action == "depth" else []
    if action == "matting":
        try:
            prepare("person_license")
            options = [str(prepare("person_detector"))]
        except HTTPException:
            pass  # An existing offline installation can still use its original human matte.
    # Difficult portrait clips can require a second pass. Allow for their frame count at high FPS.
    timeout = max(180, math.ceil(length * (max(12, float(fps) / 2) if action == "matting" else 12)))
    try:
        result = subprocess.run([sys.executable, "-B", str(Path(__file__).resolve()), action, str(model), str(path),
                                 str(output), str(width), str(height), str(fps), binary, *options],
                                capture_output=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(422, "本地视频推理超时或媒体组件无法启动。") from exc
    if result.returncode == 3:
        raise HTTPException(422, "全片未识别到可提取的人像，请选择人物清晰可见的视频。")
    if result.returncode:
        raise HTTPException(422, "本地视频推理未完成，请检查视频文件、FFmpeg 与视觉组件。")


def refine_portrait(model, detail, coarse, hold, hold_frames):
    """Re-segment an isolated person. Keep the original mask on uncertain frames."""
    import cv2
    import numpy as np

    height, width = coarse.shape
    _, _, stats, _ = cv2.connectedComponentsWithStats((coarse >= .7).astype("uint8"))
    components = sorted((s for s in stats[1:] if s[4] >= 24), key=lambda s: -s[4])
    if len(components) > 1 and components[1][4] >= max(32, components[0][4] * .1):
        return coarse, hold_frames
    if hold or not components:
        return coarse, max(0, hold - 1)
    x, y, w, h, area = components[0]
    pad = math.ceil(.45 * max(w, h))
    left, top = max(0, x-pad), max(0, y-pad)
    right, bottom = min(width, x+w+pad), min(height, y+h+pad)
    if area < 48 or (right-left)*(bottom-top) > .72 * width*height:
        return coarse, 0

    patch = detail[2*top:2*bottom, 2*left:2*right]
    zoom = cv2.resize(patch, (width, height), interpolation=cv2.INTER_LINEAR)
    model.setInput(cv2.dnn.blobFromImage(zoom, 1/127.5, mean=(127.5, 127.5, 127.5)))
    fine = cv2.resize(model.forward()[0, 1], (right-left, bottom-top), interpolation=cv2.INTER_LINEAR)
    _, labels, fine_stats, _ = cv2.connectedComponentsWithStats((fine >= .5).astype("uint8"))
    initial = coarse[top:bottom, left:right]
    core = initial >= .8
    overlaps = np.bincount(labels[core], minlength=int(labels.max())+1)
    if overlaps.size < 2 or not core.any():
        return coarse, 0
    index = 1 + int(overlaps[1:].argmax())
    if overlaps[index] < .9 * core.sum():
        return coarse, 0
    subject = labels == index
    if any(i != index and row[4] >= max(32, fine_stats[index, 4] * .1)
           for i, row in enumerate(fine_stats[1:], 1)):
        return coarse, hold_frames
    # Require agreement with both the main body and its lower, often partly occluded region.
    lower = (initial >= .5) & (np.arange(top, bottom)[:, None] >= y + .6*h)
    if (subject.sum() > 1.9 * (initial >= .5).sum()
            or (lower.sum() >= 12 and (lower & subject).sum() < .85 * lower.sum())):
        return coarse, 0

    near_subject = cv2.dilate(subject.astype("uint8"), np.ones((5, 5), "uint8")).astype(bool)
    yy, xx = np.ogrid[:bottom-top, :right-left]
    distance = np.minimum(np.minimum(xx, right-left-xx-1), np.minimum(yy, bottom-top-yy-1))
    fade = np.clip(distance / max(1, .5 * pad), 0, 1)
    floor = initial * np.clip((initial-.45)/.4, 0, 1)
    corrected = .2 * initial + .8 * np.maximum(np.where(near_subject, fine, 0), floor)
    _, soft_labels = cv2.connectedComponents((initial > .08).astype("uint8"))
    soft_index = np.bincount(soft_labels[core]).argmax()
    # Leave other low-confidence fragments alone if they do not belong to this subject.
    belongs = soft_labels == soft_index
    affected = belongs | (near_subject & (soft_labels == 0))
    out = coarse.copy()
    region = out[top:bottom, left:right]
    region[:] = np.where(affected, (1-fade)*initial + fade*corrected, initial)
    # Use the original RGB crop to distinguish clothing from the background at uncertain edges.
    guide = cv2.resize(region, (patch.shape[1], patch.shape[0]))
    seeds = np.where(guide >= .5, cv2.GC_PR_FGD, cv2.GC_PR_BGD).astype("uint8")
    seeds[guide <= .03] = cv2.GC_BGD
    seeds[guide >= .95] = cv2.GC_FGD
    foreground = np.count_nonzero(seeds & 1)
    if min(foreground, seeds.size - foreground) >= 5:  # GrabCut fits five colours per class.
        cv2.setRNGSeed(0)  # Keep identical frames stable across runs.
        cv2.grabCut(patch, seeds, None, None, None, 1, cv2.GC_INIT_WITH_MASK)
        color = cv2.resize((seeds & 1).astype("float32"), (right-left, bottom-top), interpolation=cv2.INTER_AREA)
        semantic = region[affected]
        blended = .65 * semantic + .35 * color[affected]
        # Colour segmentation can trim narrow limbs recovered by the closer model view.
        foreground_mask = (region >= .5).astype("uint8")
        opened = cv2.morphologyEx(foreground_mask, cv2.MORPH_OPEN,
                                  cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
        thin = (foreground_mask != opened)[affected]
        recovered = np.maximum(semantic - initial[affected], 0)
        region[affected] = blended + thin * recovered * np.maximum(semantic - blended, 0)
    return out, 0


def recover_moving_people(model, image, plane, history):
    """Restore coherent crowd regions supported by a second view and motion independent of the camera."""
    import cv2
    import numpy as np

    if not history or (np.array_equal(image, history[-1]) and np.array_equal(image, history[0])):
        return plane
    model.setInput(cv2.dnn.blobFromImage(cv2.flip(image, 1), 1 / 127.5, mean=(127.5,)*3))
    mirror = np.clip(model.forward()[0, 1, :, ::-1], 0, 1)
    average = (plane + mirror) * .5
    added = (average >= .5) & (plane < .5)
    seeds = ((mirror >= .8) & added).astype("uint8")
    interior = cv2.morphologyEx(seeds, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    if not np.any(interior):
        return plane

    _, labels = cv2.connectedComponents(added.astype("uint8"))
    regions = set(np.unique(labels[interior != 0]))
    moving = set()
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    y, x = np.indices(gray.shape, dtype=np.float32)
    grid = np.dstack((x, y))
    sample = grid[4::8, 4::8].reshape(-1, 2)
    # A longer interval can expose a slowly moving limb that barely moves between adjacent frames.
    references = [history[-1]]
    if len(history) == history.maxlen and len(history) > 1:
        references.append(history[0])
    for ref in references:
        previous = cv2.cvtColor(ref, cv2.COLOR_RGB2GRAY)
        flow = cv2.calcOpticalFlowFarneback(gray, previous, None, .5, 3, 15, 3, 5, 1.2, 0)
        destinations = sample + flow[4::8, 4::8].reshape(-1, 2)
        camera, inliers = cv2.estimateAffinePartial2D(sample, destinations, method=cv2.RANSAC, ransacReprojThreshold=1.5)
        if camera is None or inliers.mean() < .5:
            continue
        residual = np.linalg.norm((grid + flow) - cv2.transform(grid, camera), axis=-1)
        median = np.median(residual)
        threshold = max(1., median + 3 * np.median(np.abs(residual - median)))
        moving.update(i for i in regions - moving if np.median(residual[labels == i]) > threshold)
        if moving == regions:
            break
    if not moving:
        return plane
    mask = cv2.dilate(np.isin(labels, list(moving)).astype("uint8"), np.ones((3, 3), "uint8"))
    return np.where(mask, np.maximum(plane, average), plane)


def person_boxes(net, image):
    """Decode the COCO person boxes of the 416 px NanoDet-Plus model."""
    import cv2
    import numpy as np

    h, w = image.shape[:2]
    nw, nh = max(1, int(416*w/max(w,h))), max(1, int(416*h/max(w,h)))
    left, top = (416-nw)//2, (416-nh)//2
    canvas = np.zeros((416,416,3), np.float32)
    canvas[top:top+nh,left:left+nw] = cv2.resize(image,(nw,nh),interpolation=cv2.INTER_AREA)
    canvas -= (103.53,116.28,123.675)
    canvas /= (57.375,57.12,58.395)
    net.setInput(cv2.dnn.blobFromImage(canvas))
    outputs = net.forward(net.getUnconnectedOutLayersNames())
    boxes, scores, classes = [], [], []
    for stride, probabilities, offsets in zip((8,16,32,64),outputs[::2],outputs[1::2]):
        probabilities = probabilities.reshape(-1,80)
        confidence = probabilities.max(axis=1)
        index = np.flatnonzero(confidence > .35)
        if not index.size:
            continue
        y, x = np.divmod(index,416//stride)
        cx, cy = x*stride+(stride-1)/2, y*stride+(stride-1)/2
        weights = np.exp(offsets.reshape(-1,4,8)[index])
        distance = (weights @ np.arange(8))/weights.sum(axis=2)*stride
        x1,y1,x2,y2 = np.clip([cx-distance[:,0],cy-distance[:,1],cx+distance[:,2],cy+distance[:,3]],0,416)
        boxes.extend(np.column_stack((x1,y1,x2-x1,y2-y1)).tolist())
        scores.extend(confidence[index].tolist())
        classes.extend(probabilities[index].argmax(axis=1))
    people = []
    if 0 in classes:
        for i in cv2.dnn.NMSBoxes(boxes,scores,.35,.6):
            if classes[i] == 0:
                x,y,bw,bh = boxes[i]
                bounds = np.array([(x-left)*w/nw,(y-top)*h/nh,(x+bw-left)*w/nw,(y+bh-top)*h/nh])
                bounds = np.clip(bounds,0,[w,h,w,h])
                people.append((np.rint(bounds) if w==h else bounds).astype(int))
    return people


def nearby_person_boxes(detector, image, prior):
    """Re-detect the person in the current frame, keeping context around the previous box."""
    x, y, right, bottom = prior
    span = max(right-x, bottom-y)
    height, width = image.shape[:2]
    side = min(10*span, width, height)
    left = max(0, min(width-side, (x+right-side)//2))
    top = max(0, min(height-side, (y+bottom-side)//2))
    boxes = []
    for x1, y1, x2, y2 in person_boxes(detector, image[top:top+side, left:left+side]):
        x1, x2, y1, y2 = left+x1, left+x2, top+y1, top+y2
        if (abs(x1+x2-x-right) <= span and abs(y1+y2-y-bottom) <= span
                and span/2 <= max(x2-x1, y2-y1) <= 2*span):
            boxes.append((x1, y1, x2, y2))
    return boxes


def distant_portrait(detector, model, detail, coarse, dimensions, recover, prior=None):
    """Confirm weak foreground with an independent detector and re-segment distant people in their boxes."""
    import cv2
    import numpy as np

    candidate = coarse > .65
    count = np.count_nonzero(candidate)
    if count >= candidate.size/16:
        return True, None, None
    w,h = dimensions
    image = cv2.resize(detail,(w,h))
    foreground = cv2.resize(candidate.astype('uint8'),(w,h),interpolation=cv2.INTER_NEAREST)
    foreground_count = foreground.sum()
    added = None
    confirmed = False
    boxes = person_boxes(detector,image)
    searching_crop = not boxes and prior is not None
    if searching_crop:
        boxes = nearby_person_boxes(detector,image,prior)
    anchor = None
    for x,y,xx,yy in boxes:
        bw,bh = xx-x,yy-y
        if count > coarse.size*.003 and foreground_count and foreground[y:yy,x:xx].sum() >= foreground_count*.5:
            confirmed = True
        if not recover or not (0 < bw <= w/4 and 0 < bh <= h/4):
            continue
        side = min(round(1.5*max(bw,bh)),w,h)
        left = int(np.clip((x+xx-side)//2,0,w-side))
        top = int(np.clip((y+yy-side)//2,0,h-side))
        crop = cv2.resize(image[top:top+side,left:left+side],(192,192))
        model.setInput(cv2.dnn.blobFromImage(crop,1/127.5,mean=(127.5,)*3))
        local = cv2.resize(model.forward()[0,1],(side,side))
        x1,y1,x2,y2 = max(left,x),max(top,y),min(left+side,xx),min(top+side,yy)
        mask = local[y1-top:y2-top,x1-left:x2-left]
        if np.count_nonzero(mask >= .5) >= bw*bh*.15:
            confirmed = True
            # Only a full-frame detection confirmed by segmentation can start a new search window.
            if not searching_crop and len(boxes) == 1:
                anchor = (x,y,xx,yy)
            if added is None:
                added = np.zeros((h,w),np.float32)
            target = added[y1:y2,x1:x2]
            np.maximum(target,mask,out=target)
    return confirmed, cv2.resize(added,coarse.shape[::-1]) if added is not None else None, anchor


def worker(action, model_path, path, output, width, height, fps, binary, *encoder):
    args = (action, model_path, path, output, width, height, fps, binary, *encoder)
    status = _render_planes(*args)
    if status == 4:
        # The original segmentation rejected the whole clip. Its weak masks can be mostly
        # background, so export just the independently confirmed people in a second pass.
        status = _render_planes(*args, recovered_only=True)
    return status


def _render_planes(action, model_path, path, output, width, height, fps, binary, *encoder, recovered_only=False):
    sys.path.insert(0, str(SITE))
    import cv2
    import numpy as np

    # OpenCV's Python bindings do not open Unicode filenames reliably on Windows.
    cv2.setNumThreads(min(6, os.cpu_count() or 1))
    model = cv2.dnn.readNetFromONNX(np.fromfile(model_path, dtype=np.uint8))
    depth = action == "depth"
    detector = None
    if not depth:
        license_name, _, license_hash = MODELS["person_license"]
        detector_name, _, detector_hash = MODELS["person_detector"]
        weights = Path(encoder[0]) if encoder else Path(model_path).with_name(detector_name)
        try:
            license_bytes = weights.with_name(license_name).read_bytes()
            data = weights.read_bytes()
            if hashlib.sha256(data).hexdigest() == detector_hash and hashlib.sha256(license_bytes).hexdigest() == license_hash:
                detector = cv2.dnn.readNetFromONNX(np.frombuffer(data,dtype=np.uint8))
        except (OSError, cv2.error):
            pass
    scale = min(1.,384/max(int(width),int(height)))
    detector_size = tuple(max(1,round(int(n)*scale)) for n in (width,height))
    size = 256 if depth else 192
    dimensions = f"{width}:{height}"
    common = [binary, "-hide_banner", "-loglevel", "error", "-y", "-nostdin"]
    input_file = ["-protocol_whitelist", "file", "-i", path]
    # Decode once. The top-left tile is the legacy 192 px input. A second view below
    # retains enough detail for small, distant subjects without a full-size frame pipe.
    decode_filter = (f"fps={fps},scale={size}:{size}:flags=bicubic" if depth else
                     f"fps={fps},split[base][detail];[base]scale=192:192:flags=bicubic,format=rgb24,pad=384:192:0:0[top];"
                     "[detail]scale=384:384:flags=bicubic,format=rgb24[zoom];[top][zoom]vstack")
    decode = [*common, *input_file, "-map", "0:V:0", "-vf", decode_filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]
    encode = [*common, "-f", "rawvideo", "-pixel_format", "gray", "-video_size", f"{size}x{size}",
              "-framerate", fps, "-i", "pipe:0", *input_file]
    if depth:
        encode += ["-map", "0:v:0", "-map", "1:a:0?", "-vf", "scale=" + dimensions + ":flags=bicubic,setsar=1",
                   *encoder, "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"]
    else:
        graph = (f"[0:v]scale={dimensions}:flags=bilinear,format=gray[mask];"
                 f"[1:V:0]fps={fps},setpts=PTS-STARTPTS,format=yuva420p[fg];[fg][mask]alphamerge=shortest=1[out]")
        encode += ["-filter_complex", graph, "-map", "[out]", "-map", "1:a:0?", "-c:v", "libvpx-vp9",
                   "-pix_fmt", "yuva420p", "-auto-alt-ref", "0", "-row-mt", "1", "-deadline", "realtime",
                   "-cpu-used", "6", "-crf", "27", "-b:v", "0", "-c:a", "libopus"]
    interval = previous_image = None
    count, found, original_found, hold = 0, False, False, 0
    hold_frames = max(1, round(float(Fraction(fps)) / 4))
    recent_person = None
    search_until = 0
    portrait_history = deque(maxlen=max(1, round(float(Fraction(fps)) / 6)))
    input_height, input_width = (size, size) if depth else (576, 384)
    with subprocess.Popen(decode, stdout=subprocess.PIPE) as reader:
        try:
            with subprocess.Popen([*encode, output], stdin=subprocess.PIPE) as writer:
                try:
                    while raw := reader.stdout.read(input_height * input_width * 3):
                        frame = np.frombuffer(raw, np.uint8).reshape(input_height, input_width, 3)
                        image = frame[:size, :size]
                        if depth:
                            blob = cv2.dnn.blobFromImage(image, 1 / 255.)
                        else:
                            blob = cv2.dnn.blobFromImage(image, 1 / 127.5, mean=(127.5, 127.5, 127.5))
                        model.setInput(blob)
                        scores = model.forward()[0]
                        if depth:
                            bounds = np.percentile(scores, (2, 98))
                            # Keep brightness consistent between nearby frames, reset at scene cuts.
                            if interval is not None and cv2.norm(image, previous_image, cv2.NORM_L1) / image.size < 28:
                                bounds = .9 * interval + .1 * bounds
                            plane = np.clip((scores - bounds[0]) / max(bounds[1] - bounds[0], 1e-6), 0, 1)
                            interval, previous_image = bounds, image
                        else:
                            plane = np.clip(scores[1], 0, 1)
                            coarse = plane
                            original_found = original_found or np.count_nonzero(coarse > .65) > size * size * .003
                            # A previous shot's crowd must not suppress refinement of a new solo shot.
                            # A brightness jump alone can be a flash, so also compare frame structure.
                            if (portrait_history and cv2.norm(image, portrait_history[-1], cv2.NORM_L1) / image.size >= 28
                                    and cv2.matchTemplate(image, portrait_history[-1], cv2.TM_CCOEFF_NORMED)[0, 0] < .4):
                                hold = 0
                                portrait_history.clear()
                                recent_person = None
                            plane, hold = refine_portrait(model, frame[size:], plane, hold, hold_frames)
                            if hold:
                                plane = recover_moving_people(model, image, plane, portrait_history)
                            # Preserve an already visible subject. Only fill a frame when the original matte
                            # has less foreground than the worker's minimum person-area threshold.
                            missing = np.count_nonzero(plane >= .5) <= size * size * .003
                            extra = None
                            if detector is not None and (recovered_only or not found or missing):
                                try:
                                    recover = missing or recovered_only
                                    prior = recent_person if recover and count <= search_until else None
                                    confirmed, extra, anchor = distant_portrait(detector, model, frame[size:], coarse, detector_size, recover, prior)
                                    if anchor is not None:
                                        recent_person = anchor
                                        search_until = count + hold_frames
                                    found = found or (extra is not None if recovered_only else confirmed)
                                    if extra is not None and not recovered_only:
                                        plane = np.maximum(plane,extra)
                                except cv2.error:
                                    detector = None
                            if recovered_only:
                                plane = extra if extra is not None else np.zeros_like(plane)
                            portrait_history.append(image.copy())
                        writer.stdin.write((plane * 255).round().astype(np.uint8).tobytes())
                        count += 1
                finally:
                    writer.stdin.close()
        finally:
            reader.stdout.close()
    if not count or reader.returncode or writer.returncode:
        return 2
    if recovered_only and detector is None:
        return 3
    if not depth and detector is not None and found and not original_found and not recovered_only:
        return 4
    return 0 if depth or found or (detector is None and original_found) else 3


if __name__ == "__main__":
    sys.exit(worker(*sys.argv[1:]))
