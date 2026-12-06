import { app, BrowserWindow, dialog, session } from "electron";
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Electron owns the window and its stdio child beyond one IPC invocation.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Environment from "../../app/DesktopEnvironment.ts";
import { canvasUsage, clearCanvasCache, readCanvasLocation, selectCanvasLocation } from "./canvasStorage.ts";
import { openApimartGateway, readApimartKey } from "./apimartGateway.ts";
import { listSkills } from "./skillStore.ts";
import { domesticSkills } from "@t3tools/contracts";

let active: BrowserWindow | undefined;
let changing = false;
let serviceRunning = false;

async function choose(state: string) {
  const selected = await dialog.showOpenDialog({
    title: "选择画布素材和作品的存储位置", defaultPath: app.getPath("documents"),
    properties: ["openDirectory", "createDirectory"],
  });
  return selected.canceled || !selected.filePaths[0] ? null : selectCanvasLocation(state, selected.filePaths[0]);
}

async function settings(state: string) {
  const location = await readCanvasLocation(state);
  if (!location) { await choose(state); return; }
  const usage = await canvasUsage(location.root);
  const mb = (value: number) => (value / 1048576).toLocaleString("zh-CN", {maximumFractionDigits: 1}) + " MB";
  const {response} = await dialog.showMessageBox({
    type: "info", title: "画布素材存储", message: location.root,
    detail: ["项目与作品 " + mb(usage.projects), "可清理缓存 " + mb(usage.cache), "磁盘可用 " + mb(usage.free)].join("\n"),
    buttons: ["完成", "更换存储位置", "清理缓存"], defaultId: 0, cancelId: 0,
  });
  if (response === 0) return;
  if (serviceRunning) throw new Error("请先保存作品并关闭画布窗口。");
  if (response === 1) await choose(state);
  else await clearCanvasCache(location.root);
}

async function openCanvas(state: string, resources: string, engineResources: string) {
  if (active && !active.isDestroyed()) { active.focus(); return; }
  if (serviceRunning) throw new Error("正在保存上一次画布会话，请稍后重试。");
  const loc = await readCanvasLocation(state) ?? await choose(state);
  if (!loc) return;
  const token = randomBytes(32).toString("hex"), gatewayToken = randomBytes(32).toString("hex");
  const configured = Boolean(await readApimartKey());
  const gateway = await openApimartGateway(gatewayToken);
  const exe = join(resources, "890-canvas", process.platform === "win32" ? "890-canvas.exe" : "890-canvas");
  const engine = join(engineResources, "agent890-engine", process.platform + "-" + process.arch, "bin",
    process.platform === "win32" ? "codex.exe" : "codex");
  const skills = (await listSkills(join(state, "domestic-skills"), false))
    .filter(skill => skill.instructionPath)
    .map(skill => ({id: "desktop-" + skill.id, title: domesticSkills[skill.id].name,
      description: domesticSkills[skill.id].detail, version: skill.installed, path: skill.instructionPath}));
  const child = spawn(exe, [], {
    windowsHide: true, cwd: resources,
    env: {...process.env, AGENT890_CANVAS_WORKSPACE: loc.root, AGENT890_DESKTOP_AGENT: engine,
      AGENT890_CANVAS_GATEWAY: gateway.baseUrl, PYTHONUTF8: "1"},
    stdio: ["pipe", "pipe", "ignore"],
  });
  serviceRunning = true;
  const lines = createInterface({ input: child.stdout });
  const stop = () => child.stdin.end();
  app.once("before-quit", stop);
  child.once("close", () => {
    app.off("before-quit", stop);
    serviceRunning = false;
    void gateway.close();
    if (active && !active.isDestroyed()) active.close();
  });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("画布启动超时。")), 60000);
      const failed = () => { clearTimeout(timer); reject(new Error("画布服务未能启动，请检查安装目录和存储位置。")); };
      child.once("error", failed);
      child.once("exit", failed);
      child.stdin.on("error", failed);
      lines.on("line", (line) => {
        const match = /^890-CANVAS (\d+)$/.exec(line);
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
      child.stdin.write(JSON.stringify({ token, id: loc.id, skills, gatewayToken: configured ? gatewayToken : undefined }) + "\n");
    });
    const origin = "http://127.0.0.1:" + port;
    const isolated = session.fromPartition("canvas-" + randomUUID());
    isolated.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));
    isolated.webRequest.onBeforeSendHeaders((details, callback) => {
      const target = new URL(details.url);
      const trusted = target.origin === origin || target.origin === origin.replace("http:", "ws:");
      if (trusted) return callback({requestHeaders: {...details.requestHeaders, "X-890-Canvas": token}});
      const discovery = target.origin === "https://api2.liblib.art" &&
        ["/api/www/model/search", "/api/www/model/video/stream", "/api/www/model/feed/stream",
          "/api/www/public/tag/v3", "/api/www/landing-activities/getById"].includes(target.pathname);
      const preview = ["https://libtv-res.liblib.art", "https://liblibai-online.liblib.cloud"].includes(target.origin) &&
        ["image", "media"].includes(details.resourceType) && details.method === "GET";
      if (!discovery && !preview) return callback({cancel: true});
      const headers = Object.fromEntries(Object.entries(details.requestHeaders).filter(([key]) =>
        !["authorization", "cookie", "referer", "x-890-canvas"].includes(key.toLowerCase())));
      callback({requestHeaders: headers});
    });
    const win = new BrowserWindow({ width: 1280, height: 840, title: "890 Agent · 智能画布",
      show: false, webPreferences: {session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false} });
    active = win;
    win.webContents.setWindowOpenHandler(() => ({action: "deny"}));
    win.webContents.on("will-frame-navigate", (event) => { if (new URL(event.url).origin !== origin) event.preventDefault(); });
    win.once("closed", () => { active = undefined; stop(); });
    await win.loadURL(origin);
    win.show();
  } catch (error) {
    stop();
    if (active && !active.isDestroyed()) active.close();
    throw error;
  }
}

export const control = DesktopIpc.makeIpcMethod({
  channel: "890:canvas", payload: Schema.Literals(["open", "storage"]), result: Schema.Void,
  handler: Effect.fn("desktop.canvas")(function* (action) {
    const env = yield* Environment.DesktopEnvironment;
    yield* Effect.promise(async () => {
      if (changing) return;
      changing = true;
      try {
        if (action === "storage") await settings(env.stateDir);
        else await openCanvas(env.stateDir, env.isPackaged ? env.resourcesPath : join(env.rootDir, ".generated", "canvas-build"),
          env.isPackaged ? env.resourcesPath : join(env.rootDir, ".generated"));
      } catch (err) {
        await dialog.showMessageBox({type: "error", message: "画布操作未完成", detail: err instanceof Error ? err.message : "请重试。"});
      } finally { changing = false; }
    });
  }),
});

