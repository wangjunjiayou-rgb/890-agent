import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

const macChecksums = {
  "darwin-arm64": {
    cpu: "arm64",
    wecom: "mktTGWYWqwE5exPs/vdiYcwas77G7DPEhAmj1Hl0LqQHUp6tfwplSfJQ/TaESZvmKtoqDglrywtIQeJ0ksFsWA==",
    feishu: "d068a27f608335016a8a7fb1b3cd1fccfb96bda92075a027e2bf1c4c23134e30",
  },
  "darwin-x64": {
    cpu: "amd64",
    wecom: "w9TuS95c06uyqbylxNjBCtC3GvR/6Vf6WK1zvsIcif7ivUq6Gu5scssagbD6rBWwhQUJ6o2MQKufpa439mL8bg==",
    feishu: "7f5d442e5da3ae62b03a5b552880b651637b16b2eed91b588afaca6d72a6643a",
  },
};

export async function prepareConnectors(root, destination, target) {
  const mac = macChecksums[target];
  if (!mac && target !== "win32-x64") throw Error("Unsupported connector platform: " + target);
  const extension = mac ? "" : ".exe";
  const cache = path.join(root, ".generated", "connector-cache");
  await fs.mkdir(cache, { recursive: true });
  const specs = [
    [
      "wecom",
      mac ? "wecom-" + target + ".tgz" : "wecom.tgz",
      `https://registry.npmjs.org/@wecom/cli-${target}/-/cli-${target}-1.3.4.tgz`,
      "sha512",
      mac?.wecom ?? "FomGDkkDVZpKB9GZjAdMvR7491z9DMiaEzYQyDkA+3Yx6I100gJFnIJ31VZr6oMIRrZCT19GzNP+7c4DzuoPbg==",
      "package/bin/wecom-cli" + extension,
      "package/LICENSE",
    ],
    [
      "feishu",
      mac ? "lark-" + target + ".tar.gz" : "lark.zip",
      "https://github.com/larksuite/cli/releases/download/v1.0.100/lark-cli-1.0.100-" +
        (mac ? "darwin-" + mac.cpu + ".tar.gz" : "windows-amd64.zip"),
      "sha256",
      mac?.feishu ?? "93118ca1992b4e5f1a40c14301f6fbde703d5e9160a9113099e409b4bd1c1d8d",
      "lark-cli" + extension,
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
      [exe, id + "-cli" + extension],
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
      if (mac && member === exe) await fs.chmod(file, 0o755);
    }
  }
}
