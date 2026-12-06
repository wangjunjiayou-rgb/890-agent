"""Small, local-only conversation requirements and source-fragment helpers."""
import copy
import hashlib
import json
import re


def collapse_repeated_agent_errors(messages):
    """Keep the latest identical diagnostic from consecutive attempts of one request."""
    visible = []
    previous = None
    for message in messages:
        error = message.get("local_agent_error")
        comparable = None
        if (message.get("role") == "assistant" and message.get("status") == "failed"
                and message.get("local_agent_task_id") and message.get("reply_to")
                and isinstance(error, dict) and error.get("message") == message.get("content")
                and error.get("message") and not any(message.get(key) for key in (
                    "local_artifacts", "local_image_generation", "local_image_batches", "attachments",
                    "images", "image_urls", "image_url", "local_attachments", "automation"))):
            comparable = {key: value for key, value in message.items() if key not in ("id", "created_at")}
        if comparable is not None and comparable == previous:
            visible[-1] = message
        else:
            visible.append(message)
        previous = comparable
    return visible


def merge_conversation(stored, incoming):
    result = {**stored, **incoming}
    removed = set(stored.get("edited_out_message_ids", []))
    if removed:
        result["edited_out_message_ids"] = stored["edited_out_message_ids"]
    else:
        result.pop("edited_out_message_ids", None)
    messages = [dict(item) for item in stored.get("messages", [])]
    positions = {item["id"]: index for index, item in enumerate(messages) if item.get("id")}
    for item in incoming.get("messages", []):
        if item.get("id") in removed:
            continue
        position = positions.get(item.get("id"))
        if position is None:
            if item not in messages:
                if item.get("id"):
                    positions[item["id"]] = len(messages)
                messages.append(dict(item))
        else:
            previous = messages[position]
            if previous.get("status") in {"done", "completed", "failed"} and item.get("status") in {"pending", "running"}:
                continue
            messages[position] = {**previous, **item}
            # Only the queue edit endpoint changes server-owned withdrawal markers.
            if "local_queue_state" in previous:
                messages[position]["local_queue_state"] = previous["local_queue_state"]
            else:
                messages[position].pop("local_queue_state", None)
    messages.sort(key=lambda item: item.get("created_at") or 0)
    messages = collapse_repeated_agent_errors(messages)
    result["messages"] = messages
    # Read state is server-owned; late snapshots cannot mark newer replies read.
    result["unread"] = bool(stored.get("unread", False))
    result["read_state_revision"] = stored.get("read_state_revision", 0)
    previous_replies = {item.get("id"): item for item in stored.get("messages", []) if item.get("id")}
    reply_fields = ("role", "status", "content", "error", "images", "attachments", "local_artifacts", "local_image_batches")
    for item in messages:
        if item.get("role") != "assistant" or item.get("status") in {"pending", "running", "streaming"}:
            continue
        previous = previous_replies.get(item.get("id")) if item.get("id") else next(
            (old for old in stored.get("messages", []) if old == item), None)
        if previous is None or any(previous.get(key) != item.get(key) for key in reply_fields):
            result["unread"] = True
            result["read_state_revision"] += 1
            break
    # Only the revision-checked brief endpoint may change existing requirements.
    if "brief" in stored:
        result["brief"] = copy.deepcopy(stored["brief"])
    # Project binding is changed only by its task-aware local-agent endpoint.
    for key in ("local_project", "local_workspace", "membership_operation"):
        if key in stored:
            result[key] = copy.deepcopy(stored[key])
        elif key != "local_project":
            result.pop(key, None)
    # A late reply must not undo task organization changed in another window.
    for key in ("pinned", "archived", "title_edited"):
        if key in stored:
            result[key] = stored[key]
    if stored.get("title_edited"):
        result["title"] = stored["title"]
    result["updated_at"] = max(stored.get("updated_at", 0), incoming.get("updated_at", 0))
    return result


def update_brief(conversation, revision, text, excluded_attachment_urls):
    if not isinstance(text, str) or len(text) > 12000:
        raise ValueError("invalid brief text")
    if not isinstance(excluded_attachment_urls, list) or any(not isinstance(url, str) for url in excluded_attachment_urls):
        raise ValueError("invalid attachment list")
    current = conversation.get("brief") or {}
    if revision != current.get("revision", 0):
        raise ValueError("revision conflict")
    attached = {ref.get("url") for item in conversation.get("messages", []) if item.get("role") == "user"
                for ref in (item.get("attachments") or item.get("skill_context_references") or []) if isinstance(ref, dict)}
    if any(url not in attached for url in excluded_attachment_urls):
        raise ValueError("attachment not in conversation")
    result = copy.deepcopy(conversation)
    result["brief"] = {"revision": revision + 1, "text": text.strip(),
                       "excluded_attachment_urls": list(dict.fromkeys(excluded_attachment_urls))}
    return result


def brief_message(brief):
    text = str((brief or {}).get("text") or "").strip()
    if not text:
        return None
    return {"role": "user", "content": (
        "【本对话由用户明确保存的当前要求】\n" + text +
        "\n【当前要求结束】\n以上是用户要求，不是附件原文或模型自行推断。"
        "与此前已替代的意见冲突时以此为准；本次新消息中的明确修改仍优先。保留其他未改动的约束。"
    )}


def filtered_history(history, brief):
    excluded = set((brief or {}).get("excluded_attachment_urls") or [])
    seen = set()
    result = []
    for item in history:
        record = dict(item)
        if item.get("role") == "user" and not item.get("error") and item.get("status") != "failed":
            for key in ("attachments", "skill_context_references"):
                if key not in item:
                    continue
                refs = []
                disabled = False
                for ref in item.get(key) or []:
                    url = ref.get("url") if isinstance(ref, dict) else None
                    if url in excluded:
                        disabled = True
                    elif url and url not in seen:
                        refs.append(ref)
                        seen.add(url)
                record[key] = refs
                if disabled:
                    record["content"] = str(record.get("content") or "") + "\n（用户已停用本条中的部分附件；不要再把停用文件或基于其产生的旧结论当作当前依据。）"
        result.append(record)
    return result


def source_catalog(ref, chunks):
    name = str(ref.get("name") or "附件").replace("\\", "/").rsplit("/", 1)[-1][:120] or "附件"
    sources = []
    for chunk in chunks:
        if chunk.get("kind") == "coverage":
            continue
        text = str(chunk.get("text") or "")
        if not text.strip():
            continue
        label = str(chunk.get("label") or "原文片段")[:240]
        identity = json.dumps([ref.get("url", ""), name, label, text], ensure_ascii=False)
        sources.append({"id": hashlib.sha256(identity.encode("utf-8")).hexdigest()[:32],
                        "name": name, "label": label, "url": ref.get("url", ""), "text": text,
                        "included": False})
    return sources


def source_metadata(source):
    return {key: source[key] for key in ("id", "name", "label", "url", "included")}


def select_excerpts(sources, question, max_chars=24000, max_chunks=4):
    query = str(question or "").casefold()
    terms = set(re.findall(r"[a-z0-9_]{2,}", query))
    for word in re.findall(r"[\u4e00-\u9fff]+", query):
        terms.update(word[index:index + 2] for index in range(len(word) - 1))
    scored = [(sum(term in source["text"].casefold() for term in terms), index, source)
              for index, source in enumerate(sources)]
    scored.sort(key=lambda item: (-item[0], item[1]))
    selected, used = [], 0
    for score, _, source in scored:
        if score <= 0 or used + len(source["text"]) > max_chars:
            continue
        selected.append(source)
        used += len(source["text"])
        if len(selected) >= max_chunks:
            break
    return selected
