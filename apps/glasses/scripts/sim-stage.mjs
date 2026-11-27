import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  createChecks,
  describeLens,
  gesture,
  groupAlive,
  lensLines,
  SIM_DIR,
  shoot,
  simArgs,
  sleep,
  startSim,
  waitForLens,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").Sim} Sim */
/** @typedef {import("./sim.mjs").Lens} Lens */

// ?stage= types the sentence into the phone's Prepare a brief form once the fixture link is up.
const SENTENCE = "Tim Cook from Apple, I want an internship";
const PAGE_PATH = `/?relay=fixture&stage=${encodeURIComponent(SENTENCE)}`;
// The fixture spaces its replies 400 ms apart, so a whole staged run lands within this.
const STAGE_MS = 20_000;
const SETTLE_MS = 800;

const { check, failures } = createChecks();
const { vitePort, automationPort } = simArgs();

/** @type {Sim | null} */
let sim = null;

try {
  sim = await startSim({ vitePort, automationPort, path: PAGE_PATH, label: "-stage" });
  const live = sim;

  // 1
  const home = await waitForLens(live, -1, (line) => line.kind === "home");
  const ready = await waitForLens(
    live,
    home.id,
    (line) => line.kind === "home" && line.body.includes("  Ready: Tim Cook"),
    STAGE_MS,
  );
  await sleep(SETTLE_MS);
  await shoot(live, "stage-01-home.png");
  const between = lensLines((await live.consolePage(home.id)).entries).filter(
    (line) => line.id <= ready.id,
  );
  check(
    "01 the staged brief appears on Home as Ready: Tim Cook, after Brief Alex",
    ready.body[1] === "> Brief Alex" && ready.body[2] === "  Ready: Tim Cook",
    describeLens(ready),
  );
  check(
    "01 the lens stayed on Home the whole time research ran",
    between.every((line) => line.kind === "home"),
    [...new Set(between.map((line) => line.kind))].join(", "),
  );
  const received = (await live.consolePage(home.id)).entries.map((entry) => entry.message);
  check(
    "01 the relay answered with stage progress, the staged identity, and a snapshot, never a brief",
    received.includes("[backchannel] receive stage_progress") &&
      received.includes("[backchannel] receive brief_staged") &&
      received.includes("[backchannel] receive snapshot") &&
      !received.includes("[backchannel] receive brief") &&
      !received.includes("[backchannel] receive research_progress"),
    `${received.filter((line) => line.startsWith("[backchannel] receive")).length} receives`,
  );
  await live.webviewScreenshot("stage-01-phone.png");

  // 2
  const opened = await gesture(live, ready.id, ["down", "click"]);
  const brief =
    opened.kind === "brief"
      ? opened
      : await waitForLens(live, opened.id, (line) => line.kind === "brief");
  await shoot(live, "stage-02-brief.png");
  check(
    "02 down then click opens Tim Cook's brief on page 1, with the goal",
    brief.title.startsWith("TIM COOK - APPLE 1/") && brief.body.includes("Goal: an internship"),
    describeLens(brief),
  );
  const sent = (await live.consolePage(ready.id)).entries.map((entry) => entry.message);
  check(
    "02 the tap sent open_brief and nothing that would research again",
    sent.includes("[backchannel] send open_brief") &&
      !sent.includes("[backchannel] send utterance") &&
      !sent.includes("[backchannel] send audio_start"),
    sent.filter((line) => line.startsWith("[backchannel] send")).join(", "),
  );

  // 3
  const back = await gesture(live, brief.id, ["double_click"]);
  check(
    "03 double_click returns Home with the cursor still on the staged brief",
    back.kind === "home" && back.body.includes("> Ready: Tim Cook"),
    describeLens(back),
  );

  const all = await live.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "stage-console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "04 the console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );

  const pids = live.pids;
  await live.stop();
  sim = null;
  const alive = pids.filter((pid) => groupAlive(pid));
  check(
    "04 every process group the walk started is stopped",
    alive.length === 0,
    `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
  );
} catch (error) {
  check("stage walk completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await sim?.stop();
}

console.log(
  failures() === 0 ? "stage walk: all checks passed" : `stage walk: ${failures()} failed`,
);
process.exit(failures() === 0 ? 0 : 1);
