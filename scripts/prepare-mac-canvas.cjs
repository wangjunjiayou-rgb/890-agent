const { execFileSync } = require("node:child_process");
const path = require("node:path");
const prepareCache = require("./prepare-server-compile-cache.cjs");

module.exports = async (context) => {
  const product = context.packager.appInfo.productFilename;
  const source = path.resolve(__dirname, "../.generated/canvas-build/890-canvas");
  const target = path.join(context.appOutDir, product + ".app", "Contents/Resources/890-canvas");
  // Keep the relative symlinks in Python.framework intact for Apple's nested signing pass.
  execFileSync("/usr/bin/ditto", [source, target]);
  await prepareCache(context);
};
