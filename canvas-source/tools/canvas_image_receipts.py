"""Durable correlations between a canvas edit, its upstream receipt and local outputs."""
import hashlib
import json
import re
from pathlib import Path

from tools.upstream_errors import safe_diagnostic
from tools.workspace_state import atomic_json


BATCH_COUNTS = ("requested_count", "result_count", "failed_count", "unconfirmed_count")


def partial_image_counts(result, visible_count, requested=None):
    counts = {k: result[k] for k in BATCH_COUNTS if type(result.get(k)) is int and result[k] >= 0}
    total = counts.get("requested_count", requested)
    failed = counts.get("failed_count", 0)
    pending = counts.get("unconfirmed_count", 0)
    received = counts.get("result_count", visible_count)
    if type(total) is int and "result_count" not in counts and "failed_count" in counts and "unconfirmed_count" in counts:
        received = total - failed - pending
    received = max(visible_count, received)
    stats = dict(partial=True, result_count=received, failed_count=failed, unconfirmed_count=pending)
    if type(total) is int and total > 0 and total >= received + failed + pending:
        stats.update(requested_count=total, unconfirmed_count=total-received-failed)
    return stats


def pick(record, names):
    return {name: record[name] for name in names.split() if isinstance(record, dict) and name in record}


def local_images(images):
    urls = []
    for item in images if isinstance(images, list) else []:
        url = item.get("url") if isinstance(item, dict) else item
        if isinstance(url, str) and url.startswith(("/assets/", "/output/")) and "?" not in url:
            urls.append(url)
    return urls


def restored(task):
    status = task.get("status")
    if status in ("queued", "running", "recoverable"):
        if task.get("submit_id"):
            return "jimeng_pending"
        if task.get("upstream_task_id") or task.get("batch_results"):
            return "recoverable"
        return "submission_unknown"
    if status == "succeeded":
        result = task.get("result")
        if not isinstance(result, dict) or not local_images(result.get("images")):
            return "submission_unknown"
        result["images"] = local_images(result["images"])
    return status if isinstance(status, str) else "submission_unknown"


def saved_receipt(task):
    fields = ("id type status created_at updated_at provider_id model client_request_id request_fingerprint "
              "upstream_task_id submit_id kind status_code error_stage submission_state upstream_status "
              "interrupted_by_update recovery_started_at upstream_task_ids image_child_indices")
    record = pick(task, fields)
    for field in ("prompt", "message", "error", "error_diagnostic"):
        if task.get(field):
            record[field] = safe_diagnostic(task[field])
    record["params"] = pick(task.get("params") or {}, "size resolution aspect_ratio exact_size preserve_geometry quality n background")
    if task.get("batch_results"):
        record["batch_results"] = {key: {"status":child["status"], "images":local_images(child.get("images"))}
                                   for key, child in task["batch_results"].items()}
    if task.get("upstream_request"):
        record["upstream_request"] = pick(task["upstream_request"], "model version size resolution quality background output_format n")
    result = task.get("result")
    if isinstance(result, dict):
        result_params = result.get("params")
        if "n" not in record["params"] and isinstance(result_params, dict) and type(result_params.get("n")) is int and result_params["n"] > 0:
            record["params"]["n"] = result_params["n"]
        record["result"] = pick(result, "timestamp type history_status model provider_id provider_name request_id task_id partial")
        record["result"].update({k:result[k] for k in BATCH_COUNTS if type(result.get(k)) is int and result[k] >= 0})
        record["result"]["images"] = local_images(result.get("images"))
    return record


def save(directory, task):
    if task.get("type") == "online-image":
        atomic_json(Path(directory) / (task["id"] + ".json"), saved_receipt(task))


def _json(path):
    try:
        with path.open(encoding="utf-8-sig") as stream:
            return json.load(stream)
    except (OSError, ValueError):
        return None


def load(directory, canvas_dir, history_file, interrupted):
    records = {}
    for path in Path(directory).glob("canvas_img_*.json"):
        task = _json(path)
        if not isinstance(task, dict) or task.get("id") != path.stem or task.get("type") != "online-image":
            continue
        task["status"] = restored(task)
        records[task["id"]] = task
    # Maintenance interruption takes precedence over the earlier accepted receipt.
    records.update({key: task for key, task in interrupted.items() if isinstance(task, dict) and task.get("type") == "online-image"})
    requests = {task["client_request_id"]:ident for ident,task in records.items() if isinstance(task.get("client_request_id"), str)}
    legacy = {}
    history = None
    for path in Path(canvas_dir).glob("*.json"):
        canvas = _json(path)
        if not isinstance(canvas, dict) or canvas.get("kind") != "smart" or not isinstance(canvas.get("nodes"), list):
            continue
        for node in canvas.get("nodes", []):
            if not isinstance(node, dict) or node.get("type") != "image":
                continue
            for key in ("receipt", "job"):
                entry = node.get(key) or {}
                if not isinstance(entry, dict):
                    continue
                ident = entry.get("task_id") if key == "receipt" else entry.get("id")
                request = entry.get("request") or ""
                if not isinstance(request, str):
                    continue
                edit = node.get("imageEdit") if isinstance(node.get("imageEdit"), dict) else {}
                if not ident and request and key == "job" and edit.get("mode") not in ("layers", "cutout", "upscale"):
                    # A pre-journal crash before the response reached the canvas cannot prove non-submission.
                    if edit.get("eraseMask") or edit.get("outpaint"):
                        continue
                    ident = "canvas_img_legacy_" + hashlib.sha256(request.encode()).hexdigest()
                if not isinstance(ident, str) or not re.fullmatch(r"canvas_img_[\w-]+", ident) or ident in records:
                    continue
                if request and requests.get(request, ident) != ident:
                    continue
                if history is None:
                    rows = _json(Path(history_file))
                    history = {r[k]:r for r in reversed(rows if isinstance(rows, list) else []) if isinstance(r, dict) and r.get("type") == "online"
                               for k in ("canvas_task_id", "task_id") if isinstance(r.get(k), str) and r[k]}
                upstream = entry.get("upstream_task_id") if isinstance(entry.get("upstream_task_id"), str) else ""
                row = history.get(ident) or history.get(upstream) or {}
                task = dict(id=ident, type="online-image", client_request_id=request, provider_id=row.get("provider_id") or "",
                            model=entry.get("model") or node.get("model") or "", upstream_task_id=upstream or row.get("task_id") or "",
                            status=entry.get("status") or row.get("history_status") or "submission_unknown", error=node.get("error") or "")
                saved = legacy.setdefault(ident, {"task":task, "online":[], "versions":[], "visible":[], "counts":{}})
                if request:
                    if saved["task"]["client_request_id"] not in ("", request):
                        continue
                    requests[request] = ident
                    saved["task"]["client_request_id"] = request
                if key == "receipt":
                    history_entries = node.get("imageHistory")
                    versions = [v for v in history_entries if isinstance(v, dict)] if isinstance(history_entries, list) else []
                    keys = (ident, request) if request else (ident,)
                    partial = row.get("partial") or entry.get("partial")
                    batch = local_images([v for v in versions if v.get("batch") in keys and
                                          (not partial or v.get("generated") is not False)])
                    other = {v["url"] for v in versions if isinstance(v.get("url"), str) and v.get("batch") and v["batch"] not in keys}
                    current = local_images(node.get("outputs"))
                    if not current and not partial:
                        current = local_images([node.get("url")])
                    elif partial and not isinstance(node.get("outputs"), list):
                        # A saved upload or a manually retained version is not proof of a generation result.
                        url = node.get("url")
                        upload = node.get("userUpload")
                        is_upload = node.get("importedAsset") or (isinstance(upload, dict) and upload.get("url") == url)
                        different_version = node.get("keptHistoryKey") and node["keptHistoryKey"] not in keys
                        if not is_upload and not different_version:
                            current = local_images([url])
                        other.update(v["url"] for v in versions if isinstance(v.get("url"), str) and v.get("generated") is False)
                    visible = [url for url in current if url not in other or url in batch]
                    if batch:
                        saved["versions"].append(batch)
                    if visible and not node.get("job"):
                        saved["visible"].append(visible)
                if row.get("images"):
                    saved["online"] = local_images(row["images"])
                if row.get("partial") or entry.get("partial"):
                    saved["counts"]["partial"] = True
                for k in BATCH_COUNTS:
                    for source in (entry, row):
                        if type(source.get(k)) is int and source[k] >= 0:
                            saved["counts"].setdefault(k, source[k])
                            break
                params = row.get("params")
                if isinstance(params, dict) and type(params.get("n")) is int and params["n"] > 0:
                    saved["counts"].setdefault("requested_count", params["n"])
    for ident, saved in legacy.items():
        task, counts = saved["task"], saved["counts"]
        # A split copy may appear before the source node. Prefer the longest saved
        # sequence for ordering, then append any other proven results once.
        groups = sorted(saved["versions"], key=len, reverse=True) + sorted(saved["visible"], key=len, reverse=True)
        outputs = list(dict.fromkeys(url for group in groups for url in group))
        online = saved["online"]
        if online:
            # A canvas can contain edited versions of the originals in online history.
            # Only supplement that history when the same batch explicitly names common files.
            matched = [v for v in saved["versions"] if set(online).intersection(v)]
            outputs = list(dict.fromkeys(online + [url for group in matched for url in group]))
        if task["status"] not in ("failed", "cancelled", "interrupted"):
            if outputs:
                if counts.get("partial"):
                    counts = partial_image_counts(counts, len(outputs))
                elif "result_count" in counts:
                    counts["result_count"] = max(len(outputs), counts["result_count"])
                task.update(status="succeeded", result={"images":outputs, **counts})
            else:
                task["status"] = "recoverable" if task["upstream_task_id"] and task["provider_id"] else "submission_unknown"
                if counts:
                    task["result"] = {"images":[], **counts}
        records[ident] = saved_receipt(task)
    return records
