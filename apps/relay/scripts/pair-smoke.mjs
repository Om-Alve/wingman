import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STEP_TIMEOUT_MS = 5_000;
const MINUTE_MS = 60_000;

const results = [];

function check(name, passed, detail) {
  results.push(passed);
  console.log(
    `${passed ? "PASS" : "FAIL"} ${name}${passed || detail === undefined ? "" : `: ${detail}`}`,
  );
}

function sparePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

function withTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), STEP_TIMEOUT_MS);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function startRelay(devRoutes) {
  const dir = mkdtempSync(join(tmpdir(), "relay-smoke-"));
  const port = await sparePort();
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: RELAY_DIR,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(dir, "relay.db"),
      DEV_ROUTES: devRoutes ? "1" : "0",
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
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("relay /health did not answer within 15 seconds");
}

async function postJson(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

function openSocket(url) {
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

async function request(socket, message, label) {
  socket.send(message);
  return socket.next(label);
}

async function devRelayChecks() {
  const relay = await startRelay(true);
  let socket;
  try {
    const issued = await postJson(`${relay.base}/dev/pairing-code`);
    if (!issued.json.ok) throw new Error(`dev pairing code failed: ${JSON.stringify(issued.json)}`);
    const paired = await postJson(`${relay.base}/pair`, { code: issued.json.code });
    if (!paired.json.ok) throw new Error(`pairing failed: ${JSON.stringify(paired.json)}`);

    socket = openSocket(relay.ws);
    await socket.opened;
    const helloAt = Date.now();
    const snapshot = await request(
      socket,
      { type: "hello", protocol: 1, deviceToken: paired.json.deviceToken },
      "snapshot",
    );
    const nextUp = snapshot.radar?.nextUp;
    const minutesOut = nextUp ? (Date.parse(nextUp.startsAtIso) - helloAt) / MINUTE_MS : Number.NaN;
    check(
      "snapshot has Alex Chen next up about 8 minutes out",
      snapshot.type === "snapshot" &&
        nextUp?.dossier.name === "Alex Chen" &&
        minutesOut > 7.5 &&
        minutesOut <= 8.5,
      JSON.stringify(snapshot),
    );
    check(
      "snapshot has 2 pending intros",
      snapshot.radar?.pendingIntros.length === 2,
      JSON.stringify(snapshot.radar?.pendingIntros),
    );

    const elena = await request(socket, { type: "lookup", query: "Elena from TonX" }, "lookup");
    check(
      'lookup "Elena from TonX" returns Elena\'s dossier',
      elena.type === "dossier" && elena.dossier.name === "Elena Volkova",
      JSON.stringify(elena),
    );

    const missing = await request(socket, { type: "lookup", query: "zzz" }, "lookup miss");
    check(
      'lookup "zzz" returns not_found',
      missing.type === "error" && missing.code === "not_found",
      JSON.stringify(missing),
    );

    const execute = await request(
      socket,
      { type: "execute", planId: "p_smoke", itemIds: [] },
      "execute",
    );
    check(
      "execute returns bad_message",
      execute.type === "error" && execute.code === "bad_message",
      JSON.stringify(execute),
    );

    await intentChecks(socket, relay, paired.json.deviceToken);

    const again = await postJson(`${relay.base}/pair`, { code: issued.json.code });
    check(
      "redeeming the same code again returns already_used",
      again.status === 400 && again.json.error === "already_used",
      JSON.stringify(again),
    );

    const intruder = openSocket(relay.ws);
    await intruder.opened;
    const rejected = await request(
      intruder,
      { type: "hello", protocol: 1, deviceToken: "forged-token" },
      "unauthorized",
    );
    await intruder.closed("intruder close").catch(() => undefined);
    check(
      "a bad token gets unauthorized and is closed",
      rejected.type === "error" && rejected.code === "unauthorized" && intruder.isClosed(),
      `${JSON.stringify(rejected)} closed=${intruder.isClosed()}`,
    );
  } finally {
    socket?.close();
    await relay.stop();
  }
}

async function intentChecks(socket, relay, deviceToken) {
  const intro = await request(
    socket,
    { type: "utterance", text: "Intro Elena to Alex about Even G2 distribution." },
    "intro plan",
  );
  const [optIn, notionLog] = intro.plan?.items ?? [];
  check(
    'utterance "Intro Elena to Alex about Even G2 distribution." returns the intro plan',
    intro.type === "plan" &&
      intro.plan.title === "Intro Elena -> Alex" &&
      optIn?.action.kind === "TG_OPT_IN" &&
      optIn.action.to === "alexchen" &&
      optIn.action.text === "Want an intro to Elena (TonX) re: Even G2 distribution?" &&
      notionLog?.action.kind === "NOTION_LOG_INTRO",
    JSON.stringify(intro),
  );

  const reverse = await request(
    socket,
    { type: "utterance", text: "Introduce Alex to Elena re: Demo Day slot" },
    "reverse intro plan",
  );
  check(
    'utterance "Introduce Alex to Elena re: Demo Day slot" returns a second plan',
    reverse.type === "plan" &&
      reverse.plan.title === "Intro Alex -> Elena" &&
      reverse.plan.id !== intro.plan?.id,
    JSON.stringify(reverse),
  );

  const whoIs = await request(socket, { type: "utterance", text: "who is Elena" }, "who is");
  check(
    'utterance "who is Elena" returns Elena\'s dossier',
    whoIs.type === "dossier" && whoIs.dossier.name === "Elena Volkova",
    JSON.stringify(whoIs),
  );

  const zed = await request(socket, { type: "utterance", text: "Intro Elena to Zed" }, "zed");
  check(
    'utterance "Intro Elena to Zed" returns not_found naming Zed',
    zed.type === "error" && zed.code === "not_found" && zed.message.includes("Zed"),
    JSON.stringify(zed),
  );

  socket.send({ type: "discard", planId: intro.plan?.id });
  socket.send({ type: "discard", planId: reverse.plan?.id });
  const afterDiscard = await request(socket, { type: "lookup", query: "Alex" }, "after discard");
  check(
    "discard replies nothing",
    afterDiscard.type === "dossier" && afterDiscard.dossier.name === "Alex Chen",
    JSON.stringify(afterDiscard),
  );

  const second = openSocket(relay.ws);
  try {
    await second.opened;
    const snapshot = await request(
      second,
      { type: "hello", protocol: 1, deviceToken },
      "second snapshot",
    );
    check(
      "a second socket's snapshot still has exactly 2 pending intros",
      snapshot.type === "snapshot" && snapshot.radar.pendingIntros.length === 2,
      JSON.stringify(snapshot.radar?.pendingIntros),
    );
  } finally {
    second.close();
  }
}

async function prodRelayChecks() {
  const relay = await startRelay(false);
  try {
    const res = await fetch(`${relay.base}/dev/pairing-code`, { method: "POST" });
    check("/dev/pairing-code is 404 with DEV_ROUTES=0", res.status === 404, `status ${res.status}`);
  } finally {
    await relay.stop();
  }
}

try {
  await devRelayChecks();
  await prodRelayChecks();
} catch (error) {
  check("smoke run completed", false, error instanceof Error ? error.message : String(error));
}

process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
