import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import {
  BUILD_MODE,
  devFlag,
  GLASSES_DIR,
  installedSdkVersion,
  MANIFEST_PATH,
  REPO_ROOT,
  writeManifest,
} from "./manifest.mjs";
import { embeddedSecretNames, readBuiltFiles, readEnvFiles } from "./secrets.mjs";

const DIST_DIR = path.join(GLASSES_DIR, "dist");
const OUTPUT = "backchannel.ehpk";
const VITE_BIN = path.join(GLASSES_DIR, "node_modules/vite/bin/vite.js");
const EVENHUB_BIN = path.join(GLASSES_DIR, "node_modules/@evenrealities/evenhub-cli/main.js");

/** @param {string[]} args */
function runNode(args) {
  const { status } = spawnSync(process.execPath, args, { cwd: GLASSES_DIR, stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
}

rmSync(path.join(GLASSES_DIR, OUTPUT), { force: true });

const manifest = writeManifest({ dev: devFlag() });
if (!manifest.ok) {
  console.error(manifest.error);
  process.exit(2);
}
console.log(`Wrote ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);

runNode([VITE_BIN, "build", "--mode", BUILD_MODE]);

const leaked = embeddedSecretNames(readEnvFiles(REPO_ROOT, BUILD_MODE), readBuiltFiles(DIST_DIR));
if (leaked.length > 0) {
  console.error(
    `dist/ contains the value of ${leaked.join(", ")}. Anyone can unpack an .ehpk, so the ` +
      "plugin must not embed a secret. Remove it from the client code and pack again.",
  );
  process.exit(1);
}
console.log("Secret scan passed.");

runNode([
  EVENHUB_BIN,
  "pack",
  "app.json",
  "dist",
  "-o",
  OUTPUT,
  "--sdk-ver",
  installedSdkVersion(),
]);
