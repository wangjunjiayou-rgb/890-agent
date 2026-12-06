#!/usr/bin/env node

// @effect-diagnostics-next-line nodeBuiltinImport:off -- hash large installers incrementally
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { parseUpdateManifest } from "./lib/update-manifest.ts";

class InvalidFeed extends Schema.TaggedError<InvalidFeed, { readonly brand: unique symbol }>()(
  "InvalidFeed",
  { message: Schema.String },
) {}
const invalid = (message: string) => new InvalidFeed({ message });

const Blockmap = Schema.Struct({
  version: Schema.Literal("2"),
  files: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      offset: Schema.Number,
      sizes: Schema.Array(Schema.Number),
      checksums: Schema.Array(Schema.String),
    }),
  ),
});

const readAsset = (url: URL) =>
  HttpClient.get(url).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

export const verifyDesktopUpdateFeed = Effect.fn("verifyDesktopUpdateFeed")(function* (
  source: string,
  version: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const remote = /^\w+:\/\//.test(source)
    ? yield* Effect.try({ try: () => new URL(source), catch: () => invalid("Invalid feed URL.") })
    : undefined;
  if (
    remote &&
    (remote.protocol !== "https:" ||
      remote.username ||
      remote.password ||
      remote.search ||
      remote.hash)
  ) {
    return yield* invalid(
      "Use a public HTTPS feed directory without credentials, query or fragment.",
    );
  }
  if (remote && !remote.pathname.endsWith("/")) remote.pathname += "/";
  const directory = remote
    ? yield* fs.makeTempDirectoryScoped({ prefix: "890-update-verify-" })
    : path.resolve(source);
  const manifest = remote
    ? yield* (yield* readAsset(new URL("latest.yml", remote))).text
    : yield* fs.readFileString(path.join(directory, "latest.yml"));
  const parsed = yield* Effect.try({
    try: () => parseUpdateManifest(manifest, "latest.yml", "Windows"),
    catch: (cause) => invalid(String(cause)),
  });
  if (parsed.version !== version || !/^[\w.+-]+$/.test(version)) {
    return yield* invalid(`Expected ${version} in latest.yml, found ${parsed.version}.`);
  }
  const installers = parsed.files.filter((file) => file.url.endsWith(".exe"));
  const expectedNames = new Set(["x64", "arm64"].map((arch) => `890-Agent-${version}-${arch}.exe`));
  if (!installers.length || installers.some((file) => !expectedNames.delete(file.url))) {
    return yield* invalid(
      "Missing installer, duplicate architecture, or unexpected installer filename.",
    );
  }
  const requiredNames = new Set(installers.flatMap(({ url }) => [url, `${url}.blockmap`]));
  if (parsed.files.some((file) => !requiredNames.has(file.url))) {
    return yield* invalid("Unexpected file in Windows update manifest.");
  }
  for (const name of requiredNames) {
    const local = path.join(directory, name);
    if (remote) {
      const response = yield* readAsset(new URL(name, remote));
      yield* Stream.run(response.stream, fs.sink(local));
    }
    const file = parsed.files.find((entry) => entry.url === name);
    if (file) {
      const info = yield* fs.stat(local);
      if (Number(info.size) !== file.size || !file.size) {
        return yield* invalid(`${name}: size differs from latest.yml.`);
      }
      const hash = createHash("sha512");
      yield* Stream.runForEach(fs.stream(local), (bytes) => Effect.sync(() => hash.update(bytes)));
      if (hash.digest("base64") !== file.sha512) {
        return yield* invalid(`${name}: SHA-512 differs from latest.yml.`);
      }
    }
  }
  for (const file of installers) {
    const packed = yield* fs.readFile(path.join(directory, `${file.url}.blockmap`));
    const json = yield* Effect.try({
      try: () => gunzipSync(packed, { maxOutputLength: 32 * 1024 * 1024 }).toString("utf8"),
      catch: () => invalid(`${file.url}.blockmap: invalid gzip data.`),
    });
    const map = yield* Schema.decodeEffect(Schema.fromJsonString(Blockmap))(json);
    const [section] = map.files;
    if (
      map.files.length !== 1 ||
      !section ||
      section.name !== "file" ||
      section.offset !== 0 ||
      section.sizes.length !== section.checksums.length ||
      section.sizes.some((size) => !Number.isSafeInteger(size) || size <= 0) ||
      section.checksums.some((sum) => !sum.length) ||
      section.sizes.reduce((total, size) => total + size, 0) !== file.size
    ) {
      return yield* invalid(`${file.url}.blockmap does not describe the whole installer.`);
    }
    const productVersion = yield* spawner.string(
      ChildProcess.make(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Diagnostics.FileVersionInfo]::GetVersionInfo($env:AGENT890_VERIFY_EXE).ProductVersion",
        ],
        { extendEnv: true, env: { AGENT890_VERIFY_EXE: path.join(directory, file.url) } },
      ),
    );
    if (productVersion.trim() !== version) {
      return yield* invalid(`${file.url}: embedded ProductVersion does not match ${version}.`);
    }
    if (remote) {
      const response = yield* HttpClient.get(new URL(file.url, remote), {
        headers: { Range: "bytes=0-1" },
      });
      if (
        (response.status !== 206 && response.status !== 200) ||
        response.headers["content-range"] !== `bytes 0-1/${file.size}`
      ) {
        return yield* invalid(`${file.url}: server did not return the requested byte range.`);
      }
      const bytes = new Uint8Array(yield* response.arrayBuffer);
      if (bytes.length !== 2 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) {
        return yield* invalid(`${file.url}: invalid range contents.`);
      }
    }
    yield* Effect.log(
      `${file.url}: ${file.size} bytes, SHA-512, blockmap and ProductVersion verified.`,
    );
  }
}, Effect.scoped);

if (import.meta.main) {
  const command = Command.make(
    "verify-desktop-update-feed",
    {
      source: Argument.String("source").pipe(
        Argument.withDescription(
          "Local delivery directory or public HTTPS generic feed directory.",
        ),
      ),
      version: Flag.String("expected-version").pipe(
        Flag.withDescription("Expected embedded Windows installer version and latest.yml version."),
      ),
    },
    ({ source, version }) => verifyDesktopUpdateFeed(source, version),
  ).pipe(
    Command.withDescription(
      "Verify an 890 Windows customer update feed on Windows without publishing.",
    ),
  );
  Command.run(command, { version: "1" }).pipe(
    Effect.provide([NodeServices.layer, FetchHttpClient.layer]),
    NodeRuntime.runMain,
  );
}
