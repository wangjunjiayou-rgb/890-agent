"""Validate messages for the private viewport of a conversation-owned browser."""
import base64
import binascii
import re

FIELDS = {
    "frame": set(), "screenshot": set(), "click": {"x", "y"}, "drag": {"x", "y", "to_x", "to_y"},
    "wheel": {"x", "y", "delta_x", "delta_y"}, "text": {"text"}, "key": {"key"},
}
KEYS = {"Enter", "Tab", "Shift+Tab", "Backspace", "Delete", "ArrowLeft", "ArrowRight",
        "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", "Escape", "Control+a"}


def validate(data):
    command = data.get("command") if isinstance(data, dict) else None
    if not isinstance(command, str) or command not in FIELDS:
        raise ValueError("网页操作无效。")
    expected = FIELDS[command] | ({"command"} if command == "frame" else {"command", "view_id"})
    if data.keys() != expected or (command != "frame" and not identifier(data.get("view_id"))):
        raise ValueError("网页画面已变化，请重新操作。")
    for name in FIELDS[command] & {"x", "y", "to_x", "to_y", "delta_x", "delta_y"}:
        n = data[name]
        low, high = (-4096, 4096) if name.startswith("delta_") else (0, 1)
        if type(n) not in (float, int) or not low <= n <= high:
            raise ValueError("网页坐标无效。")
    if command == "text" and (not isinstance(data["text"], str) or not 1 <= len(data["text"]) <= 4096):
        raise ValueError("网页输入内容为空或过长。")
    if command == "key" and (not isinstance(data["key"], str) or data["key"] not in KEYS):
        raise ValueError("不支持此按键。")
    return data


def identifier(value):
    return isinstance(value, str) and bool(re.fullmatch("[a-f0-9]{64}", value))


def response(value, command):
    if not isinstance(value, dict):
        return {"state": "unavailable"}
    state = value.get("state")
    if state == "ready" and command in {"frame", "screenshot"} and identifier(value.get("view_id")):
        image = value.get("image")
        limit = (64 if command == "screenshot" else 4) * 1024 * 1024
        if isinstance(image, str) and 0 < len(image) <= limit:
            try:
                raw = base64.b64decode(image, validate=True)
            except (ValueError, binascii.Error):
                return {"state": "unavailable"}
            png = raw.startswith(b"\x89PNG\r\n\x1a\n") and raw.endswith(b"IEND\xaeB`\x82")
            jpeg = raw.startswith(b"\xff\xd8\xff") and raw.endswith(b"\xff\xd9")
            if png and command == "screenshot" or jpeg and command == "frame":
                return {"state": "ready", "view_id": value["view_id"], "image": image}
    if state == "dispatched" and command not in {"frame", "screenshot"} or state == "changed":
        return {"state": state}
    return {"state": "unavailable"}
