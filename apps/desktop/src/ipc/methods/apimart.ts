import { apimartCredentialAccount } from "@t3tools/shared/apimartRoutes";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

import { fetchApimartPath } from "./apimartNetwork.ts";

const testRequest = JSON.stringify({
  model: "gpt-6-luna",
  input: "Reply only OK.",
  reasoning: { effort: "low" },
  stream: true,
  store: false,
});

async function credential() {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  return new AsyncEntry("890-Agent-APIMart", apimartCredentialAccount(process.env));
}

async function readKey() {
  return (await credential()).getPassword();
}

class CredentialError extends Schema.TaggedError<CredentialError>()("ApimartCredentialError", {
  message: Schema.String,
}) {}
const credentialError = () =>
  new CredentialError({ message: "System credential store unavailable." });

export const isConfigured = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.APIMART_CONFIGURED_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: () =>
    Effect.tryPromise({ try: async () => Boolean(await readKey()), catch: credentialError }),
});

export const save = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.APIMART_SAVE_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: (value) => {
    const key = value.trim();
    if (!key || key.length > 4096 || /\s/u.test(key)) {
      return Effect.fail(new CredentialError({ message: "Invalid API key format." }));
    }
    return Effect.tryPromise({
      try: async () => (await credential()).setPassword(key),
      catch: credentialError,
    });
  },
});

const testResult = Schema.Struct({
  status: Schema.Literals(["connected", "missing", "network", "http", "invalid"]),
  httpStatus: Schema.optionalKey(Schema.Number),
});

function completed(body: string, stream: boolean) {
  if (!stream) return JSON.parse(body)?.status === "completed";
  return body.split(/\r?\n/u).some((line) => {
    if (!line.startsWith("data:")) return false;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return false;
    const event = JSON.parse(data);
    return event.type === "response.completed" && event.response?.status === "completed";
  });
}

export const test = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.APIMART_TEST_CHANNEL,
  payload: Schema.Void,
  result: testResult,
  handler: Effect.fn("desktop.apimart.test")(function* () {
    const key = yield* Effect.tryPromise({ try: readKey, catch: credentialError });
    if (!key) return { status: "missing" } as const;
    const env = yield* HostProcess.Environment;
    return yield* Effect.promise(async (): Promise<typeof testResult.Type> => {
      try {
        const response = await fetchApimartPath(
          "/v1/responses",
          {
            method: "POST",
            redirect: "error",
            credentials: "omit",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: testRequest,
            signal: AbortSignal.timeout(30_000),
          },
          env,
        );
        if (!response.ok) return { status: "http", httpStatus: response.status };
        const body = await response.text();
        try {
          const stream =
            response.headers.get("content-type")?.includes("text/event-stream") ||
            body.trimStart().startsWith("data:") ||
            body.trimStart().startsWith("event:");
          return { status: completed(body, stream) ? "connected" : "invalid" };
        } catch {
          return { status: "invalid" };
        }
      } catch {
        return { status: "network" };
      }
    });
  }),
});
