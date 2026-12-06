"""Scene graph operations for the Agent conversation attached to one smart canvas."""
import asyncio
import copy
import json
import math
import re
import time
import uuid
from pathlib import Path

from fastapi import HTTPException
from tools.canvas_image_receipts import partial_image_counts
from tools.smart_canvas_timeline import checked_times, export_saved_timeline, is_single_video_trim, probe_media
from tools.workspace_state import atomic_json
from .broker import _result

DEFAULT_IMAGE_MODEL = "gpt-image-2.6-flare-ext"
IMAGE_MODELS = {"gpt-image-2.5-flare", "gpt-image-2.5-sunburst", DEFAULT_IMAGE_MODEL, "gpt-image-2.6-sunburst-ext"}
WIDE_GRID_PRESETS = {"多机位九宫格", "剧情推演四宫格", "场景设定图", "电影级光影校正"}
VIDEO_MODELS = {"doubao-seedance-2.0", "doubao-seedance-2.5", "seedance-2-5-flash", "magi-2"}
VIDEO_MODES = ("text", "omni", "image", "frames", "references", "edit", "extend")
NODE_MENTION = re.compile(r"\{\{Node ([^\s{}]+)\}\}")
HISTORY_FIELDS = ("prompt", "model", "ratio", "resolution", "duration", "count",
                  "generateAudio", "direction", "videoMode", "videoOperation", "markers",
                  "taskPreset", "videoCameraPresets", "imageRefMode", "imageEdit")


def retired_image_feature(node):
    if not isinstance(node, dict) or node.get("type") != "image":
        return ""
    edit = node.get("imageEdit")
    if isinstance(edit, dict) and edit.get("mode") in ("upscale", "emotion"):
        return edit["mode"]
    preset = node.get("taskPreset")
    if isinstance(preset, dict) and isinstance(preset.get("name"), str):
        name = "".join(preset["name"].split())
        if name in {"产品设定图", "25宫格连贯分镜", "画面推演-3秒后", "画面推演-5秒前"}:
            return name
    return ""


def _public_job(job):
    return {k: v for k, v in job.items() if k not in {"historySettings", "previousHistoryEdit"}}


def _job_response(job):
    return _result(json.dumps(_public_job(job), ensure_ascii=False))


def _failed_key(node):
    receipt = node.get("receipt") or {}
    if receipt.get("status") == "failed" or (receipt.get("status") is None and (node.get("error") or receipt.get("error"))):
        return receipt.get("request") or receipt.get("task_id")


def _retained_failures(node):
    failures = node.get("historyFailures") or []
    key = _failed_key(node)
    if node.get("type") not in {"image","video"} or not key:
        return failures
    receipt = node["receipt"]
    details = {field:receipt[field] for field in ("task_id","upstream_task_id","timed_out") if receipt.get(field)}
    for row in [*failures, *node.get("historyEdits", [])]:
        if row["key"] == key:
            row.update(details)
            return failures
    error = node.get("error") or receipt.get("error")
    row = {"key":key, "status":"failed", "error":str(error or "媒体生成失败"), **details}
    stamp = receipt.get("time") or receipt.get("timestamp")
    if type(stamp) in (float, int) and math.isfinite(stamp) and stamp > 0:
        row["time"] = int(stamp if stamp >= 1e12 else stamp * 1000)
    return [row, *failures][:10]


def _archive_partial_image(node):
    receipt = node.get("receipt") or {}
    if node.get("type") != "image" or not receipt.get("partial") or node.get("importedAsset"):
        return
    keys = [receipt[k] for k in ("request", "task_id") if receipt.get(k)]
    if not keys:
        return
    history = node.setdefault("imageHistory", [])
    group = [v for v in history if v.get("batch") in keys and v.get("generated") is not False]
    key = group[0]["batch"] if group else keys[0]
    if not node.get("keptHistoryKey") or node["keptHistoryKey"] in keys:
        # Old canvases recorded the output URLs before imageHistory carried batch IDs.
        versions = {v["url"]:v for v in history}
        for url in node.get("outputs", [node.get("url")]) or []:
            if not url or url == (node.get("userUpload") or {}).get("url"):
                continue
            entry = versions.get(url)
            if entry is None:
                entry = versions[url] = {"url":url, "generated":True}
                history.append(entry)
            if not entry.get("batch") and entry.get("generated") is not False:
                entry["batch"] = key
                group.append(entry)
    if group:
        anchor = next((v for v in group if v.get("partialReceipt")), group[0])
        for entry in group:
            entry["batch"] = key
        anchor["partialReceipt"] = receipt.copy()


def _capture_history(node, graph, nodes):
    _archive_partial_image(node)
    incoming = [e for e in graph["connections"] if e["to"] == node["id"]]
    sources = {edge["from"]: nodes[edge["from"]] for edge in incoming}
    settings = copy.deepcopy({
        "params": {k: node[k] for k in HISTORY_FIELDS if k in node},
        "inputs": incoming,
        "sources": {nid: (src.get("prompt") if src.get("type") in {"text", "script"} else src.get("url")) or ""
                    for nid, src in sources.items()}
    })
    return _history_snapshot(node, settings)


def _history_snapshot(node, settings):
    snapshot = {"historySettings": settings}
    url = node.get("url")
    active_key = _failed_key(node) or node.get("keptHistoryKey")
    active = next((v for v in [*node.get("historyEdits", []), *_retained_failures(node)] if v["key"] == active_key), {})
    if not active and url:
        entries = node.get(node["type"] + "History", [])
        primary = next((v for v in entries if v["url"] == url), {})
        if primary.get("batch"):
            group = [v for v in entries if v.get("batch") == primary["batch"]]
            files = [v["url"] for v in group]
        else:
            files = node.get("outputs") or []
            files = files if url in files else [url]
            group = [v for v in entries if not v.get("batch") and v["url"] in files]
        active = next((dict(v, urls=files) for v in group if v.get("settings")), {})
        if active:
            partial = next((v["partialReceipt"] for v in group if v.get("partialReceipt")), None)
            if partial:
                active["partialReceipt"] = partial
    saved = active.get("settings")
    if saved and any(saved.get(k) != settings[k] for k in ("params", "inputs", "sources") if k != "sources" or k in saved):
        draft = {"key":"edit-" + str(uuid.uuid4()), "urls":list(active.get("urls", [])), "current":True, "settings":settings}
        if active.get("status") != "failed":
            draft["url"] = url
        draft.update({k:active[k] for k in ("generated","projection","status","error","task_id","upstream_task_id","timed_out","partialReceipt") if k in active})
        snapshot["previousHistoryEdit"] = draft
    return snapshot


def _save_history_edit(node, draft, stamp):
    if not draft:
        return
    entries = node.get("historyEdits", [])
    if not any(v["key"] == draft["key"] for v in entries):
        entry = {k:v for k,v in draft.items() if k != "current"}
        node["historyEdits"] = [dict(entry, time=stamp), *entries][:10]

def set_video_mode(node, edges, nodes, mode):
    """Update saved reference roles after all of the Agent's graph operations."""
    if mode not in VIDEO_MODES or node.get("type") != "video":
        raise ValueError("请选择可用的视频生成模式")
    media = [edge for edge in edges if edge["to"] == node["id"] and nodes[edge["from"]]["type"] not in {"text", "script"}]
    photos = [edge for edge in media if nodes[edge["from"]]["type"] in {"image", "director"}]
    clips = [edge for edge in media if nodes[edge["from"]]["type"] in {"video", "edit"}]
    if node.get("videoOperation") and node["videoOperation"].get("type") != mode:
        raise ValueError("此草稿使用所选片段，操作已固定")
    if (mode == "text" and media) or (mode != "text" and not media):
        raise ValueError("视频生成模式与当前连接的素材不匹配")
    if mode in {"image", "frames", "references"} and (not photos or
            (mode == "image" and len(photos) != 1) or (mode == "frames" and len(photos) > 2)):
        raise ValueError("图生视频需要一张图片，首尾帧需要一至两张，图片参考至少需要一张")
    if mode in {"edit", "extend"} and (not clips or node.get("model") not in {"doubao-seedance-2.5", "seedance-2-5-flash"}):
        raise ValueError("视频编辑和续写需要 Seedance 2.5 或 Flash 并连接源视频")
    if mode == "omni" and not photos and not clips and node.get("model", "doubao-seedance-2.0") == "doubao-seedance-2.0":
        raise ValueError("此模型的音频参考还需要图片或视频")
    framed = mode in {"image", "frames"}
    first = (next((e for e in photos if e["role"] == "first_frame"), None)
             or next((e for e in photos if e.get("frameRole") == "first_frame"), None)
             or next((e for e in photos if e["role"] != "last_frame" and e.get("frameRole") != "last_frame"), None)
             or (photos[0] if photos else None))
    for edge in photos:
        if not framed:
            if edge["role"] in {"first_frame", "last_frame"}:
                edge["frameRole"] = edge["role"]
            edge["role"] = "reference_image"
        else:
            edge["role"] = "first_frame" if edge is first else "last_frame"
    node.update(videoMode=mode, imageRefMode="frames" if framed else "references")

def canvas_chat_history(service, user, conversation_id="", scope_canvas_id=""):
    directory = service.directory(user) / "canvas-bindings"
    if conversation_id and not re.fullmatch(r"[a-f0-9]{32}", conversation_id):
        return {"conversations": []}
    bindings = [directory / (conversation_id + ".json")] if conversation_id else directory.glob("*.json")
    canvases = {}
    projects = service.n["smart_project_metadata"]()
    if scope_canvas_id:
        if not re.fullmatch(r"[a-f0-9]{32}", scope_canvas_id):
            return {"conversations": []}
        scope = service.n["cached_canvas_record_for_file"](scope_canvas_id + ".json")
        if not scope or scope["kind"] != "smart" or scope.get("deleted_at"):
            return {"conversations": []}
        scope_key = scope.get("smart_project_id") or scope_canvas_id
        if projects.get(scope_key, {}).get("deleted_at"):
            return {"conversations": []}
        canvases[scope_canvas_id] = scope
    chats = []
    for binding in bindings:
        try:
            canvas_id = json.loads(binding.read_text(encoding="utf-8")).get("canvas_id", "")
        except (FileNotFoundError, ValueError):
            continue
        if not re.fullmatch(r"[a-f0-9]{32}", canvas_id):
            continue
        if canvas_id not in canvases:
            canvases[canvas_id] = service.n["cached_canvas_record_for_file"](canvas_id + ".json")
        canvas = canvases[canvas_id]
        if not canvas or canvas["kind"] != "smart" or canvas.get("deleted_at") or projects.get(canvas.get("smart_project_id"), {}).get("deleted_at"):
            continue
        if scope_canvas_id and (canvas.get("smart_project_id") or canvas_id) != scope_key:
            continue
        try:
            chat = service.n["load_conversation"](user, binding.stem)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        first = next((message for message in chat.get("messages", []) if message.get("role") == "user"), None)
        if chat.get("archived") or (first is None and not conversation_id):
            continue
        title = (first or {}).get("text") or (first or {}).get("content")
        chats.append({"id":chat["id"], "title":canvas_history_title(chat, title), "metadata_revision":chat.get("metadata_revision", 0),
                      "canvas_id":canvas_id, "canvas_title":canvas["title"], "updated_at":chat.get("updated_at", 0)})
    return {"conversations": sorted(chats, key=lambda row: (row["updated_at"], row["id"]), reverse=True)}


def canvas_history_title(chat, first_text):
    if chat.get("title_edited") or not isinstance(first_text, str) or not first_text:
        return chat["title"]
    return first_text[:80]


def conversation(service, user, canvas_id, action="current", selected=""):
    n = service.n
    if not re.fullmatch(r"[a-f0-9]{32}", canvas_id) or n["load_canvas"](canvas_id).get("kind") != "smart":
        raise ValueError("请选择智能画布")
    with n["CONVERSATION_LOCK"]:
        directory = service.directory(user) / "canvas-bindings"
        directory.mkdir(parents=True, exist_ok=True)
        index = directory / (canvas_id + ".chat")
        if action == "list":
            chats = []
            for binding in directory.glob("*.json"):
                if json.loads(binding.read_text(encoding="utf-8")).get("canvas_id") != canvas_id:
                    continue
                try:
                    item = n["load_conversation"](user, binding.stem)
                except HTTPException as exc:
                    if exc.status_code == 404:
                        continue
                    raise
                first = next((m.get("text") or m.get("content") for m in item.get("messages", [])
                              if m.get("role") == "user"), "")
                chats.append({"id": item["id"], "title": canvas_history_title(item, first),
                              "updated_at": item.get("updated_at", 0)})
            return {"conversations": sorted(chats, key=lambda chat: chat["updated_at"], reverse=True)}
        if action == "select":
            if not re.fullmatch(r"[a-f0-9]{32}", selected):
                raise ValueError("无效的会话")
            binding = directory / (selected + ".json")
            if not binding.is_file() or json.loads(binding.read_text(encoding="utf-8")).get("canvas_id") != canvas_id:
                raise ValueError("此会话不属于当前画布")
            chat = n["load_conversation"](user, selected)
        elif action not in {"current", "create"}:
            raise ValueError("未知的会话操作")
        elif action == "current" and index.exists():
            cid = index.read_text(encoding="ascii")
            try:
                return n["load_conversation"](user, cid)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
            remaining = conversation(service, user, canvas_id, "list")["conversations"]
            if remaining:
                return conversation(service, user, canvas_id, "select", remaining[0]["id"])
        if action != "select":
            chat = n["new_conversation"](user, "画布 · " + n["load_canvas"](canvas_id)["title"])
            atomic_json(str(directory / (chat["id"] + ".json")), {"canvas_id": canvas_id})
        temp = index.with_suffix(".chat.tmp")
        temp.write_text(chat["id"], encoding="ascii")
        temp.replace(index)
        return chat


def callback(service, user, task):
    cid = task.get("conversation_id") or ""
    if not re.fullmatch(r"[a-f0-9]{32}", cid):
        return None
    binding = service.directory(user) / "canvas-bindings" / (cid + ".json")
    if not binding.is_file():
        return None
    canvas_id = json.loads(binding.read_text(encoding="utf-8"))["canvas_id"]
    def call(args):
        if args.get("export"):
            if args.get("operations") or args.get("generate") or not isinstance(args.get("revision"), int):
                return _result("请先保存时间线，读取版本后单独导出。", False)
            try:
                receipt = export_saved_timeline(service.n, canvas_id, args["export"], args["revision"])
            except HTTPException as exc:
                return _result(str(exc.detail), False)
            return _result(json.dumps({"node": args["export"], "url": receipt["url"], "duration": receipt["duration"]}))
        if args.get("generate"):
            future = asyncio.run_coroutine_threadsafe(generate(service.n, canvas_id, args), service.loop)
            return future.result(30)
        if not args.get("operations"):
            graph = service.n["load_canvas"](canvas_id)
            for node in graph["nodes"]:
                job_id = (node.get("job") or {}).get("id")
                if job_id and (node.get("imageEdit") or {}).get("mode") == "upscale":
                    try:
                        fetch = service.n["get_canvas_upscale_task"](uuid.UUID(job_id))
                        result = asyncio.run_coroutine_threadsafe(fetch, service.loop).result(30)
                    except (ValueError, HTTPException):
                        continue
                    store_media_result(service.n, canvas_id, node["id"], job_id, result)
        return execute(service.n, canvas_id, args)
    return call


def store_media_result(n, canvas_id, node_id, task_id, task=None):
    if task is None:
        with n["CANVAS_TASK_LOCK"]:
            task = dict(n["CANVAS_TASKS"].get(task_id) or {})
    if task.get("status") not in {"succeeded","failed"}:
        return
    with n["CANVAS_LOCK"]:
        try:
            graph = n["load_canvas"](canvas_id)
        except HTTPException as exc:
            if exc.status_code == 404:
                return
            raise
        node = next((item for item in graph["nodes"] if item.get("id") == node_id),{})
        job = node.get("job") or {}
        previous = node.get("receipt") or {}
        failures = _retained_failures(node)
        if job.get("id") != task_id:
            if (job or task["status"] != "succeeded" or previous.get("status") not in (None, "failed")
                    or previous.get("task_id") != task_id):
                return
            key = previous.get("request") or task_id
            failed = next((row for row in failures if row["key"] == key), None)
            if not failed:
                return
            job = {"request":key}
            settings = failed.get("settings")
            if settings:
                job.update(_history_snapshot(node, settings))
                params = settings["params"]
                job["panorama"] = (params.get("taskPreset") or {}).get("name") == "720全景" and params.get("ratio") == "2:1"
        key = job.get("request") or task_id
        visual = node.get("type") in {"image", "video"}
        _archive_partial_image(node)
        if task["status"] == "failed":
            if visual and (any(v.get("batch") == key for v in node.get(node["type"] + "History", []))
                           or (previous.get("task_id") == task_id and node.get("url") and not node.get("error")
                               and previous.get("status") in (None, "succeeded", "completed"))):
                node.pop("job", None)
                n["save_canvas"](graph)
                return
            error = str(task.get("error") or "媒体生成失败")
            node["error"] = error
            node["receipt"] = {"task_id":task_id,"request":key,"status":"failed","upstream_task_id":task.get("upstream_task_id",""),
                               "model":task.get("model",""),"diagnostic":task.get("error_diagnostic","")}
            if task.get("upstream_status") in {"timeout","timed_out","expired"}:
                node["receipt"]["timed_out"] = True
            if task.get("upstream_status") in {"cancelled", "canceled"}:
                node["receipt"]["status"] = "cancelled"
                node["error"] = ""
            elif visual and not any(row["key"] == key for row in failures):
                row = {"key":key, "status":"failed", "error":error, "time":int(time.time() * 1000), "task_id":task_id}
                row.update({k:node["receipt"][k] for k in ("upstream_task_id","timed_out") if node["receipt"].get(k)})
                if job.get("historySettings"):
                    row["settings"] = job["historySettings"]
                _save_history_edit(node, job.get("previousHistoryEdit"), row["time"])
                failures = [row, *failures][:10]
            if visual and node["receipt"]["status"] == "failed":
                node.pop("keptHistoryKey", None)
            if failures:
                node["historyFailures"] = failures
        else:
            items = (task.get("result") or {}).get(node["type"]+"s") or []
            if task.get("type") in {"erase", "outpaint"}:
                result_file = (task.get("result") or {}).get("file")
                items = [result_file] if result_file else []
            urls = [item if isinstance(item,str) else item.get("url") for item in items]
            if not urls or not all(urls):
                return
            if visual:
                history_key = node["type"] + "History"
                versions = {entry["url"]: entry for entry in node.get(history_key, [])}
                prior_key = previous.get("request") or previous.get("task_id")
                generated = bool(previous.get("task_id") and not node.get("error") and previous.get("status") in (None, "succeeded", "completed")
                                 and not any(row["key"] == prior_key for row in failures))
                old_outputs = node.get("outputs") or []
                old_batch = next((versions[url]["batch"] for url in old_outputs if versions.get(url, {}).get("batch")), None)
                if len(old_outputs) > 1 and not old_batch:
                    old_batch = previous["task_id"] if generated else old_outputs[0]
                for url in [*old_outputs, node.get("url")]:
                    if url:
                        entry = versions.setdefault(url, {"url": url, "generated": generated})
                        if old_batch and url in old_outputs and not entry.get("batch") and not (node["type"] == "image" and previous.get("partial")):
                            entry["batch"] = old_batch
                projection = {}
                if node["type"] == "image":
                    node.pop("imageBatchCollapsed", None)
                    if job.get("panorama"):
                        projection["projection"] = node["projection"] = "equirectangular"
                    else:
                        node.pop("projection", None)
                version = {"generated": True, "time": int(time.time() * 1000), "batch": key, **projection}
                if failures:
                    node["historyFailures"] = [row for row in failures if row["key"] != key]
                _save_history_edit(node, job.get("previousHistoryEdit"), version["time"])
                node.pop("keptHistoryKey", None)
                settings = {"settings": job["historySettings"]} if job.get("historySettings") else {}
                node[history_key] = [{"url": url, **version, **(settings if i == 0 else {})} for i, url in enumerate(urls)] + [
                    entry for url, entry in versions.items() if url not in urls
                ]
            node.update(url=urls[0],outputs=urls,error="",receipt={"task_id":task_id,"upstream_task_id":task.get("upstream_task_id",""),
                       "model":(task.get("upstream_request") or {}).get("model") or task.get("model","")})
            if job.get("request"):
                node["receipt"]["request"] = job["request"]
            if node["type"] == "image" and task["result"].get("partial"):
                result = task["result"]
                requested = (task.get("params") or {}).get("n") or (result.get("params") or {}).get("n")
                node["receipt"].update(partial_image_counts(result, len(urls), requested))
            elif visual and task["result"].get("partial"):
                result = task["result"]
                failed, unconfirmed = result.get("failed_count", 0), result.get("unconfirmed_count", 0)
                requested = (result.get("requested_count") or (task.get("params") or {}).get("n")
                             or (result.get("params") or {}).get("n") or len(urls) + failed + unconfirmed)
                node["receipt"].update(partial=True, requested_count=requested, failed_count=failed, unconfirmed_count=unconfirmed)
            elif node["type"] == "image":
                result = task["result"]
                if type(result.get("result_count")) is int:
                    node["receipt"]["result_count"] = max(len(urls), result["result_count"])
                if type(result.get("requested_count")) is int:
                    node["receipt"]["requested_count"] = result["requested_count"]
            if (node.get("imageEdit") or {}).get("mode") == "upscale" and task["result"].get("size_adjusted"):
                node["receipt"]["size_adjusted"] = True
            if node["type"] == "image" and node["receipt"].get("partial"):
                node["imageHistory"][0]["partialReceipt"] = node["receipt"].copy()
        node.pop("job",None)
        n["save_canvas"](graph)


def _submission_prompt(node, inputs, guide, nodes):
    media, texts, mentioned = {}, {}, set()
    counts = {"图片": 0, "视频": 0, "音频": 0}
    for source, role in inputs:
        kind, key = source["type"], source["id"]
        if kind in {"script", "text"}:
            texts[key] = (source, role)
            continue
        label = "图片" if kind in {"image", "director"} else None
        if node["type"] == "video" and not label:
            label = {"video": "视频", "edit": "视频", "audio": "音频"}.get(kind)
        if label:
            counts[label] += 1
            media.setdefault(key, f"@{label}{counts[label]}")

    def expand(text, trail=()):
        def replace(match):
            key = match.group(1)
            if key in media:
                return media[key]
            if key not in texts:
                name = nodes.get(key, {}).get("title") or key
                raise ValueError(f"引用的素材「{name}」未连接或当前生成模式未使用，请重新选择素材。")
            content = texts[key][0].get("prompt") or ""
            if not content.strip():
                raise ValueError("引用的文字素材为空，请先填写内容。")
            if key in trail:
                raise ValueError("文字素材之间存在循环引用，请调整后再生成。")
            mentioned.add(key)
            return expand(content, (*trail, key))
        return NODE_MENTION.sub(replace, text)

    prompt = expand("\n".join(filter(None, (guide, node.get("prompt")))))
    inherited = {key: expand(source.get("prompt") or "", (key,)) for key, (source, role) in texts.items() if role != "shot"}
    return "\n".join(filter(None, [text for key, text in inherited.items() if key not in mentioned] + [prompt])).strip()


async def generate(n, canvas_id, args):
    """Resolve the saved node and its incoming media once, at submission time."""
    if args.get("operations"):
        return _result("请先保存草稿，再单独提交生成。", False)
    with n["CANVAS_LOCK"]:
        graph = n["load_canvas"](canvas_id)
        nodes = {item["id"]: item for item in graph["nodes"]}
        node = nodes.get(args["generate"], {})
        kind = node.get("type")
        if graph.get("kind") != "smart" or kind not in {"image", "video", "audio"}:
            return _result("请选择此画布中的图片、视频或音频节点。", False)
        if node.get("job"):
            return _job_response(node["job"])
        if graph["updated_at"] != args.get("revision"):
            return _result("画布已修改，请重新读取参数。", False)
        if node.get("resourceType") == "video-switch":
            return _result("请在工具中点击「开始生成」，结果会添加到下游视频节点。", False)
        if node.get("toolboxAction") == "enhance-video" or (kind == "video" and node.get("videoMode") == "long"):
            return _result("此视频工具已下架，可下载已有结果。", False)
        if node.get("stemSource"):
            return _result("请从画布来源素材使用本地 Demucs 分轨。", False)
        operation = node.get("videoOperation") or {}
        if kind == "video" and operation.get("type") in {"edit", "extend"}:
            subject = operation["type"] == "edit" and (
                operation.get("feature") in {"replace", "subject-remove", "subject-modify", "subject-replace"}
                or node.get("resourceType") == "replace" or node.get("title") in {"元素替换", "主体消除", "主体修改", "主体替换"}
                or (node.get("prompt") or "").startswith("编辑 @视频1 中的「"))
            legacy_name = "片段重拍" if operation["type"] == "edit" else "智能续写"
            legacy_defaults = (not node.get("videoMode") and node.get("model") == "doubao-seedance-2.5"
                               and node.get("resolution") == "480p" and node.get("generateAudio") is True
                               and node.get("duration") == (-1 if operation["type"] == "edit" else 4))
            if not subject and (node.get("title") == legacy_name or legacy_defaults):
                return _result("此专用视频工具已下架。可新建视频节点，连接原片后使用视频编辑或视频续写。", False)
        if retired_image_feature(node):
            return _result("此图片功能已下架，已有结果仍可查看或下载。", False)
        if kind == "audio" and len({clip.get("source") for clip in node.get("clips") or []}) > 1:
            return _result("旧多素材音频草稿仅支持查看和下载已有成品", False)
        edges = [e for e in graph["connections"] if e["to"] == node["id"]]
        if "replacementInputs" in node:
            tool = nodes.get(edges[0]["from"], {}) if len(edges) == 1 and edges[0].get("role") == "tool" else {}
            if kind != "video" or tool.get("resourceType") != "video-switch":
                return _result("此结果与来源工具的连接已变化，请在工具中重新开始生成。", False)
            is_edit = operation.get("type") == "edit" and operation.get("feature") == "replace"
            if (not (is_edit or not operation and node.get("videoMode") == "omni")
                    or node.get("model") not in {"doubao-seedance-2.5", "seedance-2-5-flash"}):
                return _result("此结果的生成模式或模型已变化，请在来源工具中重新生成。", False)
            saved = node["replacementInputs"]
            if (not isinstance(saved, list) or len(saved) < 2
                    or any(not isinstance(v, dict) or not isinstance(v.get("id"), str) or not v["id"]
                           or not isinstance(v.get("url"), str) or not v["url"]
                           or v["id"] in {tool["id"], node["id"]}
                           or v.get("type") not in ({"image", "director"} if i else {"video", "edit"})
                           for i, v in enumerate(saved))
                    or len({v["id"] for v in saved}) != len(saved)):
                return _result("生成时保存的原片或参考图不完整，请从来源工具重新开始生成。", False)
            if is_edit and (operation.get("sourceId") != saved[0]["id"] or operation.get("sourceUrl") != saved[0]["url"]):
                return _result("此结果保存的原片已变化，请在来源工具中重新生成。", False)
            nodes.update({v["id"]: {k: v.get(k, "") for k in ("id", "type", "url", "title")} for v in saved})
            edges = [{"from": v["id"], "to": node["id"], "role": "reference_image" if i else "video"} for i, v in enumerate(saved)]
        if any(e["from"] not in nodes for e in edges):
            return _result("引用节点已移除，请重新选择素材。", False)
        edges = [e for e in edges if nodes[e["from"]].get("resourceType") != "reference"]
        if kind == "video":
            if not node.get("videoOperation"):
                mode = node.get("videoMode")
                photos = [e for e in edges if nodes[e["from"]]["type"] in {"image", "director"}]
                extras = [e for e in edges if nodes[e["from"]]["type"] in {"video", "edit", "audio"}]
                if (not extras and len(photos) == 1 and photos[0].get("role") == "last_frame"
                        and mode not in {"omni", "references", "frames"}):
                    mode = "image"
                if ((mode == "image" and len(photos) == 1) or (mode == "frames" and 1 <= len(photos) <= 2)
                        or (mode == "references" and photos)):
                    edges = [dict(e) for e in edges if e not in extras]
                    set_video_mode(dict(node), edges, nodes, mode)
                elif mode == "omni" or (extras and (mode or node.get("model") not in {"doubao-seedance-2.5", "seedance-2-5-flash"})):
                    edges = [{**e,"role":"reference_image"} if e in photos else e for e in edges]
            roles = [edge.get("role") for edge in edges]
            if "first_frame" in roles and "last_frame" in roles:
                first, last = roles.index("first_frame"), roles.index("last_frame")
                if last < first:
                    edges[first], edges[last] = edges[last], edges[first]
        inputs = [(nodes[e["from"]], e.get("role")) for e in edges]
        stored_preset_name = (node.get("taskPreset") or {}).get("name") if kind == "image" else None
        preset_name = "".join(stored_preset_name.split()) if isinstance(stored_preset_name, str) else ""
        requires_source = preset_name in {"人像质感调节", "电影级光影校正", "多机位九宫格"}
        if requires_source:
            if not any(not edge.get("preset") and role != "guidance" and src["type"] in {"image", "director"} and src.get("url")
                       for edge, (src, role) in zip(edges, inputs)):
                return _result("请先连接一张已就绪的人像原图。" if preset_name == "人像质感调节" else "请先连接一张已就绪的原图。", False)
        if kind == "audio" and any(src["type"] in {"audio","video","edit"} for src, _ in inputs):
            return _result("当前音频模型支持文字和图片参考。请移除视频或音频连线后再生成。", False)
        if any(src["type"] not in {"script","text"} and not src.get("url") for src, _ in inputs):
            return _result("上游素材尚未就绪。", False)
        guide = (node.get("taskPreset") or {}).get("instruction") if kind == "image" else ""
        edit = node.get("imageEdit") or {}
        if (edit.get("mask") or edit.get("mode") in {"layers", "cutout"}) and NODE_MENTION.search(node.get("prompt") or ""):
            return _result("此专用图片工具使用固定素材，请移除提示词中的节点引用。", False)
        try:
            prompt = _submission_prompt(node, inputs, guide, nodes)
        except ValueError as exc:
            return _result(str(exc), False)
        if kind == "video":
            motions = node.get("videoCameraPresets") or []
            if motions:
                instructions = {p.get("token") or f"【运镜：{p['name']}】": p["prompt"] for p in motions
                                if isinstance(p, dict) and p.get("name") and p.get("prompt")}
                prompt = re.sub(r"【运镜：([^】\n]+)】", lambda m: instructions.get(m[0], m[1]), prompt)
            media_edges = [e for e in edges if nodes[e["from"]]["type"] not in {"text", "script"}]
            clips = [e for e in media_edges if nodes[e["from"]]["type"] in {"video", "edit"}]
            for index, edge in enumerate(clips, 1):
                if edge.get("preset") == "video-effect":
                    title = re.sub(r"^(特效 · |素材-特效-)", "", nodes[edge["from"]].get("title") or "")
                    prompt += f"\n参考视频 {index} 用作动态特效示例：{title}。"
            prompt = prompt.strip()
            effect_only = bool(clips) and all(e.get("preset") == "video-effect" for e in media_edges)
        visual_audio = kind == "audio" and any(src["type"] in {"image", "director"} for src, _ in inputs)
        if not prompt and not visual_audio and edit.get("mode") != "layers":
            return _result("请先填写节点的提示词。", False)
        images = [{"url":src["url"], "kind":"image", "role":role, "name":src.get("title","")} for src, role in inputs if src["type"] in {"image","director"}]
        if kind in {"image", "video"} and "@" in prompt:
            legacy_text = "\n".join(filter(None, [src.get("prompt") for src, _ in inputs if src["type"] in {"script", "text"}] + [guide, node.get("prompt")]))
            legacy_text = NODE_MENTION.sub("", legacy_text)
            for index, image in enumerate(images, 1):
                name = image["name"]
                if name and "@" + name in legacy_text:
                    prompt += f"\n@{name} 对应参考图 {index}。"
        image_edges = (edge for edge in edges if nodes[edge["from"]]["type"] in {"image", "director"})
        for index, edge in enumerate(image_edges, 1):
            if requires_source and not edge.get("preset") and edge.get("role") != "guidance":
                images[index - 1]["role"] = "source_image"
            if edge.get("preset") == "style":
                prompt += f"\n参考图 {index} 用于风格、材质和色调，主体以创作要求为准。"
        if kind in {"image", "video"}:
            connected_images = len(images)
            for mark in node.get("markers") or []:
                if not mark.get("url"):
                    continue
                idx = next((i for i, ref in enumerate(images) if ref["url"] == mark["url"]), len(images))
                if idx >= connected_images and mark.get("sourceId") and any(
                        src["id"] == mark["sourceId"] and src["type"] in {"image", "director"} and src.get("url") != mark["url"]
                        for src, _ in inputs):
                    return _result(f"标记「{mark['label']}」对应的主图已更换。请在提示词中删除该标记，需要时在当前主图上重新标记。", False)
                if idx == len(images):
                    if kind == "video":
                        if any(edge["to"] == node["id"] and nodes[edge["from"]].get("url") == mark["url"] for edge in graph["connections"]):
                            continue
                        return _result(f"标记「{mark['label']}」的参考图已移除，请重新引用或删除标记", False)
                    images.append({"url": mark["url"], "kind": "image", "role": "reference_image", "name": f"标记{mark['id']}"})
                prompt += f"\n@标记{mark['id']} 指参考图 {idx + 1} 中从左 {mark['x']}%、从上 {mark['y']}% 的「{mark['label']}」。"
                options = mark.get("suggestions") or []
                same_name = [s for s in options if isinstance(s, dict) and s.get("label") == mark["label"]]
                if len(same_name) > 1:
                    selected = mark.get("selectedSuggestionIndex")
                    candidate = options[selected] if type(selected) is int and 0 <= selected < len(options) else None
                    box = (candidate if candidate in same_name else same_name[0]).get("bbox")
                    if isinstance(box, dict) and all(type(box.get(k)) in (float, int) and math.isfinite(box[k]) for k in ("x", "y", "width", "height")):
                        prompt += "所选对象在原图中的边框（左、上、宽、高）为 " + ", ".join(str(box[k]) for k in ("x", "y", "width", "height")) + "。"
        direction = node.get("direction") if kind in {"image", "video"} else None
        if direction:
            catalog_path = Path(__file__).resolve().parents[2] / "static" / "data" / "smart-canvas-directions.json"
            directions = json.loads(catalog_path.read_text(encoding="utf-8"))
            for field, label in [("style", "影视风格"), ("palette", "配色"), ("composition", "构图"), ("rhythm", "节奏")]:
                if direction.get(field):
                    prompt += f"\n{label}：{direction[field]}"
                    description = next((card.get("description") for card in directions.get(field, []) if card["name"] == direction[field]), "")
                    if description:
                        prompt += "\n" + description
            if direction.get("palette"):
                colors = direction.get("paletteColors")
                if not colors:
                    catalog = Path(__file__).resolve().parents[2] / "static" / "data" / "smart-canvas-palettes.json"
                    palette = {"暖沙褐调": "暖沙褐调色调", "黑白光影": "黑白光影色调"}.get(direction["palette"], direction["palette"])
                    colors = next((card["colors"] for card in json.loads(catalog.read_text(encoding="utf-8"))
                                   if card["name"] == palette), [])
                if isinstance(colors, list) and colors:
                    prompt += "\n配色色值：" + "、".join(colors) + "。按这些颜色调色，保留创作要求指定的主体和光源。"
            camera = direction.get("camera") or {}
            settings = [f"{label} {camera[field]}" for field, label in [("body", "机身"), ("lens", "镜头"), ("focal", "焦距"), ("aperture", "光圈")] if camera.get(field)]
            if settings:
                prompt += "\n相机：" + "，".join(settings)
                camera_options = json.loads(catalog_path.with_name("smart-canvas-camera.json").read_text(encoding="utf-8"))
                descriptions = []
                for field, options in camera_options.items():
                    name = str(camera.get(field) or "")
                    if name.startswith("ƒ") and not name.startswith("ƒ/"):
                        name = "ƒ/" + name[1:]
                    item = next((item for item in options if item["name"] == name), None)
                    if item and item.get("prompt"):
                        descriptions.append(item["prompt"].lstrip(", "))
                if descriptions:
                    prompt += "\n" + ", ".join(descriptions)
        key = str(uuid.uuid4())
        job = {"request": key}
        panorama = kind == "image" and not edit and not node.get("importedAsset") and stored_preset_name == "720全景"
        if panorama:
            node["ratio"] = "2:1"
        if kind in {"image", "video"}:
            job.update(_capture_history(node, graph, nodes))
        def accept(task_id, status):
            failures = _retained_failures(node)
            if failures:
                node["historyFailures"] = failures
            node.update(job={**job, "id":task_id, "status":status}, error="")
        common = {"client_request_id":key,"provider_id":"promo890","prompt":prompt}
        if edit.get("eraseMask") or edit.get("outpaint"):
            if edit.get("eraseMask"):
                payload = n["CanvasEraseRequest"](client_request_id=key, image=edit["source"], mask=edit["eraseMask"], protect_original=True)
                receipt = await n["create_canvas_erase_task"](payload)
            else:
                payload = n["CanvasOutpaintRequest"](client_request_id=key, image=edit["source"], **edit["outpaint"])
                receipt = await n["create_canvas_outpaint_task"](payload)
            accept(receipt["task_id"], receipt["status"])
            n["save_canvas"](graph)
            worker = n["CANVAS_TASK_WORKERS"].get(receipt["task_id"])
            if worker:
                worker.add_done_callback(lambda done:store_media_result(n,canvas_id,node["id"],receipt["task_id"]))
            return _job_response(node["job"])
        if edit.get("mode") in {"layers","cutout"}:
            regions = edit.get("regions") or []
            description = (node.get("prompt") or "").strip()
            if edit["mode"] == "layers" and "regions" not in edit and "prompt" not in edit:
                description = ""
            custom = edit["mode"] == "cutout" or bool(description or regions)
            payload = n["CanvasLayerRequest"](url=edit["source"], client_request_id=key,
                mode="custom" if custom else "auto", prompt=description, regions=regions)
            receipt = await n["create_canvas_layer_task"](payload)
            accept(receipt["task"]["id"], "生成中")
            n["save_canvas"](graph)
            return _job_response(node["job"])
        if edit.get("mask"):
            payload = n["OnlineImageRequest"](**common,model="gpt-image-2.5-flare",size=edit.get("aspect") or "auto",mask_edit=True,resolution=edit.get("resolution") or "",
                n=(edit.get("count") or 1) if edit.get("mode") in {"extend", "redraw"} else 1,
                reference_images=[{"url":edit.get("moveGuide") or edit["source"],"kind":"image","role":"reference_image"},{"url":edit["mask"],"kind":"image","role":"mask"}])
        elif kind == "audio":
            if node.get("audioMode") == "music" and isinstance(node.get("musicStyles"), list):
                styles = [s for s in node["musicStyles"] if isinstance(s, str) and s]
                if styles:
                    prompt += "\n音乐风格：" + "、".join(styles)
            mode = node.get("audioMode") or "speech"
            payload = n["SmartAudioRequest"](client_request_id=key,prompt=prompt,mode=mode,voice=(node.get("voice") or "alloy") if mode=="speech" else "alloy",speed=node.get("speechSpeed",1) if mode=="speech" else 1,
                                             pitch=node.get("speechPitch",0) if mode=="speech" else 0,volume=node.get("speechVolume",1) if mode=="speech" else 1,
                                             speech_format=node.get("speechFormat") if mode=="speech" else None,sample_rate=node.get("speechSampleRate") if mode=="speech" else None,
                                             images=[image["url"] for image in images])
        elif kind == "image":
            ratio = node.get("ratio") or "16:9"
            model = node.get("model") or DEFAULT_IMAGE_MODEL
            if model not in IMAGE_MODELS:
                return _result("原图片模型已下架，请先选择生成模型", False)
            wide = preset_name in WIDE_GRID_PRESETS
            if wide and ratio != "16:9":
                return _result("此预设需要 16:9。请在生成规格中选择 16:9，或移除预设后使用原比例。", False)
            resolution = "auto" if ratio == "auto" and model.startswith("gpt-image-2.6-") else node.get("resolution") or "1K"
            payload = n["OnlineImageRequest"](**common,model=model,
                **({"source_image_preset":preset_name} if requires_source else {}),
                reference_images=images, aspect_ratio=ratio, size=ratio, resolution=resolution, n=node.get("count",1))
        else:
            model = node.get("model") or "doubao-seedance-2.0"
            videos = [s["url"] for s, _ in inputs if s["type"] in {"video", "edit"}]
            audios = [s["url"] for s, _ in inputs if s["type"] == "audio"]
            if all(image["role"] == "reference_image" for image in images):
                images = [{**image, "role": ""} for image in images]
            ratio = node.get("ratio") or "auto"
            frames = any(image["role"] in {"first_frame", "last_frame"} for image in images)
            if model in {"doubao-seedance-2.5", "seedance-2-5-flash"} and not videos and not audios and frames:
                ratio = "adaptive"
            if model == "magi-2" and ((frames and ratio=="21:9") or (not frames and ratio=="auto")):
                ratio = "auto" if frames else "16:9"
            elif model != "magi-2" and ratio == "auto":
                ratio = "adaptive"
            operation = node.get("videoOperation") or {}
            if not operation and node.get("videoMode") in {"edit", "extend"} and videos and model in {"doubao-seedance-2.5", "seedance-2-5-flash"}:
                source = next(s for s, _ in inputs if s["type"] in {"video", "edit"})
                operation = {"type":node["videoMode"], "sourceId":source["id"], "sourceUrl":source["url"]}
            if operation:
                valid_source = any(s.get("id")==operation.get("sourceId") and s.get("url")==operation.get("sourceUrl") for s,_ in inputs)
                if not valid_source or operation.get("type") not in {"edit","extend"} or model not in {"doubao-seedance-2.5","seedance-2-5-flash"}:
                    return _result("片段或模型已变化，请重新选择 Seedance 2.5 或 Flash 并连接原片段。", False)
                ratio = "adaptive"
                video_sources = [s["id"] for s, _ in inputs if s["type"] in {"video", "edit"}]
                if operation["sourceId"] not in video_sources:
                    return _result("视频编辑或续写需要连接原视频", False)
                video_number = video_sources.index(operation["sourceId"]) + 1
                instruction = f"按以下要求编辑 @视频{video_number}：" if operation["type"] == "edit" else f"向后续写 @视频{video_number}。"
                common["prompt"] = instruction + "\n" + common["prompt"]
            explicit_reference = ((node.get("videoMode") in {"omni", "references"} or effect_only) and (images or videos or audios)
                                  and model in {"doubao-seedance-2.5", "seedance-2-5-flash", "magi-2"})
            payload = n["CanvasVideoRequest"](**common,model=model,
                images=images, videos=videos, audios=audios, aspect_ratio=ratio,
                omni_reference_task_type=operation.get("type") or ("reference" if explicit_reference else ""),
                duration=-1 if operation.get("type")=="edit" else node.get("duration") or 5, resolution=node.get("resolution") or ("1080p" if model=="magi-2" else "720p"),
                n=node.get("count", 1), generate_audio=node.get("generateAudio", True))
        # Those two existing submitters allocate a local task and schedule the provider work.
        # Their immediate return contains the real id; the network call runs outside this lock.
        receipt = await n[f"create_canvas_{kind}_task"](payload)
        accept(receipt["task_id"], "生成中")
        if panorama:
            node["job"]["panorama"] = True
        n["save_canvas"](graph)
        worker = n["CANVAS_TASK_WORKERS"].get(receipt["task_id"])
        if worker and not edit and kind in {"image","video"}:
            worker.add_done_callback(lambda done:store_media_result(n,canvas_id,node["id"],receipt["task_id"]))
        return _job_response(node["job"])


def definition(define):
    return define("890_canvas", "Read and edit this conversation's smart canvas. First read without operations. "
                  "Then pass its revision and one atomic batch. Create takes a batch-local id, kind, title, prompt, "
                  "and optional model, ratio, duration and resolution. Image models: gpt-image-2.6-flare-ext (default), gpt-image-2.6-sunburst-ext, gpt-image-2.5-flare, gpt-image-2.5-sunburst. "
                  "Video models: doubao-seedance-2.0, doubao-seedance-2.5, seedance-2-5-flash (480p/720p), magi-2 (1080p only). Video supports videoMode, generateAudio and count (1, 2 or 4). Set videoMode with matching inputs in the same batch. update takes a real id and changed fields. "
                  "connect takes from and to (real ids or batch-local aliases), and role reference_image, first_frame, "
                  "last_frame, audio, video or text. For a new variation create a downstream node and connect the "
                  "selected source. camera sets a saved director camera (node id, cameraId or one-based index, x, y, z); "
                  "timeline trims one connected video on an edit node. Pass one clip at its original speed, "
                  "with start/end in source seconds. Save the trim, then use export with the node id and latest revision. "
                  "Report completion when export returns the playable URL and duration. "
                  "Operations only build drafts. To actually generate image/video/audio when explicitly requested, "
                  "read the latest revision then call with generate set to the target node id and no operations. "
                  "This submits a paid provider job, returns a receipt, and the canvas displays the result.",
                  {"revision": {"type": "integer"}, "generate": {"type":"string"}, "export": {"type":"string"}, "operations": {"type": "array", "items": {"type": "object",
                   "properties": {k: {"type": "string"} for k in ("action", "id", "kind", "title", "prompt", "from", "to", "role", "ratio", "resolution", "model")} |
                   {"audioMode":{"type":"string","enum":["speech","music","sounds"]},"voice":{"type":"string","pattern":"^(alloy|nova|onyx|voice_[0-9a-f]{32})$","description":"系统音色或角色已保存的自定义音色 ID"},"speechSpeed":{"type":"number","minimum":0.25,"maximum":4},
                    "speechPitch":{"type":"integer","minimum":-12,"maximum":12},"speechVolume":{"type":"number","minimum":0.5,"maximum":2},
                    "speechFormat":{"type":"string","enum":["wav","mp3","ogg_opus"]},"speechSampleRate":{"type":"integer","enum":[8000,16000,24000,48000]}} |
                   {"duration": {"type": "integer"}, "generateAudio":{"type":"boolean"}, "videoMode":{"type":"string","enum":list(VIDEO_MODES)}, "count":{"type":"integer","enum":[1,2,4]}, "cameraId": {"type":"string"}, "index": {"type": "integer", "minimum": 1}, **{k: {"type": "number"} for k in ("x", "y", "z")},
                    "clips": {"type": "array", "minItems": 1, "maxItems": 1, "items": {"type": "object", "properties": {"source": {"type":"string"},
                    **{k: {"type": "number"} for k in ("start","end","speed","volume")}}, "required": ["source"], "additionalProperties": False}}},
                   "required": ["action"], "additionalProperties": False}, "maxItems": 30}}, [])


def execute(n, canvas_id, args):
    ops = args.get("operations", [])
    timelines = [op for op in ops if op.get("action") == "timeline"]
    if timelines:
        # Media probing may take time. The revision check below guards the eventual write.
        snapshot = n["load_canvas"](canvas_id)
        if args.get("revision") != snapshot["updated_at"]:
            return _result("画布已修改，请重新读取后再应用操作。", False)
        sources = {item["id"]: item for item in snapshot["nodes"]}
        lengths = {}
        for op in timelines:
            clips = op.get("clips") or []
            if len(clips) != 1 or clips[0].get("speed", 1) != 1:
                return _result("视频片段截取仅支持一个原速视频片段", False)
            clip = clips[0]
            source = sources.get(clip.get("source"), {})
            url = source.get("url")
            if source.get("type") not in {"video", "edit"} or not url:
                return _result("请连接已有视频文件后截取片段", False)
            try:
                if url not in lengths:
                    path = n["output_file_from_url"](url)
                    if not path:
                        return _result("视频素材文件无法读取", False)
                    lengths[url] = float(probe_media(path)["format"]["duration"])
                checked_times(clip, lengths[url], 1, source.get("title") or "素材")
            except HTTPException as exc:
                return _result(str(exc.detail), False)
    with n["CANVAS_LOCK"]:
        graph = n["load_canvas"](canvas_id)
        if graph.get("kind") != "smart":
            return _result("画布类型已改变", False)
        nodes = {node["id"]: node for node in graph["nodes"]}
        edges = graph["connections"]
        if not ops:
            return _result(json.dumps({"revision": graph["updated_at"], "nodes": [
                {key: node[key] for key in ("id", "type", "title", "prompt", "ratio", "model", "resolution", "duration", "count", "generateAudio", "videoMode", "videoOperation", "scene", "clips", "shots", "taskPreset", "direction", "receipt", "timelineExport", "exportError") if key in node}
                | ({key:node[key] for key in ("audioMode","voice","speechFormat","speechSampleRate","speechSpeed","speechPitch","speechVolume") if key in node} if node["type"]=="audio" else {})
                | ({"job":_public_job(node["job"])} if node.get("job") else {})
                | ({"upscale": node["imageEdit"].get("scale", 2)} if (node.get("imageEdit") or {}).get("mode") == "upscale" else {})
                | {"has_media": bool(node.get("url"))} for node in nodes.values()], "connections": edges}, ensure_ascii=False))
        if args.get("revision") != graph["updated_at"]:
            return _result("画布已修改，请重新读取后再应用操作。", False)
        aliases = {}
        mode_edits = {}
        for op in ops:
            action = op.get("action")
            if action == "connect":
                source, target = (aliases.get(op.get(k), op.get(k)) for k in ("from", "to"))
                role = op.get("role") or "reference_image"
                if source not in nodes or target not in nodes or source == target or role not in {"reference_image", "first_frame", "last_frame", "audio", "video", "text"}:
                    return _result("无效的来源线或素材角色", False)
                src, dst = nodes[source], nodes[target]
                if src.get("resourceType") == "video-switch" or "replacementInputs" in dst:
                    return _result("请从工具的生成结果连接下游；已有结果的输入已固定。", False)
                if dst.get("resourceType") == "video-switch":
                    media = "video" if src["type"] in {"video", "edit"} else "reference_image" if src["type"] in {"image", "director"} else ""
                    if role != media or not src.get("url") or src.get("resourceType") in {"guidance", "reference"}:
                        return _result("此工具只接受原片和参考图。", False)
                    limit = 1 if media == "video" else 30 if dst.get("model") == "doubao-seedance-2.5" else 10
                    used = [e for e in edges if e["to"] == target and e["role"] == media and e["from"] != source]
                    if len(used) >= limit:
                        return _result("已有原片，请使用「替换视频」。" if media == "video" else f"当前模型最多支持 {limit} 张替换图片。", False)
                if (nodes[target].get("imageEdit") or {}).get("mode") == "upscale" and (
                    nodes[source]["type"] not in {"image", "director"} or role != "reference_image" or any(e["to"] == target and e["from"] != source for e in edges)
                ):
                    return _result("高清节点只能引用一张图片", False)
                if role in {"first_frame", "last_frame"} and (nodes[source]["type"] != "image" or nodes[target]["type"] != "video"):
                    return _result("首尾帧须由图片连接到视频", False)
                reachable = {target}
                for _ in nodes:
                    after = reachable | {e["to"] for e in edges if e["from"] in reachable}
                    if after == reachable:
                        break
                    reachable = after
                if source in reachable:
                    return _result("新连线会形成循环", False)
                edge = {"from": source, "to": target, "role": role}
                if edge not in edges:
                    if role in {"first_frame", "last_frame"} and any(e["to"] == target and e.get("role") == role for e in edges):
                        return _result("此帧已有素材", False)
                    edges.append(edge)
                continue
            name = op.get("id")
            existing = nodes.get(aliases.get(name, name), {})
            if action == "camera":
                scene = existing.get("scene")
                cameras = scene.get("cameras", []) if isinstance(scene, dict) else []
                index = op.get("index")
                if existing.get("type") != "director" or not isinstance(cameras, list) or not cameras:
                    return _result("请先在导演台保存机位", False)
                if index is not None and type(index) is not int:
                    return _result("机位编号无效，请重新读取导演台", False)
                if "cameraId" in op:
                    matches = [i for i, camera in enumerate(cameras, 1) if isinstance(camera, dict) and
                               (camera.get("id") or f"camera-{i-1}") == op["cameraId"]]
                    if len(matches) != 1 or index is not None and matches[0] != index:
                        return _result("机位已变化，请重新读取导演台", False)
                    index = matches[0]
                if type(index) is not int or not 1 <= index <= len(cameras) or not isinstance(cameras[index-1], dict):
                    return _result("机位编号无效，请重新读取导演台", False)
                coordinates = {k: op[k] for k in ("x", "y", "z") if k in op}
                if not coordinates or not all(type(v) in (int, float) and math.isfinite(v) and abs(v) <= 20 for v in coordinates.values()):
                    return _result("机位坐标超出场景", False)
                cameras[index-1].update(coordinates)
                continue
            if action == "timeline":
                clips = op.get("clips", [])
                sources = {e["from"] for e in edges if e["to"] == existing.get("id")}
                if existing.get("type") != "edit" or clips[0]["source"] not in sources:
                    return _result("只能截取已连入此节点的视频", False)
                if (existing.get("clips") and not is_single_video_trim(existing, nodes)) or existing.get("subtitles") or existing.get("cropRatio"):
                    return _result("旧剪辑草稿仅支持查看和下载已有成品", False)
                existing["timelineMode"] = "video-trim"
                existing["clips"] = [{"start": 0, "end": 0, "speed": 1, "volume": 1, **c} for c in clips]
                continue
            if action == "create" and name and name not in nodes and name not in aliases and op.get("kind") in n["SMART_CANVAS_NODE_TYPES"]:
                uid = uuid.uuid4().hex
                aliases[name] = uid
                node = {"id": uid, "type": op["kind"], "x": max((v.get("x", 0) for v in nodes.values()), default=-720) + 720,
                        "y": min((v.get("y", 0) for v in nodes.values()), default=100)}
                if node["type"] == "edit":
                    node.update(timelineMode="video-trim", title="视频片段截取")
                graph["nodes"].append(node)
                nodes[uid] = node
            elif action == "update" and aliases.get(name, name) in nodes:
                node = nodes[aliases.get(name, name)]
                if node.get("job"):
                    return _result("该节点仍在执行，稍后再编辑", False)
            else:
                return _result("节点操作、类型或标识无效", False)
            if "generateAudio" in op and (node["type"] != "video" or type(op["generateAudio"]) is not bool):
                return _result("视频原声需要一个开关值", False)
            if "count" in op and (node["type"] not in {"image", "video"} or type(op["count"]) is not int or op["count"] not in {1,2,4}):
                return _result("生成数量可选 1、2、4", False)
            if "videoMode" in op:
                mode_edits[node["id"]] = op["videoMode"]
            if "speechSpeed" in op and (node["type"] != "audio" or op.get("audioMode",node.get("audioMode","speech"))!="speech" or type(op["speechSpeed"]) not in (int,float) or not 0.25 <= op["speechSpeed"] <= 4):
                return _result("配音语速须在 0.25–4 倍之间",False)
            for field, low, high in (("speechPitch",-12,12),("speechVolume",.5,2)):
                if field in op and (node["type"]!="audio" or op.get("audioMode",node.get("audioMode","speech"))!="speech" or
                                    type(op[field]) not in (int,float) or not low<=op[field]<=high or (field=="speechPitch" and int(op[field])!=op[field])):
                    return _result("配音声调须为 −12 至 12 的整数，音量为 0.5 至 2 倍",False)
            for field, choices in (("speechFormat", ("wav","mp3","ogg_opus")), ("speechSampleRate", (8000,16000,24000,48000))):
                if field in op and (node["type"]!="audio" or op.get("audioMode",node.get("audioMode","speech"))!="speech" or op[field] not in choices):
                    return _result("请选择配音旁白支持的采样率和输出格式",False)
            for key in ("title", "prompt", "ratio", "model", "resolution", "duration", "generateAudio", "count", "audioMode", "voice", "speechSpeed", "speechPitch", "speechVolume", "speechFormat", "speechSampleRate"):
                if key in op:
                    node[key] = op[key]
            if node["type"] in {"image","video"}:
                video = node["type"] == "video"
                models = VIDEO_MODELS if video else IMAGE_MODELS
                ratios = {"auto","1:1","9:16","16:9","4:3","3:4","21:9"} if video else {"auto","1:1","1:2","2:1","9:16","16:9","4:3","3:4","2:3","3:2","4:5","5:4","21:9","9:21"}
                resolutions = {"480p","720p","1080p","4k"} if video else {"1K","2K","4K"}
                if node.get("model") == "magi-2":
                    resolutions = {"1080p"}
                elif node.get("model") == "seedance-2-5-flash":
                    resolutions = {"480p","720p"}
                for key, choices in (("model",models),("ratio",ratios),("resolution",resolutions)):
                    if node.get(key) and node[key] not in choices and (key != "model" or key in op):
                        return _result(key+" 可选值："+", ".join(sorted(choices)),False)
                maximum = 30 if node.get("model") in {"doubao-seedance-2.5","magi-2","seedance-2-5-flash"} else 15
                automatic = node.get("duration")==-1 and node.get("model") in {"doubao-seedance-2.5","seedance-2-5-flash"}
                if video and not automatic and not 4 <= node.get("duration",5) <= maximum:
                    return _result(f"视频时长须在 4–{maximum} 秒之间",False)
            if "quality" in op or "background" in op:
                return _result("当前画布图片模型支持比例、清晰度和生成数量。",False)
        try:
            for node_id, mode in mode_edits.items():
                set_video_mode(nodes[node_id], edges, nodes, mode)
        except ValueError as exc:
            return _result(str(exc), False)
        n["save_canvas"](graph)
        return _result(json.dumps({"revision": graph["updated_at"], "created": aliases, "applied": len(ops)}, ensure_ascii=False))
