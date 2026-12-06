// @effect-diagnostics nodeBuiltinImport:off globalDate:off - these durable timestamps must also be meaningful after a restart.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, stat } from "node:fs/promises";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { saveMediaOutputs } from "./apimartMediaDownload.ts";

export interface MediaScope {
  stateDir: string;
  attachmentsDir: string;
  threadId: string;
  cwd: string;
}

export interface MediaRequest {
  runId: string;
  model: string;
  kind: "image" | "video";
  input: unknown;
}

export interface MediaUpdate {
  status: "pending" | "completed" | "failed";
  taskId?: string | undefined;
  urls?: readonly string[] | undefined;
  error?: string | undefined;
  nextPollAfterSeconds?: number | undefined;
}

export interface MediaTaskView {
  taskId: string;
  model: string;
  kind: MediaRequest["kind"];
  status: MediaUpdate["status"];
  outputs: Array<{ path: string; markdown: string }>;
  error?: string | undefined;
  nextPollAfterSeconds?: number | undefined;
}

interface Receipt {
  localId: string;
  threadId: string;
  model: string;
  kind: MediaRequest["kind"];
  cwd: string;
  key: string;
  prepared?: Record<string, unknown>;
  remoteId?: string;
  urls?: readonly string[];
  status: MediaUpdate["status"];
  outputs: MediaTaskView["outputs"];
  error?: string | undefined;
  checkAt?: number | undefined;
}

export async function resolveMediaReference(scope: MediaScope, reference: string): Promise<string> {
  const attachmentThread = toSafeThreadAttachmentSegment(scope.threadId);
  const idPath =
    attachmentThread && parseThreadSegmentFromAttachmentId(reference) === attachmentThread
      ? resolveAttachmentPathById({ attachmentsDir: scope.attachmentsDir, attachmentId: reference })
      : null;
  const local = await realpath(idPath ?? path.resolve(scope.cwd, reference)).catch(() => null);
  if (!local || !(await stat(local)).isFile()) throw new Error("找不到参考文件。");
  const attachmentsRoot = await realpath(scope.attachmentsDir).catch(() => null);
  if (attachmentsRoot && path.dirname(local) === attachmentsRoot) {
    const owner = parseThreadSegmentFromAttachmentId(path.parse(local).name);
    if (owner && owner === attachmentThread) return local;
    throw new Error("参考附件属于其他聊天。");
  }
  const relative = path.relative(await realpath(scope.cwd), local);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("请使用本次聊天的附件或当前项目内的参考文件。");
  }
  return local;
}

// State and idempotency keys live outside projects. Each short transaction closes before any network I/O.
async function database<A>(scope: MediaScope, action: (db: DatabaseSync) => A): Promise<A> {
  await mkdir(scope.stateDir, { recursive: true });
  const db = new DatabaseSync(path.join(scope.stateDir, "apimart-media.sqlite"));
  try {
    db.exec(
      "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS tasks (thread TEXT, id TEXT, remote TEXT, receipt TEXT NOT NULL, PRIMARY KEY(thread,id))",
    );
    return action(db);
  } finally {
    db.close();
  }
}

async function find(scope: MediaScope, id: string): Promise<Receipt> {
  return database(scope, (db) => {
    const row = db
      .prepare("SELECT receipt FROM tasks WHERE thread=? AND (id=? OR remote=?)")
      .get(scope.threadId, id, id);
    if (!row) throw new Error("本次聊天没有这条媒体任务。");
    return JSON.parse(String(row.receipt)) as Receipt;
  });
}

async function save(scope: MediaScope, receipt: Receipt): Promise<void> {
  await database(scope, (db) => {
    db.prepare("UPDATE tasks SET remote=?,receipt=? WHERE thread=? AND id=?").run(
      receipt.remoteId ?? null,
      JSON.stringify(receipt),
      scope.threadId,
      receipt.localId,
    );
  });
}

function view(receipt: Receipt): MediaTaskView {
  return {
    taskId: receipt.remoteId ?? receipt.localId,
    kind: receipt.kind,
    model: receipt.model,
    outputs: receipt.outputs,
    status: receipt.status,
    ...(receipt.error ? { error: receipt.error } : {}),
    ...(receipt.checkAt && receipt.status === "pending"
      ? {
          nextPollAfterSeconds: Math.max(0, Math.ceil((receipt.checkAt - Date.now()) / 1000)),
        }
      : {}),
  };
}

export async function listMediaTasks(scope: MediaScope): Promise<MediaTaskView[]> {
  return database(scope, (db) =>
    db
      .prepare("SELECT receipt FROM tasks WHERE thread=? ORDER BY rowid DESC")
      .all(scope.threadId)
      .map((row) => view(JSON.parse(String(row.receipt)) as Receipt)),
  );
}

// A server can receive two tool calls for the same turn before either asynchronous submit has finished.
const active = new Map<string, Promise<MediaTaskView>>();
function exclusive(
  scope: MediaScope,
  id: string,
  work: () => Promise<MediaTaskView>,
): Promise<MediaTaskView> {
  const k = JSON.stringify([scope.stateDir, scope.threadId, id]);
  const existing = active.get(k);
  if (existing) return existing;
  const task = work().finally(() => active.delete(k));
  active.set(k, task);
  return task;
}

function stableInput(input: unknown): string {
  return JSON.stringify(input, (_key, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : value,
  );
}

async function finishDownload(scope: MediaScope, receipt: Receipt): Promise<MediaTaskView> {
  if (!receipt.urls?.length || receipt.status !== "pending") return view(receipt);
  try {
    receipt.outputs = await saveMediaOutputs(
      receipt.cwd,
      receipt.localId,
      receipt.kind,
      receipt.urls,
    );
    receipt.status = "completed";
    delete receipt.urls;
    delete receipt.error;
  } catch {
    receipt.error = "模型已完成，结果文件尚未保存。请查询同一任务以重试下载。";
  }
  await save(scope, receipt);
  return view(receipt);
}

async function applyUpdate(scope: MediaScope, receipt: Receipt, update: MediaUpdate) {
  if (update.taskId) receipt.remoteId = update.taskId;
  receipt.status = update.status;
  receipt.error = update.error;
  receipt.checkAt = update.nextPollAfterSeconds
    ? Date.now() + update.nextPollAfterSeconds * 1000
    : undefined;
  if (update.status === "completed") {
    if (update.urls?.length) {
      // A restart or failed download resumes here without submitting billable work.
      receipt.urls = update.urls;
      receipt.status = "pending";
      receipt.checkAt = undefined;
    } else {
      receipt.status = "failed";
      receipt.error = "模型服务返回完成状态，但未提供结果文件。";
    }
  }
  await save(scope, receipt);
  return finishDownload(scope, receipt);
}

export async function runMediaTask(
  scope: MediaScope,
  request: MediaRequest,
  submit: (
    key: string,
    prepared: Record<string, unknown> | undefined,
    savePrepared: (prepared: Record<string, unknown>) => Promise<void>,
  ) => Promise<MediaUpdate>,
): Promise<MediaTaskView> {
  const localId = createHash("sha256")
    .update(stableInput([scope.threadId, request]))
    .digest("hex");
  return exclusive(scope, localId, async () => {
    const initial: Receipt = {
      localId,
      threadId: scope.threadId,
      cwd: scope.cwd,
      key: randomUUID(),
      status: "pending",
      model: request.model,
      kind: request.kind,
      outputs: [],
    };
    await database(scope, (db) =>
      db
        .prepare("INSERT OR IGNORE INTO tasks(thread,id,receipt) VALUES (?,?,?)")
        .run(scope.threadId, localId, JSON.stringify(initial)),
    );
    const receipt = await find(scope, localId);
    if (receipt.remoteId || receipt.urls || receipt.status !== "pending")
      return finishDownload(scope, receipt);
    let result: MediaUpdate;
    try {
      result = await submit(receipt.key, receipt.prepared, async (input) => {
        receipt.prepared = input;
        await save(scope, receipt);
      });
    } catch (error) {
      // Unknown outcomes keep the original key and prepared input, including temporary reference URLs.
      if (
        error &&
        typeof error === "object" &&
        "indeterminate" in error &&
        error.indeterminate === false
      ) {
        receipt.status = "failed";
      }
      receipt.error = error instanceof Error ? error.message : "提交结果尚未确认。";
      await save(scope, receipt);
      return view(receipt);
    }
    delete receipt.prepared;
    return applyUpdate(scope, receipt, result);
  });
}

export async function getMediaTask(
  scope: MediaScope,
  taskId: string,
  poll: (remoteId: string) => Promise<MediaUpdate>,
  retryOriginal?: (
    kind: MediaRequest["kind"],
    model: string,
    prepared: Record<string, unknown>,
    key: string,
  ) => Promise<MediaUpdate>,
) {
  const lookup = await find(scope, taskId);
  return exclusive(scope, lookup.localId, async () => {
    const receipt = await find(scope, lookup.localId);
    if (receipt.urls) {
      const downloaded = await finishDownload(scope, receipt);
      if (!downloaded.error || !receipt.remoteId) return downloaded;
      // CDN links can expire while the app is closed. Refresh them by querying the existing task.
      const updated = await poll(receipt.remoteId);
      if (updated.status === "completed" && updated.urls?.length)
        return applyUpdate(scope, receipt, updated);
      return downloaded;
    }
    if (!receipt.remoteId && receipt.prepared && receipt.status === "pending" && retryOriginal) {
      const result = await retryOriginal(
        receipt.kind,
        receipt.model,
        receipt.prepared,
        receipt.key,
      );
      delete receipt.prepared;
      return applyUpdate(scope, receipt, result);
    }
    if (!receipt.remoteId || receipt.status !== "pending" || (receipt.checkAt ?? 0) > Date.now())
      return view(receipt);
    return applyUpdate(scope, receipt, await poll(receipt.remoteId));
  });
}
