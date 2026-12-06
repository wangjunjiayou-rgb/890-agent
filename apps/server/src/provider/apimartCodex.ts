import { apimartCredentialAccount } from "@t3tools/shared/apimartRoutes";
import type { ServerProviderModel } from "@t3tools/contracts";
import type { ServerProviderDraft } from "@t3tools/provider-core/server/snapshotProbe";
import { createRequire } from "node:module";

const service = "890-Agent-APIMart";
const account = apimartCredentialAccount(process.env);
const missingKeyMessage = "请前往「设置 → API 设置」填写并保存访问密钥。";
const efforts = { low: "轻度", medium: "中度", high: "重度", xhigh: "超高", max: "最高" };
const models: ReadonlyArray<ServerProviderModel> = (
  [
    ["gpt-6-luna", "GPT-6 Luna", "high", 0.8],
    ["gpt-6.2-sol", "GPT-6.2 Sol", "low", 16],
    ["gpt-6.2-astra", "GPT-6.2 Astra", "low", 64],
  ] as const
).map(([slug, name, effort, inputCreditsPerMillion]) => ({
  slug,
  name,
  inputCreditsPerMillion,
  isCustom: false,
  isDefault: slug === "gpt-6-luna",
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        type: "select",
        label: "推理强度",
        currentValue: effort,
        options: Object.entries(efforts).map(([id, label]) => ({
          id,
          label,
          isDefault: id === effort,
        })),
      },
    ],
  },
}));

interface KeyringModule {
  Entry: new (service: string, account: string) => { getPassword(): string | null };
}

export function apimartProviderSnapshot(
  draft: ServerProviderDraft,
  keyringPath: string,
): ServerProviderDraft {
  let configured = false;
  try {
    const { Entry } = createRequire(import.meta.url)(keyringPath) as KeyringModule;
    configured = Boolean(new Entry(service, account).getPassword());
  } catch {
    // The OS credential store may be unavailable or locked.
  }
  return {
    ...draft,
    models,
    ...(!configured
      ? {
          status: "error" as const,
          auth: { status: "unauthenticated" as const },
          message: missingKeyMessage,
        }
      : {}),
  };
}

// Codex captures this command's stdout privately. Project shell tools never inherit the API key.
export function apimartLaunchArgs(
  executable: string,
  keyringPath: string,
  homePath: string,
  gatewayBaseUrl: string,
  connectorBridge?: string,
): string {
  const credentialCommand = [
    "try {",
    "const { Entry } = require(process.argv[1]);",
    "const key = new Entry(process.argv[2], process.argv[3]).getPassword();",
    "if (!key) throw new Error();",
    "process.stdout.write(key);",
    "} catch { console.error(process.argv[4]); process.exitCode = 1; }",
  ].join(" ");
  const config = {
    model_provider: "apimart",
    model: "gpt-6-luna",
    model_reasoning_effort: "high",
    "model_providers.apimart.name": "890 模型服务",
    "model_providers.apimart.base_url": gatewayBaseUrl,
    "model_providers.apimart.request_max_retries": 0,
    "model_providers.apimart.stream_max_retries": 0,
    "model_providers.apimart.wire_api": "responses",
    "model_providers.apimart.requires_openai_auth": false,
    "model_providers.apimart.supports_websockets": false,
    "model_providers.apimart.auth.command": executable,
    "model_providers.apimart.auth.args": [
      "-e",
      credentialCommand,
      keyringPath,
      service,
      account,
      missingKeyMessage,
    ],
    "model_providers.apimart.auth.cwd": homePath,
    "model_providers.apimart.auth.refresh_interval_ms": 1,
  };
  const connectorConfig: Record<string, string | string[]> = {};
  let connectorIds: string[] = [];
  if (connectorBridge) {
    const keyring = createRequire(import.meta.url)(keyringPath) as {
      findCredentials: (service: string) => Array<{ account: string }>;
    };
    const builtins = ["sellersprite","feishu","wecom","amap","kdocs","dingtalk","jushuitan","doudian"];
    connectorIds = [
      // The bridge checks credentials when a chat lists tools, including after first-time setup.
      "kuaidi100",
      ...keyring.findCredentials("890-Agent-Connectors").map(row => row.account).filter(id => builtins.includes(id)),
      ...keyring.findCredentials("890-Agent-Custom-MCP").map(row => row.account).filter(id => /^custom_[a-f0-9]{32}$/.test(id)),
    ];
  }
  if (connectorBridge) for (const id of connectorIds) {
    const prefix = "mcp_servers." + id;
    connectorConfig[prefix+".command"] = executable;
    connectorConfig[prefix+".args"] = [connectorBridge,id,keyringPath];
    connectorConfig[prefix+".env.ELECTRON_RUN_AS_NODE"] = "1";
  }
  return Object.entries({...config,...connectorConfig})
    .map(([key, value]) => "-c " + JSON.stringify(key + "=" + JSON.stringify(value)))
    .join(" ");
}
