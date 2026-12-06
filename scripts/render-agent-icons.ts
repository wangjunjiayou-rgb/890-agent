import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { BRAND_ASSET_PATHS as assets, resolveWebIconOverrides } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const root = path.resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const icon = await readFile(path.join(root, "assets/prod/logo.svg"), "utf8");
const outputs = new Map<string, Buffer>();

async function png(source: string, size: number) {
  return sharp(Buffer.from(source), { density: 192 }).resize(size, size).png().toBuffer();
}

async function desktopIcons() {
  const renditions = await Promise.all(
    WINDOWS_ICON_SIZES.map(async (size) => ({
      size,
      contents: await png(icon, size),
    })),
  );
  const ico = encodePngIco(renditions);
  const universal = await png(icon, 1024);
  const mac = await sharp(await png(icon, 824))
    .extend({ top: 100, bottom: 100, left: 100, right: 100, background: "#00000000" })
    .png()
    .toBuffer();
  const stages = [
    [
      "development",
      assets.developmentIosIconPng,
      assets.developmentUniversalIconPng,
      assets.developmentDesktopIconPng,
      assets.developmentWindowsIconIco,
    ],
    [
      "nightly",
      assets.nightlyIosIconPng,
      assets.nightlyLinuxIconPng,
      assets.nightlyMacIconPng,
      assets.nightlyWindowsIconIco,
    ],
    [
      "production",
      assets.productionIosIconPng,
      assets.productionLinuxIconPng,
      assets.productionMacIconPng,
      assets.productionWindowsIconIco,
    ],
  ] as const;
  const web = new Map<string, Buffer>([["favicon.ico", ico]]);
  for (const [name, size] of [
    ["favicon-16x16.png", 16],
    ["favicon-32x32.png", 32],
    ["apple-touch-icon.png", 180],
    ["icon-192x192.png", 192],
    ["icon-512x512.png", 512],
  ] as const) {
    web.set(name, await png(icon, size));
  }
  for (const [stage, ios, linux, macos, windows] of stages) {
    outputs.set(ios, universal);
    outputs.set(linux, universal);
    outputs.set(macos, mac);
    outputs.set(windows, ico);
    for (const entry of resolveWebIconOverrides(stage, "apps/web/public")) {
      const name = path.posix.basename(entry.targetRelativePath);
      const content = web.get(name)!;
      outputs.set(entry.sourceRelativePath, content);
      outputs.set(entry.targetRelativePath, content);
      if (!name.startsWith("icon-")) outputs.set("apps/marketing/public/" + name, content);
    }
  }
}

async function androidIcons() {
  const asset = (name: string) => "apps/mobile/assets/android-" + name + ".png";
  const mark = await readFile(path.join(root, "assets/prod/app-icon.icon/Assets/text.svg"), "utf8");
  const monochrome = mark
    .replace('fill="url(#silverMark)"', 'fill="#fff"')
    .replace('stroke="url(#bevel)"', 'stroke="none"');
  const safe = (art: string) => art.replace('viewBox="0 0 128 128"', 'viewBox="-28 -28 184 184"');
  const background =
    '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#000"/></svg>';
  const splash = safe(mark).replace(
    "</defs>",
    '</defs><rect x="-28" y="-28" width="184" height="184" fill="#000"/>',
  );
  outputs.set(asset("icon-foreground"), await png(safe(mark), 432));
  outputs.set(asset("icon-mark"), await png(safe(monochrome), 432));
  outputs.set(asset("notification-icon"), await png(monochrome, 96));
  for (const stage of ["dev", "nightly", "prod"]) {
    outputs.set(asset("splash-icon-" + stage), await png(splash, 1152));
    if (stage !== "prod")
      outputs.set(asset("icon-background-" + stage), await png(background, 432));
  }
}

if (!process.argv.includes("--android")) await desktopIcons();
await androidIcons();
for (const [relative, contents] of outputs) {
  const file = path.join(root, relative);
  if (check) {
    if (!(await readFile(file)).equals(contents)) throw new Error("Icon differs: " + relative);
  } else {
    await writeFile(file, contents);
  }
}
console.log((check ? "Verified " : "Rendered ") + outputs.size + " brand assets.");
