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
const HOME_TITLE = "Wingman";
const NO_MEETING_LINE = "Say who you are about to meet and what you want.";
const HOLD_MS = 1000;
const RESEARCH_MS = 15_000;
// The fixture speaks a word every 300 ms, decides each speaker 900 ms after the line ends, and
// starts the next line 1.5 s later.
const SCRIPT_MS = 15_000;
const ANSWER_MS = 5000;
// The fixture decides a speaker 900 ms after the line ends. A line of theirs that gets no cue is
// told so with its speaker, and the lens must leave Analyzing... within a second of that, not
// after its 6 s timeout.
const ATTRIBUTION_MS = 900;
const NO_CUE_MS = 1000;
const DISARM_WAIT_MS = 4000;
// 100 ms of 16 kHz signed 16-bit mono PCM.
const FRAME_BYTES = 3200;
const MIN_FRAMES = 20;
const LIVE_TITLE = "Live - Tim Cook";
const LISTENING_TITLE = "Listening - Tim Cook";
const ANALYZING_TITLE = "Analyzing...";
const EARLIER_TITLE = "Ask this (earlier)";
const LIVE_HINT = "Scroll brief  2xTap end";
const BRIEF_VIEW_HINT = "Scroll up to return  2xTap end";
const ARMED = "2xTap again to end";
const DEBRIEF_HINT = "Tap save  Scroll more  2xTap back";
const COUNTDOWN_MS = 5000;
// The countdown redraws every second, so its screenshot waits at most this long to settle.
const COUNTDOWN_SHOT_MS = 1000;
const SETTLE_MS = 800;
// The fixture's scripted conversation, as the relay would send it.
const QUESTION = "So what are you building on the glasses?";
const SAY_TEXT = "I built a coach that shows me the next line to say in a meeting.";
const STATEMENT = "It runs on the Even G2 with my phone in my pocket.";
const THEIRS = "We tried smart glasses at the office last year.";
const OBJECTION = "Honestly, glasses like these feel creepy to the people around you.";
const RISK_TEXT = "Fair. Nothing is recorded or stored, and I tell people before we start.";
const LATE = "How would you get it in front of real users?";
const LATE_TEXT = "Ask if they would pilot it with one team for a month.";
const ASK_LINE = "Your ask:";
const SHOT_STABLE_MS = 600;
const AUDIO_LINE = /^\[wingman\] audio sent (\d+) frames (\d+) bytes$/;
const NO_CUE_LINE = "[wingman] receive no_cue";
const EVENT_LINE = /^\[wingman\] event (\{.*\})$/;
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
  entries.flatMap((entry) => entry.message.match(/^\[wingman\] bridge (\w+)/)?.[1] ?? []);

/**
 * The card under the hearing bar, its lines joined.
 * @param {Lens} lens
 */
const card = (lens) =>
  lens.body
    .slice(2, 6)
    .filter((line) => line !== "")
    .join(" ");

/**
 * The line a cue answers, without the ellipsis of a cut.
 * @param {Lens} lens
 */
const re = (lens) => {
  const line = lens.body.find((shown) => shown.startsWith("Re: "));
  return line === undefined ? null : line.slice("Re: ".length).replace(/\.\.\.$/, "");
};

/**
 * @param {Lens} lens
 * @param {string} title
 * @param {string} text
 */
const shows = (lens, title, text) =>
  lens.kind === "live" && lens.title === title && card(lens) === text;

/**
 * Analyzing..., and when `about` is given, with the end of that turn still in the hearing bar.
 * @param {Lens} lens
 * @param {string} [about]
 */
const analyzing = (lens, about) => {
  const bar = lens.body[0] ?? "";
  return (
    lens.kind === "live" &&
    lens.title === ANALYZING_TITLE &&
    (about === undefined ||
      (bar.startsWith("Hearing: ") && about.endsWith(bar.slice("Hearing: ".length))))
  );
};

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
    "00 home with no meeting shows the prompt and Speak, Coach me now",
    lens.title === HOME_TITLE &&
      lens.body.join(" / ") === [NO_MEETING_LINE, "> Speak", "  Coach me now"].join(" / "),
    describeLens(lens),
  );
  const coachFrom = lens.id;
  lens = await gesture(live, coachFrom, ["down", "click"]);
  await shoot(live, "live-00-coach.png");
  check(
    "00 down and click on Coach me now start a conversation with no brief",
    lens.kind === "live" &&
      lens.title === "Listening" &&
      ["Starting...", ""].includes(lens.body[0] ?? ""),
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
    "00 two double_clicks end it, Wrapping up reports Too short to debrief, and home returns",
    coachTrail.some((line) => line.kind === "wrapping") &&
      lens.title === HOME_TITLE &&
      lens.body.includes("> Speak"),
    coachTrail.map(describeLens).join(" -> "),
  );
  const coachStarts = await logged(-1, "[wingman] send live_start");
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
  // The brief opens at once and again with its prepared answers; the walk starts from the second.
  lens = await waitForLens(
    live,
    listening.id,
    (line) => line.title === "Tim Cook - Apple 1/7",
    RESEARCH_MS,
  );
  await shoot(live, "live-01-brief.png");
  check(
    "01 a hold opens the Tim Cook brief",
    lens.title === "Tim Cook - Apple 1/7",
    describeLens(lens),
  );
  const briefPage1 = lens.body;
  const beforeStart = lens.id;
  lens = await gesture(live, beforeStart, ["click"]);
  await shoot(live, "live-01-live.png");
  check(
    "01 click on the brief starts the conversation, Listening with the wearer's ask",
    lens.kind === "live" &&
      lens.title === LISTENING_TITLE &&
      ["Starting...", ""].includes(lens.body[0] ?? "") &&
      card(lens).startsWith(ASK_LINE) &&
      lens.hint === LIVE_HINT,
    describeLens(lens),
  );
  const startedId = lens.id;

  // 02
  const firstWords = await waitForLens(
    live,
    startedId,
    (line) => line.kind === "live" && line.body[0] === "Hearing: So what",
    SCRIPT_MS,
  );
  const moreWords = await waitForLens(
    live,
    firstWords.id,
    (line) => line.kind === "live" && line.body[0] === "Hearing: So what are you building on the",
    SCRIPT_MS,
  );
  await shoot(live, "live-02-hearing.png");
  check(
    "02 the hearing bar grows as words arrive, under Listening",
    firstWords.title === LISTENING_TITLE && moreWords.title === LISTENING_TITLE,
    `${describeLens(firstWords)} => ${describeLens(moreWords)}`,
  );
  const thinking = await waitForLens(
    live,
    moreWords.id,
    (line) => analyzing(line, QUESTION),
    SCRIPT_MS,
  );
  await live.screenshot("live-02-analyzing.png");
  check(
    "02 Analyzing... once the question ends, with the ask still on the card",
    card(thinking).startsWith(ASK_LINE),
    describeLens(thinking),
  );
  const suggested = await waitForLens(
    live,
    thinking.id,
    (line) => shows(line, "Say this", SAY_TEXT),
    SCRIPT_MS,
  );
  await shoot(live, "live-02-say.png", SHOT_STABLE_MS);
  check(
    "02 Say this shows the line and the question it answers",
    re(suggested) === QUESTION && suggested.hint === LIVE_HINT,
    describeLens(suggested),
  );
  const said = await waitForLens(
    live,
    suggested.id,
    (line) => line.kind === "live" && line.title === LISTENING_TITLE,
    SCRIPT_MS,
  );
  await shoot(live, "live-02-said.png", SHOT_STABLE_MS);
  check(
    "02 the wearer reading the line out clears it, back to Listening with the ask",
    card(said).startsWith(ASK_LINE),
    describeLens(said),
  );
  const statement = await waitForLens(
    live,
    said.id,
    (line) => analyzing(line, STATEMENT),
    SCRIPT_MS,
  );
  const afterStatement = await waitForLens(
    live,
    statement.id,
    (line) => line.kind === "live" && line.title !== ANALYZING_TITLE,
    ANSWER_MS,
  );
  await shoot(live, "live-02-statement.png", SHOT_STABLE_MS);
  check(
    "02 the wearer's plain statement: Analyzing..., then Listening with no card",
    afterStatement.title === LISTENING_TITLE && card(afterStatement).startsWith(ASK_LINE),
    `${describeLens(statement)} => ${describeLens(afterStatement)}`,
  );
  /**
   * The lens leaves Analyzing... for `about` after a no_cue, and how long that took.
   * @param {number} sinceId
   * @param {string} about
   * @param {(line: Lens) => boolean} done
   */
  const toldNoCue = async (sinceId, about, done) => {
    const thinkingAbout = await waitForLens(
      live,
      sinceId,
      (line) => analyzing(line, about),
      SCRIPT_MS,
    );
    const left = await waitForLens(live, thinkingAbout.id, done, SCRIPT_MS);
    const told = (await logged(thinkingAbout.id, NO_CUE_LINE)).filter(
      (entry) => entry.id < left.id,
    );
    return {
      thinkingAbout,
      left,
      told: told.length,
      afterNoCueMs: told[0] === undefined ? -1 : left.ts - told[0].ts,
      analyzingMs: left.ts - thinkingAbout.ts,
    };
  };
  const quiet = await toldNoCue(
    afterStatement.id,
    THEIRS,
    (line) => line.kind === "live" && line.title !== ANALYZING_TITLE,
  );
  await shoot(live, "live-02-no-cue.png", SHOT_STABLE_MS);
  check(
    `02 their plain statement gets no_cue, and the lens leaves Analyzing... for Listening within ${NO_CUE_MS} ms`,
    quiet.left.title === LISTENING_TITLE &&
      card(quiet.left).startsWith(ASK_LINE) &&
      quiet.told === 1 &&
      quiet.afterNoCueMs >= 0 &&
      quiet.afterNoCueMs <= NO_CUE_MS &&
      quiet.analyzingMs <= ATTRIBUTION_MS + NO_CUE_MS,
    `${quiet.told} no_cue; ${quiet.afterNoCueMs} ms after it, ${quiet.analyzingMs} ms after Analyzing...: ${describeLens(quiet.left)}`,
  );
  const recover = await waitForLens(
    live,
    quiet.left.id,
    (line) => shows(line, "Recover - say this", RISK_TEXT),
    SCRIPT_MS,
  );
  await shoot(live, "live-02-recover.png", SHOT_STABLE_MS);
  check(
    "02 the objection gets Recover - say this with the objection as its Re: line",
    OBJECTION.startsWith(re(recover) ?? "-"),
    describeLens(recover),
  );
  const late = await waitForLens(
    live,
    recover.id,
    (line) => shows(line, "Ask this", LATE_TEXT),
    SCRIPT_MS,
  );
  await live.screenshot("live-02-late.png");
  check(
    "02 a late cue answers its own line, and the next line's words stay off the bar beside it",
    re(late) === LATE && late.body[0] === "",
    describeLens(late),
  );
  // A card being read is not wiped for Analyzing..., so the last line shows only as the card
  // turning into an earlier one.
  const earlier = await waitForLens(
    live,
    late.id,
    (line) => shows(line, EARLIER_TITLE, LATE_TEXT),
    SCRIPT_MS,
  );
  const lastTold = (await logged(late.id, NO_CUE_LINE)).filter((entry) => entry.id < earlier.id);
  const afterLastMs = lastTold[0] === undefined ? -1 : earlier.ts - lastTold[0].ts;
  await shoot(live, "live-02-earlier.png", SHOT_STABLE_MS);
  check(
    `02 their last line gets no_cue, and within ${NO_CUE_MS} ms the cue before it shows as Ask this (earlier)`,
    re(earlier) === LATE && lastTold.length === 1 && afterLastMs >= 0 && afterLastMs <= NO_CUE_MS,
    `${lastTold.length} no_cue; ${afterLastMs} ms after it: ${describeLens(earlier)}`,
  );
  lens = earlier;

  // 03
  await live.input("click");
  await sleep(SETTLE_MS);
  const afterClick = await lastLens();
  const sends = (await live.consolePage(earlier.id)).entries.filter((entry) =>
    entry.message.startsWith("[wingman] send "),
  );
  check(
    "03 a click asks for nothing: the cue stays as it was and nothing is sent",
    afterClick.id === earlier.id && sends.length === 0,
    `${describeLens(afterClick)}; sent ${sends.map((entry) => entry.message).join(", ") || "nothing"}`,
  );

  // 04
  const briefView = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-04-brief.png");
  check(
    "04 down shows brief page 1 with the scroll-up hint",
    briefView.kind === "live" &&
      briefView.title.startsWith(LIVE_TITLE) &&
      briefView.body.join("\n") === briefPage1.join("\n") &&
      briefView.hint === BRIEF_VIEW_HINT,
    describeLens(briefView),
  );
  lens = await gesture(live, briefView.id, ["up"]);
  await shoot(live, "live-04-cue.png");
  check(
    "04 up returns to the cue",
    shows(lens, EARLIER_TITLE, LATE_TEXT) && lens.hint === LIVE_HINT,
    describeLens(lens),
  );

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
  const earlyStops = await logged(startedId, "[wingman] send live_stop");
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
  const stops = await logged(-1, "[wingman] send live_stop");
  const starts = await logged(-1, "[wingman] send live_start");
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
    "07 Wrapping up appears, then the debrief",
    wrapping.kind === "wrapping" && wrapping.title === "Wrapping up",
    `${describeLens(wrapping)} => ${describeLens(lens)}`,
  );
  check(
    "07 debrief page 1 has the outcome in the title, the recap, and the next step, none cut",
    lens.title === "Debrief - progress 1/4" &&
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
    lens.title === "Debrief - progress 2/4" &&
      lens.body[0] === "Went well" &&
      lens.body.includes("Do differently"),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-08-promised.png");
  check(
    "08 down again shows the commitments",
    lens.title === "Debrief - progress 3/4" &&
      lens.body[0] === "Promised" &&
      lens.body.slice(1).every((line) => /^(Me|Them): /.test(line)),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down"]);
  await shoot(live, "live-08-playbook.png");
  check(
    "08 down once more shows the playbook page",
    lens.title === "Debrief - progress 4/4" &&
      lens.body[0] === "For your playbook" &&
      lens.body[1]?.startsWith("- ") === true,
    describeLens(lens),
  );

  lens = await gesture(live, lens.id, ["double_click"]);
  await shoot(live, "live-08-back.png");
  const discards = await logged(-1, "[wingman] send discard");
  check(
    "08 double_click goes back home, which now offers the unsaved debrief, and discards nothing",
    lens.kind === "home" &&
      lens.body.join(" / ") ===
        [NO_MEETING_LINE, "  Speak", "  Coach me now", "> Unsaved debrief"].join(" / ") &&
      discards.length === 0,
    `${describeLens(lens)}; ${discards.length} discard sent`,
  );
  lens = await gesture(live, lens.id, ["click"]);
  check(
    "08 click on Unsaved debrief reopens it at page 1",
    lens.kind === "debrief" &&
      lens.title === "Debrief - progress 1/4" &&
      lens.hint === DEBRIEF_HINT,
    describeLens(lens),
  );

  // 09
  lens = await gesture(live, lens.id, ["click"]);
  await shoot(live, "live-09-preview.png");
  const checked = lens.body.filter((line) => line.includes("[x]"));
  check(
    "09 click opens Debrief - save? with three checked items",
    lens.kind === "preview" &&
      lens.title === "Debrief - save?" &&
      lens.body[0] === "> Send (5s undo)" &&
      checked.length === 3,
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down", "click"]);
  await shoot(live, "live-09-unchecked.png");
  check(
    "09 down and click uncheck the item under the cursor",
    lens.body[1]?.startsWith("> [ ] ") === true &&
      lens.body.filter((line) => line.includes("[x]")).length === 2,
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["up", "click"]);
  await shoot(live, "live-09-countdown.png", COUNTDOWN_SHOT_MS);
  check(
    "09 up and click on Send start the countdown",
    lens.kind === "countdown" && lens.title === "Sending in 5s" && lens.body.length === 3,
    describeLens(lens),
  );

  // 10
  const counting = lens;
  lens = await waitForLens(
    live,
    counting.id,
    (line) => line.kind === "home" && line.hint === "Saved 2/2",
    COUNTDOWN_MS + ANSWER_MS,
  );
  await sleep(SETTLE_MS);
  await shoot(live, "live-10-saved.png");
  const executes = await logged(-1, "[wingman] send execute");
  const sendTrail = lensLines((await live.consolePage(counting.id)).entries);
  check(
    "10 the countdown ends in exactly one execute",
    executes.length === 1 && sendTrail.some((line) => line.hint === "Sending..."),
    `${executes.length} execute sends; ${sendTrail.map((line) => `${line.kind}: ${line.hint}`).join(" -> ")}`,
  );
  check(
    "10 the lens says Saved 2/2 at home",
    lens.title === HOME_TITLE && sendTrail.some((line) => line.hint === "Saved 2/2"),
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
        "  Recent talks (1)",
      ].join(" / "),
    describeLens(lens),
  );
  lens = await gesture(live, lens.id, ["down", "down", "click"]);
  await shoot(live, "live-10-recent.png");
  check(
    "10 down twice and click open the recent talks",
    lens.kind === "recent" &&
      lens.title === "Recent talks (1)" &&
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
