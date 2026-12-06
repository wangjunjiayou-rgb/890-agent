// @effect-diagnostics-next-line nodeBuiltinImport:off -- The gateway passes Node HTTP request and response objects.
import type { IncomingMessage, ServerResponse } from "node:http";
import { isPublicFaviconHost } from "@t3tools/shared/hostClassification";

export function proxyFromPac(result: string): string | null {
  for (const entry of result.split(";")) {
    if (entry.trim().toUpperCase() === "DIRECT") return null;
    const match = /^(PROXY|HTTPS)\s+([\w.-]+|\[[\da-f:]+\]):(\d{1,5})$/i.exec(entry.trim());
    if (match && Number(match[3]) > 0 && Number(match[3]) <= 65535) {
      return (
        (match[1]!.toUpperCase() === "HTTPS" ? "https://" : "http://") + match[2] + ":" + match[3]
      );
    }
  }
  return null;
}

// Called only by the authenticated loopback gateway. The resolver never fetches the media URL.
export async function handleMediaProxy(
  req: IncomingMessage,
  res: ServerResponse,
  signal: AbortSignal,
) {
  const chunks: Buffer[] = [];
  let size = 0;
  let target: URL;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 32768) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || !value || !("url" in value) || typeof value.url !== "string")
      throw new Error();
    target = new URL(value.url);
    if (
      target.protocol !== "https:" ||
      target.port ||
      target.username ||
      target.password ||
      !isPublicFaviconHost(target.hostname)
    )
      throw new Error();
  } catch {
    if (!signal.aborted) res.writeHead(400).end();
    return;
  }
  const { session } = await import("electron");
  const proxy = proxyFromPac(await session.defaultSession.resolveProxy(target.href));
  if (!signal.aborted)
    res
      .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
      .end(JSON.stringify({ proxy }));
}
