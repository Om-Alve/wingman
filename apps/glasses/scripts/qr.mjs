import { spawnSync } from "node:child_process";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { GLASSES_DIR } from "./manifest.mjs";

const EVENHUB_BIN = path.join(GLASSES_DIR, "node_modules/@evenrealities/evenhub-cli/main.js");

const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: {
    port: { type: "string", default: "5173" },
    ip: { type: "string" },
  },
});

const lanAddress = Object.values(networkInterfaces())
  .flatMap((addresses) => addresses ?? [])
  .find((address) => address.family === "IPv4" && !address.internal)?.address;
const host = values.ip ?? lanAddress;
if (!host) {
  console.error("No LAN address found. Join the same Wi-Fi as the phone, or pass --ip <address>.");
  process.exit(1);
}

const url = `http://${host}:${values.port}`;
console.log(`Dev server URL: ${url}`);
console.log(
  `The phone can reach it only if Vite listens on the LAN: run \`pnpm --filter @backchannel/glasses dev --host --port ${values.port}\` (vite --host) in another terminal.`,
);
const { status } = spawnSync(process.execPath, [EVENHUB_BIN, "qr", "--url", url], {
  cwd: GLASSES_DIR,
  stdio: "inherit",
});
process.exit(status ?? 1);
