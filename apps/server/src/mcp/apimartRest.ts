import { apimartCredentialAccount } from "@t3tools/shared/apimartRoutes";
import { Buffer } from "node:buffer";
import { createRequire } from "node:module";
import type { Agent } from "undici";
import * as Schema from "effect/Schema";
import { isApimartGatewayBaseUrl } from "@t3tools/shared/apimartRoutes";

const native = createRequire(import.meta.url);
let direct: Agent | undefined;

export class ApimartRemoteError extends Schema.TaggedError<ApimartRemoteError>()(
  "ApimartRemoteError",
  {
    message: Schema.String,
    code: Schema.String,
    indeterminate: Schema.Boolean,
    retryable: Schema.Boolean,
    retryAfterSeconds: Schema.UndefinedOr(Schema.Number),
  },
) {
  static from(
    message: string,
    code: string,
    indeterminate = false,
    retryable = false,
    retryAfterSeconds?: number,
  ) {
    return new ApimartRemoteError({ message, code, indeterminate, retryable, retryAfterSeconds });
  }
}

export function safeApimartMessage(value: unknown, key: string): string {
  return (typeof value === "string" ? value : "模型服务请求失败。")
    .replaceAll(key, "[redacted]")
    .replace(/sk-[\w-]+/gi, "[redacted]")
    .replace(/https?:\/\/(?:[\w.-]+\.)?(?:apimart\.ai|apib\.ai|aiuxu\.com|aishuch\.com)\b[^\s）)]*/gi, "模型服务")
    .replace(/\bAPIMart\b/gi, "模型服务")
    .slice(0, 900);
}

export function readApimartKey(): string {
  const file = process.env.AGENT890_KEYRING_MODULE;
  if (file) {
    const { Entry } = native(file) as {
      Entry: new (service: string, account: string) => { getPassword(): string | null };
    };
    const key = new Entry("890-Agent-APIMart", apimartCredentialAccount(process.env)).getPassword();
    if (key) return key;
  }
  throw ApimartRemoteError.from("请在「设置 → API 设置」保存访问密钥。", "missing_key");
}

export function apimartGateway(value = process.env.AGENT890_APIMART_BASE_URL): string | undefined {
  if (!value) return undefined;
  if (!isApimartGatewayBaseUrl(value)) {
    throw ApimartRemoteError.from("桌面模型服务网关地址无效。", "invalid_gateway");
  }
  return value;
}

export const fetchGateway: typeof fetch = (url, init) => {
  // Electron's embedded Node and the packaged Undici may have incompatible dispatcher ABIs.
  const undici = native("undici") as typeof import("undici");
  direct ??= new undici.Agent({ allowH2: false });
  const options = { ...init, dispatcher: direct } as unknown as import("undici").RequestInit;
  return undici.fetch(String(url), options) as Promise<Response>;
};

export type ApimartObject = Record<string, unknown>;
const obj = (v: unknown): v is ApimartObject => !!v && typeof v === "object" && !Array.isArray(v);
const required = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v.length)
    throw ApimartRemoteError.from("缺少模型服务参数 " + name, "invalid_parameter");
  return v;
};

export const restTools = [
  "list_models",
  "get_model_docs",
  "get_model_schema",
  "upload_image",
  "generate_image",
  "generate_video",
  "get_task",
] as const;

export function createApimartRest(base: string, credential: () => string, fetcher = fetchGateway) {
  async function request(
    route: string,
    init: RequestInit,
    signal?: AbortSignal,
    idempotentWrite = false,
  ): Promise<ApimartObject> {
    const key = credential();
    const operation = route.startsWith("/tasks/")
      ? "查询任务"
      : route.startsWith("/uploads/")
        ? "上传参考图"
        : route.endsWith("/generations")
          ? "提交生成任务"
          : route === "/models"
            ? "读取模型清单"
            : "读取模型参数";
    const write = init.method === "POST";
    const timeout = AbortSignal.timeout(write ? 120_000 : 25_000);
    try {
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer " + key);
      const response = await fetcher(base + route, {
        ...init,
        headers,
        redirect: "error",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      const data: unknown = await response.json().catch(() => undefined);
      const detail = obj(data) && obj(data.error) ? data.error : undefined;
      if (
        !response.ok ||
        detail ||
        (obj(data) && typeof data.code === "number" && data.code >= 400)
      ) {
        const status =
          response.ok && obj(data) && typeof data.code === "number" ? data.code : response.status;
        const message =
          detail?.message ??
          (obj(data) ? data.message : undefined) ??
          "模型服务请求失败（HTTP " + status + "）。";
        const retryAfter = response.headers.get("retry-after");
        const notForwarded = response.status === 503 && detail?.code === "route_unavailable";
        const uncertain = write && !notForwarded && (status >= 500 || status === 408);
        throw ApimartRemoteError.from(
          operation + "失败：" + safeApimartMessage(message, key),
          typeof detail?.code === "string" ? detail.code : "http_" + status,
          uncertain,
          status >= 500 || status === 429 || status === 408,
          retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
        );
      }
      if (!obj(data)) throw new Error("模型服务返回了无法解析的响应。");
      return data;
    } catch (e) {
      if (Schema.is(ApimartRemoteError)(e)) throw e;
      throw ApimartRemoteError.from(
        operation + "失败：" + safeApimartMessage(e instanceof Error ? e.message : undefined, key),
        write ? "request_outcome_unknown" : "connection_failed",
        write,
        !write || idempotentWrite,
      );
    }
  }
  async function upload(blob: Blob, signal?: AbortSignal) {
    const form = new (native("undici") as typeof import("undici")).FormData();
    form.append(
      "file",
      blob,
      "reference." +
        ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[
          blob.type
        ] ?? "img"),
    );
    return request(
      "/uploads/images",
      { method: "POST", body: form as unknown as FormData },
      signal,
    );
  }
  return {
    upload,
    async callTool(
      name: string,
      args: ApimartObject,
      signal?: AbortSignal,
    ): Promise<ApimartObject> {
      switch (name) {
        case "list_models": {
          const data = await request("/models", {}, signal);
          if (!Array.isArray(data.data))
            throw ApimartRemoteError.from("模型服务返回的模型清单无效。", "invalid_response");
          const q = String(args.query ?? "").toLowerCase();
          const offset = Number(args.cursor ?? 0),
            limit = Number(args.limit ?? 50);
          if (
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 200
          )
            throw ApimartRemoteError.from("模型分页参数无效。", "invalid_parameter");
          const models = data.data
            .filter(
              (m): m is ApimartObject & { id: string } =>
                obj(m) && typeof m.id === "string" && m.id.toLowerCase().includes(q),
            )
            .sort((a, b) => a.id.localeCompare(b.id));
          const items = models.slice(offset, offset + limit);
          return {
            object: "model.list",
            total: models.length,
            count: items.length,
            models: items,
            next_cursor: offset + limit < models.length ? String(offset + limit) : null,
          };
        }
        case "get_model_docs":
        case "get_model_schema": {
          const p = new URLSearchParams({ model: required(args.model, "model") });
          if (name === "get_model_schema" && typeof args.operation === "string")
            p.set("operation", args.operation);
          return request(
            (name === "get_model_docs" ? "/model-docs?" : "/model-schema?") + p.toString(),
            {},
            signal,
          );
        }
        case "upload_image": {
          const bytes = Buffer.from(required(args.image_base64, "image_base64"), "base64");
          const { fileHeaderMimeType } = await import("../workspace/fileHeaderMimeType.ts");
          const mime = fileHeaderMimeType(bytes.subarray(0, 12));
          if (!mime || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(mime))
            throw ApimartRemoteError.from("参考图格式无效。", "unsupported_image");
          return upload(new Blob([Uint8Array.from(bytes)], { type: mime }), signal);
        }
        case "generate_image":
        case "generate_video": {
          if (!obj(args.input))
            throw ApimartRemoteError.from("媒体输入无效。", "invalid_parameter");
          const id = required(args.idempotency_key, "idempotency_key");
          const model = required(args.model, "model");
          const operation = name === "generate_image" ? "image_generation" : "video_generation";
          const schema = await request(
            "/model-schema?" + new URLSearchParams({ model, operation }),
            {},
            signal,
          );
          if (schema.model !== model || schema.operation !== operation) {
            throw ApimartRemoteError.from("所选模型与生成类型不匹配。", "operation_mismatch");
          }
          const envelope = await request(
            name === "generate_image" ? "/images/generations" : "/videos/generations",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Idempotency-Key": id,
                "X-APIMart-Response-Version": "2026-07-27",
              },
              body: JSON.stringify({ ...args.input, model }),
            },
            signal,
            true,
          );
          const data = Array.isArray(envelope.data) ? envelope.data[0] : envelope.data;
          if (!obj(data))
            throw ApimartRemoteError.from(
              "生成响应缺少任务或媒体结果。",
              "request_outcome_unknown",
              true,
            );
          const taskId = data.id ?? data.task_id;
          const done = data.object === "generation.result";
          if (!done && typeof taskId !== "string")
            throw ApimartRemoteError.from(
              "模型服务未返回任务编号，请保留原请求重试。",
              "request_outcome_unknown",
              true,
            );
          return {
            ...data,
            kind: done ? "result" : "task",
            status: data.status ?? (done ? "completed" : "pending"),
            ...(done ? {} : { task_id: taskId, next_poll_after_seconds: 2 }),
            idempotency_key: id,
          };
        }
        case "get_task": {
          const id = required(args.task_id, "task_id");
          const query = new URLSearchParams({
            language: typeof args.language === "string" ? args.language : "zh",
          });
          const data = await request("/tasks/" + encodeURIComponent(id) + "?" + query, {}, signal);
          if (!obj(data.data))
            throw ApimartRemoteError.from("模型服务返回的任务状态无效。", "invalid_response");
          return {
            ...data.data,
            task_id: data.data.id ?? data.data.task_id ?? id,
            kind: "task_status",
            next_poll_after_seconds: 2,
          };
        }
        default:
          throw ApimartRemoteError.from("不支持的模型服务媒体操作。", "unknown_tool");
      }
    },
  };
}
