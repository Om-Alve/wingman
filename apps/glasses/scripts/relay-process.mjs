import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { GLASSES_DIR, killGroup, SIM_DIR, sleep, spawnGroup, stopOnSignal } from "./sim.mjs";

const RELAY_DIR = path.resolve(GLASSES_DIR, "../relay");

// Blank values beat a developer's .env, because the relay never overwrites a variable that is
// already set, so every adapter stays on its fake.
const FAKE_ADAPTERS = {
  TELEGRAM_BOT_TOKEN: "",
  TELEGRAM_BOT_USERNAME: "",
  DEEPGRAM_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  EXA_API_KEY: "",
  NOTION_TOKEN: "",
  NOTION_PROFILE_PAGE_ID: "",
  X_BEARER_TOKEN: "",
  OPENAI_COMPAT_API_KEY: "",
  OPENAI_COMPAT_BASE_URL: "",
  DECISION_BASE_URL: "",
  DECISION_API_KEY: "",
  DECISION_MODEL: "",
};

/** @typedef {"fake" | "env"} AdapterSource */
/** @typedef {"fake" | "live"} AdapterMode */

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
 * Which adapter each port runs, read from the relay's start-up lines.
 * @param {string[]} lines
 * @returns {Record<string, AdapterMode>}
 */
export function adapterModes(lines) {
  /** @type {Record<string, AdapterMode>} */
  const modes = {};
  for (const line of lines) {
    const single = line.match(/^\[relay\] (\w+) adapter: (live|fake)\b/);
    if (single?.[1] && (single[2] === "live" || single[2] === "fake")) modes[single[1]] = single[2];
    if (/^\[relay\] telegram bot @\w+ polling$/.test(line)) modes.telegram = "live";
    const several = line.match(/^\[relay\] research adapters: (.+)$/)?.[1] ?? "";
    for (const pair of several.split(", ")) {
      const [port, mode] = pair.split(" ");
      if (port && (mode === "live" || mode === "fake")) modes[port] = mode;
    }
  }
  return modes;
}

/**
 * Starts the relay with dev routes and waits for /health. `adapters: "fake"` forces every
 * credential variable empty; `"env"` leaves them to the root .env, so the adapters it
 * configures run live. Restarts with the same `logName` append to the same log; call
 * resetRelayLog first to start it empty. `startup` holds this start's `[relay]` lines. `env`
 * overrides single variables on top of either source.
 * @param {{ port: number; databasePath: string; logName: string; adapters?: AdapterSource; env?: Record<string, string> }} options
 */
export async function startRelay({ port, databasePath, logName, adapters = "fake", env = {} }) {
  const base = `http://127.0.0.1:${port}`;
  const logFile = path.join(SIM_DIR, `${logName}.log`);
  const logStart = existsSync(logFile) ? statSync(logFile).size : 0;
  const group = spawnGroup(
    logName,
    ["--import", "tsx", "src/main.ts"],
    {
      ...(adapters === "fake" ? FAKE_ADAPTERS : {}),
      ...env,
      PORT: String(port),
      DATABASE_PATH: databasePath,
      DEV_ROUTES: "1",
    },
    { cwd: RELAY_DIR, logFlags: "a" },
  );
  const pid = group.child.pid ?? -1;
  const stop = () => killGroup(pid);
  stopOnSignal(stop);
  const deadline = Date.now() + 15_000;
  let exited = false;
  void group.exited.then(() => {
    exited = true;
  });
  for (;;) {
    if (exited) throw new Error(`relay exited early; see ${logFile}`);
    const health = await fetch(`${base}/health`).catch(() => null);
    if (health?.ok) {
      // The relay prints its start-up lines in the listen callback, before it can answer.
      const startup = readFileSync(logFile)
        .subarray(logStart)
        .toString("utf8")
        .split("\n")
        .filter((line) => line.startsWith("[relay] "));
      return { base, pid, stop, startup, exited: group.exited };
    }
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

/**
 * Issues a dev pairing code and returns the page path that pairs the plugin with it.
 * @param {string} relayBase
 * @param {Record<string, string>} [extra] more query parameters, such as `say`
 */
export async function autoPairPath(relayBase, extra = {}) {
  const issued = await postJson(`${relayBase}/dev/pairing-code`);
  if (issued.ok !== true) throw new Error(`no pairing code: ${JSON.stringify(issued)}`);
  const query = new URLSearchParams({ relayUrl: relayBase, code: String(issued.code), ...extra });
  return `/?${query}`;
}
