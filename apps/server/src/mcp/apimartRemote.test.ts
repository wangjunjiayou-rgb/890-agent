import { describe, expect, it, vi } from "vite-plus/test";
import { createApimartRemote } from "./apimartRemote.ts";

type Request = { id?: number; method: string; params: Record<string, unknown> };
function mockRemote(onTool: (name: string, args: Record<string, unknown>) => unknown) {
  const requests: Request[] = [];
  const dispatch: typeof fetch = async (_url, options) => {
    const call = JSON.parse(String(options?.body)) as Request;
    requests.push(call);
    expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer secret-test-token");
    expect(options?.redirect).toBe("error");
    if (call.method === "notifications/initialized") return new Response(null, { status: 202 });
    const result =
      call.method === "initialize"
        ? { protocolVersion: "2025-03-26" }
        : onTool(String(call.params.name), call.params.arguments as Record<string, unknown>);
    return Response.json({ jsonrpc: "2.0", id: call.id, result });
  };
  return {
    remote: createApimartRemote({ fetch: dispatch, credential: () => "secret-test-token" }),
    requests,
  };
}

describe("APIMart MCP", () => {
  it("initializes once and passes the exact model, input and durable idempotency key", async () => {
    const { remote, requests } = mockRemote((name, args) => {
      if (name === "generate_image") {
        expect(args).toEqual({
          model: "gpt-image-2.6-ext",
          input: { prompt: "test" },
          idempotency_key: "key-X",
        });
        return { structuredContent: { kind: "task", task_id: "id-X" } };
      }
      expect(args).toEqual({ task_id: "id-X", language: "zh" });
      return { content: [{ type: "text", text: '{"status":"completed"}' }] };
    });
    expect(
      await remote.generate("image", "gpt-image-2.6-ext", { prompt: "test" }, "key-X"),
    ).toMatchObject({ task_id: "id-X" });
    expect(await remote.task("id-X")).toMatchObject({ status: "completed" });
    expect(requests.map(({ method }) => method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "tools/call",
    ]);
  });

  it("redacts credentials in errors and preserves upstream retry guidance", async () => {
    const { remote } = mockRemote(() => ({
      isError: true,
      structuredContent: {
        error: {
          code: "slow_down",
          message: "secret-test-token",
          retryable: true,
          retry_after_seconds: 5,
          indeterminate: false,
        },
      },
    }));
    await expect(remote.generate("video", "video-x", {}, "same")).rejects.toMatchObject({
      message: "[redacted]",
      code: "slow_down",
      retryable: true,
      indeterminate: false,
      retryAfterSeconds: 5,
    });
  });

  it("marks a lost billing response as indeterminate without retrying", async () => {
    const { remote, requests } = mockRemote(() => {
      throw new Error("network disconnect");
    });
    await expect(remote.generate("video", "video-x", {}, "same")).rejects.toMatchObject({
      indeterminate: true,
      code: "request_outcome_unknown",
    });
    expect(requests.filter(({ method }) => method === "tools/call")).toHaveLength(1);
  });

  it("requests fallback model docs anonymously and reads an SSE tools result", async () => {
    const credential = "dummy-credential";
    const fn = vi.fn<typeof fetch>(async (url, options) => {
      if (String(url).startsWith("https://docs.apimart.ai/")) {
        expect(new Headers(options?.headers).has("Authorization")).toBe(false);
        return new Response("# seedance-2-5-flash");
      }
      const call = JSON.parse(String(options?.body)) as Request;
      if (call.method === "notifications/initialized") return new Response(null, { status: 202 });
      const result =
        call.method === "initialize"
          ? { protocolVersion: "2025-03-26" }
          : {
              isError: true,
              structuredContent: { error: { code: "model_documentation_not_configured" } },
            };
      const envelope = JSON.stringify({ id: call.id, jsonrpc: "2.0", result });
      return new Response(": heartbeat\r\n\r\nevent: message\r\ndata: " + envelope + "\r\n\r\n", {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const remote = createApimartRemote({ credential: () => credential, fetch: fn });
    expect(await remote.modelDocs("seedance-2-5-flash")).toMatchObject({
      model: "seedance-2-5-flash",
      markdown: "# seedance-2-5-flash",
    });
  });
});
