import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { parseConfig, RELAY_DIR } from "./config";
import { openDatabase } from "./db/database";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`[relay] config: ${problem}`);
  process.exit(1);
}
const { config } = parsed;

const db = openDatabase(config.databasePath);
const app = createApp({ db, startedAt: new Date() });

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[relay] listening on http://localhost:${info.port}`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
