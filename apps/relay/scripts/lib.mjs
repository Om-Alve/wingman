import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STEP_TIMEOUT_MS = 5_000;
// Smoke relays stay inside this range so they never collide with other local relays.
// SMOKE_PORT_FIRST and SMOKE_PORT_LAST narrow it when several smoke runs share a machine.
const SMOKE_PORTS = {
  first: Number(process.env.SMOKE_PORT_FIRST ?? 8800),
  last: Number(process.env.SMOKE_PORT_LAST ?? 8849),
};

// Smoke relays never reach a live service, whatever the developer .env holds. The relay
// loads .env without overriding variables that are already set, even to an empty string.
const OFFLINE_ENV = {
  DEEPGRAM_API_KEY: "",
  ANTHROPIC_API_KEY: "",
  OPENAI_COMPAT_API_KEY: "",
  OPENAI_COMPAT_BASE_URL: "",
  DECISION_BASE_URL: "",
  DECISION_API_KEY: "",
  DECISION_MODEL: "",
  EXA_API_KEY: "",
  NOTION_TOKEN: "",
  NOTION_PROFILE_PAGE_ID: "",
  X_BEARER_TOKEN: "",
  DEMO_MEETING: "",
  VOICE_MODEL_PATH: "",
};

// Eval scripts read their keys from the repo root .env. Already-set variables win.
export function loadRootEnv() {
  const rootEnvFile = resolve(RELAY_DIR, "../../.env");
  if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);
}

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

const results = [];

export function check(name, passed, detail) {
  results.push(passed);
  console.log(
    `${passed ? "PASS" : "FAIL"} ${name}${passed || detail === undefined ? "" : `: ${detail}`}`,
  );
}

export async function runSmoke(steps) {
  try {
    await steps();
  } catch (error) {
    check("smoke run completed", false, error instanceof Error ? error.message : String(error));
  }
  process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
}

// Binds the way the relay does, on every interface. A probe on 127.0.0.1 alone succeeds
// on macOS while another relay holds the same port on the IPv6 wildcard.
function portIsFree(port) {
  return new Promise((resolvePort) => {
    const probe = createServer();
    probe.once("error", () => resolvePort(false));
    probe.listen(port, () => probe.close(() => resolvePort(true)));
  });
}

export async function sparePort(range = SMOKE_PORTS, from = range.first) {
  for (let port = from; port <= range.last; port++) {
    if (await portIsFree(port)) return port;
  }
  throw new Error(`no free port from ${from} to ${range.last}`);
}

function withTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), STEP_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Another process can take the probed port before the relay binds it. The relay then
// exits, the port stays held, and the next candidate is tried.
export async function startRelay(devRoutes, env = {}) {
  let from = SMOKE_PORTS.first;
  for (;;) {
    const port = await sparePort(SMOKE_PORTS, from);
    try {
      return await launchRelay(port, devRoutes, env);
    } catch (error) {
      if (await portIsFree(port)) throw error;
      from = port + 1;
    }
  }
}

async function launchRelay(port, devRoutes, env) {
  const dir = mkdtempSync(join(tmpdir(), "relay-smoke-"));
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: RELAY_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dir, "relay.db"),
      DEV_ROUTES: devRoutes ? "1" : "0",
      ...OFFLINE_ENV,
      ...env,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  const relay = {
    base: `http://127.0.0.1:${port}`,
    ws: `ws://127.0.0.1:${port}/ws`,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const stopped = await Promise.race([
          exited.then(() => true),
          new Promise((r) => setTimeout(() => r(false), STEP_TIMEOUT_MS)),
        ]);
        if (!stopped) {
          child.kill("SIGKILL");
          await exited;
        }
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
  try {
    await waitForHealth(relay.base, exited);
  } catch (error) {
    await relay.stop();
    throw error;
  }
  return relay;
}

async function waitForHealth(base, exited) {
  let dead = false;
  exited.then(() => {
    dead = true;
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (dead) throw new Error("relay exited before /health answered");
    const res = await fetch(`${base}/health`).catch(() => null);
    if (res?.ok) return;
    await sleep(100);
  }
  throw new Error("relay /health did not answer within 15 seconds");
}

export async function getJson(url) {
  const res = await fetch(url);
  return { status: res.status, json: await res.json() };
}

export async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

export function openSocket(url) {
  const socket = new WebSocket(url);
  const inbox = [];
  const waiters = [];
  let closed = false;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else inbox.push(message);
  });
  const closedPromise = new Promise((r) =>
    socket.addEventListener("close", () => {
      closed = true;
      r();
    }),
  );
  return {
    opened: withTimeout(
      new Promise((r, reject) => {
        socket.addEventListener("open", r, { once: true });
        socket.addEventListener("error", () => reject(new Error("socket error")), { once: true });
      }),
      "socket open",
    ),
    send: (message) => socket.send(JSON.stringify(message)),
    sendBinary: (bytes) => socket.send(bytes),
    next: (label) =>
      withTimeout(
        inbox.length > 0 ? Promise.resolve(inbox.shift()) : new Promise((r) => waiters.push(r)),
        label,
      ),
    closed: (label) => withTimeout(closedPromise, label),
    isClosed: () => closed,
    close: () => socket.close(),
  };
}

export async function request(socket, message, label) {
  socket.send(message);
  return socket.next(label);
}

export async function pairDemo(relay) {
  const issued = await postJson(`${relay.base}/dev/pairing-code`);
  if (!issued.json.ok) throw new Error(`dev pairing code failed: ${JSON.stringify(issued.json)}`);
  const paired = await postJson(`${relay.base}/pair`, { code: issued.json.code });
  if (!paired.json.ok) throw new Error(`pairing failed: ${JSON.stringify(paired.json)}`);
  return { code: issued.json.code, deviceToken: paired.json.deviceToken };
}

export async function helloSocket(relay, deviceToken) {
  const socket = openSocket(relay.ws);
  await socket.opened;
  const snapshot = await request(socket, { type: "hello", protocol: 1, deviceToken }, "snapshot");
  return { socket, snapshot };
}

const BARRIER_BRIEF_ID = "smoke-barrier";

// An open_brief for an unknown id is answered at once, so every message that arrives before
// its error was already sent.
export async function untilBarrier(socket, label) {
  socket.send({ type: "open_brief", briefId: BARRIER_BRIEF_ID });
  const arrived = [];
  for (;;) {
    const message = await socket.next(label);
    if (message.type === "error" && message.message.includes(BARRIER_BRIEF_ID)) return arrived;
    arrived.push(message);
  }
}

// Every message an utterance yields, up to and including the brief or an error.
export async function untilBrief(socket, text, label) {
  socket.send({ type: "utterance", text });
  const messages = [];
  for (;;) {
    const message = await socket.next(label);
    messages.push(message);
    if (message.type === "brief" || message.type === "error") return messages;
  }
}
