"""Call the configured APIMart provider from a workbench conversation."""
import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException

from tools.workspace_state import atomic_json
from tools.upstream_errors import upstream_error_info
from tools.media_storage import digest as media_digest
from .broker import _result, image_generation_options, validate_artifact_path, validate_image_output_path, validate_input_file
from .browser_runtime import DIRECTORY
from .model_proxy import APIMART_HOSTS

DEFAULTS = {"image": "gpt-image-2.5-ext", "video": "doubao-seedance-2.0"}
CLIENT = Path(__file__).with_name("apimart-media.mjs")


class MediaError(Exception):
    def __init__(self, message, unknown=False, retryable=False):
        super().__init__(message)
        self.unknown = unknown
        self.retryable = retryable


def tool_definition(define):
    return define(
        "890_apimart",
        "Use APIMart from this conversation. Discover models by query, read model documentation, or ask a named "
        "text model. Generate/edit one image or generate one video per call. Defaults: GPT Image 2.5 EXT Flare "
        "and doubao-seedance-2.0. Honor the user's named model. Pass documented options such as size, resolution "
        "and duration inside parameters. GPT Image 2.5 EXT uses model gpt-image-2.5-ext and parameter version "
        "flare or sunburst. For image editing, pass the original first and replacement references next in "
        "reference_paths. Use the reference_path from 890_inspect_attachment for images inside ZIPs. "
        "The host registers the result as a chat artifact. Deliver that file directly. "
        "Use resume with the receipt for an unresolved job.",
        {
            "action": {"type": "string", "enum": ["models", "docs", "text", "image", "video", "resume"]},
            "query": {"type": "string"}, "offset": {"type": "integer", "minimum": 0},
            "model": {"type": "string"}, "prompt": {"type": "string"},
            "parameters": {"type": "object"}, "output_name": {"type": "string"},
            "reference_paths": {"type": "array", "items": {"type": "string"}, "maxItems": 16},
            "receipt": {"type": "string"},
        },
        ["action"],
    )


def json_result(value):
    return _result(json.dumps(value, ensure_ascii=False))


def image_model_alias(model):
    # The native Flare and Sunburst IDs are distinct upstream models. Only
    # explicit EXT variant names split into an upstream ID and a channel.
    if isinstance(model, str):
        name = re.sub(r"(?:\s*·\s*|\s+)", "-", model.strip().lower())
        match = re.fullmatch(r"gpt-image-(2\.[56])-(?:ext-(flare|sunburst)|(flare|sunburst)-ext)", name)
        if match:
            return "gpt-image-" + match[1] + "-ext", match[2] or match[3]
    return model, None


def receipt_id(task_id, args):
    action = args["action"]
    model = args.get("model") or DEFAULTS[action]
    signature = json.dumps([task_id, action, model, args], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(signature.encode()).hexdigest()


def reference_allowed(service, user, task, path):
    conversation = service.n["load_conversation"](user, task["conversation_id"])
    excluded = set((conversation.get("brief") or {}).get("excluded_attachment_urls") or [])
    if path in service.excluded_paths(excluded):
        return False
    if path.is_relative_to(Path(task["workdir"])):
        return validate_artifact_path(task["workdir"], path) == path
    requests_dir = service.directory(user) / "requests"
    record = json.loads((requests_dir / (task["idempotency_key"] + ".json")).read_text(encoding="utf-8"))
    selected = {Path(p).resolve() for p in record["request"].get("local_paths", [])}
    for ref in record.get("normalized_refs", []):
        local = service.n["output_file_from_url"](ref.get("url", ""))
        if local:
            selected.add(Path(local).resolve())
    if path in selected:
        return True
    # A retry can have no new uploads. Confirm the prior message's attachment against
    # its saved turn before reusing it; message text and client-provided paths are not grants.
    for message in conversation.get("messages", []):
        if message.get("id") == "local-user-" + task["idempotency_key"]:
            break
        if message.get("role") != "user" or message.get("local_queue_state") in {"editing", "consumed"}:
            continue
        key = re.fullmatch(r"local-user-([a-zA-Z0-9_-]{8,100})", message.get("id") or "")
        if not key:
            continue
        urls = set()
        for ref in message.get("attachments") or []:
            if not isinstance(ref, dict) or not isinstance(ref.get("url"), str):
                continue
            local = service.n["output_file_from_url"](ref["url"])
            if local and Path(local).resolve() == path:
                urls.add(ref["url"])
        if not urls:
            continue
        try:
            previous = json.loads((requests_dir / (key[1] + ".json")).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if previous.get("conversation_id") == task["conversation_id"] and any(
                ref.get("url") in urls for ref in previous.get("normalized_refs") or []):
            return True
    # history() resolves managed files against their originating tool call, including chat forks.
    managed_messages = []
    for message in conversation.get("messages", []):
        artifacts = [ref for ref in message.get("local_artifacts") or [] if isinstance(ref, dict) and ref.get("managed")]
        if artifacts and message.get("local_agent_task_id"):
            managed_messages.append({"id": message.get("id"), "role": message.get("role"),
                                     "local_agent_task_id": message["local_agent_task_id"], "local_artifacts": artifacts})
    history = service.history({**conversation, "messages": managed_messages}, task["idempotency_key"], excluded, user=user)
    return any(path == Path(file["path"]) for message in history for file in message.get("files", []))


def checked_reference(service, user, task, name):
    path = validate_input_file(name, task["workdir"])
    if reference_allowed(service, user, task, path):
        return path
    raise MediaError("请选择本聊天中已启用的附件、已交付的图片或工作目录中的图片")


def existing_delivery(workdir, record, digest):
    if not digest or not record.get("delivered"):
        return None
    try:
        target = validate_artifact_path(workdir, record["delivered"])
        if media_digest(target) == digest:
            return target
    except (ValueError, OSError):
        pass
    return None


def deliver(service, task, record, path, remote):
    if record["action"] == "video":
        urls = service.n["video_output_urls"](remote)
        media_url = asyncio.run(service.n["save_remote_video_to_output"](urls[0]))
    else:
        image = service.n["extract_image"](remote)
        media_url = asyncio.run(service.n["save_ai_image_to_output"](image))
        if record.get("exact_size"):
            media_url = service.n["exact_size_output_url"](media_url, record["exact_size"])
    source = Path(service.n["output_file_from_url"](media_url))
    target = validate_image_output_path(task["workdir"], record["output"])
    target.parent.mkdir(parents=True, exist_ok=True)
    target = validate_image_output_path(task["workdir"], record["output"])
    temporary = target.with_name(uuid.uuid4().hex + ".part")
    try:
        with temporary.open("xb") as destination:
            if record["action"] == "image":
                from PIL import Image
                with Image.open(source) as picture:
                    expected = {".png": "PNG", ".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}[target.suffix.lower()]
                    if picture.format != expected:
                        if expected == "JPEG":
                            picture = picture.convert("RGB")
                        picture.save(destination, format=expected)
                    else:
                        with source.open("rb") as stream:
                            shutil.copyfileobj(stream, destination)
            else:
                with source.open("rb") as stream:
                    shutil.copyfileobj(stream, destination)
        digest = media_digest(temporary)
        with service.lock:
            latest = json.loads(path.read_text(encoding="utf-8"))
            saved = existing_delivery(task["workdir"], latest, digest)
            if not saved:
                if target.exists():
                    target = target.with_name(target.stem + "-" + uuid.uuid4().hex[:8] + target.suffix)
                temporary.rename(target)
                saved = target
            latest.update(delivered=str(saved), sha256=digest)
            atomic_json(path, latest)
            return saved
    finally:
        temporary.unlink(missing_ok=True)


def execute(service, user, args, ctx):
    task = ctx["task"]
    cancel = ctx["cancel_event"]
    provider = service.n["get_api_provider_exact"]("promo890")
    if not provider:
        return _result("请先在 API 平台管理中配置 APIMart。", False)
    origin = service.n["video_api_root"](provider)
    url = urlsplit(origin)
    if (url.scheme != "https" or url.hostname not in APIMART_HOSTS or url.username or url.password
            or url.query or url.fragment or url.path.rstrip("/") or url.port not in {None, 443}):
        return _result("请在平台设置中选择 APIMart 的 HTTPS API 地址。", False)
    try:
        token = service.n["api_headers"](provider=provider)["Authorization"].split(" ", 1)[1]
    except (KeyError, IndexError, HTTPException):
        return _result("APIMart API Key 不可用，请在 API 平台管理中检查配置。", False)
    environment = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "TEMP", "TMP"}}
    environment.update(APIMART_BASE_URL=origin, APIMART_API_KEY=token)
    node = Path(service.root) / DIRECTORY / "node.exe"

    def client(command, *options, payload=None):
        if cancel.is_set():
            raise MediaError("操作已停止")
        try:
            proc = subprocess.run(
                [str(node), str(CLIENT), command, *options], env=environment, cwd=CLIENT.parent,
                input=json.dumps(payload).encode("utf-8") if payload is not None else None,
                capture_output=True, timeout=145, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            data = json.loads(proc.stderr if proc.returncode else proc.stdout)
        except (subprocess.TimeoutExpired, ValueError, OSError):
            raise MediaError("APIMart 请求未取得有效回执", command.startswith("generate-")) from None
        if proc.returncode:
            error = data.get("error", {})
            code = str(error.get("code") or "upstream_error").replace(token, "[redacted]")[:140]
            raise MediaError(code, bool(error.get("indeterminate")), bool(error.get("retryable")))
        return data

    def query_task(remote_id):
        for attempt in range(3):
            try:
                return client("task", "--task-id", remote_id, "--language", "zh")
            except MediaError as error:
                if not error.retryable or attempt == 2 or cancel.wait(3 * (attempt + 1)):
                    raise MediaError(str(error), True) from None

    action = args.get("action")
    model = args.get("model") or DEFAULTS.get(action)
    version = None
    if action in {"image", "docs"}:
        model, version = image_model_alias(model)
    path = None
    try:
        if action in {"docs", "text"} and not isinstance(model, str):
            raise MediaError("请指定模型 ID")
        if action == "models":
            options = ["--offset", str(args.get("offset", 0)), "--limit", "30"]
            if args.get("query"):
                query, _ = image_model_alias(args["query"])
                if isinstance(query, str) and re.match(r"^gpt\s+image\b", query.strip(), re.I):
                    query = re.sub(r"\s+", "-", query.strip())
                options.extend(["--query", query])
            return json_result(client("models", *options))
        if action == "docs":
            try:
                docs = client("docs", "--model", model)
            except MediaError as error:
                schema = client("schema", "--model", model)
                info = {"model": model, "documentation_error": str(error), "schema": schema}
            else:
                info = {"model": model, "markdown": docs["markdown"][:20000], "usage_note": docs["usage_note"]}
            if version:
                info["parameters"] = {"version": version}
            return json_result(info)
        if action == "text":
            if not args.get("prompt"):
                raise MediaError("需要文本提示词")
            found = client("models", "--query", model, "--limit", "200")
            if not any(row["id"] == model for row in found["models"]):
                raise MediaError("model_not_found")
            resp = httpx.post(origin + "/v1/chat/completions", headers={"Authorization": "Bearer " + token},
                              json={"model": model, "messages": [{"role": "user", "content": args["prompt"]}],
                                    "stream": False}, timeout=180)
            if not resp.is_success:
                raise MediaError("APIMart 文本请求 HTTP " + str(resp.status_code))
            reply = service.n["text_from_chat_response"](resp.json())
            if not reply:
                raise MediaError("上游文本模型未返回内容")
            return json_result({"model": model, "text": reply})

        conversation = hashlib.sha256(task["conversation_id"].encode()).hexdigest()
        directory = service.directory(user) / "apimart-jobs" / conversation
        if action == "resume":
            receipt = args.get("receipt", "")
            if not isinstance(receipt, str) or not re.fullmatch(r"[a-f0-9]{64}", receipt):
                raise MediaError("无效的任务回执")
            path = directory / (receipt + ".json")
            if not path.is_file():
                raise MediaError("此聊天没有该媒体任务")
            record = json.loads(path.read_text(encoding="utf-8"))
            action, model = record["action"], record["model"]
        else:
            if action not in DEFAULTS or not isinstance(args.get("prompt"), str) or not args["prompt"].strip():
                raise MediaError("需要有效的生成类型和提示词")
            if version:
                params = args.get("parameters") or {}
                if params.get("version", version) != version:
                    raise MediaError("模型名称与参数中指定的 EXT 渠道不一致")
                args = {**args, "model": model, "parameters": {**params, "version": version}}
            receipt = receipt_id(task["id"], args)
            path = directory / (receipt + ".json")
            if path.exists():
                record = json.loads(path.read_text(encoding="utf-8"))
            else:
                params = dict(args.get("parameters") or {})
                if {"model", "prompt", "messages"} & params.keys():
                    raise MediaError("请在独立字段传递模型和提示词")
                if action == "image" and params.get("n", 1) != 1:
                    raise MediaError("每次单图调用只交付一张，多张图片请逐项生成或使用批量工具")
                params["prompt"] = args["prompt"]
                exact_size = ""
                if model == DEFAULTS["video"] and "aspect_ratio" in params and "size" not in params:
                    params["size"] = params.pop("aspect_ratio")
                if model == DEFAULTS["image"]:
                    params.setdefault("version", "flare")
                    request_path = service.directory(user) / "requests" / (task["idempotency_key"] + ".json")
                    request = json.loads(request_path.read_text(encoding="utf-8"))["request"]
                    sizing = {"prompt": args["prompt"], "resolution": params.get("resolution", "auto")}
                    ratio = params.pop("aspect_ratio", "auto")
                    size = params.get("size") or ratio
                    if not isinstance(size, str):
                        raise MediaError("图片尺寸需要比例或宽x高")
                    sizing["aspect_ratio" if ":" in size else "size"] = size
                    options = image_generation_options(sizing, request.get("message", ""))
                    params.update(service.n["apimart_image_25_size_request"](**options))
                    exact_size = service.n["image_25_custom_output_size"](**options, prompt="", ext_contract=True)
                output = args.get("output_name") or ("apimart-" + receipt[:10] + (".png" if action == "image" else ".mp4"))
                target = validate_image_output_path(task["workdir"], output)
                if target.suffix.lower() not in ({".png", ".jpg", ".jpeg", ".webp"} if action == "image" else {".mp4"}):
                    raise MediaError("图片输出支持 PNG、JPEG、WebP，视频输出支持 MP4")
                refs = args.get("reference_paths", [])
                if not isinstance(refs, list) or len(refs) > 16:
                    raise MediaError("参考图列表无效")
                if refs and {"image_urls", "image_with_roles", "first_frame_image", "last_frame_image"} & params.keys():
                    raise MediaError("参考图输入重复，请使用 reference_paths 传本地图片")
                try:
                    client("docs", "--model", model)
                except MediaError as error:
                    if model not in DEFAULTS.values() and str(error) != "model_documentation_not_configured":
                        raise
                if refs:
                    client("schema", "--model", model, "--operation", action + "_generation")
                    files = [checked_reference(service, user, task, name) for name in refs]
                    params["image_urls"] = [client("upload-image", "--file", str(file))["url"] for file in files]
                record = {"model": model, "action": action, "key": uuid.uuid4().hex,
                          "input": params, "output": output, "exact_size": exact_size, "created": time.time()}
                with service.lock:
                    if path.exists():
                        record = json.loads(path.read_text(encoding="utf-8"))
                    else:
                        atomic_json(path, record)

        saved = existing_delivery(task["workdir"], record, record.get("sha256"))
        if saved:
            if record.get("remote_id"):
                ctx["remote_task_id"](record["remote_id"])
        else:
            if record.get("remote_id"):
                ctx["remote_task_id"](record["remote_id"])
                remote = query_task(record["remote_id"])
            else:
                if time.time() - record["created"] >= 86400:
                    raise MediaError("提交回执已超过重放期限，请核对原任务", True)
                remote = client("generate-" + action, "--model", model, "--idempotency-key", record["key"],
                                "--input-file", "-", payload=record["input"])
                if remote.get("task_id"):
                    with service.lock:
                        record = json.loads(path.read_text(encoding="utf-8"))
                        record["remote_id"] = remote["task_id"]
                        atomic_json(path, record)
                    ctx["remote_task_id"](remote["task_id"])
            deadline = time.monotonic() + 600
            while remote.get("should_poll"):
                if cancel.wait(max(3, remote.get("next_poll_after_seconds") or 0)) or time.monotonic() >= deadline:
                    raise MediaError("任务已受理，请通过回执继续查询", True)
                remote = query_task(record["remote_id"])
            if remote.get("status") in {"failed", "cancelled", "canceled", "expired"}:
                reason = upstream_error_info(remote)["diagnostic"].replace(token, "[redacted]")
                raise MediaError("上游任务 " + remote["status"] + "，" + reason[:300])
            try:
                saved = deliver(service, task, record, path, remote)
            except Exception:
                raise MediaError("上游已完成，本地保存待恢复", True) from None
        return json_result({"file": str(saved), "model": model, "task_id": record.get("remote_id"),
                            "receipt": receipt}), saved
    except MediaError as error:
        message = str(error)
        if message == "model_not_found":
            message = "APIMart 未找到该模型 ID（model_not_found）。请先搜索模型目录，再用返回的准确 ID 查询。"
        if path and path.is_file():
            message += "；回执 " + path.stem
        return _result(message, False, error={"code": str(error), "outcome_unknown": error.unknown})
