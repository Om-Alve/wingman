import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app";
import { parseConfig, RELAY_DIR } from "./config";
import { openDatabase } from "./db/database";
import { cryptoRandom } from "./pairing/pairing";
import { createServices } from "./services";
import { Hub, sessionDeps } from "./ws/hub";
import { attachWebSocket, WS_PATH } from "./ws/server";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`[relay] config: ${problem}`);
  process.exit(1);
}
const { config } = parsed;

const db = openDatabase(config.databasePath);
const services = createServices(db, {
  now: () => new Date(),
  newId: randomUUID,
  ...cryptoRandom,
});
const app = createApp({ services, startedAt: new Date(), devRoutes: config.devRoutes });
const hub = new Hub(sessionDeps(services));

const server = createServer(getRequestListener(app.fetch));
const sockets = attachWebSocket(server, hub);

server.listen(config.port, () => {
  console.log(`[relay] listening on http://localhost:${config.port} (WebSocket ${WS_PATH})`);
  if (config.devRoutes) console.log("[relay] dev routes enabled");
});

function shutdown(): void {
  sockets.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
