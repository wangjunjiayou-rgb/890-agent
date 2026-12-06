"""Ordering and exact text spans for the existing durable follow-up queue."""


def ordered_tasks(tasks, metadata):
    """Stable parent-first traversal, including cancelled barriers in the chain."""
    by_id = {task["id"]: task for task in tasks}
    children = {}
    for task in tasks:
        children.setdefault(metadata[task["id"]].get("queued_after_id"), []).append(task["id"])
    result, seen = [], set()
    roots = [task["id"] for task in tasks if metadata[task["id"]].get("queued_after_id") not in by_id]
    for root in roots + list(by_id):
        stack = [root]
        while stack:
            identity = stack.pop()
            if identity in seen:
                continue
            seen.add(identity)
            result.append(by_id[identity])
            stack.extend(reversed(children.get(identity, [])))
    return result
