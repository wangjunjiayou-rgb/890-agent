// @effect-diagnostics nodeBuiltinImport:off -- Exercise the native package format and on-disk profile migration.
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import {
  decodeCatalog,
  unpackSkill,
  initializeSkillProfile,
  legacyVideo,
  changeSkill,
} from "./skillStore.ts";
const pack = (files: Record<string, string>) => {
  const bytes = gzipSync(JSON.stringify(files));
  return {
    bytes,
    entry: {
      size: bytes.length,
      version: "1.0.0",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  };
};
it("rejects modified catalogs before installing", () => {
  expect(() => decodeCatalog(JSON.stringify({ body: "{}", signature: "AAAA" }))).toThrow("签名");
});
it("rejects incomplete packs and paths outside the skill", () => {
  const { bytes, entry } = pack({ "SKILL.md": "# test" });
  expect(unpackSkill(bytes, entry)["SKILL.md"]).toBe("# test");
  expect(() => unpackSkill(bytes.subarray(1), entry)).toThrow("校验");
  const bad = pack({ "SKILL.md": "test", "../file": "x" });
  expect(() => unpackSkill(bad.bytes, bad.entry)).toThrow("文件");
});

it("migrates an existing profile once and respects an explicit video uninstall", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "890-skills-migration-"));
  try {
    const fresh = path.join(root, "new", "domestic-skills");
    await initializeSkillProfile(fresh);
    await fs.writeFile(path.join(root, "new", "settings.json"), "{}");
    await initializeSkillProfile(fresh, Number.MAX_SAFE_INTEGER);
    expect(await legacyVideo(fresh)).toBe(false);
    await fs.writeFile(path.join(root, "settings.json"), "{}");
    const existing = path.join(root, "domestic-skills");
    await initializeSkillProfile(existing, Number.MAX_SAFE_INTEGER);
    expect(await legacyVideo(existing)).toBe(true);
    await changeSkill(existing, "video", "remove");
    expect(await legacyVideo(existing)).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
