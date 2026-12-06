// @effect-diagnostics nodeBuiltinImport:off -- Exercise the same streaming HTTP types as the desktop gateway.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vite-plus/test";
import { handleMediaProxy, proxyFromPac } from "./apimartMediaProxy.ts";

const resolveProxy = vi.hoisted(() => vi.fn(async () => "PROXY 127.0.0.1:7890"));
vi.mock("electron", () => ({ session: { defaultSession: { resolveProxy } } }));

describe("media download proxy", () => {
  it("honours PAC order and only returns supported proxy addresses", () => {
    expect(proxyFromPac("DIRECT; PROXY localhost:1234")).toBeNull();
    expect(proxyFromPac("SOCKS other:22; HTTPS proxy.corp:8443; DIRECT")).toBe(
      "https://proxy.corp:8443",
    );
    expect(proxyFromPac("PROXY user:secret@proxy:8080; DIRECT")).toBeNull();
  });

  async function resolve(body: string) {
    const req = Readable.from([Buffer.from(body)]) as IncomingMessage;
    const res = { writeHead: vi.fn().mockReturnThis(), end: vi.fn() };
    await handleMediaProxy(req, res as unknown as ServerResponse, new AbortController().signal);
    return res;
  }

  it("rejects invalid inputs before invoking the system resolver", async () => {
    for (const url of [
      "file:///a",
      "https://user:pw@cdn.com/",
      "https://127.0.0.1/",
      "http://cdn.net/a",
    ]) {
      expect((await resolve(JSON.stringify({ url }))).writeHead).toHaveBeenCalledWith(400);
    }
    expect((await resolve("x".repeat(32769))).writeHead).toHaveBeenCalledWith(413);
    expect(resolveProxy).not.toHaveBeenCalled();
  });

  it("returns only the selected proxy", async () => {
    const res = await resolve('{"url":"https://cdn.apimart.ai/file.png"}');
    expect(res.end).toHaveBeenCalledWith('{"proxy":"http://127.0.0.1:7890"}');
  });
});
