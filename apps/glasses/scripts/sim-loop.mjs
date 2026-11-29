import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import {
  LENS_BODY_LINES as BODY_LINES,
  LENS_LINE_CHARS as LINE_CHARS,
} from "../../../packages/shared/src/lens.ts";
import {
  createNotionReader,
  cutMidWord,
  datedLessons,
  expectedTranscript,
  playbookBullets,
  propertyText,
  showsWrittenLesson,
} from "./loop-notion.mjs";
import { autoPairPath, getJson, resetRelayLog, sparePort, startRelay } from "./relay-process.mjs";
import {
  beforeStopOnSignal,
  createChecks,
  describeLens,
  GLASSES_DIR,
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
/** @typedef {import("./loop-notion.mjs").ScriptedSegment} ScriptedSegment */

const PREFIX = "[test] ";
const FIRST_SAY = "Satya Nadella from Microsoft, I want to pitch a developer tool for agents";
const FIRST_TITLE = "SATYA NADELLA - MICROSOFT";
const SECOND_SAY = "Tim Cook from Apple, I want an internship";
const SECOND_TITLE = "TIM COOK - APPLE";
const PERSON = "Satya Nadella";
const RELAY_PORTS = { first: 8850, last: 8899 };
const RELAY_LOG = "loop-relay";
const ROOT_ENV = path.resolve(GLASSES_DIR, "../../.env");
const HOME_HINT = "Tap choose  Hold speak  2xTap exit";
const NO_MEETING_LINE = "Say who you are about to meet and what you want.";
const OBJECTION =
  "That is a small sample. Why wouldn't a company like ours just build this into Copilot?";
const LIVE_HINT = "Tap words now  Scroll brief  2xTap end";
const ARMED = "2xTap again to end";
const HOLD_MS = 1000;
const BRIEF_MS = 45_000;
const CUE_MS = 20_000;
const ANSWER_MS = 8000;
// The relay gives prepared answers up 20 s after it asks for them.
const ANSWERS_MS = 25_000;
const DEBRIEF_MS = 45_000;
const SAVE_MS = 30_000;
const MIN_FRAMES = 150;
// The live view's titles: a cue on the lens, then every state of the coach.
const CUE_TITLE = /^(SAY THIS|ASK THIS|USE THIS|STEER|RECOVER - SAY THIS)( \(earlier\))?$/;
const COACH_TITLE =
  /^(LISTENING( - .+)?|ANALYZING\.\.\.|GOOD - KEEP GOING|(SAY THIS|ASK THIS|USE THIS|STEER|RECOVER - SAY THIS)( \(earlier\))?)$/;
const ANALYZING = "ANALYZING...";
const HEARING = "Hearing: ";
const ROLES_LINE = /^\[backchannel\] speaker roles (\{.*\})$/;
const NO_CUE_LINE = "[backchannel] receive no_cue";
const CUE_LINE = "[backchannel] receive cue";
const HEARD_LINE = "[backchannel] receive heard";
const PREPARED_SENT =
  /^\[relay\] live prepared answer to question (\d+) \((\d\.\d\d)\) sent (\d+) ms after the turn ended$/;
// A prepared answer needs no model call, so it should follow the turn's decided line at once.
const PREPARED_MS = 1000;
const DECIDER_ON = /^\[relay\] decider: on \((.+)\)$/;
// The live coach's experiments for this walk, from the environment; unset leaves the relay's
// default, as shipped. COACH_EXPERIMENTS= pnpm sim:loop turns them all off.
const EXPERIMENTS = process.env.COACH_EXPERIMENTS;
// The lens gives up on a turn after 6 s. A turn that ends any other way was answered.
const ANALYZING_TIMEOUT_MS = 6000;
const RELAY_ROLES = /audio roles (self \d+, other \d+, unknown \d+)$/;
/** @type {Record<string, string>} */
const OUTCOME_LABELS = {
  ACHIEVED: "Got it",
  PROGRESS: "Progress",
  MISSED: "Missed",
  UNCLEAR: "Unclear",
};
const DEBRIEF_TITLE = /^DEBRIEF - (ACHIEVED|PROGRESS|MISSED|UNCLEAR)(?: (\d)\/(\d))?$/;
const AUDIO_LINE = /^\[backchannel\] audio sent (\d+) frames (\d+) bytes$/;
const MODEL_CUE = /^\[relay\] live cue \(them_spoke\) (say|ask|fact|steer) in (\d+) ms$/;
const CUE_FAILED = /^\[relay\] (cue model .* failed|live cue failed|llm cue failed)/;
const NOT_DONE = new Set(["...", "Timed out", "Unavailable"]);
/** @type {Record<string, string>} */
const NEEDS = {
  llm: "ANTHROPIC_API_KEY",
  cue: "OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_API_KEY, or ANTHROPIC_API_KEY",
  research: "EXA_API_KEY",
  profile: "NOTION_TOKEN and NOTION_PROFILE_PAGE_ID",
  crm: "NOTION_PLAYBOOK_PAGE_ID and both Notion data source ids",
};

// Speaker 0 opens, so the relay takes it for the wearer. One frame is 100 ms of audio, so the
// conversation plays out over about 25 seconds.
/** @type {ScriptedSegment[]} */
const CONVERSATION = [
  {
    speaker: 0,
    afterFrames: 10,
    turnEnd: true,
    text: "Hi Satya, I'm Om. Thanks for the keynote on agents this morning. I build developer tools for AI agents.",
  },
  { speaker: 1, afterFrames: 35, turnEnd: true, text: "Nice to meet you, Om. What does it do?" },
  {
    speaker: 0,
    afterFrames: 60,
    turnEnd: true,
    text: "It records every step an agent takes and replays it, so you can debug a failed run like a unit test.",
  },
  {
    speaker: 0,
    afterFrames: 80,
    turnEnd: true,
    text: "Three teams at TurboML run it in CI, and it caught a regression last week.",
  },
  {
    speaker: 1,
    afterFrames: 105,
    turnEnd: true,
    text: "That is a small sample. Why wouldn't a company like ours just build this into Copilot?",
  },
  {
    speaker: 0,
    afterFrames: 130,
    turnEnd: true,
    text: "Well, I think we are faster, and we really care about agents, so we would just keep shipping.",
  },
  {
    speaker: 1,
    afterFrames: 155,
    turnEnd: false,
    text: "Speed is not a moat. Collect failure data from a few outside teams first.",
  },
  {
    speaker: 1,
    afterFrames: 175,
    turnEnd: true,
    text: "Then talk to Priya Raman on the Copilot extensibility team. I'll connect you by email.",
  },
  {
    speaker: 0,
    afterFrames: 200,
    turnEnd: true,
    text: "Thank you, that would be great. I'll send you a one-page summary with the replay demo by Friday.",
  },
  {
    speaker: 1,
    afterFrames: 225,
    turnEnd: true,
    text: "Good. Keep it short and lead with the data.",
  },
];
// The relay sends the whole turn so far, so a turn split across segments shows as one line.
const THEM_TURNS = expectedTranscript(CONVERSATION)
  .filter((line) => line.startsWith("Them: "))
  .map((line) => line.slice("Them: ".length));
const LAST_THEM = THEM_TURNS.at(-1) ?? "";

const { check, failures } = createChecks();

/** @type {Array<[string, number]>} */
const timings = [];
/** @param {string} label @param {number} ms */
const timed = (label, ms) => {
  timings.push([label, ms]);
  return ms;
};

/** @param {ConsoleEntry[]} entries */
const bridgeOps = (entries) =>
  entries.flatMap((entry) => entry.message.match(/^\[backchannel\] bridge (\w+)/)?.[1] ?? []);

/** @param {Lens} lens */
const showsCue = (lens) =>
  lens.kind === "live" && CUE_TITLE.test(lens.title) && (lens.body[2] ?? "") !== "";

/**
 * A cue the lens shows as current, not one marked (earlier).
 * @param {Lens} lens
 */
const showsCurrentCue = (lens) => showsCue(lens) && !lens.title.endsWith("(earlier)");

/**
 * The cue text as the lens shows it: the card's lines, under the hearing bar and a blank line.
 * @param {Lens} lens
 */
const cueText = (lens) =>
  lens.body
    .slice(2, 6)
    .filter((line) => line !== "")
    .join(" ");

/** @param {string} text */
const uncut = (text) => text.replace(/\.\.\.$/, "").trim();

/**
 * The other person's line a cue answers, as its Re: line shows it, cut or not.
 * @param {Lens} lens
 */
const reText = (lens) => {
  const line = lens.body.find((shown) => shown.startsWith("Re: "));
  return line === undefined ? null : uncut(line.slice("Re: ".length));
};

/**
 * The turn the coach is thinking about, joined from its two lines.
 * @param {Lens} lens
 */
const aboutText = (lens) =>
  lens.kind === "live" && lens.title === ANALYZING && lens.body[2] === "Thinking about:"
    ? uncut(lens.body.slice(3, 5).join(" "))
    : null;

/**
 * The words in the hearing bar, without the ellipsis that marks a cut start.
 * @param {Lens} lens
 */
const hearingText = (lens) => {
  const bar = lens.body[0] ?? "";
  return lens.kind === "live" && bar.startsWith(HEARING)
    ? bar.slice(HEARING.length).replace(/^\.\.\./, "")
    : null;
};

/**
 * True when the lens shows this line anywhere: the end of it in the bar, the start of it as the
 * turn being thought about or as the line a cue answers.
 * @param {Lens} lens
 * @param {string} line
 */
const mentions = (lens, line) => {
  const tail = hearingText(lens);
  const head = aboutText(lens) ?? reText(lens);
  return (
    (tail !== null && tail.length > 0 && line.endsWith(tail)) ||
    (head !== null && head.length > 0 && line.startsWith(head))
  );
};

/** @param {string | null} shown */
const isScriptedThem = (shown) =>
  shown !== null && shown.length > 0 && THEM_TURNS.some((line) => line.startsWith(shown));

/**
 * The prepared answers on the brief's IF ASKED pages: a Q: line, then the answer's lines.
 * @param {readonly Lens[]} pages
 */
const preparedAnswers = (pages) =>
  pages
    .filter((page) => page.title.startsWith("IF ASKED - "))
    .flatMap((page) =>
      page.body
        .join("\n")
        .split("\n\n")
        .map((item) => item.split("\n"))
        .filter(([question]) => question?.startsWith("Q: ") === true)
        .map(([question = "", ...answer]) => ({
          question: question.slice("Q: ".length),
          answer: answer.join(" "),
        })),
    );

/** @param {string} text */
const spaced = (text) => text.replace(/\s+/g, " ").trim();

/** @param {Lens} lens */
const printPage = (lens) => [lens.title, ...lens.body.map((line) => `  ${line}`)].join("\n");

/**
 * The page count in a brief's title, 0 when it has none.
 * @param {Lens} lens
 */
const pagesOf = (lens) => Number(lens.title.match(/ \d+\/(\d+)$/)?.[1] ?? 0);

/** @param {readonly Lens[]} pages */
function overflow(pages) {
  const long = pages.flatMap((page) =>
    [page.title, ...page.body, page.hint].filter((line) => line.length > LINE_CHARS),
  );
  const tall = pages.filter((page) => page.body.length > BODY_LINES);
  return { ok: long.length === 0 && tall.length === 0, long, tall };
}

/** @param {string} line */
const stepOf = (line) => {
  const colon = line.indexOf(": ");
  return { label: line.slice(0, colon), detail: line.slice(colon + 2) };
};

/**
 * @param {string} url
 * @param {unknown} [body]
 */
async function post(url, body) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(`POST ${url} returned ${response.status}: ${JSON.stringify(json)}`);
  return json;
}

if (!existsSync(ROOT_ENV)) {
  console.error(
    `sim:loop needs the repository root .env with live credentials; ${ROOT_ENV} is missing.`,
  );
  process.exit(2);
}
const rootEnv = parseEnv(readFileSync(ROOT_ENV, "utf8"));
const args = simArgs();
const relayPort = args.relayPort || (await sparePort(RELAY_PORTS));
const dataDir = mkdtempSync(path.join(tmpdir(), "backchannel-sim-loop-"));
resetRelayLog(RELAY_LOG);

const notion = createNotionReader({
  token: rootEnv.NOTION_TOKEN ?? "",
  conversationsDataSourceId: rootEnv.NOTION_CONVERSATIONS_DATA_SOURCE_ID ?? "",
  peopleDataSourceId: rootEnv.NOTION_PEOPLE_DATA_SOURCE_ID ?? "",
  playbookPageId: rootEnv.NOTION_PLAYBOOK_PAGE_ID ?? "",
});

/** @type {Awaited<ReturnType<typeof startRelay>> | null} */
let relay = null;
/** @type {Sim | null} */
let sim = null;
let exitCode = 0;
let interrupted = false;
/** @type {Promise<void> | null} */
let cleaning = null;

const relayLog = () =>
  readFileSync(path.join(SIM_DIR, `${RELAY_LOG}.log`), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("[relay] "));

/** @param {string} prefix */
const testLines = async (prefix) =>
  (await notion.lines(notion.playbookPageId)).filter((line) => line.text.includes(`(${prefix}`));

// Step 11 runs once, from the finally block or from a signal, while the relay is still up.
async function cleanUp() {
  const base = relay?.base;
  if (base === undefined) return;
  try {
    const answer = await post(`${base}/dev/notion/cleanup`);
    console.log(`cleanup removed ${JSON.stringify(answer.removed)}`);
    let left = { conversations: -1, people: -1, lessons: -1 };
    for (let attempt = 0; attempt < 5; attempt++) {
      left = {
        conversations: (await notion.prefixedPages("conversations", PREFIX)).length,
        people: (await notion.prefixedPages("people", PREFIX)).length,
        lessons: (await testLines(PREFIX)).length,
      };
      if (left.conversations + left.people + left.lessons === 0) break;
      await sleep(2000);
    }
    check(
      "11 cleanup left no prefixed page in Conversations or People and no prefixed playbook line",
      left.conversations === 0 && left.people === 0 && left.lessons === 0,
      `${left.conversations} conversation pages, ${left.people} person pages, ${left.lessons} playbook lines`,
    );
  } catch (error) {
    check("11 cleanup ran", false, error instanceof Error ? error.message : String(error));
  }
}
const cleanUpOnce = () => {
  cleaning ??= cleanUp();
  return cleaning;
};
beforeStopOnSignal(async () => {
  interrupted = true;
  console.log("interrupted: cleaning up Notion before stopping");
  await cleanUpOnce();
});

/**
 * @param {Sim} live
 * @param {number} sinceId
 * @param {(entry: ConsoleEntry) => boolean} done
 * @param {number} timeoutMs
 * @returns {Promise<ConsoleEntry>}
 */
async function waitForEntry(live, sinceId, done, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const entry = (await live.consolePage(sinceId < 0 ? undefined : sinceId)).entries.find(done);
    if (entry !== undefined) return entry;
    if (Date.now() > deadline) throw new Error(`no matching console line within ${timeoutMs} ms`);
    await sleep(100);
  }
}

/**
 * Entries after `sinceId` whose message is exactly `message`.
 * @param {Sim} live
 * @param {number} sinceId
 * @param {string} message
 */
const logged = async (live, sinceId, message) =>
  (await live.consolePage(sinceId < 0 ? undefined : sinceId)).entries.filter(
    (entry) => entry.message === message,
  );

/**
 * Holds from home or a brief, says `say` through the scripted recogniser, and reads every page
 * of the brief that opens.
 * @param {Sim} live
 * @param {string} base
 * @param {number} sinceId
 * @param {{ step: string; say: string; title: string; label: string }} spec
 */
async function askForBrief(live, base, sinceId, { step, say, title, label }) {
  await post(`${base}/dev/stt/script`, { transcripts: [say] });
  const heldAt = Date.now();
  await live.input("long_press");
  await waitForLens(live, sinceId, (line) => line.kind === "listening");
  await sleep(Math.max(0, heldAt + HOLD_MS - Date.now()));
  await live.input("long_press_release");
  const sent = await waitForEntry(
    live,
    sinceId,
    (entry) => entry.message === "[backchannel] send audio_stop",
    ANSWER_MS,
  );
  await waitForLens(live, sent.id, (line) => line.kind === "researching", BRIEF_MS);
  await shoot(live, `loop-${step}-researching.png`, 1000);
  let lens = await waitForLens(live, sent.id, (line) => line.kind === "brief", BRIEF_MS * 2);
  const elapsed = timed(`utterance to brief, ${label}`, lens.ts - sent.ts);
  // The relay sends the brief again, same page, once its prepared answers are written.
  const answered = await waitForLens(
    live,
    lens.id,
    (line) => line.kind === "brief" && pagesOf(line) > pagesOf(lens),
    ANSWERS_MS,
  ).catch(() => null);
  if (answered === null) console.log(`no prepared answers within ${ANSWERS_MS} ms, ${label}`);
  else timed(`utterance to prepared answers, ${label}`, answered.ts - sent.ts);
  check(
    `${step} the same brief comes back with its prepared answers on the page the wearer is on`,
    answered !== null,
    answered === null ? "none" : `${lens.title} -> ${answered.title}`,
  );
  if (answered !== null) lens = answered;
  const pageCount = `${pagesOf(lens)}`;
  const researching = lensLines((await live.consolePage(sent.id)).entries).filter(
    (line) => line.id < lens.id && line.kind === "researching",
  );
  const last = researching.at(-1);
  const done = new Set(
    researching.flatMap((line) =>
      line.body
        .map(stepOf)
        .flatMap(({ label: name, detail }) => (NOT_DONE.has(detail) ? [] : name)),
    ),
  );
  check(
    `${step} researching fills in: at least four sources reach a done detail`,
    researching.length > 0 && done.size >= 4,
    `${researching.length} researching screens; done: ${[...done].join(", ") || "none"}; last: ${last ? last.body.join(" / ") : "none"}`,
  );
  check(
    `${step} the brief opens titled ${title} within ${BRIEF_MS} ms of the release`,
    lens.title.startsWith(`${title} `) && Number(pageCount) >= 4 && elapsed <= BRIEF_MS,
    `${elapsed} ms; ${lens.title}`,
  );
  /** @type {Lens[]} */
  const pages = [lens];
  await shoot(live, `loop-${step}-page1.png`);
  for (let page = 2; page <= Number(pageCount); page++) {
    lens = await gesture(live, lens.id, ["down"]);
    await shoot(live, `loop-${step}-page${page}.png`);
    pages.push(lens);
  }
  const fits = overflow(pages);
  check(
    `${step} the ${pageCount} brief pages fit: no line over ${LINE_CHARS} characters, no page over ${BODY_LINES} lines`,
    pages.every((page, index) => page.title.endsWith(` ${index + 1}/${pageCount}`)) && fits.ok,
    `${pages.map((page) => page.body.length).join(", ")} body lines${fits.long.length > 0 ? `; too long: ${fits.long.join(" | ")}` : ""}`,
  );
  const ifAsked = pages.filter((page) => page.title.startsWith("IF ASKED - "));
  // Who, angle, say, and watch, and RECENT when the research found something to show.
  const otherPages = pages[1]?.body[0] === "RECENT" ? 5 : 4;
  check(
    `${step} the IF ASKED pages show every question and answer whole`,
    ifAsked.length === Number(pageCount) - otherPages &&
      ifAsked.every(
        (page) =>
          page.body[0]?.startsWith("Q: ") === true && !page.body.some((row) => row.endsWith("...")),
      ),
    `${ifAsked.length} IF ASKED pages: ${ifAsked.map((page) => page.body.join(" / ")).join(" || ") || "none"}`,
  );
  console.log(`\nBrief ${label}, as the lens showed it:\n`);
  console.log(pages.map(printPage).join("\n\n"));
  console.log("");
  return pages;
}

try {
  relay = await startRelay({
    port: relayPort,
    databasePath: path.join(dataDir, "relay.db"),
    logName: RELAY_LOG,
    adapters: "env",
    env: {
      DEEPGRAM_API_KEY: "",
      NOTION_TEST_PREFIX: PREFIX,
      DEMO_MEETING: "",
      ...(EXPERIMENTS === undefined ? {} : { COACH_EXPERIMENTS: EXPERIMENTS }),
    },
  });
  for (const line of relay.startup) console.log(line);
  console.log(
    `coach experiments: ${EXPERIMENTS === undefined ? "the relay's default" : EXPERIMENTS === "" ? "none" : EXPERIMENTS}`,
  );
  const health = /** @type {{ adapters?: Record<string, string> }} */ (
    await getJson(`${relay.base}/health`)
  );
  const modes = health.adapters ?? {};
  const missing = Object.keys(NEEDS).filter((port) => modes[port] !== "live");
  if (missing.length > 0 || modes.stt !== "fake") {
    console.error(
      missing.length > 0
        ? `sim:loop needs live ${missing.join(", ")}. Set ${missing.map((port) => NEEDS[port]).join("; ")} in the root .env.`
        : `sim:loop needs the scripted speech recogniser, but the relay reports stt ${modes.stt}.`,
    );
    exitCode = 2;
  } else {
    const base = relay.base;
    console.log(`relay ${base}, adapters ${JSON.stringify(modes)}`);
    const deciderLine = relay.startup.find((line) => DECIDER_ON.test(line));
    check(
      "01 the relay decides each turn with the decision model",
      deciderLine !== undefined,
      relay.startup.find((line) => line.startsWith("[relay] decider:")) ?? "no decider line",
    );
    const before = await post(`${base}/dev/notion/cleanup`);
    console.log(`cleanup before the walk removed ${JSON.stringify(before.removed)}`);

    sim = await startSim({
      vitePort: args.vitePort,
      automationPort: args.automationPort,
      path: await autoPairPath(base),
      label: "-loop",
    });
    const live = sim;
    const lastLens = async () => {
      const last = lensLines(await live.consoleEntries()).at(-1);
      if (last === undefined) throw new Error("no screen line yet");
      return last;
    };

    // 01
    let lens = await waitForLens(
      live,
      -1,
      (line) => line.kind === "home" && line.hint === HOME_HINT,
    );
    await shoot(live, "loop-01-home.png");
    const online = await logged(live, -1, "[backchannel] link online");
    check(
      "01 home from the relay with the link online",
      lens.title === "BACKCHANNEL" &&
        lens.body.some((line) => /^[> ] Speak$/.test(line)) &&
        online.length > 0,
      `${describeLens(lens)}; ${online.length} link online lines`,
    );
    check(
      "01 home shows no invented meeting, only the line that asks who you are about to meet",
      lens.body[0] === NO_MEETING_LINE && !lens.body.some((line) => line.startsWith("NEXT (")),
      lens.body.join(" / "),
    );

    // 02
    const firstPages = await askForBrief(live, base, lens.id, {
      step: "02",
      say: FIRST_SAY,
      title: FIRST_TITLE,
      label: "Satya",
    });
    const firstWatchPage = firstPages.at(-1)?.body ?? [];
    const stale = playbookBullets(firstWatchPage).filter((line) => line.includes(PREFIX.trim()));
    check(
      "02 the last page carries no test lesson from the playbook, and no lesson with a date prefix",
      stale.length === 0 && datedLessons(playbookBullets(firstWatchPage)).length === 0,
      firstWatchPage.includes("FROM YOUR PLAYBOOK")
        ? `the wearer's own lessons: ${playbookBullets(firstWatchPage).join(" | ")}`
        : "no FROM YOUR PLAYBOOK block",
    );

    // 03
    await post(`${base}/dev/stt/live-script`, {
      segments: CONVERSATION.map(({ speaker, text, afterFrames, turnEnd }) => ({
        afterFrames,
        speaker,
        text,
        final: true,
        turnEnd,
      })),
    });
    lens = await lastLens();
    lens = await gesture(live, lens.id, ["click"]);
    const started = lens;
    await shoot(live, "loop-03-live.png");
    check(
      `03 click on the brief starts LISTENING - ${PERSON.toUpperCase()}`,
      lens.kind === "live" &&
        lens.title === `LISTENING - ${PERSON.toUpperCase()}` &&
        ["Starting...", "Listening..."].includes(lens.body[0] ?? "") &&
        lens.hint === LIVE_HINT,
      describeLens(lens),
    );
    const heard = await waitForLens(
      live,
      started.id,
      (line) => (hearingText(line) ?? "") !== "",
      CUE_MS,
    );
    check(
      "03 the hearing bar shows the scripted words",
      CONVERSATION.some(({ text }) => text.endsWith(hearingText(heard) ?? "")),
      describeLens(heard),
    );
    const analyzing = await waitForLens(
      live,
      started.id,
      (line) => isScriptedThem(aboutText(line)),
      CUE_MS,
    );
    check(
      "03 ANALYZING... shows the other person's line once it ends",
      analyzing.title === ANALYZING,
      describeLens(analyzing),
    );
    const firstCue = await waitForLens(
      live,
      analyzing.id,
      (line) => showsCurrentCue(line) && isScriptedThem(reText(line)),
      CUE_MS,
    );
    await shoot(live, "loop-03-cue.png");
    check(
      "03 a cue appears after the other person's question, with the line it answers",
      showsCue(firstCue) && isScriptedThem(reText(firstCue)),
      describeLens(firstCue),
    );

    // 04
    await live.input("click");
    const thinking = await waitForLens(
      live,
      firstCue.id,
      (line) => line.kind === "live" && line.title === ANALYZING,
      ANSWER_MS,
    );
    const answered = await waitForLens(live, thinking.id, showsCurrentCue, ANSWER_MS);
    await shoot(live, "loop-04-cue.png");
    const requests = await logged(live, firstCue.id, "[backchannel] send cue_request");
    const requested = requests[0];
    check(
      "04 click shows ANALYZING... and then a cue, from one cue_request",
      requests.length === 1 && showsCue(answered),
      `${requests.length} cue_request; ${describeLens(thinking)} => ${describeLens(answered)}`,
    );
    if (requested !== undefined) timed("request to cue", answered.ts - requested.ts);

    // 05
    lens = await lastLens();
    await live.input("down");
    const briefView = await waitForLens(
      live,
      lens.id,
      (line) =>
        line.kind === "live" && line.body.join("\n") === (firstPages[0]?.body ?? []).join("\n"),
      ANSWER_MS,
    );
    await shoot(live, "loop-05-brief.png");
    check(
      "05 down shows brief page 1 while live",
      briefView.title === `LIVE - ${PERSON.toUpperCase()}`,
      describeLens(briefView),
    );
    await live.input("up");
    const cueView = await waitForLens(
      live,
      briefView.id,
      (line) => line.kind === "live" && COACH_TITLE.test(line.title),
      ANSWER_MS,
    );
    await shoot(live, "loop-05-cue.png");
    check(
      "05 up returns to the cue view",
      cueView.hint === LIVE_HINT && COACH_TITLE.test(cueView.title),
      describeLens(cueView),
    );

    // 06
    // A cue's Re: line is the other person's newest line when it arrived, so a cue that answers
    // the objection arrived before they spoke again.
    const objectionShown = await waitForLens(
      live,
      started.id,
      (line) => line.kind === "live" && mentions(line, OBJECTION),
      CUE_MS,
    );
    await waitForLens(
      live,
      objectionShown.id - 1,
      (line) => showsCurrentCue(line) && OBJECTION.startsWith(reText(line) ?? "-"),
      CUE_MS,
    ).then(
      () => shoot(live, "loop-06-objection-cue.png"),
      () => undefined,
    );
    await waitForLens(
      live,
      started.id,
      (line) => line.kind === "live" && mentions(line, LAST_THEM),
      40_000,
    );
    // Gives the last turn's cue time to land before the end.
    await sleep(4000);
    const beforeEnd = (await lastLens()).id;
    await live.input("double_click");
    await waitForLens(live, beforeEnd, (line) => line.hint === ARMED, ANSWER_MS);
    await live.input("double_click");
    const wrapping = await waitForLens(
      live,
      beforeEnd,
      (line) => line.kind === "wrapping",
      ANSWER_MS,
    );
    await shoot(live, "loop-06-wrapping.png");
    const stop = (await logged(live, beforeEnd, "[backchannel] send live_stop"))[0];
    const audio = (await live.consolePage(started.id)).entries
      .map((entry) => entry.message.match(AUDIO_LINE))
      .find((match) => match !== null);
    const frames = Number(audio?.[1] ?? 0);
    check(
      `06 two double_clicks show WRAPPING UP, and the conversation sent at least ${MIN_FRAMES} frames`,
      wrapping.title === "WRAPPING UP" && stop !== undefined && frames >= MIN_FRAMES,
      `${describeLens(wrapping)}; ${audio === undefined ? "no audio sent line" : `${frames} frames, ${audio[2]} bytes`}`,
    );

    // Cues over the conversation, each timed from the screen line where ANALYZING... began.
    const startedEntries = (await live.consolePage(started.id)).entries;
    const liveLines = lensLines(startedEntries).filter(
      (line) => line.id < wrapping.id && line.kind === "live",
    );
    let analyzingSince = 0;
    let wasAnalyzing = false;
    let lastCue = "";
    let cueCount = 0;
    for (const line of liveLines) {
      const now = line.title === ANALYZING;
      if (now && !wasAnalyzing) analyzingSince = line.ts;
      wasAnalyzing = now;
      if (!showsCurrentCue(line) || cueText(line) === lastCue) continue;
      lastCue = cueText(line);
      cueCount++;
      if (line.id === answered.id) continue;
      timed(`turn end to cue #${cueCount} (${line.title})`, line.ts - analyzingSince);
    }

    // Every stretch of ANALYZING... ends with a cue, the wearer's own line, or a no_cue from the
    // relay, never by the lens giving up. A stretch that ends on a no_cue is a quiet turn.
    const noCues = startedEntries.filter(
      (entry) => entry.message === NO_CUE_LINE && entry.id < wrapping.id,
    );
    const cuesIn = startedEntries.filter((entry) => entry.message === CUE_LINE);
    // A quiet turn's stretch ends on a no_cue with no cue in it; the suggestion already on the
    // lens, if any, stays.
    /** @type {Array<{ from: Lens; to: Lens; noCue: ConsoleEntry | undefined }>} */
    const stretches = [];
    for (const [at, line] of liveLines.entries()) {
      const before = liveLines[at - 1];
      if (line.title !== ANALYZING && before?.title === ANALYZING) {
        let from = at - 1;
        while ((liveLines[from - 1]?.title ?? "") === ANALYZING) from--;
        const start = liveLines[from] ?? line;
        const within = (/** @type {ConsoleEntry} */ entry) =>
          entry.id > start.id && entry.id < line.id;
        stretches.push({
          from: start,
          to: line,
          noCue: cuesIn.some(within) ? undefined : noCues.find(within),
        });
      }
    }
    const quiet = stretches.filter(({ noCue }) => noCue !== undefined);
    for (const { from, to, noCue } of quiet) {
      timed(`quiet turn: ANALYZING... to ${to.title}`, to.ts - from.ts);
      if (noCue !== undefined) timed("  of which after the no_cue", to.ts - noCue.ts);
    }
    const timedOut = stretches.filter(({ from, to }) => to.ts - from.ts >= ANALYZING_TIMEOUT_MS);
    check(
      "06 every ANALYZING... ends with a cue, the wearer's line, or a no_cue, never by the lens's timeout",
      stretches.length > 0 && timedOut.length === 0,
      `${stretches.length} stretches, ${noCues.length} no_cue received, ${quiet.length} quiet; timed out: ${timedOut.map(({ from, to }) => `${to.ts - from.ts} ms about ${aboutText(from) ?? "a tap"}`).join(" | ") || "none"}`,
    );

    // A prepared answer the relay sent reaches the lens within a second of the line it answers
    // being shown as theirs. The walk passes when no prepared question was asked: briefs vary.
    // It is timed by the messages the lens received, since the wearer may be on a brief page
    // when it lands, and the lens shows the cue only on returning to the cue view.
    const prepared = preparedAnswers(firstPages);
    const preparedSent = relayLog().flatMap((line) => {
      const match = PREPARED_SENT.exec(line);
      return match === null
        ? []
        : [{ question: Number(match[1]), probability: match[2], ms: Number(match[3]) }];
    });
    for (const { ms } of preparedSent) timed("turn end to prepared answer sent (relay)", ms);
    const preparedShown = liveLines.flatMap((line) => {
      const item = prepared.find(({ answer }) => spaced(answer) === spaced(cueText(line)));
      if (!showsCurrentCue(line) || item === undefined) return [];
      // The cue on the lens came in the last cue message before it, and the relay sends the
      // decided line it answers just before that message.
      const received = startedEntries.filter(
        (entry) => entry.message === CUE_LINE && entry.id < line.id,
      );
      const cue = received.at(-1);
      const heard = startedEntries
        .filter((entry) => entry.message === HEARD_LINE && entry.id < (cue?.id ?? -1))
        .at(-1);
      // A written line waits until 4 s after the last cue; a prepared answer goes at once.
      const before = liveLines
        .filter(
          (shown) =>
            shown.id < line.id && showsCurrentCue(shown) && cueText(shown) !== cueText(line),
        )
        .at(-1);
      return [
        {
          line,
          item,
          ms: heard === undefined || cue === undefined ? -1 : cue.ts - heard.ts,
          shownMs: heard === undefined ? -1 : line.ts - heard.ts,
          afterCueMs: before === undefined ? null : line.ts - before.ts,
        },
      ];
    });
    const firstShown = preparedShown.filter(
      (shown, at) => preparedShown.findIndex((other) => other.item === shown.item) === at,
    );
    for (const { ms } of firstShown) timed("decided heard to prepared answer at the lens", ms);
    console.log(
      `\nPrepared answers: ${prepared.length} in the brief; the relay sent ${preparedSent.map(({ question, probability, ms }) => `question ${question} at ${probability}, ${ms} ms after the turn ended`).join("; ") || "none"}`,
    );
    for (const { line, item, ms, shownMs } of firstShown) {
      console.log(
        `  Them: ${reText(line) ?? "?"}\n  ${line.title}: ${item.answer} (at the lens ${ms} ms after the decided line, on the cue view ${shownMs} ms after it)`,
      );
    }
    check(
      `06 every prepared answer the relay sent shows on the lens within ${PREPARED_MS} ms of the line it answers`,
      firstShown.length === preparedSent.length &&
        firstShown.every(({ ms }) => ms >= 0 && ms <= PREPARED_MS),
      preparedSent.length === 0
        ? "no prepared question was asked in this run"
        : `${preparedSent.length} sent, ${firstShown.length} shown: ${firstShown.map(({ ms, shownMs, afterCueMs }) => `${ms} ms (on the cue view ${shownMs} ms), ${afterCueMs === null ? "the first cue" : `${afterCueMs} ms after the cue before it`}`).join("; ")}`,
    );

    const objectionAt = liveLines.findIndex((line) => mentions(line, OBJECTION));
    const objection = liveLines[objectionAt];
    const objectionCue = liveLines
      .slice(objectionAt + 1)
      .find((line) => showsCurrentCue(line) && OBJECTION.startsWith(reText(line) ?? "-"));
    const objectionDelay =
      objection !== undefined && objectionCue !== undefined
        ? timed("objection to its cue", objectionCue.ts - objection.ts)
        : -1;
    console.log(
      `\nThe objection and the cue that followed it:\n  ${objection === undefined ? "objection never shown" : `Them: ${OBJECTION}`}\n  ${objectionCue === undefined ? "no cue" : `${objectionCue.title}: ${cueText(objectionCue)}`} (${objectionDelay} ms later)\n`,
    );
    check(
      "06 the scripted objection gets its own cue before the other person speaks again",
      objection !== undefined && objectionCue !== undefined,
      objection === undefined
        ? "the objection never reached the lens"
        : objectionCue === undefined
          ? "no cue answers it"
          : `${objectionDelay} ms: ${describeLens(objectionCue)}`,
    );
    const roles = (await live.consolePage(started.id)).entries
      .map((entry) => entry.message.match(ROLES_LINE)?.[1])
      .find((match) => match !== undefined);
    const relayRoles = relayLog()
      .map((line) => line.match(RELAY_ROLES)?.[1])
      .find((match) => match !== undefined);
    console.log(
      `speakerRole values the simulator sent: ${roles ?? "not logged"}; the relay counted ${relayRoles ?? "nothing"}\n`,
    );
    const endLine = relayLog().find((line) => line.includes("live conversation ended"));
    console.log(`The relay's end line: ${endLine ?? "none"}\n`);
    const modelCues = relayLog().filter((line) => MODEL_CUE.test(line));
    const cueFailures = relayLog().filter((line) => CUE_FAILED.test(line));
    check(
      "06 the real cue model wrote the cues after the other person spoke, with no failure",
      modelCues.length > 0 && cueFailures.length === 0,
      `${modelCues.length} model cues: ${modelCues.map((line) => line.replace("[relay] live cue ", "")).join("; ")}${cueFailures.length > 0 ? `; failures: ${cueFailures.join(" | ")}` : ""}`,
    );

    lens = await waitForLens(
      live,
      wrapping.id,
      (line) => line.kind === "debrief",
      DEBRIEF_MS + 2000,
    );
    const stopToDebrief = timed("stop to debrief", lens.ts - (stop?.ts ?? lens.ts));
    await shoot(live, "loop-06-debrief.png");
    const title = DEBRIEF_TITLE.exec(lens.title);
    const outcome = title?.[1] ?? "";
    check(
      `06 a debrief opens within ${DEBRIEF_MS} ms, its title naming an outcome and page 1 a recap`,
      title !== null && stopToDebrief <= DEBRIEF_MS && (lens.body[0] ?? "") !== "",
      `${stopToDebrief} ms; ${describeLens(lens)}`,
    );
    /** @type {Lens[]} */
    const debriefPages = [lens];
    const pageCount = Number(title?.[3] ?? 1);
    for (let page = 2; page <= pageCount; page++) {
      lens = await gesture(live, lens.id, ["down"]);
      await shoot(live, `loop-06-debrief-${page}.png`);
      debriefPages.push(lens);
    }
    const debriefFits = overflow(debriefPages);
    check(
      `06 the debrief pages fit on the lens`,
      debriefFits.ok,
      `${debriefPages.map((page) => page.body.length).join(", ")} body lines${debriefFits.long.length > 0 ? `; too long: ${debriefFits.long.join(" | ")}` : ""}`,
    );
    const firstDebriefPage = debriefPages[0]?.body ?? [];
    check(
      "06 debrief page 1 shows the recap and the next step whole, with no ellipsis",
      firstDebriefPage.length > 0 && !firstDebriefPage.some((line) => line.includes("...")),
      firstDebriefPage.join(" / "),
    );
    console.log("\nThe debrief as the lens showed it:\n");
    console.log(debriefPages.map(printPage).join("\n\n"));
    console.log("");

    // 07
    lens = await gesture(live, lens.id, ["click"]);
    await shoot(live, "loop-07-preview.png");
    const items = lens.body.slice(1).map((line) => line.replace(/^[> ] /, ""));
    const lessons = Number(
      items.find((item) => item.startsWith("[x] Playbook: "))?.match(/\d+/)?.[0] ?? 0,
    );
    const known = items.every((item) =>
      /^\[x\] (Notion: save conversation|Notion: update .+|Playbook: \d lessons?)$/.test(item),
    );
    check(
      "07 click opens DEBRIEF - SAVE? with the conversation, the person, and the lessons, all checked, and nothing else",
      lens.kind === "preview" &&
        lens.title === "DEBRIEF - SAVE?" &&
        lens.body[0] === "> Send (5s undo)" &&
        items.includes("[x] Notion: save conversation") &&
        items.includes(`[x] Notion: update ${PERSON}`) &&
        lessons > 0 &&
        known,
      describeLens(lens),
    );
    const previewId = lens.id;
    lens = await gesture(live, previewId, ["click"]);
    await shoot(live, "loop-07-countdown.png", 1000);
    check(
      "07 click on Send starts the countdown",
      lens.kind === "countdown" && lens.title === "SENDING IN 5s",
      describeLens(lens),
    );
    const saved = `Saved ${items.length}/${items.length}`;
    lens = await waitForLens(
      live,
      previewId,
      (line) => line.hint.startsWith("Saved ") || line.hint.startsWith("Failed"),
      SAVE_MS,
    );
    await shoot(live, "loop-07-saved.png");
    const executes = await logged(live, -1, "[backchannel] send execute");
    check(
      `07 the countdown ends in exactly one execute and the notice ${saved}`,
      executes.length === 1 && lens.kind === "home" && lens.hint === saved,
      `${executes.length} execute; ${describeLens(lens)}`,
    );
    const execute = executes[0];
    if (execute !== undefined) timed("execute to Saved", lens.ts - execute.ts);

    // 08
    const label = OUTCOME_LABELS[outcome] ?? "?";
    const lastLine = `Last: Satya - ${label}`;
    lens = await waitForLens(
      live,
      previewId,
      (line) => line.kind === "home" && line.body.some((row) => row.endsWith("Recent talks (1)")),
      ANSWER_MS,
    );
    await shoot(live, "loop-08-home.png");
    check(
      `08 home shows ${lastLine} and Recent talks (1)`,
      lens.body.includes(lastLine),
      describeLens(lens),
    );
    for (let moves = 0; moves < 8 && !lens.body.includes("> Recent talks (1)"); moves++) {
      lens = await gesture(live, lens.id, ["down"]);
    }
    lens = await gesture(live, lens.id, ["click"]);
    await shoot(live, "loop-08-recent.png");
    check(
      "08 the recent talks screen lists the talk",
      lens.kind === "recent" &&
        lens.title === "RECENT TALKS (1)" &&
        lens.body.join(" / ") === `> Satya - ${label}  today`,
      describeLens(lens),
    );
    lens = await gesture(live, lens.id, ["double_click"]);

    // 09
    const conversations = await notion.prefixedPages("conversations", PREFIX);
    const people = await notion.prefixedPages("people", PREFIX);
    const conversation = conversations[0];
    const properties = conversation?.properties ?? {};
    const body = conversation === undefined ? [] : await notion.lines(conversation.id);
    const transcriptAt = body.findIndex(
      (line) => line.type === "heading_2" && line.text === "Transcript",
    );
    const transcript = body.slice(transcriptAt + 1).map((line) => line.text);
    const expected = expectedTranscript(CONVERSATION);
    check(
      "09 one prefixed conversation page with Person, Goal, and Outcome set",
      conversations.length === 1 &&
        conversation?.title.startsWith(`${PREFIX}${PERSON}`) === true &&
        propertyText(properties.Person) === PERSON &&
        propertyText(properties.Goal) !== "" &&
        propertyText(properties.Outcome).toUpperCase() === outcome,
      `${conversations.length} pages; ${conversation?.title ?? "none"}; Person "${propertyText(properties.Person)}", Goal "${propertyText(properties.Goal)}", Outcome "${propertyText(properties.Outcome)}"`,
    );
    check(
      "09 its body has a Transcript heading followed by the scripted Me: and Them: lines",
      transcriptAt >= 0 && transcript.join("\n") === expected.join("\n"),
      transcriptAt < 0
        ? `no Transcript heading in ${body.length} blocks`
        : `${transcript.length} lines; first differing: ${transcript.find((line, index) => line !== expected[index]) ?? "none"}`,
    );
    const debriefTexts = body.slice(0, Math.max(0, transcriptAt)).map((line) => line.text);
    const debriefLines = debriefPages.flatMap((page) => page.body);
    const midWord = cutMidWord(debriefLines, debriefTexts);
    check(
      "09 no debrief page on the lens cut a word with ..., judged against the debrief saved in Notion",
      debriefTexts.length > 0 && midWord.length === 0,
      `${debriefLines.filter((line) => line.endsWith("...")).length} lines end in ...; cut mid-word: ${midWord.join(" | ") || "none"}`,
    );
    const person = people[0];
    check(
      "09 one prefixed person page",
      people.length === 1 && person?.title === `${PREFIX}${PERSON}`,
      `${people.length} pages; ${person?.title ?? "none"}`,
    );
    const personLines = person === undefined ? [] : await notion.lines(person.id);
    const links = personLines.filter(
      (line) => conversation !== undefined && line.mentions.includes(conversation.id),
    );
    check(
      "09 the person page links the conversation page on a dated line",
      links.length === 1 && /^[A-Z][a-z]{2} \d{1,2}: /.test(links[0]?.text ?? ""),
      personLines.map((line) => line.text).join(" | ") || "no lines",
    );
    const written = (await testLines(PREFIX)).filter((line) =>
      line.text.includes(`(${PREFIX}${PERSON})`),
    );
    check(
      `09 the playbook holds the ${lessons} lessons, each naming (${PREFIX}${PERSON})`,
      lessons > 0 && written.length === lessons,
      written.map((line) => line.text).join(" | ") || "none",
    );
    console.log(`\nConversation page: ${conversation?.url ?? "none"}`);
    console.log(`Person page: ${person?.url ?? "none"}`);
    console.log(`Playbook lines:\n${written.map((line) => `  ${line.text}`).join("\n")}\n`);

    // 10
    const secondPages = await askForBrief(live, base, lens.id, {
      step: "10",
      say: SECOND_SAY,
      title: SECOND_TITLE,
      label: "Tim",
    });
    const secondWatchPage = secondPages.at(-1)?.body ?? [];
    const quoted = playbookBullets(secondWatchPage).filter((bullet) =>
      showsWrittenLesson(
        bullet,
        written.map((line) => line.text),
      ),
    );
    check(
      "10 the last page shows FROM YOUR PLAYBOOK with a lesson written in step 07",
      secondWatchPage.includes("FROM YOUR PLAYBOOK") && quoted.length > 0,
      quoted.length > 0 ? quoted.join(" | ") : secondWatchPage.join(" / "),
    );
    const dated = datedLessons(playbookBullets(secondWatchPage));
    check(
      "10 every lesson on the last page is the lesson alone, with no date and name in front",
      playbookBullets(secondWatchPage).length > 0 && dated.length === 0,
      `${playbookBullets(secondWatchPage).join(" | ")}${dated.length > 0 ? `; dated: ${dated.join(" | ")}` : ""}`,
    );
    await shoot(live, "loop-10-last-page.png");

    // 12
    const all = await live.consoleEntries();
    writeFileSync(path.join(SIM_DIR, "loop-console.json"), `${JSON.stringify(all, null, 2)}\n`);
    const ops = bridgeOps(all);
    const count = (/** @type {string} */ op) => ops.filter((seen) => seen === op).length;
    const errors = all.filter(
      (entry) => entry.level === "error" || /uncaught/i.test(entry.message),
    );
    check(
      "12 one page create, zero rebuilds, and no console error entries",
      count("create") === 1 && count("rebuild") === 0 && errors.length === 0,
      `${count("create")} create, ${count("upgrade")} upgrade, ${count("rebuild")} rebuild; ${errors.map((entry) => entry.message).join(" | ") || `${all.length} entries, none errors`}`,
    );
    const hostLog = readFileSync(path.join(SIM_DIR, "simulator-loop.log"), "utf8");
    const rebuilds = hostLog.match(/\bRebuildPageContainer\b/g)?.length ?? 0;
    check("12 the simulator log shows no RebuildPageContainer", rebuilds === 0, `${rebuilds}`);
  }
} catch (error) {
  if (!interrupted) {
    check("loop walk completed", false, error instanceof Error ? error.message : String(error));
  }
  const entries = await sim?.consoleEntries().catch(() => null);
  if (entries) {
    writeFileSync(path.join(SIM_DIR, "loop-console.json"), `${JSON.stringify(entries, null, 2)}\n`);
  }
} finally {
  if (exitCode === 0) await cleanUpOnce();
  const pids = [...(sim?.pids ?? []), ...(relay === null ? [] : [relay.pid])];
  await sim?.stop();
  await relay?.stop();
  rmSync(dataDir, { recursive: true, force: true });
  if (exitCode === 0) {
    const alive = pids.filter((pid) => groupAlive(pid));
    check(
      "12 every process the walk started is stopped",
      pids.length > 0 && alive.length === 0,
      `stopped ${pids.join(", ")}; still running ${alive.join(", ") || "none"}`,
    );
  }
}

if (timings.length > 0) {
  console.log("\nTimings:");
  const width = Math.max(...timings.map(([label]) => label.length));
  for (const [label, ms] of timings)
    console.log(`  ${label.padEnd(width)}  ${String(ms).padStart(6)} ms`);
}
if (interrupted) console.log("loop walk: interrupted");
else if (exitCode === 0) {
  console.log(
    failures() === 0 ? "loop walk: all checks passed" : `loop walk: ${failures()} failed`,
  );
}
process.exit(interrupted ? 130 : exitCode === 2 ? 2 : failures() === 0 ? 0 : 1);
