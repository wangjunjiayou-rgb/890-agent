import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assembleReleaseNotes } from "./generate-release-notes.ts";
import { parseUpdateManifest } from "./lib/update-manifest.ts";

export function attachReleaseNotes(manifest: string, version: string, markdown: string): string {
  const feed = parseUpdateManifest(manifest, "latest.yml", "Windows");
  if (feed.version !== version) throw new Error(`Expected ${version}, found ${feed.version}.`);
  const lines = markdown.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const items = lines.filter((line) => !/^#{1,6}\s/.test(line))
    .map((line) => line.replace(/^(?:[-*]|\d+[.)])\s+/, ""));
  if (!items.length) throw new Error("release-notes.md has no update items.");
  const summary = items.map((item) => `- ${item}`).join("\n");
  const body = assembleReleaseNotes("", summary, markdown);
  const base = manifest.replace(/^releaseNotes:.*(?:\r?\n|$)/gm, "").trimEnd();
  return `${base}\nreleaseNotes: ${JSON.stringify(body)}\n`;
}

if (import.meta.main) {
  const [directory, version] = process.argv.slice(2);
  if (!directory || !version) throw new Error("Expected a candidate directory and version.");
  const file = join(directory, "latest.yml");
  const manifest = await readFile(file, "utf8");
  const markdown = await readFile(join(directory, "release-notes.md"), "utf8");
  const prepared = attachReleaseNotes(manifest, version, markdown);
  if (prepared !== manifest) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, prepared, "utf8");
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
