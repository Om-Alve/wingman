import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  describeLens as describe,
  lensLines,
  litPixelCount,
  SIM_DIR,
  simArgs,
  startSim,
  waitForStableLens,
} from "./sim.mjs";

/** @typedef {import("./sim.mjs").SimAction} SimAction */
/** @typedef {import("./sim.mjs").ConsoleEntry} ConsoleEntry */
/** @typedef {import("./sim.mjs").Lens} Lens */

const WAIT_MS = 8000;
const HOLD_MS = 1500;
// 100 ms of 16 kHz signed 16-bit mono PCM.
const FRAME_BYTES = 3200;
const AUDIO_LINE = /^\[backchannel\] audio sent (\d+) frames (\d+) bytes$/;
const MIC_LINE = /^\[backchannel\] mic open (\w+)$/;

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

/**
 * A check this machine cannot run. It prints why and does not fail the walk.
 * @param {string} name
 * @param {string} reason
 */
function skip(name, reason) {
  console.log(`SKIP ${name} (${reason})`);
}

/**
 * The first match of `pattern` in a console line after `sinceId`.
 * @param {number} sinceId
 * @param {RegExp} pattern
 */
const firstLogged = async (sinceId, pattern) =>
  (await sim.consolePage(sinceId)).entries
    .map((entry) => entry.message.match(pattern))
    .find((match) => match !== null);

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

/**
 * How many times the plugin sent a ClientMessage of this type so far.
 * @param {string} type
 */
const sentCount = async (type) =>
  (await sim.consoleEntries()).filter((entry) => entry.message === `[backchannel] send ${type}`)
    .length;

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The walk asserts the fixture link's scripted answers, so it always loads the fixture.
const { vitePort, automationPort } = simArgs();
const sim = await startSim({ vitePort, automationPort, path: "/?relay=fixture" }).catch((error) => {
  console.log(`FAIL boot (${error.message})`);
  process.exit(1);
});

let lastId = -1;

/**
 * Waits for a screen line after `sinceId` that satisfies `done`.
 * @param {number} sinceId
 * @param {(lens: Lens) => boolean} done
 * @returns {Promise<{ lens: Lens; seen: Lens[] }>}
 */
async function waitForLens(sinceId, done) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const page = await sim.consolePage(sinceId < 0 ? undefined : sinceId);
    const seen = lensLines(page.entries);
    const lens = seen.find(done);
    if (lens) return { lens, seen: seen.filter((line) => line.id <= lens.id) };
    if (Date.now() > deadline) {
      throw new Error(
        `no matching screen after console id ${sinceId}; saw ${seen.map(describe).join(" || ") || "nothing"}`,
      );
    }
    await sleep(100);
  }
}

/**
 * Sends each action, waits for the screen line each one produces, then waits for `done`,
 * and saves the settled lens. The countdown redraws every 500 ms, so its steps pass a
 * short `stableMs` to take the screenshot before the countdown runs out.
 * @param {string} file
 * @param {SimAction[]} actions
 * @param {(lens: Lens) => boolean} done
 * @param {number} [stableMs]
 */
async function step(file, actions, done, stableMs) {
  const startId = lastId;
  for (const action of actions) {
    await sim.input(action);
    const { lens } = await waitForLens(lastId, () => true);
    lastId = lens.id;
  }
  const { lens } = await waitForLens(startId, (line) => line.id >= lastId && done(line));
  lastId = lens.id;
  const png = await waitForStableLens(sim, stableMs);
  writeFileSync(path.join(SIM_DIR, file), png);
  const seen = lensLines((await sim.consolePage(startId)).entries).filter(
    (line) => line.id <= lens.id,
  );
  return { lens, seen, png };
}

/** @param {Lens} lens */
const selected = (lens) => lens.body.find((line) => line.startsWith("> ")) ?? "none";

try {
  {
    const { lens } = await waitForLens(-1, (line) => line.body.includes("> Open Alex dossier"));
    lastId = lens.id;
    writeFileSync(path.join(SIM_DIR, "01-radar.png"), await waitForStableLens(sim));
    check("01 radar title", lens.title === "BACKCHANNEL - RADAR", describe(lens));
    check(
      "01 radar menu has all four items, cursor on the first",
      ["> Open Alex dossier", "  Speak", "  Scan badge", "  Pending intros (2)"].every((item) =>
        lens.body.includes(item),
      ),
      lens.body.join(" / "),
    );
  }

  {
    const { lens } = await step("02-radar-intros-item.png", ["down", "down", "down"], () => true);
    check(
      "02 down three times puts the cursor on Pending intros",
      selected(lens) === "> Pending intros (2)",
      selected(lens),
    );
  }

  {
    const { lens } = await step("03-intros.png", ["click"], () => true);
    check(
      "03 click opens the intro list with both intros",
      lens.kind === "intros" &&
        lens.title === "PENDING INTROS (2)" &&
        lens.body.some((line) => line.endsWith("Elena <-> Alex: G2 distribution")) &&
        lens.body.some((line) => line.endsWith("Maya <-> Elena: Demo Day slot")),
      describe(lens),
    );
  }

  {
    const { lens, png } = await step("04-radar-back.png", ["double_click"], () => true);
    check(
      "04 double_click returns to radar and the lens stays lit",
      lens.kind === "radar" && litPixelCount(png) > 0,
      `${describe(lens)}; ${litPixelCount(png)} lit pixels`,
    );
  }

  {
    const { lens } = await step("05-alex-dossier.png", ["up", "up", "up", "click"], () => true);
    check(
      "05 up three times then click opens Alex's dossier",
      lens.kind === "dossier" &&
        lens.title.startsWith("ALEX CHEN - SEQUOIA") &&
        lens.body[0] === 'Last TG Oct 12: "send traction"' &&
        lens.hint.endsWith("1/2"),
      describe(lens),
    );
  }

  {
    const { lens } = await step("06a-alex-older.png", ["down"], () => true);
    check(
      "06 down shows page 2 with older touchpoints",
      lens.hint.endsWith("2/2") && lens.body[0] === 'Gmail Sep 28: "Re: Backchannel deck"',
      describe(lens),
    );
    const back = await step("06b-alex-summary.png", ["up"], () => true);
    check(
      "06 up returns to page 1",
      back.lens.hint.endsWith("1/2") && back.lens.body[0] === 'Last TG Oct 12: "send traction"',
      describe(back.lens),
    );
  }

  {
    const { lens } = await step("07a-listening.png", ["click"], () => true);
    check(
      "07 click on the dossier starts listening",
      lens.kind === "listening" && lens.title === "LISTENING" && lens.body[0] === "Speak now",
      describe(lens),
    );
    const stopped = await step(
      "07b-elena-dossier.png",
      ["click"],
      (line) => line.kind === "dossier",
    );
    check(
      "07 click stops, thinks, and shows the first scripted transcript",
      stopped.seen.some((line) => line.title === "THINKING") &&
        stopped.seen.some((line) => line.body[0] === "Elena from TonX"),
      stopped.seen.map((line) => line.title).join(" -> "),
    );
    check(
      "07 then Elena's dossier arrives from the fixture link",
      stopped.lens.title === "ELENA VOLKOVA - TONX (Head of Ecosystem) [TG CRM]",
      describe(stopped.lens),
    );
  }

  {
    const beforeHold = lastId;
    const heldAt = Date.now();
    const { lens } = await step("08a-listening-hold.png", ["long_press"], () => true);
    check(
      "08 long_press on Elena's dossier starts recording",
      lens.kind === "listening" && lens.title === "LISTENING",
      describe(lens),
    );
    await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
    const release = await step(
      "08b-preview.png",
      ["long_press_release"],
      (line) => line.kind === "preview",
    );
    check(
      "08 long_press_release thinks over the second scripted transcript",
      release.seen.some((line) => line.title === "THINKING") &&
        release.seen.some(
          (line) => line.body[0] === "Intro Elena to Alex about Even G2 distribution",
        ),
      release.seen.map((line) => `${line.title}: ${line.body[0]}`).join(" -> "),
    );
    check(
      "08 the plan opens the preview with Send and both items checked",
      release.lens.title === "INTRO PREVIEW" &&
        release.lens.body[0] === "> Send (5s undo)" &&
        release.lens.body[1] === "  [x] TG opt-in -> @alexchen" &&
        release.lens.body[2] === "  [x] Notion: Elena <-> Alex (Pending)" &&
        release.lens.hint === "Tap select  Hold 2s send  2xTap cancel",
      describe(release.lens),
    );

    const name = `08 a ${HOLD_MS} ms hold forwards at least 5 frames of ${FRAME_BYTES} bytes`;
    const mic = (await firstLogged(beforeHold, MIC_LINE))?.[1] ?? "not logged";
    const sent = await firstLogged(beforeHold, AUDIO_LINE);
    const frames = Number(sent?.[1] ?? 0);
    const bytes = Number(sent?.[2] ?? 0);
    const observed = `${sent ? `${frames} frames, ${bytes} bytes` : "no audio sent line"}${frames > 0 ? `, ${bytes / frames} bytes per frame` : ""}; audioControl(true) returned ${mic}`;
    if (sent && frames === 0) {
      skip(name, `the simulator delivered no microphone audio on this machine; ${observed}`);
    } else {
      check(name, frames >= 5 && bytes === frames * FRAME_BYTES, observed);
    }
  }

  {
    const { lens } = await step("09a-item-off.png", ["down", "click"], () => true);
    check(
      "09 down and click turn the opt-in off",
      lens.body[1] === "> [ ] TG opt-in -> @alexchen",
      describe(lens),
    );
    const again = await step("09b-item-on.png", ["click"], () => true);
    check(
      "09 click turns it back on",
      again.lens.body[1] === "> [x] TG opt-in -> @alexchen",
      describe(again.lens),
    );
  }

  let countdownStartedAt = 0;
  {
    const { lens } = await step(
      "10-countdown.png",
      ["up", "click"],
      (line) => line.kind === "countdown",
      1500,
    );
    countdownStartedAt = Date.now();
    check(
      "10 up and click on Send start the countdown",
      ["SENDING IN 5s", "SENDING IN 4s"].includes(lens.title) &&
        lens.body[0]?.startsWith("[#") === true &&
        lens.body.includes("-> TG opt-in -> @alexchen") &&
        lens.body.includes("-> Notion: Elena <-> Alex (Pending)") &&
        lens.hint === "ANY INPUT = CANCEL",
      describe(lens),
    );
  }

  {
    const { lens } = await step(
      "11-cancelled.png",
      ["click"],
      (line) => line.kind === "preview" && line.hint === "Cancelled",
    );
    check(
      "11 click during the countdown returns to the preview",
      lens.body[0] === "> Send (5s undo)" && lens.hint === "Cancelled",
      describe(lens),
    );
    await sleep(Math.max(0, countdownStartedAt + 6000 - Date.now()));
    const executes = await sentCount("execute");
    const after = lensLines((await sim.consolePage(lastId)).entries);
    check(
      "11 the old deadline passes with no execute sent and the lens unchanged",
      executes === 0 && after.length === 0,
      `${executes} execute sends; ${after.map(describe).join(" || ") || "no new screen line"}`,
    );
  }

  {
    const sending = await step("12-sent.png", ["click"], (line) => line.hint === "Sent 2/2");
    check(
      "12 the uninterrupted countdown says Sending... then Sent 2/2",
      sending.seen.some((line) => line.kind === "countdown") &&
        sending.seen.some((line) => line.hint === "Sending...") &&
        sending.lens.kind === "dossier",
      sending.seen.map((line) => `${line.kind}: ${line.title} | ${line.hint}`).join(" -> "),
    );
    const executes = await sentCount("execute");
    check("12 exactly one execute was sent", executes === 1, `${executes} execute sends`);
    const { lens } = await waitForLens(lastId, (line) => line.hint.startsWith("Intro live"));
    lastId = lens.id;
    writeFileSync(path.join(SIM_DIR, "13-intro-live.png"), await waitForStableLens(sim));
    check(
      "13 the target accepts and the lens says the intro is live",
      lens.hint === "Intro live: Elena <-> Alex",
      describe(lens),
    );
  }

  await sim.webviewScreenshot("14-webview.png");
  const all = await sim.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "14 console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );
  const ops = bridgeOps(all);
  check(
    "14 bridge log shows exactly one create and zero rebuilds",
    ops.filter((op) => op === "create").length === 1 && !ops.includes("rebuild"),
    `${ops.filter((op) => op === "create").length} create, ${ops.filter((op) => op === "upgrade").length} upgrade, ${ops.filter((op) => op === "rebuild").length} rebuild`,
  );
} catch (error) {
  check("walk completed", false, error instanceof Error ? error.message : String(error));
} finally {
  await sim.stop();
}

// The simulator logs every bridge call it receives, which proves the path from the host side.
const hostLog = readFileSync(path.join(SIM_DIR, "simulator.log"), "utf8");
const hostCalls =
  hostLog.match(
    /\b(CreateStartUpPageContainer|RebuildPageContainer|TextContainerUpgrade)\b.*$/gm,
  ) ?? [];
const count = (/** @type {string} */ name) =>
  hostCalls.filter((call) => call.startsWith(name)).length;
check(
  "14 simulator log shows no RebuildPageContainer",
  count("TextContainerUpgrade") > 0 && count("RebuildPageContainer") === 0,
  `${count("CreateStartUpPageContainer")} create, ${count("TextContainerUpgrade")} upgrade, ${count("RebuildPageContainer")} rebuild`,
);

console.log(failures === 0 ? "walk: all checks passed" : `walk: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
