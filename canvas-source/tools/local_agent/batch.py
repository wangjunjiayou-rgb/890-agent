"""Bounded image batch dispatch; per-item durability belongs to the manager hook."""
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import os
from pathlib import Path


MAX_BATCH_ITEMS = 10000
MAX_MANIFEST_BYTES = 16 * 1024 * 1024
BATCH_CONCURRENCY = 200


class ImageBatchError(ValueError):
    """Safe pre-submission diagnostic without paths, credentials or prompts."""


def image_result_cancelled(result):
    error = (result.get("error") or {}) if isinstance(result, dict) else {}
    return error.get("code") == "cancelled" and not error.get("outcome_unknown")


def run_image_batch(items, context, image_callback, output_directory):
    """Never retry a dispatched item or enqueue the entire batch in advance.

    The synchronous item hook owns independent checkpoints and results. An
    unexpected hook exception stops dispatch, because its submission outcome is
    not known here. Any unknown record is reconciled at the child, not twice at
    both child and parent.
    """
    begin = context.get("image_batch_start")
    item_hook = context.get("image_batch_item")
    if not callable(begin) or not callable(item_hook):
        raise ImageBatchError("批量图片记录服务尚未就绪，本批次没有提交；请稍后重试。")
    cancel = context["cancel_event"]
    total = len(items)
    summary = {"total": total, "completed": 0, "failed": 0, "unknown": 0, "cancelled": 0,
               "output_directory": str(output_directory)}
    begin(total)
    next_index = 0
    stopped = False
    output_parents = set()
    def execute(index):
        if cancel.is_set():
            return None
        arguments = items[index]
        return item_hook(index, arguments,
                         lambda child: image_callback(arguments, {**child, "image_batch": True}))
    with ThreadPoolExecutor(max_workers=BATCH_CONCURRENCY, thread_name_prefix="890-images") as executor:
        pending = {}
        while pending or next_index < total:
            while not stopped and not cancel.is_set() and next_index < total and len(pending) < BATCH_CONCURRENCY:
                pending[executor.submit(execute, next_index)] = next_index
                next_index += 1
            if not pending:
                break
            finished, _ = wait(pending, return_when=FIRST_COMPLETED)
            for future in finished:
                pending.pop(future)
                try:
                    result = future.result()
                    if result is None or image_result_cancelled(result):
                        summary["cancelled"] += 1
                    elif result.get("success") is True:
                        summary["completed"] += 1
                    elif (result.get("error") or {}).get("outcome_unknown"):
                        summary["unknown"] += 1
                    else:
                        summary["failed"] += 1
                    if isinstance(result, dict):
                        output_parents.update(str(Path(item["path"]).parent) for item in result.get("artifacts", [])
                                              if isinstance(item, dict) and isinstance(item.get("path"), str))
                except Exception:
                    summary["unknown"] += 1
                    stopped = True
    summary["cancelled"] += total - next_index
    if output_parents:
        summary["output_directory"] = os.path.commonpath(sorted(output_parents))
    success = summary["completed"] == total
    return {"success": success, "batch": summary,
            "content": [{"type": "text", "text": (
                f"批量图片已结束：共{total}张，完成{summary['completed']}张，失败{summary['failed']}张，"
                f"待核实{summary['unknown']}张，未执行{summary['cancelled']}张。"
                f"成果目录：{summary['output_directory']}。仅汇总结果，不要逐张展示图片；待核实项不要重新生成。")}]}
