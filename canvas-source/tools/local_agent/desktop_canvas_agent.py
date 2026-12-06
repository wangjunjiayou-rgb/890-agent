"""Run an isolated canvas thread on the Agent executable supplied by the desktop host."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import threading
import time
import uuid

from fastapi import HTTPException

from tools.chat_skills import _skill_files_prompt
from tools.workspace_state import atomic_json
from . import smart_canvas
from .broker import ToolBroker
from .runtime import LocalAgentRuntime, RuntimeSettings
from .transport import TransportTimeoutError


class DesktopCanvasAgent:
    def __init__(self, service):
        self.service = service
        self.lock = threading.RLock()
        self.active = {}

    def path(self, owner, task_id):
        if not re.fullmatch(r"[0-9a-f]{32}", task_id):
            raise KeyError(task_id)
        return self.service.directory(owner) / "desktop-canvas-tasks" / (task_id + ".json")

    def snapshot(self, owner, task_id):
        path = self.path(owner, task_id)
        with self.lock:
            if not path.is_file():
                raise KeyError(task_id)
            row = json.loads(path.read_bytes())
            task = row["task"]
            if (owner, task_id) not in self.active and task["status"] in {"running", "waiting_input"}:
                task.update(status="interrupted", error="画布窗口已关闭，请查看已保存的节点后继续。")
                row["approvals"] = []
                atomic_json(path, row)
        return {**row, "conversation": self.service.n["load_conversation"](owner, task["conversation_id"])}

    def message(self, owner, cid, task_id, role, text):
        n = self.service.n
        with n["CONVERSATION_LOCK"]:
            chat = n["load_conversation"](owner, cid)
            chat["messages"].append({"id": uuid.uuid4().hex, "role": role, "text": text, "content": text,
                                     "created_at": int(time.time()*1000), "local_agent_task_id": task_id})
            n["save_conversation"](owner, chat)

    async def start(self, owner, data):
        if not os.environ.get("API_PROVIDER_PROMO890_KEY"):
            raise ValueError("请先在桌面设置中填写 API 密钥，再开始画布创作。")
        cid, message = data.get("conversation_id"), data.get("message")
        callback = smart_canvas.callback(self.service, owner, data)
        if callback is None or not isinstance(message, str) or not message.strip():
            raise ValueError("请在智能画布的对话中输入创作要求。")
        key = data.get("idempotency_key", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", key):
            raise ValueError("缺少创作请求标识。")
        task_id = uuid.uuid5(uuid.NAMESPACE_URL, cid + "/" + key).hex
        path = self.path(owner, task_id)
        digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
        with self.lock:
            if path.exists():
                snap = self.snapshot(owner, task_id)
                if snap["request_hash"] != digest:
                    raise ValueError("请求内容已更改，请重新发送。")
                return snap
            if any(ctx["cid"] == cid for ctx in self.active.values()):
                raise HTTPException(409, "请等待当前画布指令完成。")
            row = {"task": {"id": task_id, "conversation_id": cid, "status": "running"},
                   "text": "", "approvals": [], "request_hash": digest}
            ctx = {"cid": cid, "stop": threading.Event(), "answer": threading.Event(), "decision": ""}
            self.message(owner, cid, task_id, "user", message)
            atomic_json(path, row)
            self.active[owner, task_id] = ctx
            self.service.loop = asyncio.get_running_loop()
            threading.Thread(target=self.run, args=(owner, data, callback, path, row, ctx), daemon=True).start()
        return self.snapshot(owner, task_id)

    def control(self, owner, task_id, data, cancel=False):
        with self.lock:
            snapshot = self.snapshot(owner, task_id)
            ctx = self.active.get((owner, task_id))
            if ctx and cancel:
                ctx["stop"].set()
                ctx["answer"].set()
            elif ctx:
                pending = next((p for p in snapshot["approvals"] if p["id"] == data.get("approval_id")), None)
                if not pending or data.get("decision") not in {"accept", "decline"} or ctx["answer"].is_set():
                    raise ValueError("生成确认已失效。")
                ctx["decision"] = data["decision"]
                ctx["answer"].set()
        return self.snapshot(owner, task_id)

    def input(self, owner, data):
        n = self.service.n
        items = [{"type": "text", "text": data["message"]}]
        selected = data.get("workbench_skill_refs", [])
        if data.get("skill_id"):
            selected = [*selected, {"id": data["skill_id"], "version": data.get("skill_version", "")}]
        for ref in selected:
            skill = n["get_chat_skill"](ref["id"], ref.get("version", ""))["skill"]
            items.append({"type": "text", "text": "已选择技能：" + skill["title"] + "\n" + _skill_files_prompt(skill)})
        if data.get("native_skill_refs"):
            raise ValueError("请选择画布技能列表中的已添加技能。")
        for ref in data.get("reference_images", []):
            path = n["output_file_from_url"](str(ref.get("url", "")))
            if not path:
                raise ValueError("请将参考素材上传到当前画布。")
            if ref.get("kind", "image") == "image":
                items.append({"type": "image", "url": n["chat_skill_image_data_url"](ref)})
            else:
                items.append({"type": "text", "text": "已关联素材 " + str(ref.get("name", "")) + " " + ref["url"]})
        for ref in self.service.conversation_attachments(owner, data["conversation_id"], data.get("local_paths", [])):
            path = Path(ref["path"])
            if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
                items.append({"type": "localImage", "path": str(path)})
            else:
                items.append({"type": "text", "text": ref["name"] + "\n" + n["read_text_attachment"](str(path))})
        return items

    def run(self, owner, data, callback, path, row, ctx):
        task = row["task"]
        cid, task_id = ctx["cid"], task["id"]
        root = path.parent / cid
        wd = root / "workspace"
        runtime = None
        try:
            wd.mkdir(parents=True, exist_ok=True)
            inputs = self.input(owner, data)
            runtime = LocalAgentRuntime(RuntimeSettings(
                Path(os.environ["AGENT890_DESKTOP_AGENT"]), root / "agent", wd,
                data.get("model") or "gpt-6-luna", os.environ["AGENT890_CANVAS_GATEWAY"],
                os.environ["API_PROVIDER_PROMO890_KEY"], reasoning_effort=data.get("reasoning_effort"), desktop_cli=True))
            runtime.start()
            instructions = ("你是 890 桌面 Agent。使用 890_canvas 读取和实际编辑当前画布。"
                            "只在用户明确要求时提交付费媒体生成，以工具回执为准。\n" + data.get("custom_instructions", ""))
            pointer = root / "thread.json"
            if pointer.is_file():
                thread = runtime.resume_thread(json.loads(pointer.read_bytes())["id"], developer_instructions=instructions)
            else:
                thread = runtime.start_thread(dynamic_tools=[smart_canvas.definition(ToolBroker._definition)],
                                              developer_instructions=instructions)
                atomic_json(pointer, {"id": thread["thread"]["id"]})
            tid = thread["thread"]["id"]
            turn = runtime.start_turn(tid, inputs)["turn"]["id"]
            while not ctx["stop"].is_set():
                try:
                    event = runtime.next_event(0.5)
                except TransportTimeoutError:
                    continue
                params, method = event.get("params", {}), event.get("method")
                if method == "item/tool/call" and params.get("tool") == "890_canvas" and params.get("threadId") == tid:
                    args = params["arguments"]
                    allowed = True
                    if args.get("generate") and data.get("canvas_generation_mode") != "auto":
                        with self.lock:
                            ctx["answer"].clear()
                            ctx["decision"] = ""
                            task["status"] = "waiting_input"
                            row["approvals"] = [{"id": uuid.uuid4().hex, "kind": "canvas_generation", "status": "pending",
                                                 "payload": {"node": args["generate"]}, "version": 1}]
                            atomic_json(path, row)
                        while not ctx["stop"].is_set() and not ctx["answer"].wait(0.5):
                            pass
                        allowed = not ctx["stop"].is_set() and ctx["decision"] == "accept"
                        task["status"], row["approvals"] = "running", []
                        atomic_json(path, row)
                    result = callback(args) if allowed else {"success": False, "content": [{"text": "用户未确认生成。"}]}
                    runtime.complete_tool_call(event["id"], [{"type": "inputText", "text": c["text"]} for c in result["content"]],
                                               success=result["success"])
                elif "id" in event:
                    runtime.reject_request(event["id"])
                elif method == "item/completed" and params.get("item", {}).get("type") == "agentMessage":
                    row["text"] = params["item"]["text"]
                elif method == "turn/completed" and params["turn"]["id"] == turn:
                    if params["turn"]["status"] != "completed":
                        raise RuntimeError((params["turn"].get("error") or {}).get("message") or "模型未能完成创作。")
                    self.message(owner, cid, task_id, "assistant", row["text"])
                    task["status"] = "completed"
                    break
            if ctx["stop"].is_set():
                task["status"] = "cancelled"
        except Exception as error:
            detail = str(getattr(error, "detail", error)).replace(os.environ.get("API_PROVIDER_PROMO890_KEY") or "\0", "[redacted]")
            task.update(status="failed", error=detail[:500])
        finally:
            if runtime:
                runtime.close()
            with self.lock:
                row["approvals"] = []
                atomic_json(path, row)
                self.active.pop((owner, task_id), None)
