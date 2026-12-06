import { OrchestratorMcpFailure, type ChatAttachment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../../../config.ts";
import { threadWorkspaceRoot } from "../../../project/threadWorkspaceRoot.ts";
import { createApimartRemote } from "../../apimartRemote.ts";
import {
  getMediaTask,
  listMediaTasks,
  resolveMediaReference,
  runMediaTask,
  type MediaUpdate,
} from "../../apimartMediaStore.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread } from "../../threadAccess.ts";
import { ApimartToolkit } from "./tools.ts";

const defaults = { image: "gpt-image-2.6-ext", video: "seedance-2-5-flash" } as const;
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const errorResult = (cause: unknown) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: cause instanceof Error ? cause.message : "模型服务调用失败。",
  });
const invoke = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: errorResult });
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Only extract links from the generated output, never from echoed source references. */
export function mediaUpdate(raw: Record<string, unknown>): MediaUpdate {
  const links = new Set<string>();
  function mediaLinks(value: unknown) {
    if (typeof value === "string") {
      if (/^https?:\/\//i.test(value)) links.add(value);
    } else if (Array.isArray(value)) {
      for (const item of value) mediaLinks(item);
    } else if (object(value)) {
      for (const field of [
        "images",
        "videos",
        "image",
        "video",
        "url",
        "urls",
        "image_url",
        "video_url",
        "output_url",
        "output",
        "outputs",
      ]) {
        mediaLinks(value[field]);
      }
    }
  }
  mediaLinks(raw.result ?? raw.output ?? raw.outputs);
  const status = typeof raw.status === "string" ? raw.status.toLowerCase() : "";
  const taskId =
    typeof raw.task_id === "string" ? raw.task_id : typeof raw.id === "string" ? raw.id : undefined;
  const nextPollAfterSeconds =
    typeof raw.next_poll_after_seconds === "number" ? raw.next_poll_after_seconds : undefined;
  if (["completed", "succeeded", "success", "done"].includes(status) || raw.kind === "result") {
    if (links.size === 0)
      return { status: "failed", taskId, error: "模型服务已完成任务，但未返回可下载的媒体地址。" };
    return { status: "completed", taskId, urls: [...links] };
  }
  if (
    raw.terminal === true ||
    ["failed", "failure", "error", "cancelled", "canceled", "expired"].includes(status)
  ) {
    const reason = object(raw.error) ? raw.error.message : raw.error;
    return {
      status: "failed",
      taskId,
      error: typeof reason === "string" ? reason : "模型服务生成失败。",
    };
  }
  if (!taskId) throw new Error("模型服务尚未确认提交结果，请保留原任务继续查询。");
  return { status: "pending", taskId, nextPollAfterSeconds };
}

type MediaMessage = { role: string; attachments: readonly ChatAttachment[] };
export function referenceName(reference: string, messages: readonly MediaMessage[]) {
  const groups = messages
    .filter((m) => m.role === "user")
    .map((m) => m.attachments.filter((a) => a.type === "image"))
    .filter((a) => a.length)
    .reverse();
  const ordinal = /^@(\d+)$/.exec(reference);
  if (ordinal) {
    const image = groups[0]?.[Number(ordinal[1]) - 1];
    if (!image) throw new Error("当前聊天没有这个序号的参考图。");
    return image.id;
  }
  for (const group of groups) {
    const found = group.find((a) => a.id === reference || a.name === reference);
    if (found) return found.id;
  }
  return reference;
}

const currentContext = Effect.gen(function* () {
  const { caller: thread, projection } = yield* readThread(undefined, ["messages"]);
  if (!thread) return yield* errorResult(new Error("请从当前聊天调用媒体工具。"));
  const cwd = yield* threadWorkspaceRoot(thread.id);
  if (!cwd) return yield* errorResult(new Error("无法定位本次聊天的工作目录。"));
  const { stateDir, attachmentsDir } = yield* ServerConfig.ServerConfig;
  return {
    scope: { stateDir, attachmentsDir, threadId: thread.id, cwd },
    thread,
    messages: projection.messages,
  };
});

export async function prepareMediaInput(
  parameters: Record<string, unknown>,
  resolve: (ref: string) => Promise<string>,
): Promise<Record<string, unknown>> {
  const result = { ...parameters };
  const resolveOne = (value: unknown) => {
    if (typeof value !== "string" || !value)
      throw new Error("参考图必须是附件、项目文件或图片地址。");
    return /^(?:https?:\/\/|asset:\/\/)/i.test(value) ? Promise.resolve(value) : resolve(value);
  };
  if (result.image_urls !== undefined) {
    if (!Array.isArray(result.image_urls)) throw new Error("image_urls 必须是图片数组。");
    result.image_urls = await Promise.all(result.image_urls.map(resolveOne));
  }
  if (result.image_with_roles !== undefined) {
    if (!Array.isArray(result.image_with_roles))
      throw new Error("image_with_roles 必须是带角色的图片数组。");
    result.image_with_roles = await Promise.all(
      result.image_with_roles.map(async (item) => {
        if (!object(item)) throw new Error("带角色的图片需要 url 和 role。");
        return { ...item, url: await resolveOne(item.url) };
      }),
    );
  }
  for (const field of ["first_frame_image", "last_frame_image", "mask_url", "image_url"]) {
    if (result[field] !== undefined) result[field] = await resolveOne(result[field]);
  }
  return result;
}

export const layer = McpToolAccess.toLayer(
  ApimartToolkit,
  Effect.sync(() => {
    const remote = createApimartRemote();
    return {
      apimart_models: McpToolAccess.readsAsCaller((input) =>
        invoke(async (signal) => JSON.stringify(await remote.models(input, signal))),
      ),
      apimart_model_info: McpToolAccess.readsAsCaller(({ model }) =>
        invoke(async (signal) => {
          const [docs, schema] = await Promise.allSettled([
            remote.modelDocs(model, signal),
            remote.modelSchema(model, undefined, signal),
          ]);
          if (docs.status === "rejected" && schema.status === "rejected") throw docs.reason;
          return JSON.stringify({
            model,
            documentation: docs.status === "fulfilled" ? docs.value : undefined,
            schema: schema.status === "fulfilled" ? schema.value : undefined,
          });
        }),
      ),
      apimart_generate: McpToolAccess.actsAsCaller((input) =>
        Effect.gen(function* () {
          const { scope, thread, messages } = yield* currentContext;
          const runId = thread.activeRunId;
          if (!runId || thread.interactionMode === "plan")
            return yield* errorResult(new Error("请在执行中的聊天回合提交生成任务。"));
          const model = input.model ?? defaults[input.kind];
          const params = input.parameters ?? {};
          if (
            Object.keys(params).some((key) =>
              [
                "model",
                "prompt",
                "webhook",
                "webhook_secret",
                "__proto__",
                "constructor",
                "prototype",
              ].includes(key),
            )
          ) {
            return yield* errorResult(
              new Error("请使用 model 和 prompt 字段，媒体参数不支持回调地址。"),
            );
          }
          if (input.reference_images?.length && params.image_urls !== undefined) {
            return yield* errorResult(new Error("reference_images 和 image_urls 请只填写一个。"));
          }
          return yield* invoke(async (signal) => {
            const refs = (input.reference_images ?? []).map((ref) => referenceName(ref, messages));
            const view = await runMediaTask(
              scope,
              { kind: input.kind, model, runId, input: { prompt: input.prompt, params, refs } },
              async (key, prepared, savePrepared) => {
                if (!prepared) {
                  const uploads = new Map<string, Promise<string>>();
                  prepared = await prepareMediaInput(
                    {
                      ...params,
                      prompt: input.prompt,
                      ...(refs.length ? { image_urls: refs } : {}),
                    },
                    async (ref) => {
                      const path = await resolveMediaReference(scope, referenceName(ref, messages));
                      let upload = uploads.get(path);
                      if (!upload) {
                        upload = remote.uploadImage(path, signal);
                        uploads.set(path, upload);
                      }
                      return upload;
                    },
                  ).catch((cause: unknown) => {
                    // Upload/validation happens before the billable generation call.
                    throw Object.assign(
                      new Error(cause instanceof Error ? cause.message : "准备参考图失败。"),
                      { indeterminate: false },
                    );
                  });
                  await savePrepared(prepared);
                }
                return mediaUpdate(await remote.generate(input.kind, model, prepared, key, signal));
              },
            );
            return JSON.stringify(view);
          });
        }),
      ),
      apimart_task: McpToolAccess.actsAsCaller(({ task_id, retry_submission }) =>
        Effect.gen(function* () {
          const { scope, thread } = yield* currentContext;
          if (!task_id)
            return yield* invoke(async () => JSON.stringify(await listMediaTasks(scope)));
          if (retry_submission && (!thread.activeRunId || thread.interactionMode === "plan")) {
            return yield* errorResult(new Error("请在执行中的聊天回合重试生成任务。"));
          }
          const refresh = (retry = false) =>
            invoke(async (signal) =>
              getMediaTask(
                scope,
                task_id,
                async (id) => mediaUpdate(await remote.task(id, signal)),
                retry
                  ? async (kind, model, prepared, key) =>
                      mediaUpdate(await remote.generate(kind, model, prepared, key, signal))
                  : undefined,
              ),
            );
          let view = yield* refresh(retry_submission);
          // Give a slow generation time to finish without spending a model turn on each HTTP poll.
          for (let waited = 0; view.status === "pending" && !view.error && waited < 35;) {
            const interval = Math.max(2, view.nextPollAfterSeconds ?? 3);
            if (waited + interval > 35) break;
            yield* Effect.sleep(interval * 1000);
            waited += interval;
            view = yield* refresh();
          }
          return encodeJson(view);
        }),
      ),
    } satisfies McpToolAccess.Handlers<typeof ApimartToolkit.tools>;
  }),
);
