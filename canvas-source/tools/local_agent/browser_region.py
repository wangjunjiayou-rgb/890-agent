"""Fixed, user-initiated selection in the top document of the managed browser."""
import json
import re
from pathlib import Path

from .mcp import McpError
from tools.chat_annotations import browser_region_source

_SCRIPT = Path(__file__).with_suffix(".js").read_text(encoding="utf8")
ACTIONS = {"pick-start": "start", "pick-batch": "batch", "pick-read": "read", "pick-cancel": "cancel", "pick-locate": "locate"}


def _page(session, command, identifier, batch=None):
    args = [command, identifier, *session.region_channel, batch]
    if getattr(session, 'find_channel', None):
        from . import browser_find
        isolated = browser_find.request(session, {'command':'annotation', 'args':args})
        if isolated.get('state') != 'unavailable':
            return isolated
    arguments = json.dumps(args)
    expression = "() => (" + _SCRIPT + ")(..." + arguments + ")"
    try:
        result = session.client.call_tool("browser_evaluate", {"function": expression})
        text = next((part["text"] for part in result.get("content", []) if part.get("type") == "text"), "")
        prefix = "### Result\n"
        if result.get("isError") or not text.startswith(prefix):
            raise ValueError
        response, _ = json.JSONDecoder().raw_decode(text[len(prefix):].lstrip())
        if not isinstance(response, dict):
            raise ValueError
        if response.get('state') == 'send':
            return {'state':'stale'}
        return response
    except (McpError, ValueError):
        raise ValueError("网页已变化，请重新选取。") from None


def retire(session):
    active = session.active_pick
    session.active_pick = None
    if active and session.client:
        try:
            _page(session, "cancel", active[1])
        except ValueError:
            pass


def _batch(session, data):
    if (not isinstance(data, dict) or set(data) not in ({"id", "markers"},{"id", "markers", "send_mode"})
            or data.get("send_mode", "disabled") not in ("disabled", "send", "queue", "steer") or not isinstance(data["id"], str)
            or not re.fullmatch("[0-9a-f]{32}", data["id"]) or not isinstance(data["markers"], list) or len(data["markers"]) > 20):
        raise ValueError("连续批注标识无效。")
    markers = []
    seen = set()
    for marker in data["markers"]:
        if (not isinstance(marker, dict) or set(marker) != {"id", "number"} or not isinstance(marker["id"], str)
                or not re.fullmatch("[0-9a-f]{32}", marker["id"]) or type(marker["number"]) is not int
                or not 1 <= marker["number"] <= 20 or marker["id"] in seen):
            raise ValueError("网页标点无效。")
        seen.add(marker["id"])
        if session.region_sources.get(marker["id"]) == session.conversation_id:
            markers.append(marker)
    return {"id": data["id"], "markers": markers, "send_mode": data.get("send_mode", "disabled")}


def control(session, action, identifier, annotation_batch=None, screenshots_mode=None):
    if not isinstance(identifier, str) or not re.fullmatch(r"[0-9a-f]{32}", identifier):
        raise ValueError("网页批注标识无效。")
    if session.status != "user_control" or session.operation_running or session.client is None:
        raise ValueError("请先接管当前聊天的浏览器，再选取网页。")
    owner = session.conversation_id
    active = (owner, identifier)
    batch = _batch(session, annotation_batch) if action == "pick-batch" else None
    if action in {"pick-start", "pick-batch"}:
        retire(session)
        if identifier in session.region_sources:
            raise ValueError("请重新选取网页。")
        session.active_pick = (*active, screenshots_mode)
    elif action == "pick-locate":
        if session.region_sources.get(identifier) != owner:
            return {"pick_state": "stale"}
    elif not session.active_pick or active != session.active_pick[:2]:
        return {"pick_state": "stale"}
    owns_pick = bool(session.active_pick and active == session.active_pick[:2])
    include_element = owns_pick and session.active_pick[2] == "always"
    try:
        result = _page(session, ACTIONS[action], identifier, batch)
    except ValueError:
        if owns_pick:
            retire(session)
        raise
    state = result.get("state")
    if state not in {"waiting", "picked", "cancelled", "protected", "stale", "located", "review", "discard", "send"}:
        raise ValueError("网页选取状态无效。")
    if action in {"pick-start","pick-batch"} and state == "waiting":
        session.revision += 1
    if state != "waiting" and owns_pick:
        session.active_pick = None
    if state != "picked" or action != "pick-read":
        focus = result.get("focus")
        if state == "review" and isinstance(focus, str) and session.region_sources.get(focus) == owner:
            return {"pick_state": state, "focus": focus}
        return {"pick_state": state}
    data = result.get("selected") or {}
    fields = {key: data.get(key) for key in ("bounds", "tag", "url", "title")}
    if data.get("kind") == "browser-element" and include_element:
        fields["bounds"] = data.get("capture_bounds")
        if not fields["bounds"]:
            raise ValueError("网页元素已变化或不可见，请重新选取。")
    source = browser_region_source(owner, {**fields, "coordinate_space": data.get("kind"), "pick_id": identifier})
    text = data.get("text")
    if not isinstance(text, str) or not 0 < len(text) <= 500 or not text.strip():
        raise ValueError("网页选取内容无效。")
    if source["coordinate_space"] == "browser-region" or include_element:
        from .browser_region_image import capture
        source["image"] = capture(session, identifier, source, _page)
    if len(session.region_sources) >= 20:
        del session.region_sources[next(iter(session.region_sources))]
    session.region_sources[identifier] = owner
    return {"pick_state": state, "selection": {"text": text, "source": source}}
