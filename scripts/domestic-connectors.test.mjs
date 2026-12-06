import assert from "node:assert/strict";
import { test } from "node:test";
import connectors from "../apps/desktop/resources/domestic-connectors.cjs";

for (const id of ["sellersprite", "wecom"]) {
  test(id + " uses its official service and retains the negotiated MCP session", async (t) => {
    const requests = [];
    const secret = "example";
    const endpoint =
      id === "wecom"
        ? "https://qyapi.weixin.qq.com/mcp/robot-doc?apikey=" + secret
        : "https://mcp.sellersprite.com/v2/mcp";
    t.mock.method(globalThis, "fetch", async (url, init) => {
      assert.equal(String(url), endpoint);
      assert.equal(init.redirect, "error");
      assert.equal(init.headers["secret-key"], id === "sellersprite" ? secret : undefined);
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      const req = JSON.parse(init.body);
      requests.push(req.method);
      if (req.method === "initialize") {
        return Response.json(
          { jsonrpc: "2.0", id: req.id, result: { protocolVersion: "2025-06-18" } },
          { headers: { "mcp-session-id": "test-session" } },
        );
      }
      assert.equal(init.headers["mcp-session-id"], "test-session");
      if (req.method === "notifications/initialized") return new Response(null, { status: 202 });
      const result =
        req.method === "tools/list"
          ? { tools: [{ name: "list" }] }
          : { content: [{ type: "text", text: "ok" }] };
      const data = JSON.stringify({ jsonrpc: "2.0", id: req.id, result });
      return new Response("event: message\r\ndata: " + data + "\r\n\r\n", {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const credentials = connectors.credential(id, "", id === "wecom" ? endpoint : secret);
    assert.equal(await connectors.probe(id, credentials), 1);
    assert.equal(
      (await connectors.execute(id, credentials, "tools/call", { name: "list" })).content[0].text,
      "ok",
    );
    assert.deepEqual(requests, [
      "initialize",
      "notifications/initialized",
      "tools/list",
      "initialize",
      "notifications/initialized",
      "tools/call",
    ]);
  });
}
for (const [id, secret, endpoint] of [
  ["kuaidi100", "test key", "https://api.kuaidi100.com/mcp/streamable?key=test+key"],
  ["amap", "test key", "https://mcp.amap.com/mcp?key=test+key"],
  ["kdocs", "fixture", "https://mcp-center.wps.cn/skill_hub/mcp"],
  ["dingtalk", "https://mcp-gw.dingtalk.com/mserver/example", "https://mcp-gw.dingtalk.com/mserver/example"],
]) {
  test(id + " discovers tools at the configured endpoint", async (t) => {
    t.mock.method(globalThis, "fetch", async (url, init) => {
      assert.equal(url, endpoint);
      assert.equal(init.headers.Authorization, id === "kdocs" ? "Bearer fixture" : undefined);
      const req = JSON.parse(init.body);
      if (!req.id) return new Response(null, { status: 202 });
      const result = req.method === "initialize" ? { protocolVersion: "2025-06-18" } : { tools: [{ name: "read" }] };
      return Response.json({ jsonrpc: "2.0", id: req.id, result });
    });
    assert.equal(await connectors.probe(id, connectors.credential(id, "", secret)), 1);
  });
}
test("custom addresses reject embedded passwords and use encrypted transport off-device", () => {
  const id = "custom_" + "a".repeat(32);
  for (const url of ["file:///etc/test", "http://example.com/mcp", "https://a:b@example.com/mcp"]) {
    assert.throws(() => connectors.credential(id, "fixture", url));
  }
  assert.throws(() => connectors.credential("dingtalk", "", "https://example.com/mserver/fake"));
});
test("Jushuitan verifies real query permission and only returns dispatch identifiers", async (t) => {
  const c = connectors.credential("jushuitan","fixture", JSON.stringify({appSecret:"fixture-secret",token:"fixture-token"}));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "https://openapi.jushuitan.com/open/orders/out/simple/query");
    assert.equal(JSON.parse(init.body.get("biz")).status, "WaitConfirm");
    assert.match(init.body.get("sign"), /^[a-f0-9]{32}$/);
    return Response.json({code:0,data:{has_next:false,datas:[{o_id:42,status:"WaitConfirm",receiver_name:"fixture-private"}]}});
  });
  assert.equal(await connectors.probe("jushuitan",c), 1);
  const result = await connectors.execute("jushuitan",c,"tools/call",{name:"list_pending_dispatch"});
  assert.deepEqual(JSON.parse(result.content[0].text).orders,[{o_id:42,status:"WaitConfirm"}]);
});
test("Doudian binds the shop, preserves long IDs and pages read-only results", async (t) => {
  const c = connectors.credential("doudian", "123", JSON.stringify({shopId:"888", appSecret:"fixture-secret"}));
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.origin, "https://openapi-fxg.jinritemai.com");
    assert.equal(init.redirect, "error");
    assert.match(url.searchParams.get("sign"), /^[a-f0-9]{64}$/);
    const args = JSON.parse(init.body);
    requests.push({path:url.pathname, args});
    if (url.pathname === "/token/create") {
      assert.equal(args.shop_id,"888");
      return Response.json({code:10000,data:{access_token:"fixture-token",shop_id:888}});
    }
    assert.equal(url.searchParams.get("access_token"),"fixture-token");
    if (url.pathname === "/product/listV2") return new Response('{"code":10000,"data":{"total":21,"data":[{"product_id":3472490447010721067,"name":"测试上衣","status":0}]}}');
    assert.equal(url.pathname,"/order/searchList");
    return Response.json({code:10000,data:{total:41,shop_order_list:[{order_id:"42",order_status:2,order_status_desc:"备货中",post_addr:"PRIVATE"}]}});
  });
  assert.equal(await connectors.probe("doudian",c),2);
  const result = async (name,args) => JSON.parse((await connectors.execute("doudian",c,"tools/call",{name,arguments:args})).content[0].text);
  const products = await result("list_products",{page:2,name:"上衣"});
  assert.equal(products.items[0].product_id,"3472490447010721067");
  assert.equal(products.has_next,false);
  assert.equal(requests.at(-1).args.page,2);
  const orders = await result("list_orders",{page:2,date:"2026-01-01",pending_only:true});
  assert.deepEqual(requests.at(-1).args,{combine_status:[{order_status:"2"}],create_time_end:1767283199,create_time_start:1767196800,page:1,size:20});
  assert.equal(orders.has_next,true);
  assert.ok(!JSON.stringify(orders).includes("PRIVATE"));
});
test("Doudian rejects invalid shop binding and missing product permission", async (t) => {
  const c = {appId:"1", secret:"fixture", shopId:"12"};
  let shopId = "11";
  t.mock.method(globalThis,"fetch",async (url) => {
    if (url.pathname === "/token/create") return Response.json({code:10000,data:{shop_id:shopId,access_token:"fixture"}});
    if (url.pathname === "/order/searchList") return Response.json({code:10000,data:{shop_order_list:[],total:0}});
    return Response.json({code:40000,data:{}});
  });
  await assert.rejects(connectors.probe("doudian",c));
  shopId = "12";
  await assert.rejects(connectors.probe("doudian",c));
});
test("Feishu lists its two read tools and fetches only the authorized document", async (t) => {
  const credentials = connectors.credential("feishu", "cli_example", "example");
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).endsWith("/tenant_access_token/internal")) {
      assert.deepEqual(JSON.parse(init.body), { app_id: "cli_example", app_secret: "example" });
      return Response.json({ code: 0, tenant_access_token: "example-token" });
    }
    assert.equal(
      String(url),
      "https://open.feishu.cn/open-apis/docx/v1/documents/doc123/raw_content",
    );
    assert.equal(init.headers.Authorization, "Bearer example-token");
    return Response.json({ code: 0, data: { content: "document" } });
  });
  assert.equal(await connectors.probe("feishu", credentials), 2);
  assert.equal(
    (
      await connectors.execute("feishu", credentials, "tools/call", {
        name: "read_document",
        arguments: { document_id: "doc123" },
      })
    ).content[0].text,
    "document",
  );
});
test("refuses lookalike WeCom authorization URLs and rejected credentials", async (t) => {
  assert.throws(() =>
    connectors.credential("wecom", "", "https://example.com/mcp/robot-doc?apikey=test"),
  );
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  await assert.rejects(connectors.probe("sellersprite", { secret: "example" }));
});
