const { spawn } = require("node:child_process");
const path = require("node:path");

function command(id, base, directory, args, { signal, onOutput, timeout = 45000 } = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(WECOM_CLI_|LARKSUITE_CLI_|OPENCLAW_HOME$|HERMES_HOME$)/i.test(key)) delete env[key];
  }
  Object.assign(env, {
    WECOM_CLI_CONFIG_DIR: directory,
    LARKSUITE_CLI_CONFIG_DIR: directory,
    LARKSUITE_CLI_LOG_DIR: path.join(directory, "logs"),
    LARKSUITE_CLI_DATA_DIR: path.join(directory, "data"),
    NO_COLOR: "1",
  });
  return new Promise((resolve, reject) => {
    const executable = id + "-cli" + (process.platform === "win32" ? ".exe" : "");
    const child = spawn(path.join(base, executable), args, {
      cwd: directory,
      env,
      signal,
      timeout,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "",
      err = "";
    function read(chunk, stdout) {
      if (stdout) out += chunk;
      else err += chunk;
      if (out.length + err.length > 8 * 1024 * 1024) {
        child.kill();
        return;
      }
      onOutput?.(stdout ? out : err);
    }
    child.stdout.setEncoding("utf8").on("data", (s) => read(s, true));
    child.stderr.setEncoding("utf8").on("data", (s) => read(s, false));
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve(out) : reject(Error("平台调用未完成，请检查授权、文档权限或网络。")),
    );
  });
}

const readTools = [
  {
    name: "read_document",
    description: "读取用户已获授权的文档正文。",
    inputSchema: {
      type: "object",
      properties: { document_id: { type: "string" } },
      required: ["document_id"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_tables",
    description: "列出已授权的多维表格或智能表格的数据表。",
    inputSchema: {
      type: "object",
      properties: { app_token: { type: "string" } },
      required: ["app_token"],
    },
    annotations: { readOnlyHint: true },
  },
];
async function execute(id, c, method, params, base) {
  if (method === "tools/list") return { tools: readTools };
  const read = params?.name === "read_document";
  let input = read ? params.arguments?.document_id : params.arguments?.app_token;
  if ((!read && params?.name !== "list_tables") || typeof input !== "string")
    throw Error("请输入文档或数据表链接。");
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(input)) {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      throw Error("请输入平台提供的文档链接。");
    if (id === "wecom" && url.hostname === "doc.weixin.qq.com") {
      input = url.href;
    } else if (id === "feishu" && url.hostname.endsWith(".feishu.cn")) {
      const token = (read ? /^\/docx\/([a-zA-Z0-9_-]+)\/?$/ : /^\/base\/([a-zA-Z0-9_-]+)\/?$/).exec(
        url.pathname,
      )?.[1];
      if (!token) throw Error("请输入云文档或多维表格的直接链接。");
      input = token;
    } else throw Error("请输入相应平台的文档链接。");
  }
  const args =
    id === "wecom"
      ? read
        ? ["doc", "contents", "get", "--docid", input]
        : ["smartsheet", "get", "--docid", input]
      : [
          "api",
          "GET",
          read
            ? "/open-apis/docx/v1/documents/" + input + "/raw_content"
            : "/open-apis/bitable/v1/apps/" + input + "/tables",
          "--as",
          "user",
          "--format",
          "json",
        ];
  const data = JSON.parse(await command(id, base, c.directory, args));
  if (data.ok === false || Number(data.code || data.errcode || 0) !== 0)
    throw Error("平台拒绝了文档请求。");
  return {
    content: [
      {
        type: "text",
        text: typeof data.data?.content === "string" ? data.data.content : JSON.stringify(data),
      },
    ],
  };
}
module.exports = { command, execute };
