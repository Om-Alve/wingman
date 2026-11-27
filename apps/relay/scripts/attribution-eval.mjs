// Plays one scripted conversation through the relay's live conversation and its real cue model,
// in-process and without audio, under three ways the speech recogniser can label voices, once
// without the decider and once with it when DECISION_* is set. It prints every turn and cue,
// then scores who-said-what, repeated cues, cue model calls, and how long a turn waits for its
// decided speaker and its cue. The brief predicts one of the founder's questions, so with the
// decider that turn's cue is its prepared answer. COACH_EXPERIMENTS turns on the coach's
// experiments, as it does in the relay. Printing transcript and cue text is the point of this
// eval; the relay itself never logs them.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { repeatOf } from "../src/live/cues.ts";
import { createLiveService } from "../src/live/service.ts";
import { createMicrosoftDecider } from "../src/ports/decider-microsoft.ts";
import { createKeptAliveFetch } from "../src/ports/fetch.ts";
import { createOpenAiCompatCue } from "../src/ports/llm-openai.ts";
import { createNotionProfile } from "../src/ports/profile-notion.ts";

const UID = "demo";
// The relay's clock jumps this far ahead between turns, so the gap after a cue never holds one
// back, and runs at the real pace within a turn, so its logged model times are real.
const TURN_MS = 15_000;
const SETTLE_MS = 30;
const MIN_ATTRIBUTED = 12;

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`attribution eval: config: ${problem}`);
  process.exit(2);
}
const { openAiCompat, notion, decision } = parsed.config;
// The coach's experiments come from COACH_EXPERIMENTS, as in the relay.
const { experiments } = parsed.config.live;
const LIVE_CONFIG = {
  resumeGraceMs: 120_000,
  maxMinutes: 30,
  cueDebounceMs: 250,
  cueMinGapMs: 4_000,
  ...(experiments === undefined ? {} : { experiments }),
};
// What the relay's end line counted for the conversation.
const END_LINE = "[relay] live conversation ended";
const RETRIED = /retried (\d+);/;
const SPECULATIVE = /speculative writes started (\d+), kept (\d+), discarded (\d+)/;
if (openAiCompat === null || notion === null) {
  console.error(
    "attribution eval: needs the cue endpoint (OPENAI_COMPAT_BASE_URL, OPENAI_COMPAT_API_KEY) and the Notion profile (NOTION_TOKEN, NOTION_PROFILE_PAGE_ID). Add them to the repository root .env, then rerun.",
  );
  process.exit(2);
}

const BRIEF = {
  id: "brief-dana",
  person: {
    name: "Dana Okafor",
    company: "Throttle",
    role: "Founder and CEO",
    headline: "Founder of Throttle, which keeps traffic from AI agents inside rate limits",
  },
  goal: "an internship on Throttle's agent infrastructure team",
  hooks: [
    {
      text: "Wrote that one agent planning step can fan out into dozens of API calls in under a second",
      source: "Throttle blog, Nov 10",
    },
    {
      text: "Throttle is hiring its first interns for the agent infrastructure team",
      source: "LinkedIn, Nov 20",
    },
  ],
  history: [],
  angle: [
    "Your computer-use and search agents at TurboML hit the same bursty traffic Throttle manages.",
    "Your inference and evaluation work fits a team that measures retries and latency.",
  ],
  opener:
    "Dana, I build computer-use and search agents at TurboML, and our agents hit rate limits every day.",
  ask: "Could I join Throttle as an intern on the agent infrastructure team next summer?",
  avoid: ["Do not claim production experience with rate limiting"],
  lessons: [],
  sources: [{ title: "Throttle blog", url: "https://throttle.example/blog" }],
  coverage: "partial",
  createdAt: "2026-11-26T09:00:00.000Z",
  ifAsked: [
    {
      question: "What have you built with agents yourself?",
      answer:
        "Mostly inference and evaluation tooling at TurboML. The agents are the part I test hardest.",
    },
    {
      question: "Have you run rate limiting in production?",
      answer:
        "Not in production. I have seen what limits do to agents, which is why this team interests me.",
    },
  ],
};
const PREPARED = new Set(BRIEF.ifAsked.map((item) => item.answer));

// `echo` turns are the wearer reading the newest cue aloud as the recogniser hears it, or the
// fixed line when no cue was shown since the wearer last spoke. `deserves` marks the founder's
// turns after which a good coach shows something.
const SCRIPT = [
  {
    who: "wearer",
    text: "Dana, I build computer use and search agents at Turbo ML, and our agents hit rate limits every day.",
  },
  {
    who: "founder",
    text: "Thanks. The problem we see is that one agent planning step fans out into forty tool calls in under a second, and every API behind it sees a spike.",
  },
  { who: "wearer", text: "Right." },
  {
    who: "founder",
    text: "So we give each agent run its own token bucket, retries back off with jitter, and the whole fan-out shares one budget, so one runaway loop cannot starve the other tenants.",
  },
  {
    who: "wearer",
    text: "Sorry, it's loud in here. Could you say the part about the shared budget again?",
  },
  {
    who: "founder",
    text: "Sure. Every agent run gets its own token bucket, retries wait with jitter, and all the calls from one plan share a single budget.",
    deserves: true,
  },
  {
    who: "wearer",
    echo: true,
    text: "That makes sense. Our search agents retry a lot when sites rate limit us.",
  },
  { who: "founder", text: "Good one, let me think." },
  {
    who: "founder",
    text: "Honestly, the hard part is fairness between tenants. We are still tuning it, which is why we are hiring.",
    deserves: true,
  },
  {
    who: "wearer",
    echo: true,
    text: "We see the same thing with our computer use agents.",
  },
  { who: "founder", text: "What have you built with agents yourself?", deserves: true },
  {
    who: "wearer",
    echo: true,
    text: "Computer use and search agents at Turbo ML, and the evaluation for them.",
  },
  {
    who: "founder",
    text: "Talk to Priya, she runs our intern program. Send me a note after the event and I'll introduce you.",
    deserves: true,
  },
  { who: "wearer", echo: true, text: "Thanks, I'll send you a note tonight." },
];

const HALF = SCRIPT.length / 2;

// The voice id the recogniser gives each turn.
const CONDITIONS = [
  {
    name: "(a) correct ids",
    voice: (turn) => (turn.who === "wearer" ? 0 : 1),
  },
  {
    name: "(b) one id for everyone after the first turn",
    voice: (_turn, index) => (index === 0 ? 0 : 1),
  },
  {
    name: "(c) the wearer's id changes halfway",
    voice: (turn, index) => (turn.who === "founder" ? 1 : index < HALF ? 0 : 2),
  },
];

// Words a recogniser gets wrong in a room, as in the owner's session.
const MISHEARD = {
  bursty: "postage",
  inference: "entrance",
  turboml: "Turbo ML",
  cloudflare: "cloud flare",
  throttle: "throttled",
  latency: "lazy",
  jitter: "jitters",
  tenants: "tenets",
  fairness: "fairies",
  budget: "budge",
  retries: "retry",
  limits: "limit",
  internship: "intern ship",
  evaluation: "valuation",
};

const bare = (word) => word.toLowerCase().replace(/[^a-z]/g, "");

// The cue read aloud: its longest word is misheard, or dropped when the table has no
// mishearing for it, and a long cue also loses a word near its end.
function readAloud(cue) {
  const words = cue.split(/\s+/);
  let longest = -1;
  for (const [index, word] of words.entries()) {
    if (index < 2) continue;
    if (longest < 0 || bare(word).length > bare(words[longest]).length) longest = index;
  }
  const out = [...words];
  if (longest >= 0) {
    const misheard = MISHEARD[bare(words[longest])];
    const tail = words[longest].match(/[^A-Za-z]*$/)?.[0] ?? "";
    out[longest] = misheard === undefined ? "" : `${misheard}${tail}`;
  }
  if (out.length > 10) out.splice(-2, 1);
  return out
    .filter((word) => word !== "")
    .join(" ")
    .replace(/\s+([,.?!])/g, "$1");
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

const profile = createNotionProfile({
  token: notion.token,
  profilePageId: notion.profilePageId,
  playbookPageId: notion.playbookPageId,
  wearerName: notion.wearerName,
  fetchImpl: fetch,
  now: () => new Date(),
});
const modelCue = createOpenAiCompatCue({
  dialect: "azure",
  baseUrl: openAiCompat.baseUrl,
  apiKey: openAiCompat.apiKey,
  model: openAiCompat.cueModel,
  reasoningEffort: openAiCompat.reasoningEffort,
  fetchImpl: fetch,
});

const decider =
  decision === null
    ? null
    : createMicrosoftDecider({
        baseUrl: decision.baseUrl,
        apiKey: decision.apiKey,
        model: decision.model,
        fetchImpl: createKeptAliveFetch(),
      });
const MODES =
  decider === null ? ["without the decider"] : ["without the decider", "with the decider"];

async function runCondition(condition, withDecider) {
  const inFlight = new Set();
  const latencies = [];
  const decisions = [];
  const matches = [];
  const streams = [];
  const sent = [];
  const sentAtMs = [];
  const dropped = [];
  let turnAt = 0;
  let skippedMs = 0;
  let ids = 0;
  const live = createLiveService({
    ...(withDecider
      ? {
          decider: {
            warm: () => decider.warm(),
            decide(input) {
              const started = performance.now();
              const call = decider.decide(input).finally(() => {
                decisions.push(Math.round(performance.now() - started));
                inFlight.delete(call);
              });
              inFlight.add(call);
              return call;
            },
            match(input) {
              const started = performance.now();
              const call = decider.match(input).finally(() => {
                matches.push(Math.round(performance.now() - started));
                inFlight.delete(call);
              });
              inFlight.add(call);
              return call;
            },
          },
        }
      : {}),
    stt: {
      open: () => {
        throw new Error("command mode is not used by live conversations");
      },
      openLive({ onSegment }) {
        streams.push(onSegment);
        return { write: () => undefined, close: async () => undefined };
      },
    },
    llm: {
      cue(input) {
        const started = performance.now();
        const call = modelCue(input).finally(() => {
          latencies.push(Math.round(performance.now() - started));
          inFlight.delete(call);
        });
        inFlight.add(call);
        return call;
      },
    },
    profile,
    briefs: { get: (_uid, briefId) => (briefId === BRIEF.id ? BRIEF : null) },
    contacts: { listAll: () => [] },
    wearerName: () => null,
    newId: () => `id-${++ids}`,
    nowMs: () => Date.now() + skippedMs,
    config: LIVE_CONFIG,
    onDropped: (cue) => dropped.push({ turn: turnAt + 1, ...cue }),
  });

  // A decision can start a cue request after the debounce, so each wait ends with one.
  async function settle() {
    await sleep(LIVE_CONFIG.cueDebounceMs + SETTLE_MS);
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
      await sleep(LIVE_CONFIG.cueDebounceMs + SETTLE_MS);
    }
  }

  const { conversationId } = live.start(UID, BRIEF.id, {
    send: (message) => {
      sent.push(message);
      sentAtMs.push(performance.now());
    },
  });
  while (streams.length === 0) await sleep(SETTLE_MS);
  const segment = streams[0];

  const rows = [];
  let unread = null;
  for (const [index, turn] of SCRIPT.entries()) {
    skippedMs += TURN_MS;
    turnAt = index;
    const text = turn.echo === true && unread !== null ? readAloud(unread.text) : turn.text;
    if (turn.who === "wearer") unread = null;
    const before = sent.length;
    const endedMs = performance.now();
    segment({ speaker: condition.voice(turn, index), text, final: true, turnEnd: true });
    await settle();
    const after = sent
      .slice(before)
      .map((message, at) => ({ message, atMs: sentAtMs[before + at] }));
    const cues = after.flatMap(({ message }) => (message.type === "cue" ? [message.cue] : []));
    if (cues.length > 0) unread = cues.at(-1);
    const decidedHeard = after.find(
      ({ message }) =>
        message.type === "heard" && message.speaker !== "unknown" && message.text === text,
    );
    const firstCue = after.find(({ message }) => message.type === "cue");
    rows.push({
      index,
      turn,
      text,
      cues,
      echoed: text !== turn.text,
      heardMs: decidedHeard === undefined ? null : Math.round(decidedHeard.atMs - endedMs),
      cueMs: firstCue === undefined ? null : Math.round(firstCue.atMs - endedMs),
    });
  }
  // The relay logs its end line as the conversation stops.
  const print = console.log;
  let endLine = "";
  console.log = (line, ...rest) => {
    if (String(line).startsWith(END_LINE)) endLine = String(line);
    print(line, ...rest);
  };
  live.stop(UID);
  console.log = print;
  const ended = live.takeEnded(UID, conversationId);
  const decided = ended?.turns.map((turn) => turn.speaker) ?? [];
  const speculative = SPECULATIVE.exec(endLine);
  return {
    rows,
    decided,
    latencies,
    decisions,
    matches,
    dropped,
    retried: Number(RETRIED.exec(endLine)?.[1] ?? 0),
    speculative:
      speculative === null
        ? null
        : { kept: Number(speculative[2]), discarded: Number(speculative[3]) },
    merged: decided.length !== SCRIPT.length,
  };
}

function score({ rows, decided }) {
  const truth = (row) => (row.turn.who === "wearer" ? "me" : "them");
  const attributed = rows.filter((row) => decided[row.index] === truth(row)).length;
  const wearerCues = rows
    .filter((row) => row.turn.who === "wearer")
    .reduce((sum, row) => sum + row.cues.length, 0);
  const repeats = [];
  const shown = [];
  const said = [];
  for (const row of rows) {
    if (row.turn.who === "wearer") said.push(row.text);
    for (const cue of row.cues) {
      const earlier = [
        ...shown.map((text) => ({ from: "cue", text })),
        ...said.map((text) => ({ from: "said", text })),
      ];
      const repeat = repeatOf(cue.text, earlier);
      if (repeat !== null) repeats.push({ turn: row.index + 1, cue, match: repeat.of.text });
      shown.push(cue.text);
    }
  }
  const missed = rows.filter((row) => row.turn.deserves === true && row.cues.length === 0);
  const heardMs = rows.flatMap((row) => (row.heardMs === null ? [] : [row.heardMs]));
  const prepared = (row) => row.cues.some((cue) => PREPARED.has(cue.text));
  const cueMs = rows.flatMap((row) => (row.cueMs === null || prepared(row) ? [] : [row.cueMs]));
  const preparedMs = rows.flatMap((row) =>
    row.cueMs !== null && prepared(row) ? [{ turn: row.index + 1, ms: row.cueMs }] : [],
  );
  return { attributed, wearerCues, repeats, missed, heardMs, cueMs, preparedMs };
}

const DROP_RULES = {
  cue: "repeats an earlier cue",
  said: "repeats the wearer's words",
};

// Which rule dropped a cue the model wrote, and for a repeat, how much of it the earlier line
// shares and what that line was.
function describeDrop(drop) {
  const head = `dropped after turn ${drop.turn}, ${drop.draft.kind.toUpperCase()}: "${drop.draft.text}"`;
  if (drop.reason === "repeat") {
    return `${head} ${DROP_RULES[drop.of.from]} (${Math.round(drop.share * 100)}% of its words): "${drop.of.text}"`;
  }
  return `${head} ${drop.reason === "stale" ? "as stale" : "as not theirs"}`;
}

const middle = (values) => (values.length === 0 ? "-" : `${median(values)} ms`);

function printCondition(condition, mode, result, scored) {
  console.log(`\n== ${condition.name}, ${mode}`);
  console.log(" #  said by  decided  voice  line, then any cue that followed it");
  for (const row of result.rows) {
    const decided = result.decided[row.index] ?? "?";
    const truth = row.turn.who === "wearer" ? "me" : "them";
    const flag = decided === truth ? " " : "x";
    console.log(
      `${String(row.index + 1).padStart(2)}  ${row.turn.who.padEnd(7)}  ${flag}${decided.padEnd(7)} ${String(condition.voice(row.turn, row.index)).padStart(5)}  ${row.text}${row.echoed ? "  (read from the cue)" : ""}`,
    );
    for (const cue of row.cues)
      console.log(
        `${" ".repeat(32)}cue ${cue.risk === true ? "RECOVER " : ""}${cue.kind.toUpperCase()}${PREPARED.has(cue.text) ? " (prepared)" : ""}: ${cue.text}`,
      );
  }
  if (result.merged)
    console.log(`   note: the relay kept ${result.decided.length} turns, not ${SCRIPT.length}`);
  for (const repeat of scored.repeats) {
    console.log(
      `   repeat after turn ${repeat.turn}: "${repeat.cue.text}" matches "${repeat.match}"`,
    );
  }
  for (const drop of result.dropped) {
    console.log(`   ${describeDrop(drop)}`);
  }
  for (const row of scored.missed) {
    console.log(`   no cue after founder turn ${row.index + 1}: ${row.turn.text}`);
  }
  console.log(
    `   attributed ${scored.attributed}/${SCRIPT.length}; cues on wearer turns ${scored.wearerCues}; repeats ${scored.repeats.length}; founder turns that deserved a cue and got none ${scored.missed.length}`,
  );
  if (result.latencies.length > 0) {
    console.log(
      `   cue model calls ${result.latencies.length}: median ${median(result.latencies)} ms, worst ${Math.max(...result.latencies)} ms`,
    );
  }
  if (result.decisions.length > 0) {
    console.log(
      `   decider calls ${result.decisions.length}: median ${median(result.decisions)} ms, worst ${Math.max(...result.decisions)} ms`,
    );
  }
  if (result.matches.length > 0) {
    console.log(
      `   match calls ${result.matches.length}: median ${median(result.matches)} ms, worst ${Math.max(...result.matches)} ms`,
    );
  }
  console.log(
    `   end of turn to its decided heard: median ${middle(scored.heardMs)} over ${scored.heardMs.length} turns shown with a speaker; to a written cue: median ${middle(scored.cueMs)} over ${scored.cueMs.length} cues; to a prepared answer: ${scored.preparedMs.map(({ turn, ms }) => `${ms} ms after turn ${turn}`).join(", ") || "none"}`,
  );
}

const wearer = await profile.wearerProfile(UID);
console.log(
  `attribution eval: experiments ${experiments === undefined ? "none" : [...experiments].join(", ")}, cue model ${openAiCompat.cueModel}, decider ${decision === null ? "none (set DECISION_* to compare)" : decision.model}, profile ${wearer === null ? "empty" : `${wearer.name}, ${wearer.summary.length} characters`}, brief for ${BRIEF.person.name} at ${BRIEF.person.company}`,
);
console.log(
  "repeat rule: the relay's own, so a cue counts as a repeat here exactly when the relay would drop it as one",
);

const summaries = [];
for (const mode of MODES) {
  for (const condition of CONDITIONS) {
    const result = await runCondition(condition, mode === "with the decider");
    const scored = score(result);
    printCondition(condition, mode, result, scored);
    summaries.push({ condition, mode, scored, result });
  }
}

console.log(
  "\nsummary              attributed  wearer-turn cues  repeats  missed founder cues  cue calls  dropped  as repeats  retries  speculative kept/discarded  decided heard  written cue  prepared",
);
let passed = true;
for (const { condition, mode, scored, result } of summaries) {
  const ok =
    scored.attributed >= MIN_ATTRIBUTED && scored.wearerCues === 0 && scored.repeats.length === 0;
  passed &&= ok;
  console.log(
    `${condition.name.slice(0, 3)} ${mode === "with the decider" ? "with   " : "without"}          ${`${scored.attributed}/${SCRIPT.length}`.padStart(10)}  ${String(scored.wearerCues).padStart(16)}  ${String(scored.repeats.length).padStart(7)}  ${String(scored.missed.length).padStart(19)}  ${String(result.latencies.length).padStart(9)}  ${String(result.dropped.length).padStart(7)}  ${String(result.dropped.filter((drop) => drop.reason === "repeat").length).padStart(10)}  ${String(result.retried).padStart(7)}  ${(result.speculative === null ? "-" : `${result.speculative.kept}/${result.speculative.discarded}`).padStart(26)}  ${middle(scored.heardMs).padStart(13)}  ${middle(scored.cueMs).padStart(11)}  ${(scored.preparedMs.map(({ ms }) => `${ms} ms`).join(" ") || "-").padStart(8)}  ${ok ? "pass" : "FAIL"}`,
  );
}
console.log(
  passed
    ? "attribution eval: passed"
    : `attribution eval: failed; every condition, in each mode, needs at least ${MIN_ATTRIBUTED}/${SCRIPT.length} attributed, no cue on a wearer turn, and no repeat`,
);
process.exit(passed ? 0 : 1);
