"""Deterministic Chinese error display with bounded, redacted upstream evidence."""
import json
import re
from urllib.parse import urlsplit


def safe_diagnostic(value):
    text = str(value or "")
    text = re.sub(r"data:[^\s;,]+;base64,[A-Za-z0-9+/=]+", "[图片数据已省略]", text, flags=re.I)
    text = re.sub(r"https?://[^\s<>\"']+", lambda match: _safe_url(match.group()), text, flags=re.I)
    text = re.sub(r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*", r"\1 [已脱敏]", text)
    text = re.sub(r"(?i)\b(?:sk|sess)-[A-Za-z0-9_-]{6,}", "[密钥已脱敏]", text)
    text = re.sub(r"(?i)([\"']?(?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|authorization|password|secret|credential|signature)[\"']?\s*[:=]\s*)(?:\"[^\"]*\"|'[^']*'|[^\s,;}]+)", r"\1[已脱敏]", text)
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)[:2000]


def _safe_url(value):
    try:
        parsed = urlsplit(value)
        return f"{parsed.scheme}://{parsed.hostname or '[地址]'}{parsed.path}" + ("?[参数已脱敏]" if parsed.query else "")
    except ValueError:
        return "[网址已脱敏]"


def _parts(value, depth=0):
    if depth > 7:
        return [], []
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            # Existing adapters may prefix a JSON error with a Chinese label.
            start = value.find("{")
            if start >= 0:
                try:
                    return _parts(json.loads(value[start:]), depth + 1)
                except ValueError:
                    pass
            return ([value] if value.strip() else []), []
        if not isinstance(parsed, str):
            return _parts(parsed, depth + 1)
        return [parsed], []
    if isinstance(value, dict):
        messages, codes = [], []
        # Error fields precede generic status messages such as "success".
        for key in ("error", "detail", "fail_reason", "failReason", "failedReason", "error_info", "state_detail", "data", "task", "message", "msg", "additionalDetails"):
            if key in value:
                found, identifiers = _parts(value[key], depth + 1)
                messages.extend(found)
                codes.extend(identifiers)
        for key in ("code", "type", "error_code", "param", "field", "request_id", "requestId", "task_id", "trace_id", "httpStatusCode"):
            if isinstance(value.get(key), (str, int)):
                codes.append(f"{key}={value[key]}")
        native = value.get("codexErrorInfo")
        if isinstance(native, str):
            codes.append("codexErrorInfo=" + native)
        elif isinstance(native, dict):
            for kind in ("httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected", "responseTooManyFailedAttempts"):
                if kind in native:
                    codes.append("codexErrorInfo=" + kind)
                    found, identifiers = _parts(native[kind], depth + 1)
                    messages.extend(found)
                    codes.extend(identifiers)
        return messages, codes
    if isinstance(value, list):
        messages, codes = [], []
        for item in value[:8]:
            found, identifiers = _parts(item, depth + 1)
            messages.extend(found)
            codes.extend(identifiers)
        return messages, codes
    return [], []


def upstream_error_info(value, status_code=None, *, phase=""):
    original = value
    exception_name = ""
    local_message = ""
    inherited = ""
    if isinstance(value, BaseException):
        local_message = getattr(value, "detail", None) or str(value)
        status_code = status_code or getattr(value, "status_code", None)
        phase = phase or getattr(original, "image_phase", "") or ""
        current, seen, names = value, set(), []
        value = local_message
        while isinstance(current, BaseException) and id(current) not in seen:
            seen.add(id(current))
            names.append(type(current).__name__)
            inherited = inherited or getattr(current, "error_diagnostic", "")
            response = getattr(current, "response", None)
            if response is not None:
                status_code = getattr(response, "status_code", None) or status_code
                value = getattr(response, "text", None) or value
            elif current is not original and not inherited:
                value = getattr(current, "detail", None) or str(current) or value
            data = getattr(current, "data", None)
            if isinstance(data, (dict, list)):
                value = {"message": value, "data": data, "code": getattr(current, "code", None)}
            current = current.__cause__
        exception_name = " ".join(names)
    messages, codes = _parts(value)
    messages = [message for message in messages if message.lower().strip() not in {"success", "ok", "failed", "error"}]
    diagnostic = safe_diagnostic("; ".join(dict.fromkeys([*codes, *messages])) or exception_name or "上游未提供错误诊断")
    if inherited:
        diagnostic = safe_diagnostic(inherited)
    classification_messages, classification_codes = _parts(inherited) if inherited else (messages, codes)
    classification = "; ".join([*classification_messages, *[code for code in classification_codes
        if code.startswith(("code=", "error_code=", "type=", "codexErrorInfo=", "httpStatusCode="))]])
    classification = safe_diagnostic(classification)
    classification = re.sub(r"\b(?:request[_ ]?id|trace[_ ]?id|task[_ ]?id)\s*[:=]\s*[^\s,;]+", "", classification, flags=re.I)
    classification = re.sub(r"https?://[^\s<>\"']+", "", classification, flags=re.I)
    lower = (classification + " " + exception_name).lower()
    identifiers = {code.split("=", 1)[-1].lower() for code in codes if code.startswith(("code=", "error_code="))}
    category = "unknown"
    message = "上游返回未识别的错误，暂不能确定具体原因。请查看错误详情。"
    if status_code is None:
        explicit_status = next((code.split("=", 1)[1] for code in codes
                                if code.startswith("httpStatusCode=") and re.fullmatch(r"[45]\d{2}", code.split("=", 1)[1])), None)
        explicit_status = explicit_status or next((item for item in identifiers if re.fullmatch(r"[45]\d{2}", item)), None)
        if explicit_status is None:
            # The native runtime embeds HTTP status in its message even when
            # codexErrorInfo is "other". Never infer it from a request ID.
            match = re.search(r"\b(?:unexpected status\s+|last status:\s*|HTTP(?: status(?: code)?)?[ :]+)([45]\d{2})\b",
                              classification, re.I)
            explicit_status = match.group(1) if match else None
        status_code = int(explicit_status) if explicit_status else None
    if phase in {"download", "download_ms", "save", "video_download"}:
        subject = "视频" if phase == "video_download" else "图片"
        category, message = "download", f"{subject}已经生成，但下载或保存结果失败。请查询原任务重试保存，无需重新生成。"
    elif status_code == 413 or "payload too large" in lower or "模型请求过大" in lower:
        category, message = "request_too_large", "请求内容超过大小上限。请减少单次发送的内容，或分批查看图片。"
    elif "generated content" in lower and "filtered" in lower and "safety" in lower:
        category, message = "content_safety", "生成结果被上游内容安全系统过滤，上游未提供更具体的原因。"
    elif "copyright restrictions" in lower:
        category, message = "content_safety", "上游明确返回版权限制，拒绝了本次请求。"
    elif "inputtextsensitivecontentdetected" in lower:
        category, message = "content_safety", "上游提示词敏感内容检测拒绝了本次请求。"
    elif "inputimagesensitivecontentdetected" in lower:
        category, message = "content_safety", "上游输入图片敏感内容检测拒绝了本次请求。"
    elif "prominent_people" in lower:
        category, message = "content_safety", "上游返回公众人物相关限制，拒绝了本次请求。"
    elif "privacyinformation" in lower or "may contain real person" in lower:
        category, message = "content_safety", "上游返回输入素材可能涉及真人身份或隐私信息，拒绝了本次请求。"
    elif any(token in lower for token in ("policyviolation", "content_policy", "content policy")):
        category, message = "content_safety", "上游规则审核拒绝了本次请求，暂不能确定更具体的原因。"
    elif "your prompt or input" in lower and "safety" in lower:
        category, message = "content_safety", "上游内容安全系统拒绝了本次请求。提示词或输入图片未通过审核；上游未提供更具体的原因。"
    elif any(token in lower for token in ("content safety", "safety system", "moderation_blocked", "safety_violated", "safety_filter", "content_filter", "内容安全", "内容审核")) or lower.strip() in {"safety", "policy"} or identifiers.intersection({"safety", "policy"}):
        category, message = "content_safety", "上游内容安全系统拒绝了本次请求，上游未提供更具体的原因。"
    elif any(token in lower for token in ("insufficient_quota", "insufficient quota", "insufficient balance", "insufficient credit", "quota exhausted", "credit balance", "balance is not enough", "payment required", "billing_hard_limit", "余额不足", "额度不足", "积分不足")) or status_code == 402:
        category, message = "balance", "上游账户余额或可用额度不足。请检查当前 API 账户的余额和额度。"
    elif any(token in lower for token in ("invalid_api_key", "incorrect api key", "invalid api key", "api key expired", "unauthorized", "authentication_error", "authentication failed", "invalid token", "密钥无效")) or status_code == 401 or "401" in identifiers:
        category, message = "authentication", "上游身份验证失败。请在「API 设置」检查密钥是否正确、有效且已保存。"
    elif any(token in lower for token in ("rate limit", "rate_limit", "too many requests", "request frequency", "限流", "请求过于频繁")) or status_code == 429 or "429" in identifiers:
        category, message = "rate_limit", "上游请求频率或并发数超过限制，请稍后再试。"
    elif any(token in lower for token in ("model_not_found", "channel not found", "no available channel", "model does not exist")):
        category, message = "unavailable", "上游找不到当前模型或可用通道，请检查模型名称及账号是否已开通。"
    elif "connecttimeout" in lower:
        category, message = "timeout", "连接上游服务超时，本次连接未建立。请检查网络和接口地址。"
    elif any(token in lower for token in ("timeout", "timed out", "deadline exceeded", "超时")) or status_code in {408, 504}:
        category, message = "timeout", "等待上游服务响应超时。请先查询原任务状态，避免重复提交。"
    elif any(token in lower for token in ("connecterror", "connectionerror", "connection refused", "connection reset", "disconnected", "ssl", "tls", "dns", "protocolerror", "readerror", "writeerror", "network error", "error sending request for url", "certificate verify failed", "invalid peer certificate", "unknownissuer", "httpconnectionfailed", "responsestreamconnectionfailed")):
        category, message = "network", "与上游服务的网络连接异常，暂时未能确认结果。请检查网络并查询原任务状态。"
        if "stream disconnected before completion" in lower or "responsestreamdisconnected" in lower:
            message = "上游响应流在完成前中断，暂未确认结果；可能由连接中断或上游返回异常引起。请先查询原任务状态。"
    elif any(token in lower for token in ("forbidden", "permission denied", "access denied", "do not have access", "permission_error")) or status_code == 403:
        category, message = "permission", "上游拒绝访问，请检查当前账号、密钥和模型的使用权限。"
    elif any(token in lower for token in ("cancelled", "canceled", "aborted")):
        category, message = "cancelled", "任务已被取消或停止。"
    elif any(token in lower for token in ("invalid", "unsupported", "not supported", "must be", "required", "not allowed", "cannot download", "failed to download", "unable to download")) or status_code == 422:
        category = "invalid_request"
        if any(token in lower for token in ("image url", "image_url", "video_url", "audio_url", "invalid url", "download", "fetch image", "fetch video", "fetch audio")):
            kind = "视频" if re.search(r"\bvideo\b|video_url", lower) else "音频" if re.search(r"\baudio\b|audio_url", lower) else "图片" if re.search(r"\bimage\b|image_url", lower) else "素材"
            message = f"上游无法读取参考{kind}地址。请检查地址是否有效、可公开访问且未过期。"
        elif any(token in lower for token in ("image format", "image type", "mime", "file type", "unsupported image")):
            message = "上游不支持输入图片的格式或类型，请换用支持的图片格式。"
        else:
            message = "上游拒绝了请求参数，请检查模型支持的参数和值。"
        fields = re.findall(r"(?:param|field)=([A-Za-z_][\w.\[\]-]*)", diagnostic)
        if not fields:
            fields = re.findall(r"(?:parameter|param|field|value for)\s*[:=]?\s*[\"']([A-Za-z_][\w.\[\]-]*)[\"']", diagnostic, re.I)
        if fields:
            message += "涉及参数：" + "、".join(dict.fromkeys(fields)) + "。"
    elif status_code and status_code >= 500:
        category, message = "unavailable", f"上游服务返回内部错误（HTTP {status_code}），暂不能确定更具体的原因。请稍后查询原任务状态。"
    # Keep actual Chinese explanations, including precise local size/auth details.
    for item in [local_message, *messages]:
        if not isinstance(item, str) or not re.search(r"[\u4e00-\u9fff]", item):
            continue
        chinese = safe_diagnostic(item)
        if category != "unknown" and (chinese.startswith("上游返回未识别的错误") or re.fullmatch(r"[上游本地图片生图请求任务操作接口生成服务处理发生]*[失败错误异常]+[：:。!！]?", chinese.strip())):
            continue
        remaining = re.sub(r"https?://\S+|`[^`]*`|[A-Za-z0-9]+(?:[-_./:][A-Za-z0-9]+)+", "", chinese)
        remaining = re.sub(r"\b(?:GPT|Image|API|Key|HTTP|PNG|JPEG|JPG|WebP|px|nano|banana|Seedream|Flare|Sunburst|EXT|KiB|MiB|GiB)\b", "", remaining, flags=re.I)
        if not re.search(r"[A-Za-z]{3,}", remaining):
            message = chinese
            break
    inherited_category = getattr(original, "error_category", "")
    if inherited_category and (inherited_category != "unknown" or category == "unknown"):
        category = inherited_category
    return {"message": message, "category": category, "diagnostic": diagnostic}


def error_fields(value, status_code=None, *, phase=""):
    info = upstream_error_info(value, status_code, phase=phase)
    return {"error": info["message"], "error_category": info["category"], "error_diagnostic": info["diagnostic"]}
