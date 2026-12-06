import { apimartCredentialAccount } from "@t3tools/shared/apimartRoutes";
// @effect-diagnostics nodeBuiltinImport:off -- Electron's scoped HTTP listener uses Node sockets, constant-time authentication and streaming cancellation.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { apimartRouteUnavailable, fetchApimartPath } from "./apimartNetwork.ts";
import { handleMediaProxy } from "./apimartMediaProxy.ts";

export async function readApimartKey() {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry("890-Agent-APIMart", apimartCredentialAccount(process.env)).getPassword();
}

const postPaths = new Set([
  "/v1/responses",
  "/v1/responses/compact",
  "/v1/responses/lite",
  "/v1/uploads/images",
  "/v1/images/generations",
  "/v1/videos/generations",
]);

function allowedPath(method: string | undefined, url: URL) {
  if (method === "POST") return postPaths.has(url.pathname) && !url.search;
  if (method !== "GET") return false;
  let options: string[];
  switch (url.pathname) {
    case "/v1/models":
      options = ["client_version", "limit", "offset", "query"];
      break;
    case "/v1/model-docs":
      options = ["model"];
      break;
    case "/v1/model-schema":
      options = ["model", "operation"];
      break;
    default: {
      const match = /^\/v1\/tasks\/([^/]+)$/.exec(url.pathname);
      if (!match || /[/\\\x00-\x1f]/.test(decodeURIComponent(match[1]!))) return false;
      options = ["language"];
    }
  }
  return [...url.searchParams.keys()].every((name) => options.includes(name));
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const requestHeaders = [
  "accept",
  "content-type",
  "idempotency-key",
  "x-apimart-response-version",
  "openai-beta",
  "openai-version",
  "x-client-request-id",
  "x-codex-turn-metadata",
  "x-codex-turn-state",
];
const responseHeaders = [
  "content-type",
  "retry-after",
  "idempotency-replayed",
  "x-request-id",
  "x-codex-turn-state",
  "x-codex-model",
  "openai-processing-ms",
];

async function forward(
  req: IncomingMessage,
  res: ServerResponse,
  address: string,
  signal: AbortSignal,
  canvasToken?: string,
) {
  if (
    req.socket.remoteAddress !== "127.0.0.1" ||
    req.headers.host !== address ||
    req.headers.origin !== undefined ||
    req.headers["sec-fetch-site"] !== undefined ||
    !req.url?.startsWith("/") ||
    req.url.startsWith("//") ||
    req.url.includes("\\")
  ) {
    res.writeHead(403).end();
    return;
  }
  const url = new URL(req.url, "http://" + address);
  const mediaProxy = req.method === "POST" && req.url === "/_890/media-proxy";
  const canvasPost = canvasToken && req.method === "POST" && !url.search &&
    ["/v1/chat/completions", "/v1/images/edits"].includes(url.pathname);
  if (!mediaProxy && !canvasPost && !allowedPath(req.method, url)) {
    res.writeHead(404).end();
    return;
  }
  const authorization = req.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) {
    res.writeHead(401).end();
    return;
  }
  const key = await readApimartKey();
  if (!key || !timingSafeEqual(digest(authorization), digest("Bearer " + (canvasToken ?? key)))) {
    res.writeHead(401).end();
    return;
  }
  if (mediaProxy) return handleMediaProxy(req, res, signal);
  const headers = new Headers({ authorization: "Bearer " + key });
  for (const name of requestHeaders) {
    const value = req.headers[name];
    if (typeof value === "string") headers.set(name, value);
  }
  const options: RequestInit & { duplex?: "half" } = { method: req.method!, headers, signal };
  if (req.method === "POST") {
    options.body = Readable.toWeb(req) as ReadableStream<Uint8Array<ArrayBuffer>>;
    options.duplex = "half";
  }
  const upstream = await fetchApimartPath(url.pathname + url.search, options, process.env);
  res.statusCode = upstream.status;
  for (const name of responseHeaders) {
    const value = upstream.headers.get(name);
    if (value !== null) res.setHeader(name, value);
  }
  res.flushHeaders();
  if (upstream.body)
    await pipeline(
      Readable.fromWeb(upstream.body as import("node:stream/web").ReadableStream<Uint8Array>),
      res,
      { signal },
    );
  else res.end();
}

export async function openApimartGateway(canvasToken?: string): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const shutdown = new AbortController();
  const server = createServer((req, res) => {
    const client = new AbortController();
    res.once("close", () => client.abort());
    void forward(
      req,
      res,
      req.socket.localAddress + ":" + req.socket.localPort,
      AbortSignal.any([client.signal, shutdown.signal]),
      canvasToken,
    ).catch((cause) => {
      const offline = cause === apimartRouteUnavailable;
      if (res.headersSent) res.destroy();
      else if (!res.destroyed)
        res
          .writeHead(offline ? 503 : 502, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              error: {
                message: offline ? "暂无可用的模型服务线路，本次请求尚未提交。" : "模型服务连接中断，暂时无法确认请求结果。",
                type: "gateway_error",
                code: offline ? "route_unavailable" : "request_outcome_unknown",
              },
            }),
          );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("APIMart gateway did not bind.");
  let closing: Promise<void> | undefined;
  return {
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    close: () =>
      (closing ??= new Promise<void>((resolve) => {
        shutdown.abort();
        server.close(() => resolve());
        server.closeAllConnections();
      })),
  };
}
