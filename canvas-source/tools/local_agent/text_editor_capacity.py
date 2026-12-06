"""Loaded-file limits, separate from submitted text and other tool budgets."""

EDITOR_READ_LIMIT = 20 * 1024 * 1024
EDITOR_READONLY_LIMIT = 10 * 1024 * 1024


def loaded_state(size, *, permission_readonly=False):
    reason = 'permission' if permission_readonly else 'size' if size > EDITOR_READONLY_LIMIT else None
    return {'readOnly': reason is not None, 'readOnlyReason': reason}
