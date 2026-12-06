import { describe, expect, it } from "@effect/vitest";

import { extractToolActivityPresentation } from "./toolPresentation.ts";

describe("extractToolActivityPresentation", () => {
  it("recovers computer-use presentation for retained calls without result metadata", () => {
    const item = {
      type: "dynamic_tool",
      toolName: "js",
      input: { code: "await sky.get_app_state(app);" },
    };
    expect(extractToolActivityPresentation(item)).toEqual({
      toolSurface: "computer",
      toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
    });
    expect(extractToolActivityPresentation({ ...item, toolSurface: "browser" })).toEqual({
      toolSurface: "browser",
    });
    expect(
      extractToolActivityPresentation({ ...item, input: { code: "await fs.readFile(path);" } }),
    ).toEqual({});
  });

  it("replaces a failed Sky call's generic node REPL source", () => {
    const source = { key: "mcp:node_repl", name: "node repl", kind: "integration" };
    const item = {
      type: "dynamic_tool",
      toolName: "node_repl.js",
      title: "js",
      status: "failed",
      toolSource: source,
      input: {
        title: "Restrict the breakpoint to Git actions",
        code: "await sky.type_text({app:'890 Agent (Nightly)',text:'debug(ga.run)'});",
      },
    };
    expect(extractToolActivityPresentation(item)).toEqual({
      toolSurface: "computer",
      toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
    });
    expect(
      extractToolActivityPresentation({
        ...item,
        input: { code: "await fetch('http://127.0.0.1/json/list');" },
      }),
    ).toEqual({ toolSource: source });
  });

  it("retains valid image paths independently of redacted output", () => {
    expect(
      extractToolActivityPresentation({ viewedImagePath: " /workspace/reference.webp " }),
    ).toEqual({ viewedImagePath: "/workspace/reference.webp" });
    for (const viewedImagePath of [
      "/workspace/README.md",
      "/workspace/a.png\nother",
      "x".repeat(4097) + ".png",
    ])
      expect(extractToolActivityPresentation({ viewedImagePath })).toEqual({});
  });

  it("does not infer presentation from provider-specific payload data", () => {
    expect(
      extractToolActivityPresentation({
        data: {
          item: {
            arguments: { code: 'await sky.click({ app: "Finder" })' },
            result: {
              _meta: {
                "codex/toolSurface": {
                  kind: "computerUse",
                  app: { kind: "displayName", displayName: "Finder" },
                },
              },
            },
          },
        },
      }),
    ).toEqual({});
  });
});
it("names the APIMart model on a completed 890 media task from the persisted MCP envelope", () => {
  const payload = {
    type: "dynamic_tool",
    toolName: "t3-code-direct.apimart_task",
    toolSource: { key: "mcp:t3-code-direct", name: "t3 code direct", kind: "integration" },
    output: [
      {
        type: "text",
        text: JSON.stringify({
          taskId: "task",
          kind: "video",
          model: "seedance-2-5-flash",
          status: "completed",
        }),
      },
    ],
  };
  expect(extractToolActivityPresentation(payload).toolSource?.name).toBe(
    "视频生成 · seedance-2-5-flash",
  );
  expect(
    extractToolActivityPresentation({ ...payload, toolName: "other.apimart_task" }).toolSource
      ?.name,
  ).toBe("t3 code direct");
  expect(
    extractToolActivityPresentation({
      ...payload,
      toolName: "t3-code-direct.apimart_models",
      output: undefined,
    }).toolSource?.name,
  ).toBe("查询模型");
});
