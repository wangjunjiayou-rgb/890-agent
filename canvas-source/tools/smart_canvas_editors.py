"""Keep cached canvas pages editable while they still use the old editor endpoint."""
from fastapi import HTTPException


def legacy_editor_state(page):
    if not page or len(page) > 80:
        raise HTTPException(400, "无效的画布页面")
    # Cached rating panels require a nonempty marker before sending their edit.
    return {"state": "owner", "grant": page, "handoff": False}
