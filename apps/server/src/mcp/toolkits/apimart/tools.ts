import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  success: Schema.String,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    Project.ProjectService,
    ServerConfig.ServerConfig,
  ],
};
const models = Tool.make("apimart_models", {
  ...shared,
  description: "Discover available models by name without generating media. Use the exact model ID.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
    cursor: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const modelInfo = Tool.make("apimart_model_info", {
  ...shared,
  description: "Read a model's parameter documentation and schema. No generation.",
  parameters: Schema.Struct({ model: Schema.NonEmptyString }),
})
  .annotate(Tool.Readonly, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const generate = Tool.make("apimart_generate", {
  ...shared,
  description:
    "Generate or edit an image/video on a user's creation request. Optional model overrides the default. reference_images accepts attached names, @1/@2 from the latest message with images, project files, or HTTPS URLs. Use parameters for documented model-specific fields. Returns a task; use apimart_task until completion, then display its output markdown.",
  parameters: Schema.Struct({
    kind: Schema.Literals(["image", "video"]),
    model: Schema.optionalKey(Schema.NonEmptyString),
    prompt: Schema.NonEmptyString,
    reference_images: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
    parameters: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)).annotate({
      description:
        "Model-specific options. For Seedance first/last frames use image_with_roles: [{url:'@1',role:'first_frame'},{url:'@2',role:'last_frame'}]. Local image fields support the same attachment/file references.",
    }),
  }),
})
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const task = Tool.make("apimart_task", {
  ...shared,
  description:
    "Wait for or resume a submitted media task and save its files. Omit task_id to list this chat's tasks. In your reply display the returned output markdown.",
  parameters: Schema.Struct({
    task_id: Schema.optionalKey(Schema.NonEmptyString),
    retry_submission: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Only if the user asks to retry an unconfirmed submission: replay the original request with its original idempotency key.",
    }),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ApimartToolkit = Toolkit.make(models, modelInfo, generate, task);
