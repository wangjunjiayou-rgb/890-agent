// The desktop probes the same implementation that the bundled agent launches over stdio.
const ids = [
  "sellersprite",
  "feishu",
  "wecom",
  "kuaidi100",
  "dingtalk",
  "kdocs",
  "amap",
  "jushuitan",
  "doudian",
];
const customId = (id) => /^custom_[a-f0-9]{32}$/.test(id);
function mcpUrl(text, id) {
  const url = new URL(text);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(customId(id) && local && url.protocol === "http:"))
    throw Error("请使用 HTTPS 地址，或本机 HTTP 地址。");
  if (url.username || url.password || url.hash) throw Error("MCP 地址格式有误。");
  if (id === "dingtalk" && url.origin !== "https://mcp-gw.dingtalk.com")
    throw Error("请从钉钉 MCP 广场复制服务地址。");
  return url.href;
}
const names = { sellersprite: "卖家精灵", feishu: "飞书", wecom: "企业微信", doudian: "抖店" };
const authError = "授权验证失败，请检查凭据、有效期和应用权限。";
const protocol = "2025-06-18";
function credential(id, appId, input) {
  if ((!ids.includes(id) && !customId(id)) || !input?.trim() || input.length > 8192)
    throw Error("请填写有效的授权信息。");
  const secret = input.trim();
  if (customId(id) || id === "dingtalk")
    return { secret: mcpUrl(secret, id), name: appId.trim().slice(0, 80) };
  if (id === "doudian") return require("./doudian.cjs").credential(appId, secret);
  if (id === "jushuitan") {
    const { appSecret, token } = JSON.parse(secret);
    if (!appId.trim() || !appSecret?.trim() || !token?.trim()) throw Error(authError);
    return { appId: appId.trim(), secret: appSecret.trim(), token: token.trim() };
  }
  if (id === "feishu" && !/^cli_[A-Za-z0-9]+$/.test(appId))
    throw Error("请填写飞书开放平台的 App ID。");
  if (id === "wecom") {
    let url;
    try {
      url = new URL(secret);
    } catch {}
    if (
      url?.origin !== "https://qyapi.weixin.qq.com" ||
      url.pathname !== "/mcp/robot-doc" ||
      !url.searchParams.get("apikey") ||
      url.username ||
      url.password
    )
      throw Error("请粘贴企业微信提供的文档 MCP 授权地址。");
    return { secret: url.searchParams.get("apikey") };
  }
  return id === "feishu" ? { appId, secret } : { secret };
}
const fetchJSON = async (url, init = {}) => {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error(authError);
  const data = await response.json();
  if (data.code !== 0) throw Error(authError);
  return data;
};
async function tenantToken(c) {
  const data = await fetchJSON(
    "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: c.appId, app_secret: c.secret }),
    },
  );
  if (!data.tenant_access_token) throw Error(authError);
  return data.tenant_access_token;
}
const feishuTools = [
  {
    name: "read_document",
    description: "读取飞书应用已获授权的云文档纯文本。",
    inputSchema: {
      type: "object",
      properties: { document_id: { type: "string", description: "云文档 ID" } },
      required: ["document_id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_tables",
    description: "列出飞书多维表格中的数据表。",
    inputSchema: {
      type: "object",
      properties: { app_token: { type: "string" }, page_token: { type: "string" } },
      required: ["app_token"],
    },
    annotations: { readOnlyHint: true },
  },
];
async function feishu(c, method, params) {
  const token = await tenantToken(c);
  if (method === "tools/list") return { tools: feishuTools };
  const args = params?.arguments || {};
  const key = params?.name === "read_document" ? args.document_id : args.app_token;
  if (
    !feishuTools.some((t) => t.name === params?.name) ||
    typeof key !== "string" ||
    !/^[a-zA-Z0-9_-]+$/.test(key)
  )
    throw Error("请输入有效的文档或多维表格 ID。");
  const url = new URL(
    "https://open.feishu.cn/open-apis/" +
      (params.name === "read_document"
        ? "docx/v1/documents/" + key + "/raw_content"
        : "bitable/v1/apps/" + key + "/tables"),
  );
  if (params.name === "list_tables" && args.page_token)
    url.searchParams.set("page_token", String(args.page_token));
  const result = await fetchJSON(url, { headers: { Authorization: "Bearer " + token } });
  return {
    content: [
      {
        type: "text",
        text: params.name === "read_document" ? result.data.content : JSON.stringify(result.data),
      },
    ],
  };
}
async function remote(id, c, method, params) {
  const endpoints = {
    sellersprite: "https://mcp.sellersprite.com/v2/mcp",
    wecom: "https://qyapi.weixin.qq.com/mcp/robot-doc?" + new URLSearchParams({ apikey: c.secret }),
    kuaidi100: "https://api.kuaidi100.com/mcp/streamable?" + new URLSearchParams({ key: c.secret }),
    amap: "https://mcp.amap.com/mcp?" + new URLSearchParams({ key: c.secret }),
    kdocs: "https://mcp-center.wps.cn/skill_hub/mcp",
  };
  const url = endpoints[id] ?? mcpUrl(c.secret, id);
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (id === "sellersprite") headers["secret-key"] = c.secret;
  if (id === "kdocs") {
    headers.Authorization = "Bearer " + c.secret;
    headers["X-Skill-Version"] = "1.0.0";
  }
  async function rpc(message) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) throw Error(authError);
    const sid = response.headers.get("mcp-session-id");
    if (sid) headers["mcp-session-id"] = sid;
    if (message.id === undefined) {
      await response.body?.cancel();
      return;
    }
    let reply;
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = "";
      try {
        while (!reply) {
          const { done, value } = await reader.read();
          pending += value || "";
          const events = pending.split(/\r?\n\r?\n/);
          pending = events.pop() || "";
          if (done && pending) events.push(pending);
          for (const event of events) {
            const data = event
              .split(/\r?\n/)
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trimStart())
              .join("\n");
            if (data) {
              const value = JSON.parse(data);
              if (value.id === message.id) {
                reply = value;
                break;
              }
            }
          }
          if (done) break;
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    } else reply = await response.json();
    if (!reply || reply.id !== message.id || reply.error || !reply.result) throw Error(authError);
    return reply.result;
  }
  try {
    const hello = await rpc({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: protocol,
        capabilities: {},
        clientInfo: { name: "890-agent", version: "1.0" },
      },
    });
    headers["MCP-Protocol-Version"] = hello.protocolVersion || protocol;
    await rpc({ method: "notifications/initialized" });
    return await rpc({ id: 2, method, params });
  } finally {
    if (headers["mcp-session-id"])
      await fetch(url, {
        method: "DELETE",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      })
        .then((r) => r.body?.cancel())
        .catch(() => {});
  }
}
const dispatchTool = {
  name: "list_pending_dispatch",
  description: "查询今天有更新、仍待出库的聚水潭销售出库单（北京时间）。",
  inputSchema: { type: "object", properties: { page: { type: "integer", minimum: 1 } } },
  annotations: { readOnlyHint: true },
};
async function pendingDispatch(c, page, size) {
  const end = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace("T", " ");
  const biz = {
    modified_begin: end.slice(0, 10) + " 00:00:00",
    modified_end: end,
    status: "WaitConfirm",
    page_index: page,
    page_size: size,
  };
  const fields = {
    app_key: c.appId,
    access_token: c.token,
    timestamp: String(Math.floor(Date.now() / 1000)),
    charset: "utf-8",
    version: "2",
    biz: JSON.stringify(biz),
  };
  const signed = Object.keys(fields)
    .sort()
    .map((key) => key + fields[key])
    .join("");
  const sign = require("node:crypto")
    .createHash("md5")
    .update(c.secret + signed)
    .digest("hex");
  const result = await fetchJSON("https://openapi.jushuitan.com/open/orders/out/simple/query", {
    method: "POST",
    body: new URLSearchParams({ ...fields, sign }),
  });
  if (!Array.isArray(result.data?.datas)) throw Error(authError);
  return {
    page,
    hasNext: result.data.has_next,
    orders: result.data.datas.map(({ io_id, o_id, shop_id, status, modified }) => ({
      io_id,
      o_id,
      shop_id,
      status,
      modified,
    })),
  };
}
async function jushuitan(c, method, params) {
  if (method === "tools/list") return { tools: [dispatchTool] };
  const page = params.arguments?.page ?? 1;
  if (params.name !== dispatchTool.name || !Number.isSafeInteger(page) || page < 1)
    throw Error("请输入有效页码。");
  return { content: [{ type: "text", text: JSON.stringify(await pendingDispatch(c, page, 30)) }] };
}
function execute(id, c, method, params = {}) {
  if (c.mode === "cli")
    return require("./connector-cli.cjs").execute(id, c, method, params, __dirname);
  if (id === "doudian") return require("./doudian.cjs").execute(c, method, params);
  if (id === "jushuitan") return jushuitan(c, method, params);
  return id === "feishu" ? feishu(c, method, params) : remote(id, c, method, params);
}
async function probe(id, c) {
  if (id === "doudian") return require("./doudian.cjs").probe(c);
  if (id === "jushuitan") await pendingDispatch(c, 1, 1);
  const result = await execute(id, c, "tools/list");
  if (!Array.isArray(result.tools) || !result.tools.length) throw Error(authError);
  return result.tools.length;
}
async function exchangeKdocs(code, signal) {
  await require("node:timers/promises").setTimeout(1500, undefined, { signal });
  const response = await fetch("https://api.wps.cn/office/v5/ai/skill_hub/wps_auth/exchange", {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
    signal,
  });
  const data = await response.json();
  const status = Number(data.code ?? data.data?.code);
  if ([403, 409].includes(status) || [403, 409].includes(response.status)) throw Error(authError);
  const token = data.token ?? data.data?.token;
  return response.ok && status === 200 && typeof token === "string" ? token : undefined;
}
module.exports = {
  credential,
  probe,
  execute,
  exchangeKdocs,
  authorizationCode: require("node:crypto").randomUUID,
};
if (require.main === module) {
  const [id, keyringPath] = process.argv.slice(2);
  if (!ids.includes(id) && !customId(id)) process.exit(1);
  const { Entry } = require(keyringPath);
  const store = new Entry(customId(id) ? "890-Agent-Custom-MCP" : "890-Agent-Connectors", id);
  const lines = require("node:readline").createInterface({ input: process.stdin });
  lines.on("line", async (line) => {
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      return;
    }
    if (req.id === undefined) return;
    const send = (fields) =>
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, ...fields }) + "\n");
    try {
      if (req.method === "initialize")
        return send({
          result: {
            protocolVersion: protocol,
            capabilities: { tools: {} },
            serverInfo: { name: names[id] ?? id, version: "1.0" },
          },
        });
      if (req.method === "ping") return send({ result: {} });
      if (req.method !== "tools/list" && req.method !== "tools/call")
        return send({ error: { code: -32601, message: "Unknown method" } });
      const raw = store.getPassword();
      if (!raw && req.method === "tools/list") return send({ result: { tools: [] } });
      if (!raw) throw Error(authError);
      send({ result: await execute(id, JSON.parse(raw), req.method, req.params) });
    } catch {
      send({
        error: {
          code: -32000,
          message: (names[id] ?? "连接器") + "调用失败，请检查网络、凭据和访问权限。",
        },
      });
    }
  });
}
