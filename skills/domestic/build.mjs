import { build } from "esbuild";
import { createHash, sign } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const root = path.dirname(fileURLToPath(import.meta.url));
const [out, cache, keyFile, version] = process.argv.slice(2);
if (!out || !cache || !keyFile || !/^\d+\.\d+\.\d+$/.test(version || ""))
  throw Error("build.mjs OUTPUT SOURCE_CACHE PRIVATE_KEY VERSION");
const sources = {
  "shop-report": [
    [
      "MiniMax-AI/skills",
      "02853d885acb1abc157477ce00c4d98a8ed14a71",
      {
        "skills/minimax-xlsx/SKILL.md": "references/minimax.md",
        LICENSE: "licenses/minimax.txt",
        "CREDITS.md": "licenses/minimax-credits.md",
      },
    ],
  ],
  presentation: [
    [
      "zarazhangrui/frontend-slides",
      "9906a34d640d2111f724544cbc50f7f130569ae1",
      {
        "SKILL.md": "references/frontend.md",
        "STYLE_PRESETS.md": "references/styles.md",
        "animation-patterns.md": "references/animations.md",
        "viewport-base.css": "references/viewport-base.css",
        "html-template.md": "references/html-template.md",
        LICENSE: "licenses/frontend.txt",
      },
    ],
    [
      "hugohe3/ppt-master",
      "5f2ce775eec40082777c20f5d519ea2b6907fd38",
      {
        "skills/ppt-master/SKILL.md": "references/ppt-master.md",
        "skills/ppt-master/LICENSE": "licenses/ppt-master.txt",
        "skills/ppt-master/SPONSORS.md": "licenses/SPONSORS.md",
        "skills/ppt-master/SPONSORS_CN.md": "licenses/SPONSORS_CN.md",
      },
    ],
  ],
  "service-reply": [
    [
      "anthropics/knowledge-work-plugins",
      "93a4bd1e3f6d2fcdb8a826e036fe4a2c2fa006c6",
      {
        "customer-support/skills/draft-response/SKILL.md": "references/support.md",
        LICENSE: "licenses/support.txt",
      },
    ],
  ],
  "product-copy": [
    [
      "coreyhaines31/marketingskills",
      "7f27586ad939437a79600c5643278073cdbc089d",
      {
        "skills/copywriting/SKILL.md": "references/copywriting.md",
        LICENSE: "licenses/copywriting.txt",
      },
    ],
  ],
  video: [],
};
const entries = {};
await fs.mkdir(out, { recursive: true });
for (const [id, upstreams] of Object.entries(sources)) {
  const files = { "SKILL.md": await fs.readFile(path.join(root, id, "SKILL.md"), "utf8") };
  for (const [repo, commit, paths] of upstreams) {
    await Promise.all(
      Object.entries(paths).map(async ([remote, local]) => {
        const target = path.join(cache, repo, commit, remote);
        try {
          files[local] = await fs.readFile(target, "utf8");
        } catch {
          const url = "https://raw.githubusercontent.com/" + repo + "/" + commit + "/" + remote;
          const r = await fetch(url, { signal: AbortSignal.timeout(45000) });
          if (!r.ok) throw Error(r.status + " " + url);
          files[local] = await r.text();
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, files[local]);
        }
      }),
    );
  }
  if (upstreams.length)
    files["SOURCES.txt"] = upstreams
      .map(([repo, rev]) => "https://github.com/" + repo + "/tree/" + rev)
      .join("\n");
  const script = { "shop-report": "report.cjs", presentation: "deck.cjs", video: "download.ts" }[
    id
  ];
  if (script) {
    const result = await build({
      absWorkingDir: root,
      entryPoints: [path.join(root, id, script)],
      external: ["electron"],
      define: { FRONTEND_STAGE_CSS: JSON.stringify(files["references/viewport-base.css"] || "") },
      platform: "node",
      target: "node22",
      bundle: true,
      write: false,
      minify: true,
      legalComments: "eof",
      metafile: true,
    });
    files["tool.cjs"] = result.outputFiles[0].text;
    const deps = new Set(
      Object.keys(result.metafile.inputs)
        .filter((n) => n.includes("node_modules/"))
        .map((n) => n.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1])
        .filter(Boolean),
    );
    for (const dep of deps) {
      const dir = path.resolve(root, dep);
      for (const name of await fs.readdir(dir))
        if (
          /^(license|licence|notice|copyright)(\.|$)/i.test(name) &&
          (await fs.stat(path.join(dir, name))).isFile()
        )
          files["licenses/" + dep.replaceAll("/", "_") + "_" + name] = await fs.readFile(
            path.join(dir, name),
            "utf8",
          );
    }
  }
  const data = gzipSync(
    JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)))),
    { level: 9 },
  );
  const hash = createHash("sha256").update(data).digest("hex");
  await fs.writeFile(path.join(out, hash + ".gz"), data);
  entries[id] = { version, size: data.length, sha256: hash };
}
const body = JSON.stringify({ schema: 1, skills: entries });
await fs.writeFile(
  path.join(out, "catalog.json"),
  JSON.stringify({
    body,
    signature: sign(null, Buffer.from(body), await fs.readFile(keyFile)).toString("base64"),
  }),
);
console.log(
  Object.entries(entries)
    .map(([id, v]) => id + " " + v.size + " bytes")
    .join("\n"),
);
