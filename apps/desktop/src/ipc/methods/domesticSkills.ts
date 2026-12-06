import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { domesticSkillIds } from "@t3tools/contracts";
import * as Environment from "../../app/DesktopEnvironment.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import { changeSkill, listSkills } from "./skillStore.ts";
const id = Schema.Literals(domesticSkillIds);
export const list = DesktopIpc.makeIpcMethod({
  channel: Channels.SKILL_LIST,
  payload: Schema.Boolean,
  result: Schema.Array(
    Schema.Struct({ id, installed: Schema.String, latest: Schema.String, progress: Schema.Number, instructionPath: Schema.optional(Schema.String) }),
  ),
  handler: Effect.fn("desktop.skills.list")(function* (check) {
    const env = yield* Environment.DesktopEnvironment;
    return yield* Effect.promise(() =>
      listSkills(env.path.join(env.stateDir, "domestic-skills"), check),
    );
  }),
});
export const change = DesktopIpc.makeIpcMethod({
  channel: Channels.SKILL_CHANGE,
  payload: Schema.Struct({ id, action: Schema.Literals(["install", "remove"]) }),
  result: Schema.Struct({ error: Schema.optional(Schema.String) }),
  handler: Effect.fn("desktop.skills.change")(function* (input) {
    const env = yield* Environment.DesktopEnvironment;
    return yield* Effect.promise(async () => {
      try {
        await changeSkill(env.path.join(env.stateDir, "domestic-skills"), input.id, input.action);
        return {};
      } catch (e) {
        return { error: e instanceof Error ? e.message : "技能操作未完成，请重试" };
      }
    });
  }),
});
