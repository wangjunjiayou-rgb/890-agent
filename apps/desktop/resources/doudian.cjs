const { createHmac } = require("node:crypto");

const pageField = { type: "integer", minimum: 1, maximum: 100 };
const tools = [
  {
    name: "list_orders",
    description: "按北京时间的下单日期查询抖店订单，可筛选待发货订单。默认今天，每页20单。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        date: { type: "string", description: "下单日期 YYYY-MM-DD，省略时为今天" },
        pending_only: { type: "boolean", description: "只查待发货（备货中）订单" },
        page: pageField,
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_products",
    description: "查询已授权店铺的商品，可按商品标题模糊搜索。每页20件。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string", description: "商品标题关键词" },
        page: pageField,
      },
    },
    annotations: { readOnlyHint: true },
  },
];

function credential(appKey, input) {
  const { appSecret, shopId } = JSON.parse(input);
  if (
    !/^\d+$/.test(appKey.trim()) ||
    typeof shopId !== "string" ||
    !/^\d+$/.test(shopId.trim()) ||
    typeof appSecret !== "string" ||
    !appSecret.trim()
  )
    throw Error("请填写应用凭据和店铺 ID。");
  return { appId: appKey.trim(), secret: appSecret.trim(), shopId: shopId.trim() };
}

async function request(c, method, body, token) {
  // The caller builds flat and nested business parameters in alphabetical order.
  const json = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const fields =
    "app_key" + c.appId + "method" + method + "param_json" + json + "timestamp" + timestamp + "v2";
  const sign = createHmac("sha256", c.secret)
    .update(c.secret + fields + c.secret)
    .digest("hex");
  const url = new URL("https://openapi-fxg.jinritemai.com/" + method.replace(".", "/"));
  url.search = new URLSearchParams({
    app_key: c.appId,
    method,
    timestamp,
    v: "2",
    sign_method: "hmac-sha256",
    sign,
  });
  if (token) url.searchParams.set("access_token", token);
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: json,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error("抖店服务暂时不可用。");
  // Product IDs can be 19-digit JSON numbers. Preserve their original digits.
  const reply = JSON.parse(await response.text(), (_key, value, context) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)
      ? context.source
      : value,
  );
  if (Number(reply.code) !== 10000 || !reply.data) throw Error("请检查抖店应用授权和读取权限。");
  return reply.data;
}

async function tokenForShop(c) {
  const result = await request(c, "token.create", {
    code: "",
    grant_type: "authorization_self",
    shop_id: c.shopId,
  });
  if (!result.access_token || String(result.shop_id) !== c.shopId) throw Error("请核对授权店铺。");
  return result.access_token;
}

function beijingDate(time) {
  return new Date(time + 8 * 3600000).toISOString().slice(0, 10);
}
async function list(c, token, name, args, size) {
  const page = args.page ?? 1;
  if (!Number.isInteger(page) || page < 1 || page > 100) throw Error("页码需在 1 到 100 之间。");
  let data, rows;
  if (name === "list_products") {
    if (args.name !== undefined && typeof args.name !== "string") throw Error("请输入商品关键词。");
    data = await request(
      c,
      "product.listV2",
      { ...(args.name ? { name: args.name } : {}), page, size },
      token,
    );
    rows = data.data.map(({ product_id, name, status }) => ({
      product_id: String(product_id),
      name,
      status,
    }));
  } else if (name === "list_orders") {
    const now = Date.now();
    const date = args.date ?? beijingDate(now);
    const start = Date.parse(date + "T00:00:00+08:00");
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(start) ||
      beijingDate(start) !== date ||
      start > now
    )
      throw Error("请填写有效的下单日期。");
    data = await request(
      c,
      "order.searchList",
      {
        ...(args.pending_only ? { combine_status: [{ order_status: "2" }] } : {}),
        create_time_end: Math.floor(Math.min(start + 86399000, now) / 1000),
        create_time_start: start / 1000,
        page: page - 1,
        size,
      },
      token,
    );
    rows = data.shop_order_list.map(
      ({ order_id, order_status_desc, order_status, create_time }) => ({
        order_id: String(order_id),
        order_status,
        order_status_desc,
        create_time,
      }),
    );
  } else throw Error("未知抖店查询。");
  return { page, total: data.total, has_next: page < 100 && page * size < data.total, items: rows };
}
async function execute(c, method, params) {
  if (method === "tools/list") return { tools };
  if (method !== "tools/call" || !tools.some((tool) => tool.name === params.name))
    throw Error("不支持此操作。");
  const result = await list(c, await tokenForShop(c), params.name, params.arguments ?? {}, 20);
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}
async function probe(c) {
  const token = await tokenForShop(c);
  for (const tool of tools) await list(c, token, tool.name, {}, 1);
  return tools.length;
}
module.exports = { credential, execute, probe };
