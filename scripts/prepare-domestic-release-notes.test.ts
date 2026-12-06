import { assert, it } from "@effect/vitest";

import { attachReleaseNotes } from "./prepare-domestic-release-notes.ts";
import { parseUpdateManifest, serializeUpdateManifest } from "./lib/update-manifest.ts";

const manifest = [
  "version: 1.2.3",
  "files:",
  "  - url: app.exe",
  "    sha512: example",
  "    size: 123",
  "releaseDate: '2026-12-06T10:30:00.000Z'",
  "",
].join("\n");

it("keeps the authored release body across repeated preparations and manifest merging", () => {
  const text = "- 第一项：更新说明\n- 第二项：支持中文和 \"引号\"";
  const prepared = attachReleaseNotes(manifest, "1.2.3", text);
  const parsed = parseUpdateManifest(prepared, "latest.yml", "Windows");
  assert.equal(attachReleaseNotes(prepared, "1.2.3", text), prepared);
  assert.equal(parsed.releaseDate, "2026-12-06T10:30:00.000Z");
  assert.ok(String(parsed.extras.releaseNotes).startsWith(text + "\n\n<details>"));
  const merged = serializeUpdateManifest(parsed, { platformLabel: "Windows" });
  assert.deepEqual(parseUpdateManifest(merged, "latest.yml", "Windows"), parsed);
  assert.throws(() => attachReleaseNotes(manifest, "1.2.4", text));
  assert.throws(() => attachReleaseNotes(manifest, "1.2.3", "  "));
});
