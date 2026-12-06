import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const [version, arch, output] = process.argv.slice(2);
if (
  !/^\d+\.\d+\.\d+-dev\.\d+$/.test(version ?? "") ||
  !["arm64", "x64"].includes(arch) ||
  !output
) {
  throw new Error("Usage: node scripts/build-macos-beta.mjs X.Y.Z-dev.N arm64|x64 OUTPUT_ROOT");
}
if (process.platform !== "darwin")
  throw new Error("The signed desktop release requires a macOS host.");

const profile = process.env.APPLE_KEYCHAIN_PROFILE;
const team = process.env.APPLE_TEAM_ID;
if (!profile || !/^[A-Z0-9]{10}$/.test(team ?? "")) {
  throw new Error(
    "Set APPLE_TEAM_ID and an existing notarytool APPLE_KEYCHAIN_PROFILE on this Mac.",
  );
}
const credentials = ["--keychain-profile", profile];
if (process.env.APPLE_KEYCHAIN) credentials.push("--keychain", process.env.APPLE_KEYCHAIN);
const run = (command, args) => execFileSync(command, args, { encoding: "utf8" });
run("xcrun", ["notarytool", "history", ...credentials, "--output-format", "json"]);
if (!process.env.CSC_LINK) {
  const identities = run("security", ["find-identity", "-v", "-p", "codesigning"]);
  assert(
    identities
      .split("\n")
      .some(
        (line) => line.includes("Developer ID Application:") && line.includes("(" + team + ")"),
      ),
    "Missing Developer ID Application signing identity for the requested team.",
  );
}
function verifySigner(filename) {
  run("codesign", [
    "--verify",
    "--strict",
    ...(filename.endsWith(".app") ? ["--deep"] : []),
    filename,
  ]);
  const display = spawnSync("codesign", ["-dvvv", filename], { encoding: "utf8" });
  assert.equal(display.status, 0, "Could not inspect the signature");
  const lines = display.stderr.split("\n");
  assert(
    lines.includes("TeamIdentifier=" + team) &&
      lines.some((line) => line.startsWith("Authority=Developer ID Application:")),
    "Unexpected Developer ID signatory",
  );
}
const root = path.resolve(import.meta.dirname, "..");
const desktopRequire = createRequire(path.join(root, "apps/desktop/package.json"));
const builderRequire = createRequire(desktopRequire.resolve("electron-builder"));
const libraryRequire = createRequire(builderRequire.resolve("app-builder-lib/package.json"));
const yaml = libraryRequire("js-yaml");
// Use the same implementation that produced the ZIP and DMG differential updates.
const { buildBlockMap } = libraryRequire("./out/targets/blockmap/blockmap.js");
const feed = "https://890agent.com/updates/desktop/beta/mac-" + arch + "/";
const parent = path.resolve(output, version);
const destination = path.join(parent, "mac-" + arch);
await mkdir(parent, { recursive: true });
if (
  await access(destination).then(
    () => true,
    () => false,
  )
) {
  throw new Error("An output already exists at " + destination + ". Use a fresh output root.");
}
const work = await mkdtemp(path.join(tmpdir(), "890-mac-beta-"));
const ready = await mkdtemp(path.join(parent, ".candidate-"));
try {
  execFileSync(
    process.execPath,
    [
      path.join(root, "scripts/build-desktop-artifact.ts"),
      "--platform",
      "mac",
      "--target",
      "dmg",
      "--arch",
      arch,
      "--build-version",
      version,
      "--signed",
      "--output-dir",
      work,
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, AGENT890_DESKTOP_UPDATE_URL: feed },
    },
  );
  const base = "890-Agent-" + version + "-" + arch;
  const dmgName = base + ".dmg";
  const zipName = base + ".zip";
  const dmg = path.join(work, dmgName);
  const zip = path.join(work, zipName);
  const manifestName = "latest-mac.yml";
  const manifest = yaml.load(await readFile(path.join(work, manifestName), "utf8"));
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.files.map((file) => file.url).sort(), [dmgName, zipName]);
  assert.equal(manifest.path, zipName);

  const expanded = path.join(work, "expanded");
  run("ditto", ["-x", "-k", zip, expanded]);
  const app = path.join(expanded, "890 Agent.app");
  const contents = path.join(app, "Contents");
  verifySigner(app);
  run("xcrun", ["stapler", "validate", app]);
  run("spctl", ["--assess", "--type", "execute", app]);
  const plist = path.join(contents, "Info.plist");
  assert.equal(
    run("plutil", ["-extract", "CFBundleIdentifier", "raw", plist]).trim(),
    "com.agent890.desktop",
  );
  assert.equal(
    run("plutil", ["-extract", "CFBundleShortVersionString", "raw", plist]).trim(),
    version,
  );
  const executable = run("plutil", ["-extract", "CFBundleExecutable", "raw", plist]).trim();
  const cpu = arch === "x64" ? "x86_64" : "arm64";
  run("lipo", ["-verify_arch", cpu, path.join(contents, "MacOS", executable)]);
  run("lipo", [
    "-verify_arch",
    cpu,
    path.join(contents, "Resources", "agent890-engine", "darwin-" + arch, "bin", "codex"),
  ]);
  const packagedFeed = yaml.load(
    await readFile(path.join(contents, "Resources/app-update.yml"), "utf8"),
  );
  assert.equal(packagedFeed.url, feed);
  assert.equal(packagedFeed.useMultipleRangeRequest, false);

  verifySigner(dmg);
  const submission = JSON.parse(
    run("xcrun", [
      "notarytool",
      "submit",
      dmg,
      "--wait",
      ...credentials,
      "--output-format",
      "json",
    ]),
  );
  assert.equal(
    submission.status,
    "Accepted",
    "Apple rejected the DMG. Review notary submission " + submission.id,
  );
  run("xcrun", ["stapler", "staple", dmg]);
  run("xcrun", ["stapler", "validate", dmg]);
  verifySigner(dmg);
  run("spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", dmg]);

  // Stapling changes the DMG bytes. Final checksums and blockmaps must describe those bytes.
  for (const file of manifest.files) {
    const finalFile = path.join(ready, file.url);
    await copyFile(path.join(work, file.url), finalFile);
    const info = await buildBlockMap(finalFile, "gzip", finalFile + ".blockmap");
    if (file.url === zipName) {
      assert.equal(info.sha512, file.sha512);
      assert.equal(info.size, file.size);
      assert.equal(manifest.sha512, file.sha512);
    }
    Object.assign(file, info);
  }
  await writeFile(path.join(ready, manifestName), yaml.dump(manifest, { lineWidth: -1 }));
  await rename(ready, destination);
  console.log("Verified macOS release files:", destination);
} finally {
  await rm(work, { recursive: true, force: true });
  await rm(ready, { recursive: true, force: true });
}
