import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { RELAY_DIR } from "../src/config.ts";
import { ownerCodeReport, requestOwnerCode } from "../src/pairing/owner-code.ts";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: { url: { type: "string" } },
});

const relayUrl = (values.url ?? `http://localhost:${process.env.PORT || 8787}`).replace(/\/+$/, "");
const secret = process.env.PAIRING_SECRET ?? "";
if (secret === "") {
  console.error(
    "pair: set PAIRING_SECRET in the repository root .env, the same value the relay runs with.",
  );
  process.exit(2);
}

const result = await requestOwnerCode({ relayUrl, secret, fetchImpl: fetch });
const lines = ownerCodeReport(result, relayUrl, new Date());
if (result.kind === "issued") {
  console.log(lines.join("\n"));
} else {
  console.error(`pair: ${lines.join("\n")}`);
  process.exit(1);
}
