const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const Excel = require("exceljs");
const Zip = require("jszip");
const run = (file, ...args) =>
  execFileSync(process.execPath, [path.resolve(__dirname, file), ...args], { encoding: "utf8" });
test("按支付和退款日期统计，整单金额去重，保留部分退款与来源行", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "890-report-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const orders = path.join(dir, "订单.csv"),
    refunds = path.join(dir, "退款.xlsx"),
    out = path.join(dir, "报表.xlsx"),
    cfg = path.join(dir, "config.json");
  await fs.writeFile(
    orders,
    "订单号,支付时间,实付金额,SKU\n001,2026-11-02,39.95,A\n001,2026-11-02,39.95,B\n002,2026-11-03,10.05,C\n003,2026-10-31,90,C\n",
  );
  const excel = new Excel.Workbook();
  excel.addWorksheet("明细").addRows([
    ["订单号", "日期", "金额", "退款单"],
    ["003", "2026-11-01", 2.5, "r1"],
    ["001", "2026-11-21", 1.2, "r2"],
    ["001", "2026-12-01", 9, "r3"],
  ]);
  await excel.xlsx.writeFile(refunds);
  const spec = {
    start: "2026-11-01",
    end: "2026-11-30",
    orders: {
      file: orders,
      columns: { id: "订单号", date: "支付时间", amount: "实付金额", sku: "SKU" },
      amountScope: "order",
    },
    refunds: {
      file: refunds,
      columns: { id: "订单号", date: "日期", amount: "金额", refundId: "退款单" },
    },
  };
  await fs.writeFile(cfg, JSON.stringify(spec));
  const summary = JSON.parse(run("shop-report/report.cjs", cfg, out));
  assert.equal(summary["实付金额"], 50);
  assert.equal(summary["支付订单数"], 2);
  assert.equal(summary["按退款日期的退款额"], 3.7);
  const result = new Excel.Workbook();
  await result.xlsx.readFile(out);
  assert.equal(result.getWorksheet("来源明细").rowCount, 6);
});
test("可编辑 PPT 与离线网页演示保留文字、表格、图片和顺序", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "890-deck-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const src = path.join(dir, "slides.json"),
    ppt = path.join(dir, "复盘.pptx"),
    web = path.join(dir, "演示.html");
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9XYAAAAASUVORK5CYII=";
  await fs.writeFile(
    src,
    JSON.stringify({
      title: "复盘",
      slides: [
        {
          title: "经营数据",
          body: ["实付 50 元"],
          table: [
            ["指标", "值"],
            ["订单", "2"],
          ],
        },
        { title: "新品", body: ["产品图"], images: [image] },
      ],
    }),
  );
  run("presentation/deck.cjs", "pptx", src, ppt);
  const zip = await Zip.loadAsync(await fs.readFile(ppt));
  assert.match(await zip.file("ppt/slides/slide1.xml").async("string"), /<a:tbl>/);
  const detail = JSON.parse(run("presentation/deck.cjs", "inspect", ppt));
  assert.deepEqual(
    detail.map((s) => s.title),
    ["经营数据", "新品"],
  );
  assert.equal(detail[1].images, 1);
  run("presentation/deck.cjs", "html", ppt, web);
  const html = await fs.readFile(web, "utf8");
  for (const text of ["实付 50 元", "产品图", "订单", "data:image/png;base64", "上一页"])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /(href|src)="https?:/);
});
