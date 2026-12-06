import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { domesticSkillIds, domesticSkillMentionName, domesticSkills } from "@t3tools/contracts";

const pointer = Schema.fromJsonString(
  Schema.Struct({ sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)) }),
);
export const domesticSkillInstructions = Effect.fn("provider.domesticSkillInstructions")(function* (
  directory: string | undefined,
) {
  if (!directory) return "";
  const fs = yield* FileSystem.FileSystem,
    path = yield* Path.Path;
  const enabled = yield* Effect.forEach(
    domesticSkillIds.filter((id) => id !== "video"),
    (id) =>
      fs.readFileString(path.join(directory, id, "active.json")).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(pointer)),
        Effect.map(
          (data) =>
            `$${domesticSkillMentionName(id)}（${domesticSkills[id].name}）：` + path.join(directory, id, data.sha256, "SKILL.md"),
        ),
        Effect.orElseSucceed(() => ""),
      ),
  );
  const items = enabled.filter(Boolean);
  if (!items.length) return "";
  return (
    "下列为本机已安装的 890 技能。用户选择技能或提出对应任务时，先读取相应 SKILL.md，使用其中的本机工具和资料。Windows 脚本 run.cmd 位于说明文件的同一目录，使用绝对路径调用。生成的文件以可点击的本机路径交付。\n" +
    items.join("\n")
  );
});
