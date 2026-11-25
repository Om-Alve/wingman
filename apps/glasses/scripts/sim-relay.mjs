import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  describeLens,
  GLASSES_DIR,
  killGroup,
  lensLines,
  litPixelCount,
  SIM_DIR,
  simArgs,
  sleep,
  spawnGroup,
  startSim,
  waitForStableLens,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").Sim} Sim */
/** @typedef {import("./sim.mjs").Lens} Lens */
/** @typedef {import("./sim.mjs").SimAction} SimAction */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */

const RELAY_DIR = path.resolve(GLASSES_DIR, "../relay");
const RADAR_HINT = "Tap open  Hold speak  2xTap exit";
const OFFLINE_HINT = "Offline. Reconnecting...";
const RELAY_STATUS = "2 pending intros - 0 connected today";
const STEP_MS = 8000;
const OFFLINE_WITHIN_MS = 5000;
const BACK_WITHIN_MS = 12_000;

let failures = 0;

/**
 * @param {string} name
 * @param {boolean} ok
 * @param {string} detail
 */
function check(name, ok, detail) {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} (${detail})`);
}

/** @returns {Promise<number>} */
function sparePort() {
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
 * @param {number} port
 * @param {string} databasePath
 */
async function startRelay(port, databasePath) {
  const base = `http://127.0.0.1:${port}`;
  const group = spawnGroup(
    "relay",
    ["--import", "tsx", "src/main.ts"],
    { PORT: String(port), DATABASE_PATH: databasePath, DEV_ROUTES: "1" },
    { cwd: RELAY_DIR, logFlags: "a" },
  );
  const stop = () => killGroup(group.child.pid);
  const deadline = Date.now() + 15_000;
  let exited = false;
  void group.exited.then(() => {
    exited = true;
  });
  for (;;) {
    if (exited) throw new Error(`relay exited early; see ${SIM_DIR}/relay.log`);
    const health = await fetch(`${base}/health`).catch(() => null);
    if (health?.ok) return { base, stop };
    if (Date.now() > deadline) {
      await stop();
      throw new Error("relay /health did not answer within 15 seconds");
    }
    await sleep(100);
  }
}

/**
 * Waits for a screen line after `sinceId` that satisfies `done`.
 * @param {Sim} sim
 * @param {number} sinceId
 * @param {(lens: Lens) => boolean} done
 * @param {number} [timeoutMs]
 * @returns {Promise<Lens>}
 */
async function waitForLens(sim, sinceId, done, timeoutMs = STEP_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const seen = lensLines((await sim.consolePage(sinceId < 0 ? undefined : sinceId)).entries);
    const lens = seen.find(done);
    if (lens) return lens;
    if (Date.now() > deadline) {
      const last = seen.at(-1);
      throw new Error(
        `no matching screen within ${timeoutMs} ms; last ${last ? describeLens(last) : "nothing"}`,
      );
    }
    await sleep(100);
  }
}

/**
 * Sends each action and waits for the screen line it produces.
 * @param {Sim} sim
 * @param {number} sinceId
 * @param {SimAction[]} actions
 * @returns {Promise<Lens>}
 */
async function gesture(sim, sinceId, actions) {
  let lastId = sinceId;
  /** @type {Lens | undefined} */
  let lens;
  for (const action of actions) {
    await sim.input(action);
    lens = await waitForLens(sim, lastId, () => true);
    lastId = lens.id;
  }
  if (lens === undefined) throw new Error("no actions");
  return lens;
}

/**
 * @param {Sim} sim
 * @param {string} file
 */
async function shoot(sim, file) {
  const png = await waitForStableLens(sim);
  writeFileSync(path.join(SIM_DIR, file), png);
  return png;
}

/** @param {Lens} lens */
const showsRelayRadar = (lens) =>
  lens.kind === "radar" &&
  lens.body[0]?.startsWith("NEXT (") === true &&
  lens.body[0].includes("ALEX CHEN") &&
  lens.body.includes(RELAY_STATUS);

/** @param {ConsoleEntry[]} entries */
const logged = (entries, /** @type {string} */ line) =>
  entries.some((entry) => entry.message === line);

const args = simArgs();
const relayPort = args.relayPort || (await sparePort());
const ports = { vitePort: args.vitePort, automationPort: args.automationPort };
const dataDir = mkdtempSync(path.join(tmpdir(), "backchannel-sim-relay-"));
const databasePath = path.join(dataDir, "relay.db");
mkdirSync(SIM_DIR, { recursive: true });
writeFileSync(path.join(SIM_DIR, "relay.log"), "");

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;
/** @type {ConsoleEntry[]} */
let firstConsole = [];
/** @type {ConsoleEntry[]} */
let secondConsole = [];

try {
  relay = await startRelay(relayPort, databasePath);
  const issued = await (await fetch(`${relay.base}/dev/pairing-code`, { method: "POST" })).json();
  if (issued.ok !== true) throw new Error(`no pairing code: ${JSON.stringify(issued)}`);
  const query = `/?relayUrl=${encodeURIComponent(relay.base)}&code=${issued.code}`;
  console.log(`relay ${relay.base}, database ${databasePath}, page ${query}`);
  sim = await startSim({ ...ports, path: query });

  let lens = await waitForLens(
    sim,
    -1,
    (line) => showsRelayRadar(line) && line.hint === RADAR_HINT,
  );
  await shoot(sim, "relay-01-radar.png");
  check(
    "01 the lens shows the relay radar with Alex next up and 2 intros, 0 connected",
    lens.title === "BACKCHANNEL - RADAR" && lens.body.includes("> Open Alex dossier"),
    describeLens(lens),
  );

  firstConsole = await sim.consoleEntries();
  check(
    "02 the console shows send hello and link online",
    logged(firstConsole, "[backchannel] send hello") &&
      logged(firstConsole, "[backchannel] link online"),
    firstConsole
      .filter((entry) => /\] (send|link|paired) /.test(entry.message))
      .map((entry) => entry.message.replace("[backchannel] ", ""))
      .join(", "),
  );

  lens = await gesture(sim, lens.id, ["down", "down", "click"]);
  await shoot(sim, "relay-03-intros.png");
  check(
    "03 down, down, click opens the relay's intro list",
    lens.kind === "intros" &&
      lens.title === "PENDING INTROS (2)" &&
      lens.body.some((line) => line.endsWith("Elena <-> Alex: G2 distribution")) &&
      lens.body.some((line) => line.endsWith("Alex <-> Elena: Demo Day slot")),
    describeLens(lens),
  );

  lens = await gesture(sim, lens.id, ["double_click", "up", "up", "click"]);
  await shoot(sim, "relay-04-alex.png");
  check(
    "04 double_click, up, up, click opens Alex's dossier",
    lens.kind === "dossier" && lens.title.startsWith("ALEX CHEN - SEQUOIA"),
    describeLens(lens),
  );

  lens = await gesture(sim, lens.id, ["double_click"]);
  check("04 double_click returns to the radar", showsRelayRadar(lens), describeLens(lens));

  const stoppedAt = Date.now();
  await relay.stop();
  relay = null;
  lens = await waitForLens(
    sim,
    lens.id,
    (line) => line.hint === OFFLINE_HINT,
    OFFLINE_WITHIN_MS + 3000,
  );
  const offlineMs = Date.now() - stoppedAt;
  const offlinePng = await shoot(sim, "relay-05-offline.png");
  check(
    `05 within ${OFFLINE_WITHIN_MS} ms of stopping the relay the hint says ${OFFLINE_HINT}`,
    offlineMs <= OFFLINE_WITHIN_MS,
    `${offlineMs} ms`,
  );
  check(
    "05 the radar body is still on the lens",
    showsRelayRadar(lens) && litPixelCount(offlinePng) > 0,
    `${describeLens(lens)}; ${litPixelCount(offlinePng)} lit pixels`,
  );

  // Let at least one retry fail against the closed port before the relay comes back.
  await sleep(2000);
  relay = await startRelay(relayPort, databasePath);
  const restartedAt = Date.now();
  lens = await waitForLens(
    sim,
    lens.id,
    (line) => showsRelayRadar(line) && line.hint === RADAR_HINT,
    BACK_WITHIN_MS + 3000,
  );
  const backMs = Date.now() - restartedAt;
  await shoot(sim, "relay-06-reconnected.png");
  check(
    `06 within ${BACK_WITHIN_MS} ms of the relay restart the hint is back, with no input`,
    backMs <= BACK_WITHIN_MS,
    `${backMs} ms; ${describeLens(lens)}`,
  );

  firstConsole = await sim.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "relay-console-1.json"), JSON.stringify(firstConsole, null, 2));
  await sim.stop();
  sim = null;

  // The relay keeps running; only Vite and the simulator restart, and the page has no query.
  sim = await startSim({ ...ports, path: "/", label: "-restart" });
  lens = await waitForLens(sim, -1, (line) => showsRelayRadar(line) && line.hint === RADAR_HINT);
  await shoot(sim, "relay-07-cold-start.png");
  secondConsole = await sim.consoleEntries();
  const firstLens = lensLines(secondConsole)[0];
  check(
    "07 a cold start with no query shows the relay radar again without pairing",
    lens.title === "BACKCHANNEL - RADAR" &&
      !secondConsole.some((entry) => entry.message.startsWith("[backchannel] paired with")),
    `first ${firstLens ? describeLens(firstLens) : "nothing"}; then ${describeLens(lens)}`,
  );
  check(
    "07 the console shows send hello and link online",
    logged(secondConsole, "[backchannel] send hello") &&
      logged(secondConsole, "[backchannel] link online"),
    secondConsole
      .filter((entry) => /\] (send|link|paired) /.test(entry.message))
      .map((entry) => entry.message.replace("[backchannel] ", ""))
      .join(", "),
  );
  writeFileSync(path.join(SIM_DIR, "relay-console-2.json"), JSON.stringify(secondConsole, null, 2));

  const isError = (/** @type {ConsoleEntry} */ entry) =>
    entry.level === "error" || /uncaught/i.test(entry.message);
  const refused = new RegExp(
    `WebSocket connection to 'ws://127\\.0\\.0\\.1:${relayPort}/ws' failed`,
  );
  const errors = [...firstConsole, ...secondConsole].filter(isError);
  const expected = errors.filter((entry) => refused.test(entry.message));
  const unexpected = errors.filter((entry) => !refused.test(entry.message));
  check(
    "08 no console errors besides the refused WebSocket connections while the relay was down",
    unexpected.length === 0,
    `${expected.length} refused-connection errors filtered; ${unexpected.map((entry) => entry.message).join(" | ") || "no others"}`,
  );
} catch (error) {
  check("relay walk completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await sim?.stop();
  await relay?.stop();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(failures === 0 ? "relay walk: all checks passed" : `relay walk: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
