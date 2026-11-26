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
// The day has no meeting coming up, so home opens on Speak.
const PAGE_PATH = "/?relay=fixture&script=1&meeting=none";
const HOME_TITLE = "BACKCHANNEL";
const NO_MEETING_LINE = "Say who you are about to meet and what you want.";
const HOLD_MS = 1000;
const RESEARCH_MS = 15_000;
// The fixture plays its six conversation steps 1.5 s apart.
const SCRIPT_MS = 15_000;
const ANSWER_MS = 5000;
const DISARM_WAIT_MS = 4000;
// 100 ms of 16 kHz signed 16-bit mono PCM.
const FRAME_BYTES = 3200;
const MIN_FRAMES = 20;
const LIVE_TITLE = "LIVE - TIM COOK";
const LIVE_HINT = "Tap cue  Scroll brief  2xTap end";
const BRIEF_VIEW_HINT = "Scroll up for cue  2xTap end";
const ARMED = "2xTap again to end";
const DEBRIEF_HINT = "Tap save  Scroll more  2xTap discard";
const COUNTDOWN_MS = 5000;
// The countdown redraws every second, so its screenshot waits at most this long to settle.
const COUNTDOWN_SHOT_MS = 1000;
const SETTLE_MS = 800;
// A cue shown before the newest line from the other person carries (earlier) on its label.
const CUE_LABEL = /^(SAY|ASK|FACT|STEER)( \(earlier\))?$/;
const LAST_HEARD = "Hardware teams pitch in December.";
const AUDIO_LINE = /^\[backchannel\] audio sent (\d+) frames (\d+) bytes$/;
const EVENT_LINE = /^\[backchannel\] event (\{.*\})$/;
/** @type {Record<number, string>} */
const EVENT_INPUTS = {
  1: "up",
  2: "down",
  3: "double_click",
  9: "long_press",
  10: "long_press_release",
};

const { check, failures } = createChecks();

/**
 * Names a logged bridge event the way the automation port names the input that causes it.
 * @param {{ textEvent?: { eventType?: number }; listEvent?: { eventType?: number }; sysEvent?: { eventType?: number } }} event
 */
function inputName(event) {
  const type = (event.textEvent ?? event.listEvent ?? event.sysEvent)?.eventType;
  return type === undefined ? "click" : (EVENT_INPUTS[type] ?? `event ${type}`);
}

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

/** @param {Lens} lens */
const showsCue = (lens) =>
  lens.kind === "live" && CUE_LABEL.test(lens.body[0] ?? "") && (lens.body[1] ?? "") !== "";

/** @param {Lens} lens */
const heardLine = (lens) => lens.body.find((line) => line.startsWith("Them: "));

const { vitePort, automationPort } = simArgs();

/** @type {Sim | null} */
let sim = null;

try {
  sim = await startSim({ vitePort, automationPort, path: PAGE_PATH, label: "-live" });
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

  /** The last screen line logged so far. */
  const lastLens = async () => {
    const last = lensLines(await live.consoleEntries()).at(-1);
    if (last === undefined) throw new Error("no screen line yet");
    return last;
  };

  // 00
  let lens = await waitForLens(
    live,
    -1,
    (line) => line.kind === "home" && line.body[0] === NO_MEETING_LINE,
  );
  await shoot(live, "live-00-home.png");
  check(
    "00 home with no meeting shows the prompt and Speak, Coach me now, Scan badge",
    lens.title === HOME_TITLE &&
      lens.body.join(" / ") ===
        [NO_MEETING_LINE, "> Speak", "  Coach me now", "  Scan badge"].join(" / "),
    describeLens(lens),
  );
  const coachFrom = lens.id;
  lens = await gesture(live, coachFrom, ["down", "click"]);
  await shoot(live, "live-00-coach.png");
  check(
    "00 down and click on Coach me now start a conversation with no brief",
    lens.kind === "live" &&
      lens.title === "LIVE" &&
      ["Starting...", "Listening..."].includes(lens.body[0] ?? ""),
    describeLens(lens),
  );
  const coached = await gesture(live, lens.id, ["double_click", "double_click"]);
  lens = await waitForLens(
    live,
    coached.id,
    (line) => line.kind === "home" && line.hint === "Too short to debrief",
    ANSWER_MS,
  );
  await shoot(live, "live-00-too-short.png");
  const coachTrail = lensLines((await live.consolePage(coachFrom)).entries).filter(
    (line) => line.id <= lens.id,
  );
  check(
    "00 two double_clicks end it, WRAPPING UP reports Too short to debrief, and home returns",
    coachTrail.some((line) => line.kind === "wrapping") &&
      lens.title === HOME_TITLE &&
      lens.body.includes("> Speak"),
    coachTrail.map(describeLens).join(" -> "),
  );
  const coachStarts = await logged(-1, "[backchannel] send live_start");
  check(
    "00 that conversation sent one live_start",
    coachStarts.length === 1,
    `${coachStarts.length} live_start`,
  );

  // 01
  const heldAt = Date.now();
  const listening = await gesture(live, lens.id, ["long_press"]);
  await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
  await live.input("long_press_release");
  lens = await waitForLens(live, listening.id, (line) => line.kind === "brief", RESEARCH_MS);
  await shoot(live, "live-01-brief.png");
  check(
    "01 a hold opens the Tim Cook brief",
    lens.title === "TIM COOK - APPLE 1/4",
    describeLens(lens),
  );
  const briefPage1 = lens.body;
  const beforeStart = lens.id;
  lens = await gesture(live, beforeStart, ["click"]);
  await shoot(live, "live-01-live.png");
  check(
    "01 click on the brief starts the conversation",
    lens.kind === "live" &&
      lens.title === LIVE_TITLE &&
      ["Starting...", "Listening..."].includes(lens.body[0] ?? "") &&
      lens.hint === LIVE_HINT,
    describeLens(lens),
  );
  const startedId = lens.id;

  // 02
  const firstCue = await waitForLens(
    live,
    startedId,
    (line) => showsCue(line) && heardLine(line) !== undefined,
    SCRIPT_MS,
  );
  const laterCue = await waitForLens(
    live,
    firstCue.id,
    (line) => showsCue(line) && line.body[1] !== firstCue.body[1],
    SCRIPT_MS,
  );
  lens = laterCue;
  await shoot(live, "live-02-cue.png");
  const toCue = lensLines((await live.consolePage(startedId)).entries).filter(
    (line) => line.id <= firstCue.id,
  );
  check(
    "02 without input the lens went Listening..., then a Them: line, then a labelled cue",
    toCue.some((line) => line.body[0] === "Listening...") &&
      toCue.some((line) => line.body[0] === "Listening..." && heardLine(line) !== undefined),
    toCue.map((line) => line.body.join(" / ")).join(" -> "),
  );
  check(
    "02 a later cue replaces the first",
    showsCue(laterCue) && laterCue.title === LIVE_TITLE,
    `${describeLens(firstCue)} => ${describeLens(laterCue)}`,
  );

  // 03
  const thinking = await gesture(live, lens.id, ["click"]);
  const answered = await waitForLens(live, thinking.id, showsCue, ANSWER_MS);
  lens = answered;
  await shoot(live, "live-03-cue.png");
  const requests = await logged(laterCue.id, "[backchannel] send cue_request");
  check(
    "03 click shows Thinking... and then a cue",
    thinking.kind === "live" && thinking.body[0] === "Thinking..." && showsCue(answered),
    `${describeLens(thinking)} => ${describeLens(answered)}`,
  );
  check("03 one cue_request was sent", requests.length === 1, `${requests.length} sent`);
  // The script's last line lands about 9 s in. Later steps wait for it so it cannot race them.
  await waitForLens(
    live,
    startedId,
    (line) => heardLine(line) === `Them: ${LAST_HEARD}`,
    SCRIPT_MS,
  );
  lens = await lastLens();

  // 04
  const briefView = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-04-brief.png");
  check(
    "04 down shows brief page 1 with the scroll-up hint",
    briefView.kind === "live" &&
      briefView.title === LIVE_TITLE &&
      briefView.body.join("\n") === briefPage1.join("\n") &&
      briefView.hint === BRIEF_VIEW_HINT,
    describeLens(briefView),
  );
  lens = await gesture(live, briefView.id, ["up"]);
  await shoot(live, "live-04-cue.png");
  check("04 up returns to the cue", showsCue(lens) && lens.hint === LIVE_HINT, describeLens(lens));

  // 05
  await live.input("double_click");
  lens = await waitForLens(live, lens.id, (line) => line.hint === ARMED, ANSWER_MS);
  await shoot(live, "live-05-armed.png");
  check(
    "05 one double_click arms the end and stays live",
    lens.kind === "live" && lens.hint === ARMED,
    describeLens(lens),
  );
  await sleep(DISARM_WAIT_MS);
  const disarmed = await lastLens();
  await shoot(live, "live-05-disarmed.png");
  const earlyStops = await logged(startedId, "[backchannel] send live_stop");
  check(
    "05 four seconds later it is still live and the notice is gone",
    disarmed.kind === "live" && disarmed.hint === LIVE_HINT && earlyStops.length === 0,
    `${describeLens(disarmed)}; ${earlyStops.length} live_stop sent`,
  );

  // 06
  const beforeEnd = disarmed.id;
  const ending = await gesture(live, beforeEnd, ["double_click", "double_click"]);
  lens = await waitForLens(live, ending.id, (line) => line.kind !== "live", ANSWER_MS);
  const endTrail = lensLines((await live.consolePage(beforeEnd)).entries).filter(
    (line) => line.id <= lens.id,
  );
  check(
    "06 two double_clicks end the conversation",
    endTrail.some((line) => line.hint === ARMED) &&
      endTrail.some((line) => line.kind === "live" && line.body[0] === "Ending...") &&
      lens.kind !== "live",
    endTrail.map(describeLens).join(" -> "),
  );
  const stops = await logged(-1, "[backchannel] send live_stop");
  const starts = await logged(-1, "[backchannel] send live_start");
  check(
    "06 two live_start and two live_stop were sent in all, one each per conversation",
    starts.length === 2 && stops.length === 2,
    `${starts.length} live_start, ${stops.length} live_stop`,
  );
  const audio = (await live.consolePage(startedId)).entries
    .map((entry) => entry.message.match(AUDIO_LINE))
    .find((match) => match !== null);
  const frames = Number(audio?.[1] ?? 0);
  const bytes = Number(audio?.[2] ?? 0);
  check(
    `06 the conversation sent at least ${MIN_FRAMES} frames of ${FRAME_BYTES} bytes`,
    audio !== undefined && frames >= MIN_FRAMES && bytes === frames * FRAME_BYTES,
    audio === undefined ? "no audio sent line" : `${frames} frames, ${bytes} bytes`,
  );

  // 07
  const wrapping = lens;
  await shoot(live, "live-07-wrapping.png");
  lens = await waitForLens(live, wrapping.id, (line) => line.kind === "debrief", ANSWER_MS);
  await shoot(live, "live-07-debrief.png");
  check(
    "07 WRAPPING UP appears, then the debrief",
    wrapping.kind === "wrapping" && wrapping.title === "WRAPPING UP",
    `${describeLens(wrapping)} => ${describeLens(lens)}`,
  );
  check(
    "07 debrief page 1 has the outcome in the title, the recap, and the next step, none cut",
    lens.title === "DEBRIEF - PROGRESS 1/4" &&
      lens.body[0]?.startsWith("Elena liked the G2 demo") === true &&
      lens.body.at(-1)?.startsWith("Next: ") === true &&
      !lens.body.some((line) => line.endsWith("...")) &&
      lens.hint === DEBRIEF_HINT,
    describeLens(lens),
  );

  // 08
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-08-notes.png");
  check(
    "08 down shows what went well and what to do differently",
    lens.title === "DEBRIEF - PROGRESS 2/4" &&
      lens.body[0] === "WENT WELL" &&
      lens.body.includes("DO DIFFERENTLY"),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-08-promised.png");
  check(
    "08 down again shows the commitments",
    lens.title === "DEBRIEF - PROGRESS 3/4" &&
      lens.body[0] === "PROMISED" &&
      lens.body.slice(1).every((line) => /^(Me|Them): /.test(line)),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-08-playbook.png");
  check(
    "08 down once more shows the playbook page",
    lens.title === "DEBRIEF - PROGRESS 4/4" &&
      lens.body[0] === "FOR YOUR PLAYBOOK" &&
      lens.body[1]?.startsWith("- ") === true,
    describeLens(lens),
  );

  // 09
  lens = await gesture(live, lens.id, ["click"]);
  await shoot(live, "live-09-preview.png");
  const checked = lens.body.filter((line) => line.includes("[x]"));
  check(
    "09 click opens DEBRIEF - SAVE? with four checked items",
    lens.kind === "preview" &&
      lens.title === "DEBRIEF - SAVE?" &&
      lens.body[0] === "> Send (5s undo)" &&
      checked.length === 4,
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down", "click"]);
  await shoot(live, "live-09-unchecked.png");
  check(
    "09 down and click uncheck the item under the cursor",
    lens.body[1]?.startsWith("> [ ] ") === true &&
      lens.body.filter((line) => line.includes("[x]")).length === 3,
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["up", "click"]);
  await shoot(live, "live-09-countdown.png", COUNTDOWN_SHOT_MS);
  check(
    "09 up and click on Send start the countdown",
    lens.kind === "countdown" && lens.title === "SENDING IN 5s" && lens.body.length === 4,
    describeLens(lens),
  );

  // 10
  const counting = lens;
  lens = await waitForLens(
    live,
    counting.id,
    (line) => line.kind === "home" && line.hint === "Saved 3/3",
    COUNTDOWN_MS + ANSWER_MS,
  );
  await sleep(SETTLE_MS);
  await shoot(live, "live-10-saved.png");
  const executes = await logged(-1, "[backchannel] send execute");
  const sendTrail = lensLines((await live.consolePage(counting.id)).entries);
  check(
    "10 the countdown ends in exactly one execute",
    executes.length === 1 && sendTrail.some((line) => line.hint === "Sending..."),
    `${executes.length} execute sends; ${sendTrail.map((line) => `${line.kind}: ${line.hint}`).join(" -> ")}`,
  );
  check(
    "10 the lens says Saved 3/3 at home",
    lens.title === HOME_TITLE && sendTrail.some((line) => line.hint === "Saved 3/3"),
    describeLens(lens),
  );
  lens = await waitForLens(
    live,
    counting.id,
    (line) => line.kind === "home" && line.body.includes("  Recent talks (1)"),
    ANSWER_MS,
  );
  await shoot(live, "live-10-home-recent.png");
  check(
    "10 the saved talk shows as the Last line and a Recent talks item",
    lens.body.join(" / ") ===
      [
        NO_MEETING_LINE,
        "Last: Tim - Progress",
        "> Speak",
        "  Coach me now",
        "  Scan badge",
        "  Recent talks (1)",
      ].join(" / "),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down", "down", "down", "click"]);
  await shoot(live, "live-10-recent.png");
  check(
    "10 down three times and click open the recent talks",
    lens.kind === "recent" &&
      lens.title === "RECENT TALKS (1)" &&
      lens.body.join(" / ") === "> Tim - Progress  today" &&
      lens.hint === "Scroll talks  2xTap back",
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["double_click"]);
  check(
    "10 double_click returns home on Recent talks",
    lens.kind === "home" && lens.body.includes("> Recent talks (1)"),
    describeLens(lens),
  );

  // 11
  const all = await live.consoleEntries();
  writeFileSync(path.join(SIM_DIR, "live-console.json"), `${JSON.stringify(all, null, 2)}\n`);
  const ops = bridgeOps(all);
  const count = (/** @type {string} */ op) => ops.filter((seen) => seen === op).length;
  check(
    "11 the bridge saw one page create and zero rebuilds",
    count("create") === 1 && count("rebuild") === 0,
    `${count("create")} create, ${count("upgrade")} upgrade, ${count("rebuild")} rebuild`,
  );
  const received = all.flatMap((entry) => {
    const event = entry.message.match(EVENT_LINE)?.[1];
    return event === undefined ? [] : [inputName(JSON.parse(event))];
  });
  const sent = live.inputsSent();
  check(
    "11 the plugin received exactly the inputs the walk sent, in order",
    received.join(",") === sent.join(","),
    `sent ${sent.join(",")}; received ${received.join(",")}`,
  );
  const errors = all.filter((entry) => entry.level === "error" || /uncaught/i.test(entry.message));
  check(
    "11 the console has no error entries",
    errors.length === 0,
    errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`,
  );

  const pids = live.pids;
  await live.stop();
  sim = null;
  const alive = pids.filter((pid) => groupAlive(pid));
  check(
    "11 every process group the walk started is stopped",
    alive.length === 0,
    `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
  );
  const hostLog = readFileSync(path.join(SIM_DIR, "simulator-live.log"), "utf8");
  const rebuilds = hostLog.match(/\bRebuildPageContainer\b/g)?.length ?? 0;
  check(
    "11 the simulator log shows no RebuildPageContainer",
    rebuilds === 0,
    `${rebuilds} rebuilds`,
  );
} catch (error) {
  check("live walk completed", false, error instanceof Error ? error.message : String(error));
  const entries = await sim?.consoleEntries().catch(() => null);
  if (entries) {
    writeFileSync(path.join(SIM_DIR, "live-console.json"), `${JSON.stringify(entries, null, 2)}\n`);
  }
} finally {
  await sim?.stop();
}

console.log(failures() === 0 ? "live walk: all checks passed" : `live walk: ${failures()} failed`);
process.exit(failures() === 0 ? 0 : 1);
