import { app, shell } from "electron";
import { createRequire } from "node:module";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Environment from "../../app/DesktopEnvironment.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";
import { active, changeSkill, legacyVideo } from "./skillStore.ts";

export const download = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_VIDEO_DOWNLOAD,
  payload: Schema.String,
  result: Schema.Union([
    Schema.Struct({ path: Schema.String }),
    Schema.Struct({ error: Schema.String }),
  ]),
  handler: Effect.fn("desktop.video.download")(function* (text) {
    const env = yield* Environment.DesktopEnvironment;
    const dir = env.path.join(env.stateDir, "domestic-skills");
    return yield* Effect.promise(async () => {
      try {
        if (!(await active(dir, "video")) && (await legacyVideo(dir)))
          await changeSkill(dir, "video", "install");
        const state = await active(dir, "video");
        if (!state) return { error: "请先在「技能·连接器」添加「全网视频一键下载」。" };
        const mod = createRequire(import.meta.url)(
          env.path.join(dir, "video", state.sha256, "tool.cjs"),
        );
        return { path: (await mod.saveMedia(text)) as string };
      } catch (error) {
        return {
          error:
            error instanceof Error ? error.message : "下载未完成，请检查网络和下载目录后重试。",
        };
      }
    });
  }),
});

export const openFolder = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.LOCAL_VIDEO_FOLDER,
  payload: Schema.Void,
  result: Schema.String,
  handler: Effect.fn("desktop.video.folder")(function* () {
    const env = yield* Environment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      shell.openPath(env.path.join(app.getPath("downloads"), "890 Agent")),
    );
  }),
});
