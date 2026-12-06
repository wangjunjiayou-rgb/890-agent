// @effect-diagnostics globalFetch:off -- Exercise requests to the actual loopback listener.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Native HTTP can set the Host header that fetch forbids.
import { get } from "node:http";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { openApimartGateway } from "./apimartGateway.ts";

const stubs = vi.hoisted(() => ({
  transport: vi.fn<(partition: string, url: string, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("electron", () => ({
  session: {
    fromPartition: (name: string) => ({
      setProxy: async () => {},
      fetch: (url: string, init: RequestInit) => stubs.transport(name, url, init),
    }),
  },
}));
vi.mock("@napi-rs/keyring", () => ({
  AsyncEntry: class {
    async getPassword() {
      return "local-test-fixture";
    }
  },
}));

const challenge = () =>
  new Response('{"error":{"type":"apimart_error","message":"invalid API key"}}', {
    status: 401,
    headers: { "content-type": "application/json" },
  });
const authorized = { Authorization: "Bearer local-test-fixture" };
let gateway: Awaited<ReturnType<typeof openApimartGateway>> | undefined;
afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
  vi.clearAllMocks();
});

describe("APIMart desktop gateway", () => {
  it("only accepts local authorized requests to allowed API paths", async () => {
    gateway = await openApimartGateway();
    for (const [path, headers, status] of [
      ["/models", {}, 401],
      ["/models", { Authorization: "Bearer invalid" }, 401],
      ["/models", { ...authorized, Origin: "https://elsewhere.example" }, 403],
      ["/admin", authorized, 404],
      ["/tasks/a%2Fb", authorized, 404],
      ["/models?redirect=x", authorized, 404],
    ] as const) {
      expect((await fetch(gateway.baseUrl + path, { headers })).status).toBe(status);
    }
    const hostCheck = await new Promise((resolve, reject) =>
      get(
        gateway!.baseUrl + "/models",
        {
          headers: { ...authorized, Host: "different.example" },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      ).on("error", reject),
    );
    expect(hostCheck).toBe(403);
    expect(stubs.transport).not.toHaveBeenCalled();
  });

  it("uses a genuine challenge, switches routes with the same listener and never retries an ambiguous POST", async () => {
    gateway = await openApimartGateway();
    let liveOrigin = "https://api.aiuxu.com";
    const submissions: string[] = [];
    let disconnect = false;
    stubs.transport.mockImplementation(async (partition, url, init) => {
      const endpoint = new URL(url);
      const headers = new Headers(init.headers);
      expect(init.redirect).toBe("error");
      if (!headers.has("authorization")) {
        expect(init.body).toBe("{}");
        return endpoint.origin === liveOrigin && partition.endsWith("-direct")
          ? challenge()
          : new Response("login to continue", { headers: { "content-type": "text/html" } });
      }
      expect(endpoint.origin).toBe(liveOrigin);
      expect(headers.get("idempotency-key")).toBe("fixture-operation");
      expect(headers.has("cookie")).toBe(false);
      submissions.push(endpoint.origin);
      if (disconnect) throw new Error("disconnected after submission");
      return new Response("ok", { headers: { "idempotency-replayed": "true" } });
    });
    const submit = () =>
      fetch(gateway!.baseUrl + "/images/generations", {
        method: "POST",
        headers: { ...authorized, "Idempotency-Key": "fixture-operation", Cookie: "private" },
        body: "{}",
      });
    const first = await submit();
    expect(await first.text()).toBe("ok");
    expect(first.headers.get("idempotency-replayed")).toBe("true");
    liveOrigin = "https://api.apib.ai";
    disconnect = true;
    expect((await submit()).status).toBe(502);
    expect(submissions).toEqual(["https://api.aiuxu.com", "https://api.apib.ai"]);
  });

  it("stops the upstream request when its client disconnects", async () => {
    gateway = await openApimartGateway();
    const started = Promise.withResolvers<void>(),
      stopped = Promise.withResolvers<void>();
    stubs.transport.mockImplementation(async (_partition, _url, init) => {
      if (!new Headers(init.headers).has("authorization")) return challenge();
      started.resolve();
      return new Promise<Response>((_resolve, reject) =>
        init.signal!.addEventListener(
          "abort",
          () => {
            stopped.resolve();
            reject(new Error("aborted"));
          },
          { once: true },
        ),
      );
    });
    const controller = new AbortController();
    const pending = fetch(gateway.baseUrl + "/responses", {
      method: "POST",
      headers: authorized,
      body: "{}",
      signal: controller.signal,
    }).catch(() => {});
    await started.promise;
    controller.abort();
    await Promise.all([stopped.promise, pending]);
  });
});
