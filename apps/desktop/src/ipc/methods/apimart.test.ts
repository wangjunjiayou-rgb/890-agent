import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as api from "./apimart.ts";

const stubs = vi.hoisted(() => ({
  read: vi.fn<() => Promise<string | undefined>>(),
  write: vi.fn<(value: string) => Promise<void>>(),
  fetch: vi.fn<(url: string, request: RequestInit) => Promise<Response>>(),
  proxy: vi.fn(),
}));
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    constructor(service: string, account: string) {
      expect([service, account]).toEqual(["890-Agent-APIMart", "development"]);
    }
    getPassword = stubs.read;
    setPassword = stubs.write;
  },
}));
vi.mock("electron", () => ({
  session: {
    fromPartition: () => ({
      setProxy: stubs.proxy,
      fetch: (url: string, request: RequestInit) =>
        new Headers(request.headers).has("authorization")
          ? stubs.fetch(url, request)
          : Promise.resolve(
              new Response('{"error":{"type":"apimart_error","message":"invalid API key"}}', {
                status: 401,
                headers: { "content-type": "application/json" },
              }),
            ),
    }),
    defaultSession: { resolveProxy: async () => "DIRECT" },
  },
}));

const probe = () =>
  Effect.runPromise(
    api.test
      .handler(undefined)
      .pipe(
        Effect.provideService(HostProcess.Environment, { HTTPS_PROXY: "http://localhost:8088" }),
      ),
  );

beforeEach(() => {
  vi.resetAllMocks();
  stubs.proxy.mockResolvedValue(undefined);
});

describe("desktop APIMart settings", () => {
  it("keeps the value in keyring and reports only key presence", async () => {
    stubs.read.mockResolvedValue("fixture");
    await Effect.runPromise(api.save.handler(" fixture "));
    expect(stubs.write).toHaveBeenCalledWith("fixture");
    expect(await Effect.runPromise(api.isConfigured.handler(undefined))).toBe(true);
  });
  it("does not call the provider without a credential", async () => {
    expect(await probe()).toEqual({ status: "missing" });
    expect(stubs.fetch).not.toHaveBeenCalled();
  });
  it("recognizes a completed Responses stream and honors the host proxy", async () => {
    stubs.read.mockResolvedValue("fixture");
    stubs.fetch.mockResolvedValue(
      new Response(
        'data: {"type":"response.completed","response":{"status":"completed"}}\n\ndata: [DONE]\n',
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    expect(await probe()).toEqual({ status: "connected" });
    expect(stubs.proxy).toHaveBeenCalledWith({
      mode: "fixed_servers",
      proxyRules: "http://localhost:8088",
    });
    expect(stubs.fetch).toHaveBeenCalledWith(
      "https://api.aiuxu.com/v1/responses",
      expect.objectContaining({
        redirect: "error",
        method: "POST",
        credentials: "omit",
        headers: expect.objectContaining({ Authorization: "Bearer fixture" }),
      }),
    );
  });
  it("does not mistake an error stream for a successful response", async () => {
    stubs.read.mockResolvedValue("fixture");
    stubs.fetch.mockResolvedValue(new Response('data: {"type":"response.failed"}\n\n'));
    expect(await probe()).toEqual({ status: "invalid" });
  });
  it("exposes only the HTTP status when a provider rejects access", async () => {
    stubs.read.mockResolvedValue("fixture");
    stubs.fetch.mockResolvedValue(new Response("private provider diagnostics", { status: 401 }));
    expect(await probe()).toEqual({ status: "http", httpStatus: 401 });
  });
});
