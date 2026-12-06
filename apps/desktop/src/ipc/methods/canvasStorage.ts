// @effect-diagnostics nodeBuiltinImport:off -- file hashes are streamed and native statfs checks the selected volume.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, statfs, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

type Location = { root: string; id: string };
const marker = ".890-canvas-id";
const cacheDirs = ["用户数据/缓存/预览", "用户数据/缓存/文档解析", "临时文件"];

function inside(root: string, file: string) {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

export async function readCanvasLocation(state: string): Promise<Location | null> {
  let value: string;
  try {
    value = await readFile(join(state, "canvas-storage.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const loc: Location = JSON.parse(value);
  if (!isAbsolute(loc.root) || await readFile(join(loc.root, marker), "utf8").catch(() => "") !== loc.id || !loc.id) {
    throw new Error("画布所在磁盘不可用，请重新连接后再打开。");
  }
  return loc;
}

async function saveLocation(state: string, loc: Location) {
  await mkdir(state, { recursive: true });
  const tmp = join(state, "canvas-storage-" + randomUUID() + ".tmp");
  await writeFile(tmp, JSON.stringify(loc), { flag: "wx" });
  await rename(tmp, join(state, "canvas-storage.json"));
}

async function* files(root: string): AsyncGenerator<string> {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
    else throw new Error("画布目录包含链接或特殊文件，请先检查存储目录。");
  }
}

async function digest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function canvasUsage(root: string) {
  let projects = 0;
  let cache = 0;
  for await (const file of files(root)) {
    if (file === join(root, marker)) continue;
    const size = (await lstat(file)).size;
    if (cacheDirs.some((dir) => inside(join(root, dir), file))) cache += size;
    else projects += size;
  }
  const volume = await statfs(root);
  return { projects, cache, free: volume.bavail * volume.bsize };
}

// Caller serializes storage changes and waits for the canvas service to stop before changing volumes.
export async function selectCanvasLocation(state: string, parent: string) {
  const previous = await readCanvasLocation(state);
  const directory = await realpath(parent);
  const root = join(directory, "890画布");
  if (previous?.root === root) return previous;
  if (previous && (inside(previous.root, root) || inside(root, previous.root))) {
    throw new Error("新旧画布目录不能互相包含。");
  }
  const info = await lstat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (info) throw new Error("目标位置已有「890画布」文件夹，请选择另一个文件夹。");
  if (previous) {
    const usage = await canvasUsage(previous.root);
    const volume = await statfs(directory);
    if (volume.bavail * volume.bsize < usage.projects + usage.cache) throw new Error("目标磁盘空间不足。");
  }
  const stage = await mkdtemp(join(directory, ".890迁移-"));
  const location = { root, id: randomUUID() };
  try {
    if (previous) {
      for await (const source of files(previous.root)) {
        if (source === join(previous.root, marker)) continue;
        const dest = join(stage, relative(previous.root, source));
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(source, dest);
        if (await digest(source) !== await digest(dest)) throw new Error("复制校验失败，仍在使用原目录。");
      }
    }
    await writeFile(join(stage, marker), location.id, { flag: "wx" });
    await rename(stage, root);
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
  await saveLocation(state, location);
  return location;
}

export async function clearCanvasCache(root: string) {
  for (const dir of cacheDirs) {
    const path = join(root, dir);
    const actual = await realpath(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!actual) continue;
    if (!inside(root, actual) || relative(root, actual) !== relative(root, path)) throw new Error("缓存目录不在画布存储位置。");
    for await (const file of files(actual)) await unlink(file);
  }
}

