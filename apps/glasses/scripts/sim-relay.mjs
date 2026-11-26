import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetRelayLog, sparePort, startRelay } from "./relay-process.mjs";
import {
  createChecks,
  describeLens,
  gesture,
  lensLines,
  litPixelCount,
  SIM_DIR,
  shoot,
  simArgs,
  sleep,
  startSim,
  waitForLens,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").Sim} Sim */
/** @typedef {import("./sim.mjs").Lens} Lens */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */

const RADAR_HINT = "Tap open  Hold speak  2xTap exit";
const OFFLINE_HINT = "Offline. Reconnecting...";
const RESEARCH_MS = 15_000;
const OFFLINE_WITHIN_MS = 5000;
const BACK_WITHIN_MS = 12_000;
const RELAY_LOG = "relay";

const { check, failures } = createChecks();

/** @param {Lens} lens */
const showsRelayRadar = (lens) =>
  lens.kind === "radar" &&
  lens.body[0]?.startsWith("NEXT (") === true &&
  lens.body[0].includes("ALEX CHEN") &&
  lens.body.includes("  Scan badge");

/** @param {ConsoleEntry[]} entries */
const logged = (entries, /** @type {string} */ line) =>
  entries.some((entry) => entry.message === line);

const args = simArgs();
const relayPort = args.relayPort || (await sparePort());
const ports = { vitePort: args.vitePort, automationPort: args.automationPort };
const dataDir = mkdtempSync(path.join(tmpdir(), "backchannel-sim-relay-"));
const databasePath = path.join(dataDir, "relay.db");
resetRelayLog(RELAY_LOG);
const relayOptions = { port: relayPort, databasePath, logName: RELAY_LOG };

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;
/** @type {ConsoleEntry[]} */
let firstConsole = [];
/** @type {ConsoleEntry[]} */
let secondConsole = [];

try {
  relay = await startRelay(relayOptions);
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
    "01 the lens shows the relay radar with Alex next up and the cursor on Speak",
    lens.title === "BACKCHANNEL - RADAR" && lens.body.includes("> Speak"),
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

  const scripted = await fetch(`${relay.base}/dev/stt/script`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcripts: ["Elena from TonX"] }),
  });
  if (!scripted.ok) throw new Error(`stt script failed: ${scripted.status}`);
  const live = sim;
  const radarId = lens.id;
  lens = await gesture(live, radarId, ["click", "click"]);
  lens = await waitForLens(live, radarId, (line) => line.kind === "brief", RESEARCH_MS);
  await shoot(live, "relay-03-brief.png");
  const toBrief = lensLines((await live.consolePage(radarId)).entries).filter(
    (line) => line.id <= lens.id,
  );
  check(
    '03 saying "Elena from TonX" researches through the relay and opens her brief',
    toBrief.some((line) => line.kind === "researching") && lens.title === "ELENA - TONX 1/4",
    `${toBrief.map((line) => line.title).join(" -> ")}; ${describeLens(lens)}`,
  );
  check(
    "03 the brief starts from the wearer's own record of her, with no goal line",
    lens.body.some((line) => line.startsWith("Before: TG Nov 2: \"Let's sync in Dubai")) &&
      !lens.body.some((line) => line.startsWith("Goal:")),
    lens.body.join(" / "),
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
  relay = await startRelay(relayOptions);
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

console.log(
  failures() === 0 ? "relay walk: all checks passed" : `relay walk: ${failures()} failed`,
);
process.exit(failures() === 0 ? 0 : 1);
