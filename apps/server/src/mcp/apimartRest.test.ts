// @effect-diagnostics nodeBuiltinImport:off -- Exercise a real loopback HTTP listener and multipart test attachment.
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createApimartRemote } from "./apimartRemote.ts";
import { apimartGateway } from "./apimartRest.ts";
import { mediaResponse, throughProxy } from "./apimartMediaDownload.ts";
import { Response as MediaResponse } from "undici";

it("rejects an external or malformed desktop gateway before retrieving a secret", () => {
  const credential = vi.fn(() => "fixture");
  for (const endpoint of [
    "https://example.com/v1",
    "http://127.0.0.1:1234/v1?to=other",
    "http://foo@127.0.0.1:1234/v1",
    "http://127.0.0.1.evil.test:1234/v1",
  ]) {
    expect(() => createApimartRemote({ gateway: endpoint, credential })).toThrow("网关地址无效");
  }
  expect(credential).not.toHaveBeenCalled();
  expect(apimartGateway("http://127.0.0.1:5678/v1")).toBe("http://127.0.0.1:5678/v1");
});

it("serves all media operations through the authenticated loopback gateway", async () => {
  const seen: { method: string; route: string; key?: string; payload: string; type: string }[] = [];
  const server = createServer(async (req, res) => {
    const route = new URL(req.url!, "http://local.test");
    let raw = Buffer.alloc(0);
    for await (const chunk of req) raw = Buffer.concat([raw, chunk]);
    const key = String(req.headers["idempotency-key"] ?? "");
    seen.push({
      method: req.method!,
      route: route.pathname,
      key,
      payload: raw.toString("utf8"),
      type: String(req.headers["content-type"]),
    });
    if (req.headers.authorization !== "Bearer fake-test-key") {
      res.writeHead(401).end();
      return;
    }
    let value: unknown;
    const model = route.searchParams.get("model");
    switch (route.pathname) {
      case "/v1/models":
        value = { data: [{ id: "video-model" }, { id: "image-model" }, { id: "image-other" }] };
        break;
      case "/v1/model-docs":
        res.statusCode = 422;
        value = { error: { code: "model_documentation_not_configured", message: "missing" } };
        break;
      case "/v1/model-schema":
        value = {
          model,
          operation: model === "video-model" ? "video_generation" : "image_generation",
          input_schema: { properties: { prompt: { type: "string" } } },
        };
        break;
      case "/v1/uploads/images":
        value = { url: "https://cdn.example.org/source.png" };
        break;
      case "/v1/images/generations":
      case "/v1/videos/generations":
        if (req.headers["x-apimart-response-version"] !== "2026-07-27") {
          res.writeHead(400).end();
          return;
        }
        value = { data: { id: "task-1", object: "generation.task", status: "pending" } };
        break;
      case "/v1/tasks/task-1":
        value = {
          data: {
            id: "task-1",
            status: "completed",
            result: { images: ["https://cdn.example.org/done.png"] },
          },
        };
        break;
      default:
        res.statusCode = 404;
        value = { error: { message: "unknown" } };
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(value));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || !address) throw Error("missing test port");
  const dir = await mkdtemp(path.join(tmpdir(), "apimart-tool-test-"));
  // The packaged Electron's native fetch cannot dispatch with the npm Undici Agent.
  const nativeFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("incompatible dispatcher"));
  try {
    const remote = createApimartRemote({
      gateway: "http://127.0.0.1:" + address.port + "/v1",
      credential: () => "fake-test-key",
    });
    expect(await remote.listTools()).toHaveLength(7);
    expect(await remote.models({ query: "IMAGE", limit: 1 })).toMatchObject({
      models: [{ id: "image-model" }],
      next_cursor: "1",
    });
    expect(await remote.models({ query: "image", limit: 1, cursor: "1" })).toMatchObject({
      models: [{ id: "image-other" }],
      next_cursor: null,
    });
    expect(await remote.modelDocs("gpt-image-2.6-ext")).toMatchObject({
      documentation_available: false,
    });
    expect(await remote.modelSchema("video-model", "video")).toMatchObject({
      operation: "video_generation",
    });
    const file = path.join(dir, "fixture.png");
    await writeFile(file, Buffer.from("89504e470d0a1a0a00000000", "hex"));
    expect(await remote.uploadImage(file)).toBe("https://cdn.example.org/source.png");
    expect(seen.find((x) => x.route === "/v1/uploads/images")?.type).toMatch(
      /^multipart\/form-data; boundary=/,
    );
    for (const k of ["image", "video"] as const) {
      expect(
        await remote.generate(k, k + "-model", { prompt: "fixture" }, "same-" + k),
      ).toMatchObject({ kind: "task", task_id: "task-1" });
      const submit = seen.find((x) => x.route === "/v1/" + k + "s/generations");
      expect(submit?.key).toBe("same-" + k);
      expect(JSON.parse(submit!.payload)).toEqual({ model: k + "-model", prompt: "fixture" });
    }
    expect(await remote.task("task-1")).toMatchObject({ status: "completed", task_id: "task-1" });
    await expect(
      remote.generate("video", "image-model", { prompt: "fixture" }, "wrong"),
    ).rejects.toMatchObject({ code: "operation_mismatch" });
    expect(seen.filter((x) => x.route === "/v1/videos/generations")).toHaveLength(1);
    expect(nativeFetch).not.toHaveBeenCalled();
  } finally {
    nativeFetch.mockRestore();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([
  [503, "route_unavailable", false],
  [503, "request_outcome_unknown", true],
  [502, "route_unavailable", true],
  [408, "timeout", true],
] as const)("classifies submission status %i (%s) as indeterminate=%s", async (status, code, indeterminate) => {
  const remote = createApimartRemote({
    gateway: "http://127.0.0.1:5678/v1",
    credential: () => "fixture",
    fetch: async (url) =>
      String(url).includes("/model-schema")
        ? Response.json({ model: "x", operation: "image_generation" })
        : Response.json({ error: { code } }, { status }),
  });
  await expect(remote.generate("image", "x", {}, "key-1")).rejects.toMatchObject({
    code, indeterminate, retryable: true,
  });
});

it("retains indeterminate billing results without silently resubmitting", async () => {
  const calls = vi.fn<typeof fetch>(async (url) => {
    if (String(url).includes("/model-schema"))
      return Response.json({ model: "x", operation: "image_generation" });
    throw Error("network disconnected");
  });
  const r = createApimartRemote({
    gateway: "http://127.0.0.1:5678/v1",
    credential: () => "fixture",
    fetch: calls,
  });
  await expect(r.generate("image", "x", {}, "key-1")).rejects.toMatchObject({
    code: "request_outcome_unknown",
    indeterminate: true,
  });
  expect(calls.mock.calls.filter(([u]) => String(u).endsWith("/images/generations"))).toHaveLength(
    1,
  );
});

it("refuses private or credential-bearing download redirects before another request", async () => {
  for (const location of [
    "https://127.0.0.1/",
    "https://secret@example.org/a",
    "http://cdn.example.org/a",
  ]) {
    const request = vi.fn(
      async () => new MediaResponse(null, { status: 302, headers: { location } }),
    );
    await expect(
      mediaResponse("https://cdn.example.org/signed?opaque=test", request),
    ).rejects.toThrow("公开");
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it("opens an anonymous public-IP tunnel without sending a signed URL to the proxy", async () => {
  const server = createServer();
  const seen: { path: string | undefined; headers: Record<string, unknown> }[] = [];
  server.on("connect", (request, socket) => {
    seen.push({ path: request.url, headers: request.headers });
    socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") throw Error("missing test port");
  try {
    await expect(
      throughProxy(
        new URL("https://1.1.1.1/secret-path?signature=private"),
        "http://127.0.0.1:" + address.port,
        AbortSignal.timeout(3000),
      ),
    ).rejects.toThrow();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.path).toBe("1.1.1.1:443");
    expect(seen[0]?.headers.authorization).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain("private");
    await expect(
      throughProxy(
        new URL("https://127.0.0.1/private"),
        "http://127.0.0.1:" + address.port,
        AbortSignal.timeout(3000),
      ),
    ).rejects.toThrow("公网");
    expect(seen).toHaveLength(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
