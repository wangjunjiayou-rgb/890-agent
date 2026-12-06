const fs = require("node:fs");
const path = require("node:path");
const Pptx = require("pptxgenjs");
const Zip = require("jszip");
const { XMLParser } = require("fast-xml-parser");
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  parseTagValue: false,
});
const list = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const esc = (x) =>
  String(x).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const imageTypes = { png: "png", jpg: "jpeg", jpeg: "jpeg", gif: "gif", webp: "webp" };
function imageData(p) {
  if (/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/.test(p)) return p;
  const mime = imageTypes[path.extname(p).slice(1).toLowerCase()];
  if (!mime) throw Error("图片需要 PNG/JPEG/GIF/WebP");
  return "data:image/" + mime + ";base64," + fs.readFileSync(p).toString("base64");
}
async function importDeck(input) {
  const zip = await Zip.loadAsync(fs.readFileSync(input));
  const xml = async (p) => parser.parse(await zip.file(p).async("string"));
  const rels = async (p) =>
    Object.fromEntries(
      list((await xml(p)).Relationships.Relationship)
        .filter((r) => r["@TargetMode"] !== "External")
        .map((r) => [r["@Id"], r["@Target"]]),
    );
  const part = (base, r) => (r.startsWith("/") ? r.slice(1) : path.posix.join(base, r));
  const prs = await xml("ppt/presentation.xml"),
    rel = await rels("ppt/_rels/presentation.xml.rels");
  const slides = [];
  for (const id of list(prs["p:presentation"]["p:sldIdLst"]["p:sldId"])) {
    const name = part("ppt", rel[id["@r:id"]]);
    const doc = await xml(name),
      tree = doc["p:sld"]["p:cSld"]["p:spTree"];
    const notes = [],
      images = [];
    function walk(v) {
      if (!v || typeof v !== "object") return;
      for (const [k, x] of Object.entries(v)) {
        if (k === "a:p")
          for (const p of list(x)) {
            const text = list(p?.["a:r"])
              .map((r) => r["a:t"] ?? "")
              .join("");
            if (text.trim()) notes.push(text);
          }
        else if (k === "a:blip" && x["@r:embed"]) images.push(x["@r:embed"]);
        else walk(x);
      }
    }
    walk(tree);
    const data = [];
    if (images.length) {
      const directory = path.posix.dirname(name);
      const map = await rels(directory + "/_rels/" + path.posix.basename(name) + ".rels");
      for (const ref of images) {
        if (!map[ref]) continue;
        const target = part(directory, map[ref]),
          type = imageTypes[path.extname(target).slice(1).toLowerCase()];
        if (type && zip.file(target))
          data.push("data:image/" + type + ";base64," + (await zip.file(target).async("base64")));
      }
    }
    slides.push({
      title: notes.shift() || "第 " + (slides.length + 1) + " 页",
      body: notes,
      images: data,
    });
  }
  return { title: path.basename(input), slides };
}
async function main() {
  const [mode, input, out] = process.argv.slice(2);
  if (!["pptx", "html", "inspect"].includes(mode)) throw Error("使用 pptx、html 或 inspect");
  const deck = /\.pptx$/i.test(input)
    ? await importDeck(input)
    : JSON.parse(fs.readFileSync(input, "utf8").replace(/^\uFEFF/, ""));
  if (!deck.slides?.length) throw Error("没有幻灯片");
  if (mode === "inspect") {
    console.log(
      JSON.stringify(
        deck.slides.map((s) => ({ title: s.title, body: s.body, images: s.images?.length || 0 })),
      ),
    );
    return;
  }
  if (fs.existsSync(out)) throw Error("文件已存在，请选择新文件名");
  const colors =
    deck.style === "launch" ? ["172535", "FFFFFF", "55CEC4"] : ["F6F5F0", "172535", "227768"];
  for (const s of deck.slides)
    s.images = (s.images || []).map((p) =>
      imageData(p.startsWith("data:") ? p : path.resolve(path.dirname(input), p)),
    );
  if (mode === "pptx") {
    const ppt = new Pptx();
    ppt.layout = "LAYOUT_WIDE";
    ppt.title = deck.title;
    ppt.author = "890 Agent";
    for (const s of deck.slides) {
      const slide = ppt.addSlide();
      slide.background = { color: colors[0] };
      const opts = {
        fontFace: "Microsoft YaHei",
        color: colors[1],
        margin: 0,
        breakLine: false,
        fit: "shrink",
        valign: "mid",
      };
      slide.addText(s.title, {
        ...opts,
        x: 0.7,
        y: 0.48,
        w: 12,
        h: 1.15,
        fontSize: 34,
        bold: true,
      });
      if (s.table?.length)
        slide.addTable(s.table, {
          x: 0.75,
          y: 3.1,
          w: 11.8,
          h: 3.65,
          fontFace: "Microsoft YaHei",
          fontSize: 16,
          border: { color: "C8CFD2", pt: 1 },
          color: colors[1],
          fill: colors[0],
          autoPage: false,
        });
      slide.addText((s.body || []).join("\n\n"), {
        ...opts,
        x: 0.75,
        y: 1.95,
        w: s.images.length ? 6 : 11.9,
        h: s.table?.length ? 1.05 : 4.7,
        fontSize: 21,
        valign: "top",
      });
      s.images.forEach((data, i) => {
        const h = 4.7 / s.images.length;
        slide.addImage({
          data,
          x: 7.1,
          y: 1.85 + h * i,
          w: 5.4,
          h: h - 0.08,
          sizing: { type: "contain", w: 5.4, h: h - 0.08 },
        });
      });
    }
    await ppt.writeFile({ fileName: out });
    return;
  }
  const slides = deck.slides
    .map(
      (s, i) =>
        '<section class="slide' +
        (i ? "" : " active") +
        '" aria-label="' +
        (i + 1) +
        '"><article><h1>' +
        esc(s.title) +
        "</h1>" +
        (s.body || []).map((t) => "<p>" + esc(t) + "</p>").join("") +
        (s.table?.length
          ? "<table>" +
            s.table
              .map(
                (row) =>
                  "<tr>" + row.map((value) => "<td>" + esc(value) + "</td>").join("") + "</tr>",
              )
              .join("") +
            "</table>"
          : "") +
        "</article>" +
        (s.images.length
          ? "<aside>" + s.images.map((d) => '<img src="' + d + '" alt="">').join("") + "</aside>"
          : "") +
        "</section>",
    )
    .join("");
  const base = typeof FRONTEND_STAGE_CSS === "string" ? FRONTEND_STAGE_CSS : "";
  const css =
    base +
    '*{box-sizing:border-box}body{margin:0;background:#171819;font-family:"Microsoft YaHei",sans-serif}main{--slide-bg:#' +
    colors[0] +
    ";color:#" +
    colors[1] +
    ";position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:0 0;container-type:inline-size}section.slide{position:absolute;inset:0;padding:6%;display:flex;align-items:center;gap:5%;visibility:hidden;opacity:0}section.active{visibility:visible;opacity:1}section.active article{animation:appear .32s ease-out}article{flex:1}h1{font-size:76px;margin:0 0 50px;border-left:8px solid #" +
    colors[2] +
    ";padding-left:26px}p{font-size:36px;line-height:1.5}table{border-collapse:collapse;font-size:30px}td{border-bottom:1px solid #9998;padding:7px 18px}aside{width:42%;height:85%;display:flex;flex-direction:column}img{min-height:0;max-width:100%;flex:1;object-fit:contain}.deck-controls{position:fixed;bottom:2%;left:auto;right:3%;transform:none;display:flex;gap:1em;align-items:center;z-index:2;border-radius:8px;background:#fffe;color:#222;padding:5px 8px}button{font:inherit;cursor:pointer}@keyframes appear{from{opacity:.3;transform:translateY(.6em)}}@media(prefers-reduced-motion:reduce){section.active article{animation:none}}";
  const js =
    "const stage=document.querySelector('main'),slides=[...stage.children];let n=0;function resize(){const s=Math.min(innerWidth/1920,innerHeight/1080);stage.style.transform='translate('+((innerWidth-1920*s)/2)+'px,'+((innerHeight-1080*s)/2)+'px) scale('+s+')'}function move(d){slides[n].classList.remove('active');n=Math.max(0,Math.min(slides.length-1,n+d));slides[n].classList.add('active');page.textContent=(n+1)+' / '+slides.length}prev.onclick=()=>move(-1);next.onclick=()=>move(1);document.onkeydown=e=>{if(['ArrowRight','PageDown',' '].includes(e.key)){e.preventDefault();move(1)}if(['ArrowLeft','PageUp'].includes(e.key))move(-1)};onresize=resize;resize();move(0)";
  fs.writeFileSync(
    out,
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      esc(deck.title) +
      "</title><style>" +
      css +
      '</style><div class="deck-viewport"><main class="deck-stage">' +
      slides +
      '</main></div><nav class="deck-controls"><button id="prev">上一页</button><span id="page"></span><button id="next">下一页</button></nav><script>' +
      js +
      "</script></html>",
    { flag: "wx" },
  );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
