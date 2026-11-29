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

// Brief Alex waits at home, so the hint at rest offers the scroll to it.
const HOME_HINT = "Hold speak  Tap live  Scroll choose";
const CHOSEN_HINT = "Tap open  Scroll up to return  2xTap exit";
const OFFLINE_HINT = "Offline. Reconnecting...";
const RESEARCH_MS = 15_000;
const OFFLINE_WITHIN_MS = 5000;
const BACK_WITHIN_MS = 12_000;
const RELAY_LOG = "relay";

const { check, failures } = createChecks();

/** @param {Lens} lens */
const showsRelayHome = (lens) =>
  lens.kind === "home" &&
  lens.body[0]?.startsWith("Next (") === true &&
  lens.body[0].includes("Alex Chen") &&
  lens.body.some((line) => /^(> | {2})?Brief Alex$/.test(line));

/** @param {ConsoleEntry[]} entries */
const logged = (entries, /** @type {string} */ line) =>
  entries.some((entry) => entry.message === line);

const args = simArgs();
const relayPort = args.relayPort || (await sparePort());
const ports = { vitePort: args.vitePort, automationPort: args.automationPort };
const dataDir = mkdtempSync(path.join(tmpdir(), "wingman-sim-relay-"));
const databasePath = path.join(dataDir, "relay.db");
resetRelayLog(RELAY_LOG);
// Home asserts on the demo meeting, which the fake calendar invents only when asked.
const relayOptions = {
  port: relayPort,
  databasePath,
  logName: RELAY_LOG,
  env: { DEMO_MEETING: "1" },
};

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

  let lens = await waitForLens(sim, -1, (line) => showsRelayHome(line) && line.hint === HOME_HINT);
  await shoot(sim, "relay-01-home.png");
  check(
    "01 the lens shows the relay home at rest, with Alex next up and Brief Alex waiting",
    lens.title === "Wingman" && lens.body.join(" / ") === `${lens.body[0]} / Brief Alex`,
    describeLens(lens),
  );

  firstConsole = await sim.consoleEntries();
  check(
    "02 the console shows send hello and link online",
    logged(firstConsole, "[wingman] send hello") && logged(firstConsole, "[wingman] link online"),
    firstConsole
      .filter((entry) => /\] (send|link|paired) /.test(entry.message))
      .map((entry) => entry.message.replace("[wingman] ", ""))
      .join(", "),
  );

  const live = sim;
  const homeId = lens.id;
  lens = await gesture(live, homeId, ["down", "click"]);
  const askedFor = lens;
  // The relay sends the brief at once, then again with its prepared answers as a sixth page.
  lens = await waitForLens(
    live,
    homeId,
    (line) => line.title === "Alex Chen - Sequoia 1/6",
    RESEARCH_MS,
  );
  await shoot(live, "relay-03-brief-alex.png");
  const alexTitles = lensLines((await live.consolePage(homeId)).entries)
    .filter((line) => line.id <= lens.id && line.kind === "brief")
    .map((line) => line.title);
  check(
    "03 the brief opens at 1/5 and the same page reads 1/6 once its prepared answers arrive",
    alexTitles.join(" -> ") === "Alex Chen - Sequoia 1/5 -> Alex Chen - Sequoia 1/6",
    alexTitles.join(" -> "),
  );
  check(
    "03 down and click on Brief Alex ask the relay to prepare the meeting and open his brief",
    askedFor.title === "Thinking" &&
      askedFor.body[0] === "Alex Chen from Sequoia, prepare me for our meeting" &&
      lens.title === "Alex Chen - Sequoia 1/6" &&
      lens.body.includes("Goal: our meeting"),
    `${describeLens(askedFor)} => ${describeLens(lens)}`,
  );
  lens = await gesture(live, lens.id, ["double_click"]);
  check(
    "03 double_click returns home on Brief Alex",
    showsRelayHome(lens) && lens.body.includes("> Brief Alex") && lens.hint === CHOSEN_HINT,
    describeLens(lens),
  );

  const scripted = await fetch(`${relay.base}/dev/stt/script`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcripts: ["Elena from TonX"] }),
  });
  if (!scripted.ok) throw new Error(`stt script failed: ${scripted.status}`);
  const speakId = lens.id;
  lens = await gesture(live, speakId, ["long_press", "long_press_release"]);
  lens = await waitForLens(live, speakId, (line) => line.title === "Elena - TonX 1/6", RESEARCH_MS);
  await shoot(live, "relay-04-brief-elena.png");
  const toBrief = lensLines((await live.consolePage(speakId)).entries).filter(
    (line) => line.id <= lens.id,
  );
  check(
    '04 a hold saying "Elena from TonX" researches through the relay and opens her brief',
    toBrief.some((line) => line.kind === "researching") && lens.title === "Elena - TonX 1/6",
    `${toBrief.map((line) => line.title).join(" -> ")}; ${describeLens(lens)}`,
  );
  check(
    "04 the brief opens on who she is, with no goal line",
    !lens.body.some((line) => line.startsWith("Goal:")),
    lens.body.join(" / "),
  );
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "relay-04-recent-elena.png");
  check(
    "04 down shows what she did lately and the wearer's own record of her, every line whole",
    lens.body[0] === "Recent" &&
      lens.body.some((line) => line.startsWith("Before: TG Nov 2: \"Let's sync in Dubai")) &&
      !lens.body.some((line) => line.endsWith("...")),
    lens.body.join(" / "),
  );
  lens = await gesture(live, lens.id, ["down", "down", "down"]);
  await shoot(live, "relay-04-if-asked-elena.png");
  check(
    "04 three more downs reach the If asked page with the relay's prepared answer",
    lens.title === "If asked - Elena - TonX 5/6" &&
      lens.body[0] === "Q: Tell me about yourself." &&
      lens.body.length === 3,
    describeLens(lens),
  );

  lens = await gesture(sim, lens.id, ["double_click"]);
  check("04 double_click returns home", showsRelayHome(lens), describeLens(lens));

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
    "05 the home body is still on the lens",
    showsRelayHome(lens) && litPixelCount(offlinePng) > 0,
    `${describeLens(lens)}; ${litPixelCount(offlinePng)} lit pixels`,
  );

  // Let at least one retry fail against the closed port before the relay comes back.
  await sleep(2000);
  relay = await startRelay(relayOptions);
  const restartedAt = Date.now();
  // The cursor is still on Brief Alex, where the wearer came back from his brief.
  lens = await waitForLens(
    sim,
    lens.id,
    (line) => showsRelayHome(line) && line.hint === CHOSEN_HINT,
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
  lens = await waitForLens(sim, -1, (line) => showsRelayHome(line) && line.hint === HOME_HINT);
  await shoot(sim, "relay-07-cold-start.png");
  secondConsole = await sim.consoleEntries();
  const firstLens = lensLines(secondConsole)[0];
  check(
    "07 a cold start with no query shows the relay home again without pairing",
    lens.title === "Wingman" &&
      !secondConsole.some((entry) => entry.message.startsWith("[wingman] paired with")),
    `first ${firstLens ? describeLens(firstLens) : "nothing"}; then ${describeLens(lens)}`,
  );
  check(
    "07 the console shows send hello and link online",
    logged(secondConsole, "[wingman] send hello") && logged(secondConsole, "[wingman] link online"),
    secondConsole
      .filter((entry) => /\] (send|link|paired) /.test(entry.message))
      .map((entry) => entry.message.replace("[wingman] ", ""))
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
