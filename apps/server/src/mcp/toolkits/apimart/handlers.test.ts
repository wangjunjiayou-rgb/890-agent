import { ChatImageAttachment } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import { mediaUpdate, prepareMediaInput, referenceName } from "./handlers.ts";

describe("APIMart media chat", () => {
  it("resolves references from the newest image-bearing user message after a follow-up", () => {
    const attachment = (id: string, name: string) =>
      Schema.decodeSync(ChatImageAttachment)({
        type: "image",
        id,
        name,
        mimeType: "image/png",
        sizeBytes: 1,
      });
    const messages = [
      { role: "user", attachments: [attachment("image-old", "one.png")] },
      {
        role: "user",
        attachments: [attachment("image-first", "one.png"), attachment("image-last", "two.png")],
      },
      { role: "assistant", attachments: [attachment("unrelated", "one.png")] },
      { role: "user", attachments: [] },
    ];
    expect(referenceName("@1", messages)).toBe("image-first");
    expect(referenceName("@2", messages)).toBe("image-last");
    expect(referenceName("one.png", messages)).toBe("image-first");
    expect(() => referenceName("@3", messages)).toThrow();
  });

  it("keeps first/last frames and documented external asset references in their original roles", async () => {
    const result = await prepareMediaInput(
      {
        prompt: "animate",
        image_with_roles: [
          { url: "@1", role: "first_frame" },
          { url: "@2", role: "last_frame" },
        ],
        mask_url: "mask.png",
        image_urls: ["asset://reference", "https://cdn.test/ref.png"],
      },
      async (ref) => "https://uploads.test/" + encodeURIComponent(ref),
    );
    expect(result).toEqual({
      prompt: "animate",
      image_with_roles: [
        { url: "https://uploads.test/%401", role: "first_frame" },
        { url: "https://uploads.test/%402", role: "last_frame" },
      ],
      mask_url: "https://uploads.test/mask.png",
      image_urls: ["asset://reference", "https://cdn.test/ref.png"],
    });
  });

  it("downloads generated files only and never treats an input as an output", () => {
    expect(
      mediaUpdate({
        id: "task",
        status: "completed",
        input: { image_urls: ["https://cdn.test/source.png"] },
        result: { images: [{ url: ["https://cdn.test/output.png"] }] },
      }),
    ).toEqual({ taskId: "task", status: "completed", urls: ["https://cdn.test/output.png"] });
    expect(
      mediaUpdate({
        id: "task",
        status: "completed",
        result: { metadata: { source: "https://cdn.test/source.png" } },
      }).status,
    ).toBe("failed");
    expect(
      mediaUpdate({ task_id: "task", status: "processing", next_poll_after_seconds: 7 }),
    ).toEqual({ status: "pending", taskId: "task", nextPollAfterSeconds: 7 });
  });
});
