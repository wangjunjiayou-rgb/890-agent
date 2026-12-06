// @effect-diagnostics nodeBuiltinImport:off - download media streams into a user project without loading videos into memory.
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns";
import { lookup as lookupAddresses } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { createWriteStream } from "node:fs";
import { link, mkdir, open, realpath, unlink } from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { Agent, EnvHttpProxyAgent, Pool, ProxyAgent, fetch as fetchMedia } from "undici";
import { apimartGateway, fetchGateway, readApimartKey } from "./apimartRest.ts";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";
import { fileHeaderMimeType } from "../workspace/fileHeaderMimeType.ts";
import { inferImageExtension } from "../imageMime.ts";

// Apply the public-address check to the IP used by the actual TLS connection, including DNS aliases.
const lookupPublic: LookupFunction = (host, options, callback) => {
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (
      error ||
      !addresses.length ||
      addresses.some(({ address }) => !isPublicFaviconHost(address))
    ) {
      callback(error ?? new Error("媒体下载地址必须在公网。"), "", 4);
      return;
    }
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

const direct = new Agent({ connect: { lookup: lookupPublic, timeout: 8_000 } });

async function configuredProxy(url: URL): Promise<string | undefined> {
  const gateway = apimartGateway();
  if (!gateway) return undefined;
  try {
    const response = await fetchGateway(new URL("/_890/media-proxy", gateway), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(4_000),
      headers: { Authorization: "Bearer " + readApimartKey(), "Content-Type": "application/json" },
      body: JSON.stringify({ url: url.href }),
    });
    if (response.ok) {
      const data: unknown = await response.json();
      const value = data && typeof data === "object" && "proxy" in data ? data.proxy : undefined;
      if (value === null) return undefined;
      if (typeof value === "string") {
        const proxy = URL.parse(value);
        if (
          proxy &&
          ["http:", "https:"].includes(proxy.protocol) &&
          !proxy.username &&
          !proxy.password
        )
          return proxy.origin;
      }
    } else await response.body?.cancel();
  } catch {
    // A stale desktop session must not prevent a public, anonymous download.
  }
  return undefined;
}

export async function throughProxy(url: URL, proxy: string | undefined, signal: AbortSignal) {
  // Pin the CONNECT target as well as direct sockets; a second DNS lookup by the proxy
  // must not silently remap a public-looking result URL to a private address.
  const addresses = await lookupAddresses(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicFaviconHost(address))) {
    throw new Error("媒体下载地址必须在公网。");
  }
  const address = addresses.find((item) => item.family === 4) ?? addresses[0]!;
  const authority = (address.family === 6 ? "[" + address.address + "]" : address.address) + ":443";
  const options: Omit<ProxyAgent.Options, "uri"> = {
    connectTimeout: 8_000,
    connect: { lookup: lookupPublic, timeout: 8_000 },
    requestTls: { servername: url.hostname },
    clientFactory: (origin, options) =>
      new Pool(origin, options).compose((dispatch) => (request, handler) => {
        if (request.method !== "CONNECT") return dispatch(request, handler);
        return dispatch(
          { ...request, path: authority, headers: { ...request.headers, host: authority } },
          handler,
        );
      }),
  };
  const agent = proxy ? new ProxyAgent({ ...options, uri: proxy }) : new EnvHttpProxyAgent(options);
  try {
    return await fetchMedia(url, {
      redirect: "manual",
      credentials: "omit",
      dispatcher: agent,
      signal,
    });
  } finally {
    void agent.close().catch(() => {});
  }
}

const anonymousDirect = (url: URL, signal: AbortSignal) =>
  fetchMedia(url, { redirect: "manual", credentials: "omit", dispatcher: direct, signal });
async function anonymousResponse(url: URL, signal: AbortSignal) {
  const system = await configuredProxy(url);
  const routes: (() => ReturnType<typeof fetchMedia>)[] = [];
  if (system) routes.push(() => throughProxy(url, system, signal));
  if (apimartGateway()) routes.push(() => anonymousDirect(url, signal));
  if (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy
  ) {
    routes.push(() => throughProxy(url, undefined, signal));
  }
  if (!apimartGateway()) routes.push(() => anonymousDirect(url, signal));
  for (const route of routes) {
    try {
      const res = await route();
      if (![403, 407, 502, 503, 504].includes(res.status)) return res;
      await res.body?.cancel();
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new Error("无法连接媒体下载服务。");
}

export async function mediaResponse(address: string, request = anonymousResponse) {
  let url = new URL(address);
  const signal = AbortSignal.timeout(5 * 60 * 1000);
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !url.hostname.includes(".") ||
      !isPublicFaviconHost(url.hostname) ||
      (url.port && url.port !== "443")
    ) {
      throw new Error("媒体结果必须是公开的 HTTPS 地址。");
    }
    const res = await request(url, signal);
    const next = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel();
      url = new URL(next, url);
      continue;
    }
    if (res.ok && res.body) return res.body;
    await res.body?.cancel();
    throw new Error("无法下载模型服务生成结果。");
  }
  throw new Error("媒体下载的重定向次数过多。");
}

function extension(header: Buffer, kind: "image" | "video"): string {
  const text = header.toString("latin1");
  if (kind === "image") {
    const mimeType = fileHeaderMimeType(header);
    if (mimeType?.startsWith("image/")) return inferImageExtension({ mimeType }).slice(1);
    if (
      /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/i.test(header.toString("utf8"))
    )
      return "svg";
    if (text.slice(4, 12) === "ftypavif" || text.slice(4, 12) === "ftypavis") return "avif";
  } else {
    if (text.slice(4, 8) === "ftyp") return text.slice(8, 12) === "qt  " ? "mov" : "mp4";
    if (header.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]))) return "webm";
  }
  throw new Error("模型服务结果文件类型与请求不符。");
}

export async function saveMediaOutputs(
  cwd: string,
  task: string,
  kind: "image" | "video",
  urls: readonly string[],
) {
  const root = await realpath(cwd);
  const folder = path.join(root, "890-media");
  await mkdir(folder, { recursive: true });
  if ((await realpath(folder)) !== folder) throw new Error("媒体输出目录必须位于当前项目。");
  const outputs: Array<{ path: string; markdown: string }> = [];
  for (const [index, address] of urls.entries()) {
    const part = path.join(folder, "." + randomUUID() + ".part");
    try {
      const body = await mediaResponse(address);
      await pipeline(body, createWriteStream(part, { flags: "wx" }));
      const fd = await open(part, "r");
      const header = Buffer.alloc(1024);
      let suffix: string;
      try {
        const { bytesRead } = await fd.read(header);
        suffix = extension(header.subarray(0, bytesRead), kind);
      } finally {
        await fd.close();
      }
      const file = path.join(folder, task + "-" + (index + 1) + "." + suffix);
      try {
        await link(part, file);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        if ((await realpath(file)) !== file) throw new Error("媒体输出文件指向了项目外部。");
      }
      // A relative path also works when the project folder is renamed and avoids Windows drive-letter URLs.
      const relative = "./890-media/" + path.basename(file);
      const label = kind === "image" ? "生成的图片" : "生成的视频";
      outputs.push({ path: file, markdown: `![${label}](${relative})\n[打开文件](${relative})` });
    } finally {
      await unlink(part).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }
  return outputs;
}
