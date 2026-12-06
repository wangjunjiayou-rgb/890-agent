import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import releases from "../apps/server/src/provider/codexRuntimeReleases.json" with { type: "json" };

// Only the build or development machine downloads an engine. The installed desktop runs its own copy.
const root = path.resolve(import.meta.dirname, "..");
const [platform = process.platform, arch = process.arch, stage] = process.argv.slice(2);
const target = platform + "-" + arch;
const pinned = Object.hasOwn(releases, target) ? releases[target] : undefined;
if (!pinned) throw new Error("Unsupported desktop engine target: " + target);
const cache = path.join(root, ".generated", "agent890-codex");
const destination = stage ?? path.join(root, ".generated", "agent890-engine");
const installed = path.join(destination, target);
const binary = platform === "win32" ? "bin/codex.exe" : "bin/codex";

async function ready() {
  try {
    await access(path.join(installed, binary));
    return (await readFile(path.join(installed, ".archive-sha256"), "utf8")) === pinned.sha256;
  } catch { return false; }
}

async function checksum(file) {
  const digest = createHash("sha256");
  for await (const data of createReadStream(file)) digest.update(data);
  return digest.digest("hex");
}

async function prepare() {
  if (await ready()) return;
  await mkdir(cache, { recursive: true });
  await mkdir(destination, { recursive: true });
  const work = await mkdtemp(path.join(destination, ".prepare-"));
  const archive = path.join(cache, pinned.sha256 + ".tar.gz");
  const unpacked = path.join(work, target);
  try {
    if ((await checksum(archive).catch(() => "")) !== pinned.sha256) {
      const download = path.join(work, "download.tar.gz");
      execFileSync(process.platform === "win32" ? "curl.exe" : "curl", [
        "--fail", "--location", "--silent", "--show-error", "--retry", "2",
        "--proto", "=https", "--proto-redir", "=https", "--output", download, pinned.url,
      ], { stdio: "inherit" });
      if (await checksum(download) !== pinned.sha256) throw new Error("Engine checksum mismatch");
      await copyFile(download, archive);
    }
    await mkdir(unpacked);
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xzf", archive, "-C", unpacked]);
    const manifest = JSON.parse(await readFile(path.join(unpacked, "codex-package.json"), "utf8"));
    if (manifest.version !== pinned.version || manifest.target !== pinned.target || manifest.entrypoint !== binary) {
      throw new Error("Engine manifest does not match the selected platform");
    }
    await access(path.join(unpacked, binary));
    for (const name of ["LICENSE", "NOTICE"]) {
      await copyFile(path.join(root, "packaging", "codex-runtime", name), path.join(unpacked, name));
    }
    await writeFile(path.join(unpacked, ".archive-sha256"), pinned.sha256);
    if (await ready()) return;
    // During upgrades retain the previous tree until the replacement is verified.
    const old = path.join(work, "previous");
    let hadPrevious = false;
    try { await rename(installed, old); hadPrevious = true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    try { await rename(unpacked, installed); }
    catch (error) {
      if (hadPrevious) await rename(old, installed);
      if (!(await ready())) throw error;
    }
    console.log("Desktop engine ready:", target, pinned.version);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

await prepare();
await copyFile(path.join(root,"apps","desktop","resources","connector-cli.cjs"),path.join(destination,"connector-cli.cjs"));
if (target === "win32-x64" || target === "darwin-x64" || target === "darwin-arm64") {
  const {prepareConnectors}=await import("./prepare-domestic-connectors.mjs");
  await prepareConnectors(root,destination,target);
}
await copyFile(path.join(root,"apps","desktop","resources","domestic-connectors.cjs"),path.join(destination,"domestic-connectors.cjs"));
await copyFile(path.join(root, "apps", "desktop", "resources", "doudian.cjs"), path.join(destination, "doudian.cjs"));
