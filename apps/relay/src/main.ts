import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { getRequestListener } from "@hono/node-server";
import { createApp } from "./app";
import { miniappUrl, parseConfig, RELAY_DIR } from "./config";
import { openDatabase } from "./db/database";
import { MINIAPP_BUILD_COMMAND, miniappBuilt } from "./miniapp/static";
import { cryptoRandom } from "./pairing/pairing";
import { createServices } from "./services";
import { wireRelay } from "./wiring";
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
const services = createServices(
  db,
  { now: () => new Date(), newId: randomUUID, ...cryptoRandom },
  config,
);
const app = createApp({
  services,
  startedAt: new Date(),
  devRoutes: config.devRoutes,
  telegram: config.telegram,
  miniappDist: config.miniappDist,
});
const { hub } = wireRelay(services);

const server = createServer(getRequestListener(app.fetch));
const sockets = attachWebSocket(server, hub);

const { telegramBot } = services;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function startTelegram(): void {
  if (telegramBot === null) {
    console.log("[relay] telegram adapter: fake");
    return;
  }
  console.log(`[relay] telegram bot @${telegramBot.botUsername} polling`);
  telegramBot.start().catch((error: unknown) => {
    console.error(
      `[relay] telegram bot @${telegramBot.botUsername} stopped: ${errorMessage(error)}`,
    );
    process.exit(1);
  });
}

server.listen(config.port, () => {
  console.log(`[relay] listening on http://localhost:${config.port} (WebSocket ${WS_PATH})`);
  if (config.devRoutes) console.log("[relay] dev routes enabled");
  console.log(
    config.publicUrl === null
      ? "[relay] mini app: no PUBLIC_URL, bot button disabled"
      : `[relay] mini app at ${miniappUrl(config.publicUrl)}`,
  );
  if (!miniappBuilt(config.miniappDist)) {
    console.log(
      `[relay] mini app not built in ${config.miniappDist}; run ${MINIAPP_BUILD_COMMAND}`,
    );
  }
  console.log(`[relay] stt adapter: ${services.adapterModes.stt}`);
  console.log(
    `[relay] llm adapter: ${config.anthropic === null ? "fake" : `live (${config.anthropic.model})`}`,
  );
  console.log(`[relay] brief writer: ${services.briefModel}`);
  console.log(`[relay] cue adapter: ${services.adapterModes.cue} (${services.cueModel})`);
  console.log(
    config.decision === null || services.adapterModes.cue !== "live"
      ? "[relay] decider: off"
      : `[relay] decider: on (${config.decision.model})`,
  );
  const { profile, research, social } = services.adapterModes;
  console.log(
    `[relay] research adapters: profile ${profile}, research ${research}, social ${social}`,
  );
  startTelegram();
});

async function shutdown(): Promise<void> {
  await telegramBot?.stop().catch((error: unknown) => {
    console.error(`[relay] telegram bot did not stop cleanly: ${errorMessage(error)}`);
  });
  sockets.close();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
