// @effect-diagnostics nodeBuiltinImport:off -- The pack installer verifies Ed25519 signatures and performs same-volume atomic activation using Node.
// @effect-diagnostics globalFetch:off -- Consume the bounded byte stream with a native reader and expose download progress to Electron.
// @effect-diagnostics globalDate:off -- Wall-clock time only bounds the process-local catalog cache.
import * as fs from "node:fs/promises";
import path from "node:path";
import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { domesticSkillIds, type DomesticSkillId } from "@t3tools/contracts";

export const skillFeed = "https://890agent.com/updates/desktop/beta/skills-v1/";
const publicKey = createPublicKey({
  format: "der",
  type: "spki",
  key: Buffer.from("MCowBQYDK2VwAyEANr+Pym8qEVdVqpw87hyCrnm2Htu28GaJn0033H+a7jg=", "base64"),
});
interface Entry {
  version: string;
  sha256: string;
  size: number;
}
type Manifest = Record<DomesticSkillId, Entry>;
export function decodeCatalog(text: string): Manifest {
  const { body, signature } = JSON.parse(text);
  if (
    typeof body !== "string" ||
    !verify(null, Buffer.from(body), publicKey, Buffer.from(signature, "base64"))
  )
    throw Error("技能目录签名无效");
  const { schema, skills } = JSON.parse(body);
  if (schema !== 1) throw Error("请更新测试版后再安装技能");
  for (const id of domesticSkillIds) {
    const e = skills[id];
    if (
      !e ||
      !/^\d+\.\d+\.\d+$/.test(e.version) ||
      !/^[a-f0-9]{64}$/.test(e.sha256) ||
      !Number.isSafeInteger(e.size) ||
      e.size <= 0 ||
      e.size > 64 * 1024 * 1024
    )
      throw Error("技能目录无效");
  }
  return skills;
}
export function unpackSkill(bytes: Buffer, entry: Entry) {
  if (
    bytes.length !== entry.size ||
    createHash("sha256").update(bytes).digest("hex") !== entry.sha256
  )
    throw Error("技能包校验失败，请重试");
  const files: Record<string, string> = JSON.parse(
    gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }).toString(),
  );
  if (!files["SKILL.md"]) throw Error("技能包缺少说明");
  for (const [key, val] of Object.entries(files)) {
    if (
      typeof val !== "string" ||
      !key.split("/").every((s) => /^[a-z0-9_@-][a-z0-9._@-]*$/i.test(s) && !s.endsWith("."))
    )
      throw Error("无效的技能文件");
  }
  return files;
}
const progress = new Map<string, number>();
let lastCatalog: { time: number; data: Manifest } | undefined;
async function catalog() {
  if (lastCatalog && Date.now() - lastCatalog.time < 60000) return lastCatalog.data;
  const r = await fetch(skillFeed + "catalog.json", {
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    cache: "no-store",
  });
  if (!r.ok) throw Error("暂时无法读取国内技能目录");
  const data = decodeCatalog(await r.text());
  lastCatalog = { time: Date.now(), data };
  return data;
}
const rootFor = (dir: string, id: string) => path.join(dir, id);
export async function active(dir: string, id: DomesticSkillId): Promise<Entry | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(rootFor(dir, id), "active.json"), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
// Snapshot the pre-existing profile once, before a new installation starts its first chat.
export async function initializeSkillProfile(
  dir: string,
  startedAt = Date.now() - process.uptime() * 1000,
) {
  const marker = path.join(dir, "profile-v1");
  if (await fs.stat(marker).catch(() => null)) return;
  const previous = await Promise.all(
    ["settings.json", "statev2.sqlite", "client-settings.json"].map((name) =>
      fs.stat(path.join(path.dirname(dir), name)).catch(() => null),
    ),
  );
  await fs.mkdir(dir, { recursive: true });
  try {
    await fs.writeFile(
      marker,
      previous.some((s) => s && s.birthtimeMs > 0 && s.birthtimeMs < startedAt) ? "legacy" : "new",
      { flag: "wx" },
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
}
export async function legacyVideo(dir: string) {
  const profile = await fs.readFile(path.join(dir, "profile-v1"), "utf8").catch(() => null);
  return (
    profile === "legacy" && !(await fs.stat(path.join(dir, "video-removed")).catch(() => null))
  );
}
export async function listSkills(dir: string, checkUpdates: boolean) {
  if (checkUpdates) await catalog().catch(() => undefined);
  const legacy = await legacyVideo(dir);
  return Promise.all(
    domesticSkillIds.map(async (id) => {
      const entry = await active(dir, id);
      return {
        id,
        installed: entry?.version ?? (id === "video" && legacy ? "旧版" : ""),
        latest: lastCatalog?.data[id]?.version ?? "",
        progress: progress.get(rootFor(dir, id)) ?? -1,
        ...(entry && id !== "video" ? { instructionPath: path.join(dir, id, entry.sha256, "SKILL.md") } : {}),
      };
    }),
  );
}
export async function changeSkill(dir: string, id: DomesticSkillId, action: "install" | "remove") {
  const root = rootFor(dir, id);
  if (progress.has(root)) throw Error("技能正在处理，请稍候");
  progress.set(root, 0);
  try {
    if (action === "remove") {
      if (id === "video") {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, "video-removed"), "");
      }
      await fs.rm(root, { recursive: true, force: true });
      return;
    }
    const entry = (await catalog())[id];
    if ((await active(dir, id))?.sha256 === entry.sha256) return;
    const r = await fetch(skillFeed + entry.sha256 + ".gz", {
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    });
    if (!r.ok || !r.body) throw Error("国内技能包下载失败，请重试");
    let size = 0;
    const chunks: Buffer[] = [];
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > entry.size) throw Error("技能包大小不符");
        chunks.push(Buffer.from(value));
        progress.set(root, Math.min(99, Math.floor((size * 100) / entry.size)));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    const files = unpackSkill(Buffer.concat(chunks), entry);
    await fs.mkdir(root, { recursive: true });
    const staging = await fs.mkdtemp(path.join(root, ".stage-"));
    const pointer = path.join(root, ".active-" + randomUUID());
    try {
      for (const [name, data] of Object.entries(files)) {
        const dest = path.join(staging, name);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, data);
      }
      if (files["tool.cjs"] && id !== "video") {
        const exe = process.execPath.replaceAll("%", "%%");
        await fs.writeFile(
          path.join(staging, "run.cmd"),
          '@echo off\r\nchcp 65001 >nul\r\nsetlocal DisableDelayedExpansion\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"' +
            exe +
            '" "%~dp0tool.cjs" %*\r\nexit /b %errorlevel%\r\n',
        );
      }
      const versionDir = path.join(root, entry.sha256);
      try {
        await fs.rename(staging, versionDir);
      } catch (e) {
        if (
          !["EEXIST", "ENOTEMPTY", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "") ||
          !(await fs.stat(path.join(versionDir, "SKILL.md")).catch(() => null))?.isFile()
        )
          throw e;
      }
      await fs.writeFile(pointer, JSON.stringify(entry));
      await fs.rename(pointer, path.join(root, "active.json"));
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
      await fs.rm(pointer, { force: true });
    }
  } finally {
    progress.delete(root);
  }
}
