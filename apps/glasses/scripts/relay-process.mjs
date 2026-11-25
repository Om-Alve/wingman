import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { GLASSES_DIR, killGroup, SIM_DIR, sleep, spawnGroup } from "./sim.mjs";

const RELAY_DIR = path.resolve(GLASSES_DIR, "../relay");

// Blank values beat a developer's .env, because the relay never overwrites a variable that is
// already set, so every adapter stays on its fake.
const FAKE_ADAPTERS = {
  TELEGRAM_BOT_TOKEN: "",
  TELEGRAM_BOT_USERNAME: "",
  DEEPGRAM_API_KEY: "",
  ANTHROPIC_API_KEY: "",
};

/** @param {number} port */
function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

/**
 * The first free port in the range, or any free port the OS picks when no range is given.
 * @param {{ first: number; last: number }} [range]
 * @returns {Promise<number>}
 */
export async function sparePort(range) {
  if (range !== undefined) {
    for (let port = range.first; port <= range.last; port++) {
      if (await portIsFree(port)) return port;
    }
    throw new Error(`no free port from ${range.first} to ${range.last}`);
  }
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Starts the relay with dev routes and fake adapters, and waits for /health. Restarts with the
 * same `logName` append to the same log; call resetRelayLog first to start it empty.
 * @param {{ port: number; databasePath: string; logName: string }} options
 */
export async function startRelay({ port, databasePath, logName }) {
  const base = `http://127.0.0.1:${port}`;
  const group = spawnGroup(
    logName,
    ["--import", "tsx", "src/main.ts"],
    { ...FAKE_ADAPTERS, PORT: String(port), DATABASE_PATH: databasePath, DEV_ROUTES: "1" },
    { cwd: RELAY_DIR, logFlags: "a" },
  );
  const pid = group.child.pid ?? -1;
  const stop = () => killGroup(pid);
  const deadline = Date.now() + 15_000;
  let exited = false;
  void group.exited.then(() => {
    exited = true;
  });
  for (;;) {
    if (exited) throw new Error(`relay exited early; see ${SIM_DIR}/${logName}.log`);
    const health = await fetch(`${base}/health`).catch(() => null);
    if (health?.ok) return { base, pid, stop };
    if (Date.now() > deadline) {
      await stop();
      throw new Error("relay /health did not answer within 15 seconds");
    }
    await sleep(100);
  }
}

/** @param {string} logName */
export function resetRelayLog(logName) {
  mkdirSync(SIM_DIR, { recursive: true });
  writeFileSync(path.join(SIM_DIR, `${logName}.log`), "");
}

/** @param {string} url */
export async function getJson(url) {
  return (await fetch(url)).json();
}

/**
 * @param {string} url
 * @param {unknown} [body]
 */
export async function postJson(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return response.json();
}
