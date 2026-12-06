import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import connector from "../../../resources/domestic-connectors.cjs";
import * as auth from "./connectorAuthorization.ts";

const customPattern = /^custom_[a-f0-9]{32}$/;
const id = Schema.Union([
  Schema.Literals([
    "sellersprite",
    "feishu",
    "wecom",
    "kuaidi100",
    "dingtalk",
    "kdocs",
    "amap",
    "jushuitan",
    "doudian",
  ]),
  Schema.String.check(Schema.isPattern(customPattern)),
]);
export const listCustom = DesktopIpc.makeIpcMethod({
  channel: Channels.CONNECTOR_CUSTOM_LIST,
  payload: Schema.Undefined,
  result: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  handler: () =>
    Effect.promise(async () => {
      const { findCredentialsAsync } = await import("@napi-rs/keyring");
      const rows = await findCredentialsAsync("890-Agent-Custom-MCP");
      return rows
        .filter((row) => customPattern.test(row.account))
        .map((row) => ({
          id: row.account,
          name: JSON.parse(row.password).name || "自定义连接器",
        }));
    }),
});
async function entry(name: string) {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry(
    customPattern.test(name) ? "890-Agent-Custom-MCP" : "890-Agent-Connectors",
    name,
  );
}
export const configured = DesktopIpc.makeIpcMethod({
  channel: Channels.CONNECTOR_STATUS,
  payload: id,
  result: Schema.Boolean,
  handler: (name) => Effect.promise(async () => Boolean(await (await entry(name)).getPassword())),
});
export const configure = DesktopIpc.makeIpcMethod({
  channel: Channels.CONNECTOR_CONFIGURE,
  payload: Schema.Struct({
    id,
    action: Schema.Literals(["save", "remove", "test", "connect", "progress", "cancel"]),
    appId: Schema.String,
    secret: Schema.String,
  }),
  result: Schema.Struct({
    ok: Schema.Boolean,
    message: Schema.String,
    waiting: Schema.optional(Schema.Boolean),
  }),
  handler: (input) =>
    Effect.promise(async () => {
      try {
        const item = await entry(input.id);
        if (input.id === "wecom" || input.id === "feishu" || input.id === "kdocs") {
          if (input.action === "progress") return auth.status(input.id);
          if (input.action === "cancel") return auth.cancel(input.id);
          if (input.action === "connect") {
            if (await item.getPassword()) return { ok: true, message: "已连接。" };
            return auth.start(input.id);
          }
          if (input.action === "remove") {
            await auth.cancel(input.id);
            const old = JSON.parse((await item.getPassword()) || "null");
            if (old?.mode === "cli" && input.id !== "kdocs")
              await auth.clearAccount(input.id, old.directory);
          }
        }
        if (input.action === "remove") {
          await item.deleteCredential();
          return { ok: true, message: "已断开连接。" };
        }
        const value =
          input.action === "save"
            ? connector.credential(input.id, input.appId.trim(), input.secret)
            : JSON.parse((await item.getPassword()) || "null");
        if (!value) return { ok: false, message: "请先填写凭据。" };
        if (value.mode === "cli" && (input.id === "feishu" || input.id === "wecom")) {
          await auth.checkAccount(input.id, value.directory);
          return { ok: true, message: "本机授权有效。文档访问取决于企业授予的权限。" };
        }
        const count = await connector.probe(input.id, value);
        if (input.action === "save") await item.setPassword(JSON.stringify(value));
        return { ok: true, message: "授权验证成功，发现 " + count + " 个工具。新开聊天后可使用。" };
      } catch {
        return { ok: false, message: "验证或保存失败，请检查网络、凭据及平台授权。" };
      }
    }),
});
