import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

export async function prepareWindowsConnectors(root, destination) {
  const cache = path.join(root, ".generated", "connector-cache");
  await fs.mkdir(cache, { recursive: true });
  const specs = [
    [
      "wecom",
      "wecom.tgz",
      "https://registry.npmjs.org/@wecom/cli-win32-x64/-/cli-win32-x64-1.3.4.tgz",
      "sha512",
      "FomGDkkDVZpKB9GZjAdMvR7491z9DMiaEzYQyDkA+3Yx6I100gJFnIJ31VZr6oMIRrZCT19GzNP+7c4DzuoPbg==",
      "package/bin/wecom-cli.exe",
      "package/LICENSE",
    ],
    [
      "feishu",
      "lark.zip",
      "https://github.com/larksuite/cli/releases/download/v1.0.100/lark-cli-1.0.100-windows-amd64.zip",
      "sha256",
      "93118ca1992b4e5f1a40c14301f6fbde703d5e9160a9113099e409b4bd1c1d8d",
      "lark-cli.exe",
      "LICENSE",
    ],
  ];
  for (const [id, name, url, algorithm, digest, exe, license] of specs) {
    const archive = path.join(cache, name);
    const check = async () =>
      createHash(algorithm)
        .update(await fs.readFile(archive))
        .digest(algorithm === "sha512" ? "base64" : "hex") === digest;
    if (!(await check().catch(() => false))) {
      execFileSync("curl", ["--fail", "--location", "--retry", "2", "--output", archive, url]);
      if (!(await check())) throw Error(id + " archive checksum mismatch");
    }
    for (const [member, target] of [
      [exe, id + "-cli.exe"],
      [license, id + "-LICENSE"],
    ]) {
      const bytes = execFileSync("tar", ["-xOf", archive, member], {
        maxBuffer: 128 * 1024 * 1024,
      });
      const file = path.join(destination, target);
      if (
        !(await fs.readFile(file).then(
          (b) => b.equals(bytes),
          () => false,
        ))
      )
        await fs.writeFile(file, bytes);
    }
  }
}
