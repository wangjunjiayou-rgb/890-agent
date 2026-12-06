// Run with the bundled Node runtime. Inputs and outputs stay in the user's workspace.
const Excel = require("exceljs");
const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("fast-csv");

function cell(value) {
  if (value == null) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if (value.result !== undefined) return cell(value.result);
    if (value.richText) return value.richText.map((t) => t.text).join("");
    return String(value.text ?? "");
  }
  return String(value).trim();
}
async function read(file, sheet) {
  if (/\.csv$/i.test(file)) {
    const bytes = fs.readFileSync(file);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder("gb18030").decode(bytes);
    }
    const rows = [];
    for await (const row of parse({ ignoreEmpty: true }).end(text)) rows.push(row.map(cell));
    return rows;
  }
  const book = new Excel.Workbook();
  await book.xlsx.readFile(file);
  const ws = sheet ? book.getWorksheet(sheet) : book.worksheets[0];
  if (!ws) throw Error("找不到工作表 " + (sheet || file));
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (r) => rows.push(r.values.slice(1).map(cell)));
  return rows;
}
function cents(value) {
  const s = value.replace(/[,，￥¥\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw Error("金额无法识别 " + value);
  return Math.round(Number(s) * 100);
}
function append(book, title, rows) {
  const ws = book.addWorksheet(title);
  ws.addRows(rows);
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF274667" } };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.columns.forEach((c) => {
    c.width = 23;
  });
}
async function main() {
  const [input, out] = process.argv.slice(2);
  if (input === "inspect") {
    const rows = await read(out, process.argv[4]);
    console.log(JSON.stringify(rows.slice(0, 4)));
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(input, "utf8").replace(/^\uFEFF/, ""));
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(cfg.start) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(cfg.end) ||
    cfg.start > cfg.end
  )
    throw Error("日期范围错误");
  const details = [["类型", "源文件", "原始行", "订单号", "日期", "SKU", "计入金额"]];
  const issues = [["文件", "行号", "说明"]];
  const ids = new Set(),
    refunds = new Map(),
    orderTotals = new Map(),
    sales = new Map();
  let paid = 0,
    refunded = 0;
  for (const kind of ["orders", "refunds"]) {
    const spec = cfg[kind];
    if (!spec) {
      if (kind === "orders") throw Error("缺少订单来源");
      continue;
    }
    const [header, ...rows] = await read(spec.file, spec.sheet);
    if (!header) throw Error("空表 " + spec.file);
    const cols = {};
    for (const [field, label] of Object.entries(spec.columns)) {
      const n = header.indexOf(label);
      if (n < 0 || header.lastIndexOf(label) !== n) throw Error("列名缺失或重复 " + label);
      cols[field] = n;
    }
    for (const field of ["id", "date", "amount"])
      if (cols[field] === undefined) throw Error("需要映射 " + field);
    if (kind === "orders" && !["order", "line"].includes(spec.amountScope))
      throw Error("请指定订单金额或商品行金额");
    if (spec.statuses?.length && cols.status === undefined) throw Error("需要映射状态列");
    for (const [i, row] of rows.entries()) {
      if (!row.some(Boolean)) continue;
      const val = (k) => row[cols[k]] || "";
      if (spec.statuses && !spec.statuses.includes(val("status"))) continue;
      const raw = val("date").match(/^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})(?:日|\s|T|$)/);
      const day = raw && [raw[1], raw[2].padStart(2, "0"), raw[3].padStart(2, "0")].join("-");
      if (!day) {
        issues.push([spec.file, i + 2, "无法识别日期"]);
        continue;
      }
      if (day < cfg.start || day > cfg.end) continue;
      const id = val("id"),
        sku = val("sku");
      try {
        if (!id) throw Error("缺少订单号");
        let amount = cents(val("amount"));
        if (kind === "orders") {
          if (spec.amountScope === "order" && orderTotals.has(id)) {
            if (orderTotals.get(id) !== amount) throw Error("同订单整单金额冲突，请核对");
            amount = 0;
          } else if (spec.amountScope === "order") orderTotals.set(id, amount);
          ids.add(id);
          paid += amount;
          if (sku && spec.amountScope === "line") sales.set(sku, (sales.get(sku) || 0) + amount);
        } else {
          const rid = val("refundId");
          amount = Math.abs(amount);
          if (rid && refunds.has(rid)) {
            if (refunds.get(rid) !== amount) throw Error("同退款单金额冲突，请核对");
            amount = 0;
          } else if (rid) refunds.set(rid, amount);
          refunded += amount;
        }
        details.push([
          kind === "orders" ? "付款" : "退款",
          path.basename(spec.file),
          i + 2,
          id,
          day,
          sku,
          amount / 100,
        ]);
      } catch (e) {
        issues.push([path.basename(spec.file), i + 2, e.message]);
      }
    }
  }
  const summary = [
    ["指标", "值"],
    ["起始日期", cfg.start],
    ["结束日期", cfg.end],
    ["支付订单数", ids.size],
    ["实付金额", paid / 100],
    ["按退款日期的退款额", cfg.refunds ? refunded / 100 : "未提供"],
    ["待核对行", issues.length - 1],
  ];
  const book = new Excel.Workbook();
  append(book, "经营摘要", summary);
  append(book, "来源明细", details);
  append(book, "待核对", issues);
  append(book, "SKU销售额", [
    ["SKU", "商品行实付合计"],
    ...Array.from(sales)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => [k, v / 100]),
  ]);
  if (fs.existsSync(out)) throw Error("输出文件已存在，请使用新文件名");
  await book.xlsx.writeFile(out);
  console.log(JSON.stringify(Object.fromEntries(summary.slice(1))));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
