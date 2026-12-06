"""Bounded native historical review projection. Never reads the working tree.

Turn choice and sequential patch grouping follow the installed Aoi/Moi/koi/NSr
contract. Composition is deliberately restricted to provable ordinary text;
other changes remain explicitly labelled historical fragments.
"""
import json
import ntpath
import posixpath
import re


LIMIT = 1048576  # JavaScript UTF-16 code units, including surrogate pairs.
ITEM_LIMIT = 4096
VISUALIZATION = re.compile(r"(?:^|[\\/])(?:\.codex|(?:\.codex-workspaces|OpenAI[\\/]Codex[\\/]workspaces)(?:[\\/]instances[\\/][0-9a-f-]+)?)[\\/]visualizations[\\/]\d{4}[\\/]\d{2}[\\/]\d{2}[\\/]([a-zA-Z0-9_-]+)[\\/][a-z0-9]+(?:-[a-z0-9]+)*\.html$")
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$")
MESSAGES = {
    "over_limit": "原生变更超过历史预览上限，未将截断片段作为完整差异。",
    "redacted": "部分原生内容已脱敏，预览不代表逐字完整的历史差异。",
    "legacy": "旧记录未保存完整原生来源信息。",
    "unsupported": "部分原生变更格式无法可靠转换，未从当前磁盘补全。",
    "fragments": "这些是按发生顺序保留的历史变更片段，无法证明为合并后的净差异。",
    "cwd_unknown": "原生记录缺少可确认的文件目录，保留原始路径且不合并同名文件。",
}


def units(text):
    return len(text.encode("utf-16-le", errors="surrogatepass")) // 2


def capture_raw(diff, workdir, redact):
    if diff is None:
        return {"diff": None, "has_diff": False, "workdir": workdir, "issues": []}
    if not isinstance(diff, str):
        return {"diff": None, "has_diff": True, "workdir": workdir, "issues": ["unsupported"]}
    if units(diff) > LIMIT:
        return {"diff": None, "has_diff": bool(diff), "workdir": workdir, "issues": ["over_limit"]}
    safe = redact(diff)
    return {"diff": safe if units(safe) <= LIMIT else None, "has_diff": bool(diff), "workdir": workdir,
            "issues": (["redacted"] if safe != diff else []) + (["over_limit"] if units(safe) > LIMIT else [])}


def capture_item(item, workdir, redact):
    """Capture only typed review evidence, before lossy tool diagnostics."""
    kind = item.get("type")
    if kind not in {"commandExecution", "fileChange"}:
        return None
    value = {"type": kind, "item_id": str(item.get("id", ""))[:1024], "workdir": workdir,
             "status": item.get("status"), "issues": []}
    if kind == "commandExecution":
        cwd = item.get("cwd")
        if cwd is not None:
            value["cwd"] = redact(cwd) if isinstance(cwd, str) and units(cwd) <= 4096 else None
            if value["cwd"] != cwd:
                value["issues"].append("cwd_unknown")
        return value
    changes = item.get("changes")
    value.update(changes=[], has_changes=bool(changes))
    if not isinstance(changes, list):
        value["issues"].append("unsupported")
        return value
    # Cgn filters generated visualizations and applies last-valid-path-wins
    # BEFORE NSr spends its content budget. Discarded large earlier values
    # cannot make an otherwise small historical change unavailable.
    selected = {}
    for change in changes:
        if not isinstance(change, dict):
            value["issues"].append("unsupported")
            continue
        shape = change.get("kind") if isinstance(change.get("kind"), dict) else {}
        destination = shape.get("move_path") if shape.get("type") == "update" else None
        path = change.get("path")
        if isinstance(destination or path, str) and VISUALIZATION.search(destination or path):
            continue
        if not isinstance(path, str) or shape.get("type") not in {"add", "delete", "update"}:
            value["issues"].append("unsupported")
            continue
        if path not in selected and len(selected) >= ITEM_LIMIT:
            value["issues"].append("over_limit")
            continue
        selected[path] = change
    budget, metadata_budget = 0, 0
    for change in selected.values():
        if not isinstance(change, dict):
            value["issues"].append("unsupported")
            continue
        shape = change.get("kind")
        shape = shape if isinstance(shape, dict) else {}
        path, destination, content = change.get("path"), shape.get("move_path"), change.get("diff")
        if not isinstance(path, str) or units(path) > 4096 or (destination is not None and
                (not isinstance(destination, str) or units(destination) > 4096)):
            value["issues"].append("unsupported")
            continue
        entry = {"path": redact(path), "kind": shape.get("type"), "move_path": redact(destination), "issues": []}
        if entry["path"] != path or entry["move_path"] != destination:
            entry["issues"].append("redacted")
        if not isinstance(content, str) or shape.get("type") not in {"add", "delete", "update"}:
            entry.update(diff=None, issues=entry["issues"] + ["unsupported"])
        else:
            budget += units(content)
            metadata_budget += units(path) + (units(destination) if destination else 0)
            if budget > LIMIT or metadata_budget > LIMIT:
                entry.update(diff=None, issues=entry["issues"] + ["over_limit"])
            else:
                entry["diff"] = redact(content)
                if entry["diff"] != content:
                    entry["issues"].append("redacted")
        value["changes"].append(entry)
    value["issues"] = list(dict.fromkeys(value["issues"]))
    return value


def _path(path, cwd, root):
    """Pure lexical naming only: never resolve symlinks or read today's disk."""
    module = ntpath if any(ntpath.splitdrive(p or "")[0] or "\\" in (p or "") for p in (cwd, root, path)) else posixpath
    if not cwd or not module.isabs(cwd):
        return path.replace("\\", "/"), False
    absolute = module.normpath(path if module.isabs(path) else module.join(cwd, path))
    try:
        inside = root and module.normcase(module.commonpath([root, absolute])) == module.normcase(module.normpath(root))
    except ValueError:
        inside = False
    return (module.relpath(absolute, root) if inside else absolute).replace("\\", "/"), True


def _quoted(path):
    return json.dumps(path, ensure_ascii=False) if any(c in path for c in '\t\r\n"\\ ') else path


def _line(prefix, text):
    return prefix + text if text.endswith("\n") else prefix + text + "\n\\ No newline at end of file\n"


def _lines(text):
    # Git lines end only at LF, not Unicode separators, VT or form feed.
    parts = text.replace("\r\n", "\n").split("\n")
    return [part + "\n" for part in parts[:-1]] + ([parts[-1]] if parts[-1] else [])


def _patch(path, change, destination=None):
    old, new = _quoted("a/" + path), _quoted("b/" + (destination or path))
    header = f"diff --git {old} {new}\n"
    kind, content = change["kind"], change.get("diff")
    if content is None:
        return None
    if kind in {"add", "delete"}:
        lines = _lines(content)
        adding = kind == "add"
        header += "new file mode 100644\n" if adding else "deleted file mode 100644\n"
        header += f"--- {'/dev/null' if adding else old}\n+++ {new if adding else '/dev/null'}\n"
        if lines:
            header += (f"@@ -0,0 +1,{len(lines)} @@\n" if adding else f"@@ -1,{len(lines)} +0,0 @@\n")
            header += "".join(_line("+" if adding else "-", line) for line in lines)
        return header
    if kind != "update":
        return None
    raw = content.lstrip()
    rows = raw.split("\n")
    # Replace path-bearing headers using the typed path/cwd, retaining actual
    # historical hunk bodies and metadata. Do not alter +++/--- content rows.
    result, in_hunk, seen_header = [], False, False
    for row in rows:
        if row.startswith("@@ "):
            in_hunk = True
        if not in_hunk and row.startswith("diff --git "):
            continue
        if not in_hunk and row.startswith("--- "):
            result.append("--- " + old)
            seen_header = True
        elif not in_hunk and row.startswith("+++ "):
            result.append("+++ " + new)
        else:
            result.append(row)
    if not seen_header:
        header += f"--- {old}\n+++ {new}\n"
    return header + "\n".join(result).rstrip("\n") + "\n"


def _parse(patch):
    """Strict ordinary single-file hunks, preserving no-final-newline markers."""
    rows, hunks, current = patch.split("\n"), [], None
    for row in rows:
        match = HUNK.match(row)
        if match:
            coordinates = [part or "1" for part in match.groups()]
            if any(len(part) > 16 or int(part) > 9007199254740991 for part in coordinates):
                return None
            old, old_count, new, new_count = map(int, coordinates)
            current = {"old": old, "old_count": old_count, "new": new, "new_count": new_count, "lines": []}
            hunks.append(current)
        elif current is not None:
            if row == "\\ No newline at end of file" and current["lines"]:
                tag, text = current["lines"][-1]
                current["lines"][-1] = (tag, text.removesuffix("\n"))
            elif row and row[0] in " +-":
                current["lines"].append((row[0], row[1:] + "\n"))
            elif row:
                return None
        elif row and not row.startswith(("diff --git ", "--- ", "+++ ", "index ", "new file mode ",
                "deleted file mode ", "old mode ", "new mode ", "similarity index ", "dissimilarity index ",
                "rename from ", "rename to ", "copy from ", "copy to ")):
            return None
    for h in hunks:
        if sum(tag != "+" for tag, _ in h["lines"]) != h["old_count"] or sum(tag != "-" for tag, _ in h["lines"]) != h["new_count"]:
            return None
    return hunks


def _compose(parts, path, adding=False, comparison_budget=None):
    from .last_turn_patch import compose
    return compose(parts, path, adding, comparison_budget=comparison_budget)


def turns_from_events(task_id, events):
    turns = {}
    for event in events:
        kind, p = event["type"], event["payload"]
        if kind not in {"task.run.bound", "task.diff", "task.native_diff", "task.native_review_item", "task.native_review_order"} or not p.get("turn_id"):
            continue
        turn = turns.setdefault(p["turn_id"], {"task_id": task_id, "turn_id": p["turn_id"], "sequence": event["sequence"],
            "created_at": event["created_at"], "workdir": None, "items": {}, "raw": None, "native_raw": False})
        if p.get("workdir") is not None:
            turn["workdir"] = p["workdir"]
        if kind in {"task.diff", "task.native_diff"}:
            if kind == "task.native_diff" or not turn["native_raw"]:
                turn["raw"] = {**p, "sequence": event["sequence"], "legacy": kind == "task.diff"}
                turn["native_raw"] = kind == "task.native_diff"
        elif kind == "task.native_review_item":
            if p.get("item_id"):
                if p["item_id"] in turn["items"] or len(turn["items"]) < ITEM_LIMIT:
                    turn["items"][p["item_id"]] = {**p, "sequence": event["sequence"]}
                else:
                    turn["order_issues"] = ["over_limit"]
        elif kind == "task.native_review_order":
            # A verified native thread/read list replaces ordering, including
            # imported items skipped by the ordinary tool-result deduplicator.
            previous = turn["items"]
            turn["items"] = {key: previous[key] for key in p.get("item_ids", []) if key in previous}
            turn["order_issues"] = p.get("issues", [])
    return sorted(turns.values(), key=lambda t: t["sequence"])


def _value(turn, source, diff, issues, sequence, segments=None, legacy=False, truncated=None):
    issues = list(dict.fromkeys(issues))
    return {key: turn[key] for key in ("task_id", "turn_id", "workdir", "sequence", "created_at")} | {
        "updated_sequence": sequence, "source": source, "diff": diff, "can_expand_context": False,
        "complete": None if legacy else not issues, "truncated": truncated if legacy else "over_limit" in issues,
        "issues": [{"code": code, "message": MESSAGES[code]} for code in issues], "segments": segments or []}


def _typed(turn):
    selected = [item for item in turn["items"].values() if item["type"] == "fileChange"
                and item.get("status") not in {"failed", "declined"} and item.get("has_changes")]
    if not selected:
        return None
    preflight_issues = list(turn.get("order_issues", []))
    input_size = 0
    for item in selected:
        preflight_issues.extend(item.get("issues", []))
        for change in item["changes"]:
            preflight_issues.extend(change.get("issues", []))
            input_size += units(change.get("diff") or "")
    if input_size > LIMIT or "over_limit" in preflight_issues:
        return _value(turn, "native-file-change", None, [*preflight_issues, "over_limit"],
                      max(item["sequence"] for item in turn["items"].values()))
    cwd, groups, issues, candidate, updated = turn["workdir"], [], list(turn.get("order_issues", [])), False, turn["sequence"]
    by_path, total = {}, 0
    for item in turn["items"].values():
        if item["type"] == "commandExecution":
            updated = max(updated, item["sequence"])
            if "cwd_unknown" in item.get("issues", []):
                cwd = None
            elif item.get("cwd") is not None:
                cwd = item["cwd"]
            continue
        if item.get("status") in {"failed", "declined"} or not item.get("has_changes"):
            continue
        candidate, updated = True, max(updated, item["sequence"])
        issues.extend(item.get("issues", []))
        changes = {change["path"]: change for change in item["changes"] if not VISUALIZATION.search(change.get("move_path") or change["path"])}
        for original, change in changes.items():
            issues.extend(change.get("issues", []))
            total += units(change.get("diff") or "")
            path, known_cwd = _path(original, cwd, turn["workdir"])
            destination = _path(change["move_path"], cwd, turn["workdir"])[0] if change.get("move_path") else None
            patch = _patch(path, change, destination)
            if patch is None:
                continue
            invalid_patch = change["kind"] == "update" and _parse(patch) is None
            if invalid_patch:
                issues.append("unsupported")
            if not known_cwd:
                issues.append("cwd_unknown")
            key = (cwd, destination or path) if known_cwd else (item["item_id"], original)
            segment = {"item_ids": [item["item_id"]], "path": destination or path, "source_cwd": cwd,
                       "diff": patch, "complete": not change.get("issues") and not invalid_patch, "kind": change["kind"]}
            if destination:
                segment["original_path"] = path
            group = by_path.get(key)
            if change["kind"] == "update" and not destination and group is not None:
                group.append(segment)
            else:
                group = [segment]
                groups.append(group)
                if change["kind"] == "add" or (change["kind"] == "update" and not destination):
                    by_path[key] = group
                else:
                    by_path.pop(key, None)
                    by_path.pop((cwd, path), None)
    if not candidate:
        return None
    segments, paths, composition_budget = [], set(), [4000000]
    for group in groups:
        combined = _compose([s["diff"] for s in group], group[0]["path"], group[0]["kind"] == "add",
                            comparison_budget=composition_budget) if len(group) > 1 and all(s["complete"] for s in group) else None
        if len(group) > 1 and combined is None:
            issues.append("fragments")
        if combined is not None:
            segments.append({**group[0], "item_ids": [key for s in group for key in s["item_ids"]], "diff": combined})
        else:
            segments.extend(group)
        keys = {(s["source_cwd"], path) for s in group for path in (s["path"], s.get("original_path", s["path"]))}
        if keys & paths:
            issues.append("fragments")
        paths.update(keys)
    diff = "\n".join(s["diff"].rstrip("\n") for s in segments if s["diff"])
    diff += "\n" if diff else ""
    if total > LIMIT or units(diff) > LIMIT or "over_limit" in issues:
        issues.append("over_limit")
        diff, segments = None, []
    elif not segments and issues:
        diff = None
    return _value(turn, "native-file-change", diff, issues, updated, segments)


def _raw(turn):
    raw = turn["raw"]
    if raw is None or not raw.get("has_diff", bool(raw.get("diff"))):
        return None
    if raw.get("diff") is None:
        typed = _typed(turn)
        if typed is not None:
            return typed
    legacy = raw.get("legacy", False)
    issues = raw.get("issues", []) + (["legacy"] if legacy else [])
    return _value(turn, "native", raw.get("diff"), issues, raw["sequence"], legacy=legacy,
                  truncated=raw.get("truncated") if type(raw.get("truncated")) is bool else None)


def select_last_turn(turns):
    """Faithful koi turn choice, including unavailable barriers and net-empty."""
    if not turns:
        return None
    latest = turns[-1]
    raw = _raw(latest)
    if raw is not None:
        return raw
    typed = latest_typed = None
    for index in range(len(turns) - 1, -1, -1):
        turn = turns[index]
        if raw is None:
            raw = _raw(turn)
        if raw is not None and raw["diff"] is None:
            return typed if typed is not None else raw
        if typed is None:
            typed = _typed(turn)
            if index == len(turns) - 1:
                latest_typed = typed
        if raw is not None and typed is not None:
            break
    if raw is not None and raw["diff"] is not None and (raw["task_id"], raw["turn_id"]) == (latest["task_id"], latest["turn_id"]):
        return raw
    if latest_typed is not None:
        return latest_typed
    if typed is not None and (typed["task_id"], typed["turn_id"]) != (latest["task_id"], latest["turn_id"]):
        return raw if raw is not None and raw["diff"] is not None and (raw["task_id"], raw["turn_id"]) == (typed["task_id"], typed["turn_id"]) else typed
    return raw
