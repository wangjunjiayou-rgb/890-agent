// @effect-diagnostics nodeBuiltinImport:off - exercises real files across receipt database reopens.
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createAttachmentId } from "../attachmentStore.ts";
import {
  getMediaTask,
  listMediaTasks,
  resolveMediaReference,
  runMediaTask,
  type MediaScope,
} from "./apimartMediaStore.ts";

const { fetchMedia } = vi.hoisted(() => ({ fetchMedia: vi.fn() }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<typeof import("undici")>()),
  fetch: fetchMedia,
}));
let temp: string;
let scope: MediaScope;
const request = {
  kind: "image" as const,
  model: "gpt-image-2.6-ext",
  runId: "turn-1",
  input: { prompt: "test" },
};
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/y3QAAAAASUVORK5CYII=",
  "base64",
);
beforeEach(async () => {
  fetchMedia.mockReset();
  temp = await fs.mkdtemp(path.join(os.tmpdir(), "890-media-store-"));
  scope = {
    threadId: "this-thread",
    attachmentsDir: path.join(temp, "attachments"),
    stateDir: path.join(temp, "state"),
    cwd: path.join(temp, "work"),
  };
  await Promise.all([fs.mkdir(scope.cwd), fs.mkdir(scope.attachmentsDir)]);
});
afterEach(async () => {
  await fs.rm(temp, { recursive: true, force: true });
});

it("coalesces duplicate generation, resumes the remote id, and saves actual local media with a preview", async () => {
  const submit = vi.fn(async () => ({ status: "pending" as const, taskId: "remote/id" }));
  await Promise.all([runMediaTask(scope, request, submit), runMediaTask(scope, request, submit)]);
  expect(submit).toHaveBeenCalledTimes(1);
  const restored = await listMediaTasks({ ...scope });
  expect(restored.map((r) => r.taskId)).toEqual(["remote/id"]);
  const poll = vi.fn(async () => ({
    status: "completed" as const,
    urls: ["https://cdn.example.com/result"],
  }));
  fetchMedia.mockResolvedValueOnce(new Response(png));
  const result = await getMediaTask(scope, "remote/id", poll);
  expect(result.status).toBe("completed");
  expect(await fs.readFile(result.outputs[0]!.path)).toEqual(png);
  expect(result.outputs[0]!.markdown).toContain("![生成的图片](./890-media/");
  expect(result.outputs[0]!.markdown).not.toContain("APIMart");
  expect(await getMediaTask(scope, "remote/id", poll)).toEqual(result);
  expect((await runMediaTask(scope, request, submit)).outputs).toEqual(result.outputs);
  expect(poll).toHaveBeenCalledTimes(1);
});

it("retries an uncertain submission with the exact prepared payload and original key", async () => {
  let originalKey = "";
  const prepared = { image_urls: ["https://cdn.example.com/original-ref"] };
  const first = await runMediaTask(scope, request, async (key, prior, save) => {
    expect(prior).toBeUndefined();
    originalKey = key;
    await save(prepared);
    throw new Error("unconfirmed");
  });
  expect(first.status).toBe("pending");
  await runMediaTask(scope, request, async (key, prior) => {
    expect(key).toBe(originalKey);
    expect(prior).toEqual(prepared);
    return { status: "pending", taskId: "new" };
  });
  const other = { ...scope, threadId: "different-thread" };
  expect(await listMediaTasks(other)).toEqual([]);
  await expect(getMediaTask(other, "new", vi.fn())).rejects.toThrow();
});

it("keeps a completed remote task resumable after a download error", async () => {
  const video = { ...request, kind: "video" as const, model: "seedance-2-5-flash" };
  const submit = vi.fn(async () => ({
    status: "completed" as const,
    taskId: "video-id",
    urls: ["https://cdn.example.com/video"],
  }));
  fetchMedia.mockRejectedValueOnce(new Error("temporary"));
  expect((await runMediaTask(scope, video, submit)).status).toBe("pending");
  fetchMedia.mockResolvedValueOnce(new Response(Buffer.from("\x00\x00\x00\x18ftypisomFILE")));
  const res = await getMediaTask(scope, "video-id", vi.fn());
  expect(res.outputs[0]!.markdown).toMatch(/!\[生成的视频\].*\.mp4\)/);
  expect(submit).toHaveBeenCalledTimes(1);
});

it("accepts workspace references and the current thread's attachments only", async () => {
  const own = createAttachmentId(scope.threadId, "png")!;
  const foreign = createAttachmentId("other", "png")!;
  for (const id of [own, foreign])
    await fs.writeFile(path.join(scope.attachmentsDir, id + ".png"), png);
  await fs.writeFile(path.join(scope.cwd, "reference.png"), png);
  expect(await resolveMediaReference(scope, own)).toBe(
    await fs.realpath(path.join(scope.attachmentsDir, own + ".png")),
  );
  expect(await resolveMediaReference(scope, "reference.png")).toBe(
    await fs.realpath(path.join(scope.cwd, "reference.png")),
  );
  await expect(
    resolveMediaReference(scope, path.join(scope.attachmentsDir, foreign + ".png")),
  ).rejects.toThrow();
  await expect(resolveMediaReference(scope, "../../missing/other.png")).rejects.toThrow();
});

it("does not follow redirects to private media URLs or carry credentials to the download host", async () => {
  fetchMedia.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/sensitive" } }),
  );
  const result = await runMediaTask(scope, request, async () => ({
    status: "completed",
    taskId: "known",
    urls: ["https://cdn.example.com/signed-file"],
  }));
  expect(result.status).toBe("pending");
  expect(fetchMedia).toHaveBeenCalledTimes(1);
  expect(fetchMedia.mock.calls[0]?.[1]).toMatchObject({ credentials: "omit", redirect: "manual" });
  expect(fetchMedia.mock.calls[0]?.[1]?.headers).toBeUndefined();
  expect(await fs.readdir(path.join(scope.cwd, "890-media"))).toEqual([]);
});

it("recovers an unacknowledged submit from its receipt in a later turn only on explicit retry", async () => {
  const payload = { prompt: "original" };
  let storedKey = "";
  const result = await runMediaTask(scope, request, async (key, _previous, prepare) => {
    storedKey = key;
    await prepare(payload);
    throw new Error("connection lost");
  });
  const poll = vi.fn();
  expect((await getMediaTask(scope, result.taskId, poll)).status).toBe("pending");
  expect(poll).not.toHaveBeenCalled();
  const restore = vi.fn(async () => ({ status: "pending" as const, taskId: "recovered" }));
  expect((await getMediaTask(scope, result.taskId, poll, restore)).taskId).toBe("recovered");
  expect(restore).toHaveBeenCalledWith("image", request.model, payload, storedKey);
});
