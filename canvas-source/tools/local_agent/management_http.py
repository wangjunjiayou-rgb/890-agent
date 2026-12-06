"""Authenticated, user-scoped schedule, plugin and sidebar endpoints."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re

from fastapi import Request
from tools.workspace_state import atomic_json


def sidebar(service, owner, value=None, *, internal=False):
    path = service.directory(owner) / "sidebar.json"
    with service.lock:
        current = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"sections": [], "project_sections": {}, "conversation_sections": {}, "revision": 0}
        current.setdefault("revision", 0)
        if value is not None:
            if not isinstance(value, dict) or set(value) - {"sections", "project_sections", "conversation_sections", "revision"}:
                raise ValueError("无效的侧栏设置")
            if "revision" in value and (type(value["revision"]) is not int or value["revision"] != current["revision"]):
                from .ledger import LedgerConflictError
                raise LedgerConflictError("侧栏分组已变化，请重新读取。")
            sections = value.get("sections", [])
            if not isinstance(sections, list) or len(sections) > 100:
                raise ValueError("分组数量过多")
            ids = set()
            for section in sections:
                if not isinstance(section, dict) or set(section) - {"id", "name", "collapsed"}:
                    raise ValueError("无效分组")
                identity, name = section.get("id"), section.get("name")
                if not isinstance(identity, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", identity) or identity in ids | {"pinned", "projects", "recent"}:
                    raise ValueError("无效或重复的分组标识")
                if not isinstance(name, str) or not name.strip() or len(name) > 80:
                    raise ValueError("分组名称应为 1–80 个字符")
                if "collapsed" in section and type(section["collapsed"]) is not bool:
                    raise ValueError("无效的收缩状态")
                ids.add(identity)
            for field in ("project_sections", "conversation_sections"):
                mapping = value.get(field, {})
                if not isinstance(mapping, dict) or len(mapping) > 10000 or any(
                        not isinstance(key, str) or len(key) > 150 or not isinstance(target, str) or target not in ids | {"pinned"}
                        for key, target in mapping.items()):
                    raise ValueError("无效的项目或聊天分组")
            placement_operations = {}
            old_sections = {item["id"] for item in current.get("sections", [])}
            for identity, operation in current.get("placement_operations", {}).items():
                kind, _, item_id = identity.partition(":")
                if kind not in {"project", "conversation"}:
                    continue
                previous = current.get(kind + "_sections", {}).get(item_id)
                target = value.get(kind + "_sections", {}).get(item_id)
                if previous == target and (previous in old_sections) == (target in ids):
                    placement_operations[identity] = operation
            current = {**value, "revision": current["revision"] + 1}
            if placement_operations:
                current["placement_operations"] = placement_operations
            atomic_json(path, current)
        return current if internal else {key: current.get(key, {} if key.endswith("sections") and key != "sections" else [])
                                        for key in ("sections", "project_sections", "conversation_sections")} | {"revision": current["revision"]}


def install_management_routes(router, service, user, body, converted, workspace=None):
    @router.post('/schedules/notifications/heartbeat')
    async def schedule_notice_heartbeat(request: Request):
        owner, data = user(request), await body(request)
        from .scheduler import device_identity
        from .schedule_notices import claim
        try:
            service.n['WORKSPACE_STATE'].heartbeat(data.get('client_id'))
            deliveries = await asyncio.to_thread(claim, service.directory(owner) / 'tasks.sqlite',
                                                 device_identity()['id'], data.get('since'))
            return {'deliveries': deliveries}
        except Exception as error:
            raise converted(error) from None

    @router.post('/schedules/notifications/received')
    async def schedule_notice_received(request: Request):
        owner, data = user(request), await body(request)
        from .schedule_notices import settle
        try:
            await asyncio.to_thread(settle, service.directory(owner) / 'tasks.sqlite', data.get('tickets'))
            return {'ok': True}
        except Exception as error:
            raise converted(error) from None

    from .inactive_archives import install_routes as install_inactive_archive_routes
    install_inactive_archive_routes(router, service, user, body, converted)
    from .sidebar_attention import install_routes as install_attention_routes
    install_attention_routes(router, service, user, body, converted)
    from .sidebar_actions import install_routes as install_action_routes
    install_action_routes(router, service, user, body, converted)
    if workspace is None:
        from .workspace import ProjectWorkspace
        from .git_hunks import GitHunks
        workspace = ProjectWorkspace(service)
        GitHunks(workspace)
    from .project_actions import install_routes as install_project_action_routes
    install_project_action_routes(router, service, user, body, converted, workspace)
    from .sidebar_placements import install_routes as install_placement_routes
    install_placement_routes(router, service, user, body, converted)
    from .sidebar_membership import install_routes as install_membership_routes
    install_membership_routes(router, service, user, body, converted)
    @router.post("/tasks/{task_id}/schedule-proposals/{call_id}/accept")
    async def accept_schedule_proposal(request: Request, task_id: str, call_id: str):
        owner = user(request)
        try:
            return await asyncio.to_thread(service.accept_schedule_proposal, owner, task_id, call_id)
        except Exception as error:
            raise converted(error) from None

    @router.get("/sidebar")
    async def get_sidebar(request: Request):
        owner = user(request)
        try:
            return await asyncio.to_thread(sidebar, service, owner)
        except Exception as error:
            raise converted(error) from None

    @router.patch("/sidebar")
    async def update_sidebar(request: Request):
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(sidebar, service, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/sidebar/order")
    async def get_sidebar_order(request: Request):
        from .sidebar_order import sidebar_order
        owner = user(request)
        try:
            return await asyncio.to_thread(sidebar_order, service, owner)
        except Exception as error:
            raise converted(error) from None

    @router.patch("/sidebar/order")
    async def update_sidebar_order(request: Request):
        from .sidebar_order import sidebar_order
        owner, data = user(request), await body(request)
        try:
            return await asyncio.to_thread(sidebar_order, service, owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.get("/schedules/environment-options")
    async def schedule_environments(request: Request, project_id: str | None = None):
        owner = user(request)
        from .automation_workspace import environment_options
        try:
            return await asyncio.to_thread(environment_options, service, owner, project_id)
        except Exception as error:
            raise converted(error) from None

    @router.post("/schedules/preview-rule")
    async def preview_rule(request: Request):
        user(request)
        data = await body(request)
        from .automation_recurrence import calculate
        from .scheduler import now, stamp
        try:
            rule, zone = data["text"], data["timezone"]
            if not isinstance(rule, str) or not 0 < len(rule.strip()) <= 16000 or not isinstance(zone, str):
                raise ValueError("请填写有效的重复规则和时区。")
            result = await asyncio.to_thread(calculate, service.root, rule, zone, "cron", "preview", "preview", now())
            if not result:
                raise ValueError("规则无效或没有下一次运行时间。")
            return {"next_run_at": stamp(result["nominal"])}
        except Exception as error:
            raise converted(error) from None

    @router.get("/schedules")
    async def list_schedules(request: Request):
        owner = user(request)
        try:
            runner = service.schedules()
            return {"schedules": await asyncio.to_thread(runner.store(owner).list), "device": runner.device}
        except Exception as error:
            raise converted(error) from None

    async def save_schedule(owner, data, identity=None):
        return {"schedule": await asyncio.to_thread(service.save_schedule, owner, data, identity)}

    @router.post("/schedules")
    async def create_schedule(request: Request):
        owner, data = user(request), await body(request)
        try:
            key = data.pop("idempotency_key", None)
            if key is not None:
                if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
                    raise ValueError("缺少有效的创建标识")
                identity = "ui-" + hashlib.sha256(key.encode()).hexdigest()
                store = service.schedules().store(owner)
                try:
                    existing = store.get(identity)
                except KeyError:
                    existing = None
                if existing:
                    from .scheduler import CONFIG, validate_config
                    if {field: existing[field] for field in CONFIG if field in existing} != validate_config(data):
                        raise ValueError("创建标识已被其他内容使用，请重新打开新建任务")
                    return {"schedule": existing}
                return {"schedule": await asyncio.to_thread(service.save_schedule, owner, data, create_id=identity)}
            return await save_schedule(owner, data)
        except Exception as error:
            raise converted(error) from None

    @router.patch("/schedules/{identity}")
    async def edit_schedule(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return await save_schedule(owner, data, identity)
        except Exception as error:
            raise converted(error) from None

    @router.delete("/schedules/{identity}")
    async def delete_schedule(request: Request, identity: str):
        owner = user(request)
        try:
            await asyncio.to_thread(service.schedules().store(owner).delete, identity)
            return {"ok": True}
        except Exception as error:
            raise converted(error) from None

    @router.post("/schedules/{identity}/run")
    async def run_schedule(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            return {"run": await service.schedules().run_now(owner, identity, data.get("idempotency_key"))}
        except Exception as error:
            raise converted(error) from None

    @router.get("/schedules/{identity}/runs")
    async def schedule_runs(request: Request, identity: str):
        owner = user(request)
        try:
            store = service.schedules().store(owner)
            store.get(identity)
            from .sidebar_attention import annotate_runs
            runs = await asyncio.to_thread(store.runs, identity)
            return {"runs": await asyncio.to_thread(annotate_runs, store.path, runs)}
        except Exception as error:
            raise converted(error) from None

    @router.get("/plugins")
    async def plugins(request: Request):
        owner = user(request)
        try:
            return {"plugins": await asyncio.to_thread(service.plugins(owner).list)}
        except Exception as error:
            raise converted(error) from None

    @router.post("/plugins/{identity}/install")
    async def install_plugin(request: Request, identity: str):
        owner = user(request)
        try:
            return {"plugin": await asyncio.to_thread(service.plugins(owner).install, identity)}
        except Exception as error:
            raise converted(error) from None

    @router.patch("/plugins/{identity}")
    async def enable_plugin(request: Request, identity: str):
        owner, data = user(request), await body(request)
        try:
            if set(data) != {"enabled"} or type(data["enabled"]) is not bool:
                raise ValueError("请选择启用或禁用")
            return {"plugin": await asyncio.to_thread(service.plugins(owner).set_enabled, identity, data["enabled"])}
        except Exception as error:
            raise converted(error) from None

    @router.post("/plugins/{identity}/rollback")
    async def rollback_plugin(request: Request, identity: str):
        owner = user(request)
        try:
            return {"plugin": await asyncio.to_thread(service.plugins(owner).rollback, identity)}
        except Exception as error:
            raise converted(error) from None

    @router.delete("/plugins/{identity}")
    async def uninstall_plugin(request: Request, identity: str):
        owner = user(request)
        try:
            await asyncio.to_thread(service.plugins(owner).uninstall, identity)
            return {"ok": True}
        except Exception as error:
            raise converted(error) from None
