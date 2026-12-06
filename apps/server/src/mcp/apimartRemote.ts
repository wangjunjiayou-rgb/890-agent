import * as Schema from "effect/Schema";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- A file-backed Blob streams the caller-authorized image in the provider's multipart request.
import { openAsBlob } from "node:fs";
import { createRequire } from "node:module";
import type * as Undici from "undici";
import { fileHeaderMimeType } from "../workspace/fileHeaderMimeType.ts";

import {
  apimartGateway,
  ApimartRemoteError,
  createApimartRest,
  readApimartKey as readKey,
  restTools,
  safeApimartMessage as safeMessage,
} from "./apimartRest.ts";
export { ApimartRemoteError } from "./apimartRest.ts";

type JsonObject = Record<string, unknown>;
export type ApimartMediaKind = "image" | "video";
const protocolVersion = "2025-03-26";
const endpoint = "https://mcp.apimart.ai/mcp";
const requireNative = createRequire(import.meta.url);
const officialDocs: Readonly<Record<string, string>> = {
  "gpt-image-2.6-ext":
    "https://docs.apimart.ai/en/api-reference/images/gpt-image-2.6-ext/generation.md",
  "seedance-2-5-flash":
    "https://docs.apimart.ai/cn/api-reference/videos/seedance-2-5-flash/generation.md",
};

function object(value: unknown): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("模型服务返回的数据格式不正确。");
  }
  return value as JsonObject;
}

// Use the desktop backend's inherited proxy without changing unrelated global network clients.
let dispatcher: Undici.EnvHttpProxyAgent | undefined;
type FetchOptions = Pick<RequestInit, "method" | "signal" | "redirect"> & {
  body?: string;
  headers?: Record<string, string>;
};
export const fetchApimart = (url: string, init: FetchOptions): Promise<Response> => {
  const undici = requireNative("undici") as typeof Undici;
  if (!dispatcher) {
    dispatcher = new undici.EnvHttpProxyAgent({ allowH2: false });
  }
  return undici.fetch(url, { ...init, dispatcher }) as Promise<Response>;
};

type Session = { id: string | undefined; version: string };
type RpcResult = { response: Response; result: JsonObject };

async function readRpcResponse(response: Response, expectedId: number): Promise<JsonObject> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return object(await response.json());
  }
  if (!response.body) throw new Error("模型服务返回了空的数据流。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += value ?? "";
      let frame: RegExpMatchArray | null;
      while ((frame = buffer.match(/\r?\n\r?\n/)) !== null) {
        const end = frame.index!;
        const data = buffer
          .slice(0, end)
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        buffer = buffer.slice(end + frame[0].length);
        if (data) {
          const parsed = object(JSON.parse(data));
          if (parsed.id === expectedId) return parsed;
        }
      }
      if (done) throw new Error("模型服务数据流在返回工具结果前结束。");
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function resultPayload(result: JsonObject) {
  if (result.structuredContent != null) return object(result.structuredContent);
  const content = Array.isArray(result.content) ? result.content : [];
  const item = content.find((entry) => entry?.type === "text");
  if (typeof item?.text !== "string") throw new Error("模型服务未返回工具数据。");
  try {
    return object(JSON.parse(item.text));
  } catch {
    if (result.isError) return { error: { message: item.text } };
    throw new Error("模型服务工具返回的数据无法解析。");
  }
}

export function createApimartRemote(
  options: { credential?: () => string; fetch?: typeof fetch; gateway?: string } = {},
) {
  const credential = options.credential ?? readKey;
  const fetcher = options.fetch ?? fetchApimart;
  const gateway = apimartGateway(options.gateway);
  const rest = gateway ? createApimartRest(gateway, credential, options.fetch) : undefined;
  let sequence = 0;
  let cached: { fingerprint: string; session: Promise<Session> } | undefined;

  async function rpc(
    key: string,
    method: string,
    params: JsonObject,
    session: Session | undefined,
    signal?: AbortSignal,
    write = false,
  ): Promise<RpcResult> {
    const notice = method.startsWith("notifications/");
    const id = ++sequence;
    const timeout = AbortSignal.timeout(method === "tools/call" ? 120_000 : 20_000);
    try {
      const response = await fetcher(endpoint, {
        method: "POST",
        redirect: "error",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        headers: {
          Authorization: "Bearer " + key,
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          "MCP-Protocol-Version": session?.version ?? protocolVersion,
          ...(session?.id ? { "Mcp-Session-Id": session.id } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", ...(notice ? {} : { id }), method, params }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const status = response.status;
        const retryAfter = response.headers.get("retry-after");
        if (status === 401 || status === 403 || (status === 404 && session?.id)) cached = undefined;
        throw ApimartRemoteError.from(
          "模型服务MCP 请求失败（HTTP " + status + "）。",
          "http_" + status,
          write && (status >= 500 || status === 408),
          status >= 500 || status === 429,
          retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
        );
      }
      if (notice) {
        await response.body?.cancel();
        return { response, result: {} };
      }
      const envelope = await readRpcResponse(response, id);
      if (envelope.id !== id || envelope.jsonrpc !== "2.0")
        throw new Error("模型服务返回了不匹配的请求编号。");
      if (envelope.error) {
        const error = object(envelope.error);
        throw ApimartRemoteError.from(
          safeMessage(error.message, key),
          "rpc_" + String(error.code),
          write,
        );
      }
      return { response, result: object(envelope.result) };
    } catch (error) {
      if (Schema.is(ApimartRemoteError)(error)) throw error;
      throw ApimartRemoteError.from(
        safeMessage(error instanceof Error ? error.message : undefined, key),
        write ? "request_outcome_unknown" : "connection_failed",
        write,
        true,
      );
    }
  }

  async function connect(key: string) {
    const fingerprint = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
    ).toString("hex");
    if (!cached || cached.fingerprint !== fingerprint) {
      const session = (async () => {
        const { response, result } = await rpc(
          key,
          "initialize",
          {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "890-Agent", version: "1" },
          },
          undefined,
        );
        const active: Session = {
          id: response.headers.get("mcp-session-id") ?? undefined,
          version:
            typeof result.protocolVersion === "string" ? result.protocolVersion : protocolVersion,
        };
        await rpc(key, "notifications/initialized", {}, active);
        return active;
      })();
      cached = { fingerprint, session };
      void session.catch(() => {
        if (cached?.session === session) cached = undefined;
      });
    }
    return cached.session;
  }

  async function callTool(
    name: string,
    args: JsonObject,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    if (rest) return rest.callTool(name, args, signal);
    const key = credential();
    const session = await connect(key);
    const write = name === "generate_image" || name === "generate_video" || name === "upload_image";
    const { result } = await rpc(
      key,
      "tools/call",
      { name, arguments: args },
      session,
      signal,
      write,
    );
    let data: JsonObject;
    try {
      data = resultPayload(result);
    } catch (error) {
      throw ApimartRemoteError.from(
        safeMessage(error instanceof Error ? error.message : undefined, key),
        "invalid_tool_result",
        write,
      );
    }
    if (result.isError || (data.error && typeof data.error === "object" && !("status" in data))) {
      const detail = data.error ? object(data.error) : {};
      throw ApimartRemoteError.from(
        safeMessage(detail.message, key),
        typeof detail.code === "string" ? detail.code : "tool_error",
        typeof detail.indeterminate === "boolean" ? detail.indeterminate : write,
        detail.retryable === true,
        typeof detail.retry_after_seconds === "number" ? detail.retry_after_seconds : undefined,
      );
    }
    return data;
  }

  return {
    async listTools(signal?: AbortSignal) {
      if (rest) return restTools.map((name) => ({ name }));
      const key = credential();
      const { result } = await rpc(key, "tools/list", {}, await connect(key), signal);
      if (!Array.isArray(result.tools)) throw new Error("模型服务未返回工具清单。");
      return result.tools.map(object);
    },
    callTool,
    models: (args: { query?: string; limit?: number; cursor?: string }, signal?: AbortSignal) =>
      callTool("list_models", args, signal),
    modelSchema: (model: string, kind?: ApimartMediaKind, signal?: AbortSignal) =>
      callTool(
        "get_model_schema",
        { model, ...(kind ? { operation: kind + "_generation" } : {}) },
        signal,
      ),
    async modelDocs(model: string, signal?: AbortSignal): Promise<JsonObject> {
      try {
        return await callTool("get_model_docs", { model }, signal);
      } catch (error) {
        if (
          !Schema.is(ApimartRemoteError)(error) ||
          error.code !== "model_documentation_not_configured" ||
          !Object.hasOwn(officialDocs, model)
        )
          throw error;
        const url = officialDocs[model]!;
        if (rest) {
          return {
            model,
            doc_url: url,
            documentation_available: false,
            note: "模型服务的文档接口暂未收录此型号，可按模型详情中实时返回的 schema.input_schema 填写参数。",
          };
        }
        const timeout = AbortSignal.timeout(20_000);
        const response = await fetcher(url, {
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!response.ok) throw error;
        const markdown = await response.text();
        if (!markdown.includes(model)) throw error;
        return { model, doc_url: url, markdown, stale: false };
      }
    },
    async uploadImage(absolutePath: string, signal?: AbortSignal): Promise<string> {
      signal?.throwIfAborted();
      const file = await openAsBlob(absolutePath);
      const type = fileHeaderMimeType(Buffer.from(await file.slice(0, 12).arrayBuffer()));
      if (!type || !["image/jpeg", "image/png", "image/webp", "image/gif"].includes(type)) {
        throw ApimartRemoteError.from(
          "参考图需要使用 JPEG、PNG、GIF 或 WebP 文件。",
          "unsupported_image",
        );
      }
      const data = rest
        ? await rest.upload(file.slice(0, file.size, type), signal)
        : await callTool(
            "upload_image",
            {
              image_base64: Buffer.from(await file.arrayBuffer()).toString("base64"),
            },
            signal,
          );
      if (
        typeof data.url !== "string" ||
        !URL.canParse(data.url) ||
        new URL(data.url).protocol !== "https:"
      ) {
        throw ApimartRemoteError.from(
          "模型服务上传未返回有效的 HTTPS 参考图链接。",
          "invalid_upload_result",
          true,
        );
      }
      return data.url;
    },
    generate: (
      kind: ApimartMediaKind,
      model: string,
      input: JsonObject,
      idempotencyKey: string,
      signal?: AbortSignal,
    ) => callTool("generate_" + kind, { model, input, idempotency_key: idempotencyKey }, signal),
    task: (taskId: string, signal?: AbortSignal) =>
      callTool("get_task", { task_id: taskId, language: "zh" }, signal),
  };
}
