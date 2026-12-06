import { app, shell } from "electron";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { AsyncEntry } from "@napi-rs/keyring";
import cli from "../../../resources/connector-cli.cjs";

// The MCP bridge also owns the WPS browser-token exchange.
import connector from "../../../resources/domestic-connectors.cjs";

type CliId = "wecom" | "feishu";
type Id = CliId | "kdocs";
type Result = { ok: boolean; message: string; waiting?: boolean };
type Attempt = { controller: AbortController; result: Result; work?: Promise<void> };
const attempts = new Map<Id, Attempt>();
const base = () =>
  app.isPackaged
    ? path.join(process.resourcesPath, "agent890-engine")
    : path.resolve(__dirname, "../../../.generated/agent890-engine");
const storage = () => path.join(app.getPath("userData"), "connector-accounts");
const entry = (id: Id) => new AsyncEntry("890-Agent-Connectors", id);

export function status(id: Id): Result {
  return attempts.get(id)?.result ?? { ok: false, message: "" };
}
export async function cancel(id: Id) {
  const job = attempts.get(id);
  if (job?.result.waiting) {
    job.controller.abort();
    await job.work;
  }
  attempts.delete(id);
  return { ok: true, message: "已取消授权。" };
}

export async function clearAccount(id: CliId, directory: string) {
  if (path.dirname(directory) !== storage() || !path.basename(directory).startsWith(id + "-"))
    throw Error("无法确认授权目录。");
  if (id === "feishu")
    await cli
      .command(id, base(), directory, ["auth", "logout", "--json"], { timeout: 10000 })
      .catch(() => {});
  await rm(directory, { recursive: true, force: true });
}

export async function checkAccount(id: CliId, directory: string) {
  const out = await cli.command(
    id,
    base(),
    directory,
    id === "wecom" ? ["auth", "show"] : ["auth", "status", "--verify", "--json"],
  );
  if (id === "feishu") {
    const data = JSON.parse(out);
    if (data.identity !== "user" || data.verified === false || data.verifyError)
      throw Error("飞书授权已失效。");
  }
}

async function authorizeKdocs(attempt: Attempt) {
  const code = connector.authorizationCode();
  const signal = AbortSignal.any([attempt.controller.signal, AbortSignal.timeout(300000)]);
  try {
    await shell.openExternal("https://mcp-center.wps.cn/kdocs-auth/auth-guide?auth_code=" + code);
    attempt.result = { ok: true, waiting: true, message: "请在金山文档官方页面登录并授权。" };
    for (;;) {
      const token = await connector.exchangeKdocs(code, signal);
      if (token) {
        await connector.probe("kdocs", { secret: token });
        signal.throwIfAborted();
        await entry("kdocs").setPassword(JSON.stringify({ secret: token }));
        attempt.result = { ok: true, message: "已连接金山文档，新开聊天后可使用。" };
        return;
      }
    }
  } catch {
    attempt.result = { ok: false, message: "金山文档授权未完成，请重新连接。" };
  }
}
async function authorize(id: CliId, attempt: Attempt) {
  let directory = "";
  let saved = false;
  try {
    await mkdir(storage(), { recursive: true });
    directory = await mkdtemp(path.join(storage(), id + "-"));
    const signal = attempt.controller.signal;
    const runStage = async (args: string[], message: string) => {
      let opening: Promise<void> | undefined;
      let found = false;
      const view = (output: string) => {
        if (found || signal.aborted) return;
        for (const match of output.matchAll(/https:\/\/[^\s<>"'\x1b]+(?=\s)/g)) {
          let url;
          try {
            url = new URL(match[0]);
          } catch {
            continue;
          }
          const official =
            id === "wecom"
              ? ["work.weixin.qq.com", "open.work.weixin.qq.com"]
              : ["open.feishu.cn", "accounts.feishu.cn", "passport.feishu.cn"];
          if (!official.includes(url.hostname) || url.username || url.password || url.port)
            continue;
          found = true;
          attempt.result = { ok: true, waiting: true, message };
          opening = shell.openExternal(url.href).catch(() => {
            attempt.controller.abort();
          });
          break;
        }
      };
      await cli.command(id, base(), directory, args, { signal, onOutput: view, timeout: 600000 });
      await opening;
      signal.throwIfAborted();
    };
    if (id === "wecom") {
      await runStage(
        ["auth", "init", "--noninteractive", "--no-browser"],
        "请用企业微信扫描浏览器中的二维码。",
      );
    } else {
      await runStage(
        ["config", "init", "--new", "--brand", "feishu", "--lang", "zh"],
        "请在飞书官网完成应用初始化，随后会打开文档授权页。",
      );
      await runStage(
        ["auth", "login", "--scope", "docx:document:readonly base:table:read"],
        "请在飞书官网确认文档和多维表格读取权限。",
      );
    }
    await checkAccount(id, directory);
    signal.throwIfAborted();
    await entry(id).setPassword(JSON.stringify({ mode: "cli", directory }));
    saved = true;
    attempt.result = { ok: true, message: "授权完成。新开聊天后可读取已授权的文档。" };
  } catch {
    attempt.result = {
      ok: false,
      message: attempt.controller.signal.aborted
        ? "授权已取消，或系统浏览器未能打开。"
        : "授权未完成。二维码可能已过期，或企业需要管理员批准。请重新连接。",
    };
  } finally {
    if (directory && !saved) await clearAccount(id, directory).catch(() => {});
  }
}
export function start(id: Id): Result {
  if (!(process.platform === "win32" && process.arch === "x64") &&
      !(process.platform === "darwin" && ["arm64", "x64"].includes(process.arch)))
    return { ok: false, message: "此平台暂不支持扫码授权。" };
  const active = attempts.get(id);
  if (active?.result.waiting) return active.result;
  const attempt: Attempt = {
    controller: new AbortController(),
    result: { ok: true, waiting: true, message: "正在打开官方授权页…" },
  };
  attempts.set(id, attempt);
  attempt.work = id === "kdocs" ? authorizeKdocs(attempt) : authorize(id, attempt);
  return attempt.result;
}
app.once("before-quit", () => {
  for (const job of attempts.values()) if (job.result.waiting) job.controller.abort();
});
