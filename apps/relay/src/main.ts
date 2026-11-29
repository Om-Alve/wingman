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
import { registerTelegramWebhook } from "./telegram-webhook";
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
  owner: config.owner,
});
const { hub } = wireRelay(services);

const server = createServer(getRequestListener(app.fetch));
const sockets = attachWebSocket(server, hub);

server.listen(config.port, () => {
  console.log(`[relay] listening on http://localhost:${config.port} (WebSocket ${WS_PATH})`);
  if (config.devRoutes) console.log("[relay] dev routes enabled");
  if (config.traceFile !== null) {
    console.log(`[relay] trace on: what is said and shown is written to ${config.traceFile}`);
  }
  console.log(`[relay] stt adapter: ${services.adapterModes.stt}`);
  console.log(
    config.voiceprintModel === null
      ? "[relay] voiceprint: off, set VOICE_MODEL_PATH to tell the wearer's voice from others"
      : "[relay] voiceprint: on",
  );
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
  const { wearer, total } = config.usage;
  console.log(
    `[relay] daily allowance per wearer: ${wearer.briefs} briefs, ${wearer.live_seconds / 60} live minutes; ceiling for all: ${total.briefs ?? "no"} briefs, ${total.live_seconds === undefined ? "no" : total.live_seconds / 60} live minutes`,
  );
  console.log(
    config.notionOAuth === null
      ? "[relay] notion sign-in: off, set NOTION_OAUTH_CLIENT_ID, NOTION_OAUTH_CLIENT_SECRET, SECRETS_KEY, and PUBLIC_URL to turn it on"
      : `[relay] notion sign-in: on, Notion returns to ${config.notionOAuth.publicUrl}`,
  );
  const { profile, research, social } = services.adapterModes;
  console.log(
    `[relay] research adapters: profile ${profile}, research ${research}, social ${social}`,
  );
  if (config.telegram === null) {
    console.log("[relay] telegram: off, set TELEGRAM_BOT_TOKEN to send debriefs");
  } else if (config.publicUrl === null) {
    console.log("[relay] telegram webhook: off, set PUBLIC_URL for wearers to connect their chats");
  } else {
    void registerTelegramWebhook(config.telegram, config.publicUrl).then(console.log);
  }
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
