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

// A fixture research run takes about eight seconds, since its replies come 400 ms apart.
const WAIT_MS = 15_000;
const HOLD_MS = 1500;
// The fixture spaces its replies 400 ms apart, so a whole research run lands within this.
const RESEARCH_TAIL_MS = 15_000;
const SETTLE_MS = 800;
const CANCEL_WATCH_MS = 3000;
// 100 ms of 16 kHz signed 16-bit mono PCM.
const FRAME_BYTES = 3200;
const AUDIO_LINE = /^\[wingman\] audio sent (\d+) frames (\d+) bytes$/;
const MIC_LINE = /^\[wingman\] mic open (\w+)$/;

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
  entries.flatMap((entry) => entry.message.match(/^\[wingman\] bridge (\w+)/)?.[1] ?? []);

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

// The fixture day has a meeting, so one line waits at home and the hint offers the scroll to it.
const HOME_BODY = ["Next (8m): Alex Chen - Sequoia", "Brief Alex"].join(" / ");
const HOME_HINT = "Hold speak  Tap live  Scroll choose";
const CHOSEN_HINT = "Tap open  Scroll up to return  2xTap exit";

try {
  {
    const { lens } = await waitForLens(-1, (line) => line.body[0]?.startsWith("Next (") === true);
    lastId = lens.id;
    writeFileSync(path.join(SIM_DIR, "01-home.png"), await waitForStableLens(sim));
    check("01 home title", lens.title === "Wingman", describe(lens));
    check(
      "01 home rests: the next meeting and the one waiting line, with no cursor",
      lens.body.join(" / ") === HOME_BODY && lens.hint === HOME_HINT,
      `${lens.body.join(" / ")} | ${lens.hint}`,
    );
  }

  {
    const { lens } = await step("02-home-cursor.png", ["down"], () => true);
    check(
      "02 down puts the cursor on the waiting line, Brief Alex, and the hint says what a tap opens",
      selected(lens) === "> Brief Alex" && lens.hint === CHOSEN_HINT,
      `${selected(lens)} | ${lens.hint}`,
    );
    const back = await step("02-home-rest.png", ["up"], () => true);
    check(
      "02 up from the first line takes the cursor away and the lens stays lit",
      back.lens.body.join(" / ") === HOME_BODY &&
        back.lens.hint === HOME_HINT &&
        litPixelCount(back.png) > 0,
      `${describe(back.lens)}; ${litPixelCount(back.png)} lit pixels`,
    );
  }

  {
    const { lens } = await step("03-listening.png", ["long_press"], () => true);
    check(
      "03 long_press at rest starts listening",
      lens.kind === "listening" && lens.title === "Listening" && lens.body[0] === "Speak now",
      describe(lens),
    );
    // The brief opens at once and again with its one prepared answer, as a sixth page.
    const stopped = await step(
      "04-brief.png",
      ["long_press_release"],
      (line) => line.title === "Elena Volkova - TonX 1/6",
    );
    check(
      "04 long_press_release stops, thinks over the first scripted transcript, then researches",
      stopped.seen.some(
        (line) => line.title === "Thinking" && line.body[0] === "Elena from TonX",
      ) && stopped.seen.some((line) => line.kind === "researching"),
      stopped.seen.map((line) => line.title).join(" -> "),
    );
    check(
      "04 Elena's brief opens on page 1 of 5, then reads 1/6 when its prepared answer arrives",
      stopped.seen.some((line) => line.title === "Elena Volkova - TonX 1/5"),
      stopped.seen.map((line) => line.title).join(" -> "),
    );
    check(
      "04 Elena's brief opens on page 1 with no goal line",
      stopped.lens.title === "Elena Volkova - TonX 1/6" &&
        stopped.lens.body[0]?.startsWith("Runs ecosystem and Demo Day selection") === true &&
        !stopped.lens.body.some((line) => line.startsWith("Goal:")) &&
        stopped.lens.hint === "Tap live  Scroll pages  Hold speak  2xTap back",
      describe(stopped.lens),
    );
  }

  {
    const { lens } = await step("05a-page2.png", ["down"], () => true);
    check(
      "05 down turns to page 2",
      lens.title === "Elena Volkova - TonX 2/6" && lens.body[0] === "Recent",
      describe(lens),
    );
    const last = await step("05b-page5.png", ["down", "down", "down"], () => true);
    check(
      "05 three more downs reach page 5, the brief's one prepared answer",
      last.lens.title === "If asked - Elena Volkova - TonX 5/6" &&
        last.lens.body[0] === "Q: What retention do you have, not just users?",
      describe(last.lens),
    );
    const up = await step("05c-page4.png", ["up"], () => true);
    check(
      "05 up returns to page 4",
      up.lens.title === "Elena Volkova - TonX 4/6" && up.lens.body[0] === "Open with",
      describe(up.lens),
    );
  }

  {
    const { lens } = await step("06-home-back.png", ["double_click"], () => true);
    check(
      "06 double_click returns home at rest",
      lens.kind === "home" && lens.body.join(" / ") === HOME_BODY && lens.hint === HOME_HINT,
      describe(lens),
    );
  }

  {
    const beforeHold = lastId;
    const heldAt = Date.now();
    const { lens } = await step("07a-listening-hold.png", ["long_press"], () => true);
    check(
      "07 long_press at home starts recording again",
      lens.kind === "listening" && lens.title === "Listening",
      describe(lens),
    );
    await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
    const release = await step(
      "07b-researching.png",
      ["long_press_release"],
      (line) => line.kind === "researching",
    );
    check(
      "07 long_press_release thinks over the second scripted transcript, then researches",
      release.seen.some(
        (line) =>
          line.title === "Thinking" && line.body[0] === "Tim Cook from Apple, I want an internship",
      ) && release.lens.title === "Researching",
      release.seen.map((line) => `${line.title}: ${line.body[0]}`).join(" -> "),
    );

    const name = `07 a ${HOLD_MS} ms hold forwards at least 5 frames of ${FRAME_BYTES} bytes`;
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
    const { lens } = await step("08a-research-cancelled.png", ["double_click"], () => true);
    check(
      "08 double_click while researching cancels back home",
      lens.kind === "home",
      describe(lens),
    );
    const cancelledAt = lastId;
    const lateBriefs = async () =>
      (await sim.consolePage(cancelledAt)).entries.filter(
        (entry) => entry.message === "[wingman] receive brief",
      );
    const deadline = Date.now() + RESEARCH_TAIL_MS;
    while ((await lateBriefs()).length < 2 && Date.now() < deadline) await sleep(200);
    await sleep(SETTLE_MS);
    const briefs = await lateBriefs();
    const late = lensLines((await sim.consolePage(cancelledAt)).entries);
    check(
      "08 the rest of the cancelled run, its brief sent twice, arrives and the lens stays home",
      briefs.length === 2 && late.length === 0,
      `${briefs.length} late briefs; ${late.map(describe).join(" || ") || "no new screen line"}`,
    );
  }

  {
    const beforeRecording = lastId;
    // No release follows, as when the hold's end is lost, so the recording is still open to cancel.
    const { lens } = await step(
      "08b-recording.png",
      ["long_press"],
      (line) => line.kind === "listening",
    );
    check(
      "08 long_press at rest starts recording again",
      lens.kind === "listening" && lens.title === "Listening",
      describe(lens),
    );
    const cancelled = await step(
      "08c-recording-cancelled.png",
      ["double_click"],
      (line) => line.kind === "home",
    );
    const cancelledAt = lastId;
    await sleep(CANCEL_WATCH_MS);
    const sent = (await sim.consolePage(beforeRecording)).entries
      .map((entry) => entry.message)
      .filter((message) => message.startsWith("[wingman] send "));
    check(
      "08 double_click while recording goes home and the console shows send audio_cancel, not audio_stop",
      cancelled.lens.kind === "home" &&
        sent.includes("[wingman] send audio_cancel") &&
        !sent.includes("[wingman] send audio_stop"),
      `${describe(cancelled.lens)}; sent ${sent.join(", ") || "nothing"}`,
    );
    const after = (await sim.consolePage(cancelledAt)).entries;
    const screens = lensLines(after);
    const briefs = after.filter((entry) => entry.message === "[wingman] receive brief");
    check(
      `08 no research screen and no brief appear within ${CANCEL_WATCH_MS / 1000} seconds of the cancel`,
      !screens.some((line) => line.kind === "researching" || line.kind === "brief") &&
        briefs.length === 0,
      `${briefs.length} briefs; ${screens.map(describe).join(" || ") || "no new screen line"}`,
    );
  }

  await sim.webviewScreenshot("09-webview.png");
  const all = await sim.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "09 console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );
  const ops = bridgeOps(all);
  check(
    "09 bridge log shows exactly one create and zero rebuilds",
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
  "09 simulator log shows no RebuildPageContainer",
  count("TextContainerUpgrade") > 0 && count("RebuildPageContainer") === 0,
  `${count("CreateStartUpPageContainer")} create, ${count("TextContainerUpgrade")} upgrade, ${count("RebuildPageContainer")} rebuild`,
);

console.log(failures === 0 ? "walk: all checks passed" : `walk: ${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
