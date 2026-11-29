import { readFileSync, writeFileSync } from "node:fs";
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
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */

// Line 1 of the fixture's audio script is the Tim Cook request, so the first hold plays it.
const PAGE_PATH = "/?relay=fixture&script=1";
const HOLD_MS = 1000;
const RESEARCH_MS = 15_000;
const SETTLE_MS = 800;
const HOME_TITLE = "BACKCHANNEL";
const BRIEF_HINT = "Tap live  Scroll pages  Hold speak  2xTap back";
const ELENA_TITLE = "ELENA VOLKOVA - TONX 1/6";
const STEP_LABELS = [
  "Your profile",
  "Your playbook",
  "LinkedIn",
  "Recent posts",
  "Web",
  "X",
  "Writing brief",
];

const { check, failures } = createChecks();

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

/** @param {Lens[]} lines */
const trail = (lines) => lines.map((line) => `${line.title}: ${line.body[0] ?? ""}`).join(" -> ");

/** @param {Lens} lens */
const pageOf = (lens) => lens.title.match(/ (\d)\/7$/)?.[1] ?? "none";

/**
 * A researching body where every step has its result, not the "..." of a step still running.
 * @param {Lens} lens
 */
const everyStepDone = (lens) =>
  lens.kind === "researching" &&
  lens.body.length === STEP_LABELS.length &&
  STEP_LABELS.every((label) =>
    lens.body.some((line) => line.startsWith(`${label}: `) && !line.endsWith(": ...")),
  ) &&
  lens.body.at(-1)?.startsWith("Writing brief: ") === true;

const { vitePort, automationPort } = simArgs();

/** @type {Sim | null} */
let sim = null;

try {
  sim = await startSim({ vitePort, automationPort, path: PAGE_PATH, label: "-brief" });
  const live = sim;

  /**
   * Console entries after `sinceId` whose message is exactly `line`.
   * @param {number} sinceId
   * @param {string} line
   */
  const logged = async (sinceId, line) =>
    (await live.consolePage(sinceId < 0 ? undefined : sinceId)).entries.filter(
      (entry) => entry.message === line,
    );

  /**
   * Holds for HOLD_MS like a wearer speaking, releases, and waits for a screen that satisfies
   * `done`. Returns that screen and every screen line from the press up to it.
   * @param {number} sinceId
   * @param {(lens: Lens) => boolean} done
   */
  const holdToSpeak = async (sinceId, done) => {
    const heldAt = Date.now();
    const listening = await gesture(live, sinceId, ["long_press"]);
    await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
    await live.input("long_press_release");
    const lens = await waitForLens(live, listening.id, done, RESEARCH_MS);
    const seen = lensLines((await live.consolePage(sinceId)).entries).filter(
      (line) => line.id <= lens.id,
    );
    return { lens, seen };
  };

  // 1
  let lens = await waitForLens(live, -1, (line) => line.kind === "home");
  await shoot(live, "brief-01-home.png");
  const homeId = lens.id;
  const research = await holdToSpeak(
    homeId,
    (line) => line.kind === "researching" && line.body.some((row) => !row.endsWith(": ...")),
  );
  await shoot(live, "brief-01-researching.png");
  lens = await waitForLens(live, research.lens.id, (line) => line.kind === "brief", RESEARCH_MS);
  const toBrief = lensLines((await live.consolePage(homeId)).entries).filter(
    (line) => line.id <= lens.id,
  );
  const researchingLines = toBrief.filter((line) => line.kind === "researching");
  const bodies = [...new Set(researchingLines.map((line) => line.body.join("\n")))];
  check(
    "01 a hold goes LISTENING, THINKING, then RESEARCHING",
    toBrief.findIndex((line) => line.title === "LISTENING") >= 0 &&
      toBrief.findIndex((line) => line.title === "THINKING") >
        toBrief.findIndex((line) => line.title === "LISTENING") &&
      toBrief.findIndex((line) => line.title === "RESEARCHING") >
        toBrief.findIndex((line) => line.title === "THINKING"),
    [...new Set(toBrief.map((line) => line.title))].join(" -> "),
  );
  check(
    "01 the researching screen fills in step by step",
    bodies.length >= 3 && researchingLines.every((line) => line.hint === "2xTap cancel"),
    `${bodies.length} distinct researching bodies: ${bodies.map((body) => body.split("\n").length).join(", ")} lines`,
  );
  const lastResearch = researchingLines.at(-1);
  check(
    "01 the final researching screen lists every step with a detail",
    lastResearch !== undefined && everyStepDone(lastResearch),
    lastResearch ? describeLens(lastResearch) : "no researching screen",
  );

  // 2
  await shoot(live, "brief-02-page1-before-answers.png");
  check(
    "02 the brief opens at once on page 1 of 5 titled TIM COOK - APPLE, before its prepared answers",
    lens.title === "TIM COOK - APPLE 1/5" && lens.hint === BRIEF_HINT,
    describeLens(lens),
  );
  const bare = lens;
  lens = await waitForLens(live, bare.id, (line) => line.kind === "brief", RESEARCH_MS);
  await shoot(live, "brief-02-page1-after-answers.png");
  check(
    "02 the answers arrive and the same page now reads 1/7, with the same body and hint",
    lens.title === "TIM COOK - APPLE 1/7" &&
      lens.body.join("\n") === bare.body.join("\n") &&
      lens.hint === BRIEF_HINT,
    `${describeLens(bare)} -> ${describeLens(lens)}`,
  );
  check(
    "02 page 1 has the headline, the company line, the goal, and the beliefs, none cut",
    lens.body[0]?.startsWith("Runs ecosystem and Demo Day selection") === true &&
      lens.body.includes("TonX funds and mentors early teams building on TON") &&
      lens.body.includes("Goal: an internship") &&
      lens.body.includes("BELIEFS") &&
      !lens.body.some((line) => line.endsWith("...")),
    lens.body.join(" / "),
  );

  // 3
  /** @type {Array<[string, (lens: Lens) => boolean]>} */
  const pages = [
    [
      "2",
      (page) =>
        page.body[0] === "RECENT" &&
        page.body[1]?.startsWith("- ") === true &&
        !page.body.some((row) => row.endsWith("...") || row.endsWith(")")),
    ],
    ["3", (page) => page.body[0] === "YOUR ANGLE"],
    ["4", (page) => page.body[0] === "OPEN WITH" && page.body.includes("ASK")],
    [
      "5",
      (page) =>
        page.title === "IF ASKED - TIM COOK - APPLE 5/7" &&
        page.body.length === 7 &&
        page.body[0] === "Q: What retention do you have, not just users?" &&
        page.body[3] === "" &&
        page.body[4] === "Q: Why would TON care about glasses?" &&
        !page.body.some((row) => row.endsWith("...")),
    ],
    [
      "6",
      (page) =>
        page.title === "IF ASKED - TIM COOK - APPLE 6/7" &&
        page.body[0] === "Q: Who else is on the team?" &&
        page.body[4] === "Q: Is this a token project?",
    ],
    [
      "7",
      (page) =>
        (page.body[0] === "AVOID" || page.body.includes("FROM YOUR PLAYBOOK")) &&
        page.body.at(-1)?.startsWith("Research: ") === true,
    ],
  ];
  for (const [page, heading] of pages) {
    lens = await gesture(live, lens.id, ["down"]);
    await shoot(live, `brief-03-page${page}.png`);
    check(
      `03 down shows page ${page} with its heading`,
      lens.kind === "brief" && pageOf(lens) === page && heading(lens),
      describeLens(lens),
    );
  }
  const onPage7 = lens;
  const lastBefore = (await live.consoleEntries()).at(-1)?.id ?? onPage7.id;
  await live.input("down");
  await sleep(SETTLE_MS);
  const afterExtra = (await live.consolePage(lastBefore)).entries;
  const extraEvents = afterExtra.filter((entry) => entry.message.startsWith("[backchannel] event"));
  const extraScreens = lensLines(afterExtra);
  await shoot(live, "brief-03-page7-again.png");
  check(
    "03 a seventh down is received and stays on page 7",
    extraEvents.length === 1 && extraScreens.length === 0,
    `${extraEvents.length} event lines; ${extraScreens.map(describeLens).join(" || ") || "no new screen line"}`,
  );
  lens = await gesture(live, onPage7.id, ["up"]);
  await shoot(live, "brief-03-up.png");
  check(
    "03 up returns to page 6, the second IF ASKED page",
    lens.kind === "brief" && pageOf(lens) === "6" && lens.body[0] === "Q: Who else is on the team?",
    describeLens(lens),
  );

  // 4
  lens = await gesture(live, lens.id, ["double_click"]);
  await shoot(live, "brief-04-home.png");
  check(
    "04 double_click returns home",
    lens.kind === "home" && lens.title === HOME_TITLE,
    describeLens(lens),
  );

  // 5
  const elena = await holdToSpeak(lens.id, (line) => line.title === ELENA_TITLE);
  lens = elena.lens;
  await shoot(live, "brief-05-elena.png");
  check(
    "05 the next hold names Elena with no goal, researches, and opens her brief with no goal line",
    lens.title === ELENA_TITLE &&
      !lens.body.some((line) => line.startsWith("Goal:")) &&
      elena.seen.some((line) => line.kind === "listening" && line.body[0] === "Elena from TonX") &&
      elena.seen.some((line) => line.kind === "researching"),
    `${trail(elena.seen)} -> ${describeLens(lens)}`,
  );

  // 6
  const again = await holdToSpeak(
    lens.id,
    (line) => line.kind === "researching" && line.body.some((row) => !row.endsWith(": ...")),
  );
  await shoot(live, "brief-06-researching.png");
  const cancelledFrom = again.lens;
  lens = await gesture(live, cancelledFrom.id, ["double_click"]);
  await shoot(live, "brief-06-cancelled.png");
  check(
    "06 double_click while researching returns to Elena's brief",
    lens.kind === "brief" && lens.title === ELENA_TITLE,
    `cancelled at ${describeLens(cancelledFrom)}; now ${describeLens(lens)}`,
  );
  const cancelId = lens.id;
  const deadline = Date.now() + RESEARCH_MS;
  let briefLanded = (await logged(cancelId, "[backchannel] receive brief")).length;
  while (briefLanded < 2 && Date.now() < deadline) {
    await sleep(200);
    briefLanded = (await logged(cancelId, "[backchannel] receive brief")).length;
  }
  await sleep(SETTLE_MS);
  await shoot(live, "brief-06-after-brief.png");
  const afterCancel = (await live.consolePage(cancelId)).entries;
  const lateProgress = afterCancel.filter(
    (entry) => entry.message === "[backchannel] receive research_progress",
  ).length;
  const lateScreens = lensLines(afterCancel);
  check(
    "06 the late progress, brief, and brief with answers arrive and the lens stays on Elena's brief",
    briefLanded === 2 && lateProgress > 0 && lateScreens.length === 0,
    `${lateProgress} late progress, ${briefLanded} late briefs; ${lateScreens.map(describeLens).join(" || ") || "no new screen line"}`,
  );

  // 7
  const all = await live.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "brief-console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const ops = bridgeOps(all);
  const count = (/** @type {string} */ op) => ops.filter((seen) => seen === op).length;
  check(
    "07 the bridge saw one page create and zero rebuilds",
    count("create") === 1 && count("rebuild") === 0,
    `${count("create")} create, ${count("upgrade")} upgrade, ${count("rebuild")} rebuild`,
  );
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "07 the console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );

  const pids = live.pids;
  await live.stop();
  sim = null;
  const alive = pids.filter((pid) => groupAlive(pid));
  check(
    "07 every process group the walk started is stopped",
    alive.length === 0,
    `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
  );
  const hostLog = readFileSync(path.join(SIM_DIR, "simulator-brief.log"), "utf8");
  const rebuilds = hostLog.match(/\bRebuildPageContainer\b/g)?.length ?? 0;
  check(
    "07 the simulator log shows no RebuildPageContainer",
    rebuilds === 0,
    `${rebuilds} rebuilds`,
  );
} catch (error) {
  check("brief walk completed", false, error instanceof Error ? error.message : String(error));
  const entries = await sim?.consoleEntries().catch(() => null);
  if (entries) {
    writeFileSync(
      path.join(SIM_DIR, "brief-console.json"),
      `${JSON.stringify(entries, null, 2)}\n`,
    );
  }
} finally {
  await sim?.stop();
}

console.log(
  failures() === 0 ? "brief walk: all checks passed" : `brief walk: ${failures()} failed`,
);
process.exit(failures() === 0 ? 0 : 1);
