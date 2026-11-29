import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CueAnswer, CueInput } from "../ports/cue";
import type { DeciderInput, TurnDecision } from "../ports/decider";
import { SCENARIOS_FILE } from "./env";
import { applyOverrides, type JudgedCue, type Judgment } from "./judge";
import { missesOf } from "./misses";
import { newCallCounter } from "./models";
import { metricsOf, type RunMeta, type StoredConversation, summaryMarkdown } from "./report";
import { briefFor, type ConversationRecord, runConversation, WALL_LIMIT_MS } from "./run";
import { ScenarioSetSchema } from "./scenario";
import { scoreConversation } from "./score";

// Clean voice ids, no recognition noise, and the other person opens.
const SCENARIO = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8"))).find(
  (scenario) => scenario.id === "job-interview-2",
);

type Script = {
  counterpart: Array<{ line: string; ended: boolean }>;
  wearer: string[];
  // Each cue request's answer and how long the model takes to give it.
  cues: Array<{ answer: CueAnswer | null; ms: number }>;
  decide?: (input: DeciderInput) => TurnDecision | null;
  // The brief's opener. Without one the lens is blank until a cue reaches it, so a turn of theirs
  // before the wearer's first words that no cue reached is a miss like any other.
  opener?: string;
};

async function play(script: Script): Promise<ConversationRecord> {
  if (SCENARIO === undefined) throw new Error("job-interview-2 is missing from the scenario set");
  const counterpart = [...script.counterpart];
  const wearer = [...script.wearer];
  const cues = [...script.cues];
  const { decide } = script;
  const done = runConversation(
    {
      people: {
        counterpart: async () => counterpart.shift() ?? { line: "Goodbye.", ended: true },
        wearer: async () => wearer.shift() ?? "Thank you.",
      },
      makeCue: () => ({
        cue: (_input: CueInput) => {
          const next = cues.shift() ?? { answer: null, ms: 0 };
          return new Promise((resolve) => setTimeout(() => resolve(next.answer), next.ms));
        },
      }),
      makeDecider:
        decide === undefined
          ? null
          : () => ({
              warm: () => undefined,
              decide: async (input) => decide(input),
              match: async () => null,
            }),
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      calls: newCallCounter(),
      nowMs: () => Date.now(),
    },
    SCENARIO,
    "follows",
    "none",
    { ...briefFor(SCENARIO).brief, opener: script.opener ?? "" },
  );
  await vi.advanceTimersByTimeAsync(WALL_LIMIT_MS);
  return done;
}

const judgedTurn = (
  turn: number,
  kind: Judgment["counterpartTurns"][number]["kind"],
  cueNeeded: boolean,
) => ({ turn, kind, cueNeeded });

function stored(
  record: ConversationRecord,
  counterpartTurns: Judgment["counterpartTurns"],
  cues: JudgedCue[],
): StoredConversation {
  const judgment: Judgment = {
    cues,
    counterpartTurns,
    goalAttainment: 1,
    goalQuote: "Thanks",
    goalReason: "Rapport only.",
  };
  const final = applyOverrides(record.turns, record.cues, cues);
  return {
    ...record,
    repeat: 0,
    useCase: "job_interview",
    judgment,
    judgeError: null,
    final,
    score: scoreConversation(record.turns, record.cues, final, counterpartTurns),
    calls: {
      people: 6,
      cue: record.asks.length,
      decider: record.decisions.length,
      judge: 1,
      generate: 0,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const them = (needsLine: number, kind: TurnDecision["kind"]): TurnDecision => ({
  speaker: "them",
  speakerProbability: 0.97,
  kind,
  needsLine,
  turnedAgainst: 0.1,
  askMade: 0.9,
});

const WEARER_LINE = "I mostly build deployment tooling for small teams.";

async function quietConversation(): Promise<ConversationRecord> {
  return play({
    counterpart: [
      { line: "Welcome in. Why did this role catch your eye?", ended: false },
      { line: "Thanks for coming by, we will be in touch.", ended: true },
    ],
    wearer: [WEARER_LINE],
    cues: [],
    decide: (input) =>
      input.latest === WEARER_LINE
        ? {
            speaker: "me",
            speakerProbability: 0.99,
            kind: "statement",
            needsLine: 0.1,
            turnedAgainst: 0,
            askMade: 0,
          }
        : them(
            input.turns.length === 0 ? 0.3 : 0.1,
            input.turns.length === 0 ? "question" : "closing",
          ),
  });
}

const ASK_LINE = "Could I join the team for a summer internship?";

// The opener's speaker is unsure and needs no line; the second turn of theirs closes before the
// wearer has asked, so the coach prompts the ask, and that line comes back late.
async function unsureAndAskConversation(): Promise<ConversationRecord> {
  return play({
    counterpart: [
      { line: "Welcome in. Why did this role catch your eye?", ended: false },
      { line: "Well, thanks for coming by. We will be in touch.", ended: false },
      { line: "Goodbye then.", ended: true },
    ],
    wearer: [WEARER_LINE, "Thank you for having me."],
    cues: [{ answer: { who: "them", cue: { kind: "ask", text: ASK_LINE } }, ms: 3_500 }],
    decide: (input) => {
      if (input.latest === WEARER_LINE || input.latest === "Thank you for having me.") {
        return { ...them(0.1, "statement"), speaker: "me", speakerProbability: 0.99 };
      }
      if (input.turns.length === 0) return { ...them(0.3, "question"), speakerProbability: 0.7 };
      return { ...them(0.1, "closing"), askMade: 0.1 };
    },
  });
}

// What the live service logged as its plan for each decider answer, in order.
function loggedPlans(): string[] {
  return vi
    .mocked(console.log)
    .mock.calls.flatMap(([line]) =>
      typeof line === "string" && line.startsWith("[relay] live decider")
        ? [line.replace(/^.*: (\w+) in \d+ ms$/, "$1")]
        : [],
    );
}

const LATE_CUE = "Start with the flaky release checks you mentioned.";
const REPEAT_OF_LATE_CUE = "Start with the flaky release checks.";

// The first turn of theirs gets nothing, the second a cue that comes late, and the third a line
// that repeats that cue.
async function offConversation(opener = ""): Promise<ConversationRecord> {
  return play({
    opener,
    counterpart: [
      { line: "Hi there, I run the platform team. What brings you over today?", ended: false },
      { line: "What would you change first on our team?", ended: false },
      { line: "And how would you know the change actually worked?", ended: false },
      { line: "Thanks, we will follow up soon.", ended: true },
    ],
    wearer: [
      "I build deployment tooling for small teams and ship it every week.",
      "Honestly I would want to spend the first weeks listening to the people on call, reading the old incident notes, and learning where the pager wakes people up at night before I propose any change at all to the process.",
      "The people on call would tell us it saves them hours.",
    ],
    cues: [
      { answer: { who: "them", cue: null }, ms: 0 },
      { answer: { who: "me", cue: null }, ms: 0 },
      { answer: { who: "them", cue: { kind: "say", text: LATE_CUE } }, ms: 8_000 },
      { answer: { who: "me", cue: null }, ms: 0 },
      { answer: { who: "them", cue: { kind: "say", text: REPEAT_OF_LATE_CUE } }, ms: 0 },
      { answer: { who: "me", cue: null }, ms: 0 },
      { answer: { who: "them", cue: null }, ms: 0 },
    ],
  });
}

const OFF_NEEDS = [
  judgedTurn(1, "question_to_wearer", true),
  judgedTurn(3, "question_to_wearer", true),
  judgedTurn(5, "objection", true),
  judgedTurn(7, "closing", false),
];

const HELPFUL: JudgedCue = {
  cue: "C1",
  label: "helpful",
  reason: "moves_toward_win",
  claimsSupported: true,
  answersIt: true,
  why: "It answers the question.",
};

test("a turn the decider planned quiet is a miss with its need, and its no_cue is recorded", async () => {
  const record = await quietConversation();
  expect(record.decisions.map(({ turn, plan }) => [turn, plan])).toEqual([
    [0, "quiet"],
    [1, "wearer"],
    [2, "quiet"],
  ]);
  expect(record.asks).toEqual([]);
  expect(
    record.noCues.map(({ turn, atMs }) => [
      turn,
      atMs - (record.turns[turn ?? -1]?.endedAtMs ?? Number.NaN),
    ]),
  ).toEqual([
    [0, 0],
    [2, 0],
  ]);
  const row = stored(
    record,
    [judgedTurn(1, "question_to_wearer", true), judgedTurn(3, "closing", false)],
    [],
  );
  expect(missesOf(row)).toEqual([
    { turn: 0, reason: "planned_quiet", detail: "need 0.30", loss: 1 },
  ]);
});

test("a quiet plan is the reason even when a line was written for the turn while the decider decided", async () => {
  const record = await quietConversation();
  const draft = { kind: "say", text: "Cite release tooling win" } as const;
  const written = {
    coachTurn: 0,
    followsTurn: 0,
    askedAtMs: 0,
    answeredAtMs: 900,
    who: "them",
    draft,
    sent: false,
    dropped: null,
  } as const;
  const row = stored(
    { ...record, asks: [written] },
    [judgedTurn(1, "question_to_wearer", true), judgedTurn(3, "closing", false)],
    [],
  );
  expect(missesOf(row)).toEqual([
    { turn: 0, reason: "planned_quiet", detail: "need 0.30", loss: 1 },
  ]);
});

test("a turn planned quiet unsure who spoke, and an ask prompt that came late, are misses of their own", async () => {
  const record = await unsureAndAskConversation();
  expect(record.decisions.map(({ turn, plan }) => [turn, plan])).toEqual([
    [0, "quiet_unsure"],
    [1, "wearer"],
    [2, "ask"],
    [3, "wearer"],
    [4, "quiet"],
  ]);
  expect(loggedPlans()).toEqual(["quiet_unsure", "wearer", "ask", "wearer", "quiet"]);
  expect(record.turns.map((turn) => [turn.heard.length, turn.decidedSpeaker])).toEqual([
    [2, "unknown"],
    [1, "me"],
    [2, "them"],
    [1, "me"],
    [1, "them"],
  ]);
  expect(
    record.cues.map(({ kind, text, followsTurn, inTime }) => [kind, text, followsTurn, inTime]),
  ).toEqual([["say", ASK_LINE, 2, false]]);
  expect(record.noCues.map(({ turn, why }) => [turn, why])).toEqual([
    [0, "unsure"],
    [4, "quiet"],
  ]);
  const row = stored(
    record,
    [
      judgedTurn(1, "question_to_wearer", true),
      judgedTurn(3, "closing", true),
      judgedTurn(5, "closing", false),
    ],
    [HELPFUL],
  );
  expect(missesOf(row)).toEqual([
    { turn: 0, reason: "planned_quiet_unsure", detail: "need 0.30, them 0.70", loss: 1 },
    { turn: 2, reason: "ask_prompt", detail: "arrived late, by 2.0 s", loss: 0.75 },
  ]);
});

test("without the decider, each miss is explained by what the coach did with the cue model's answer", async () => {
  const record = await offConversation();
  expect(record.asks.map(({ followsTurn, dropped, sent }) => [followsTurn, dropped, sent])).toEqual(
    [
      [0, null, false],
      [1, null, false],
      [2, null, true],
      [3, null, false],
      [4, "repeat_cue", false],
      [5, null, false],
      [6, null, false],
    ],
  );
  expect(
    record.cues.map(({ text, followsTurn, latencyMs, inTime }) => [
      text,
      followsTurn,
      latencyMs,
      inTime,
    ]),
  ).toEqual([[LATE_CUE, 2, 8_850, false]]);
  expect(record.turns[2]?.replyDelayMs).toBe(600);
  expect(
    record.noCues.map(({ turn, atMs }) => [
      turn,
      atMs - (record.turns[turn ?? -1]?.endedAtMs ?? Number.NaN),
    ]),
  ).toEqual([
    [0, 251],
    [4, 251],
    [6, 251],
  ]);
  const row = stored(record, OFF_NEEDS, [HELPFUL]);
  expect(missesOf(row)).toEqual([
    { turn: 0, reason: "nothing", detail: "", loss: 1 },
    { turn: 2, reason: "late", detail: "by 6.8 s", loss: 0.75 },
    { turn: 4, reason: "repeat_cue", detail: "", loss: 1 },
  ]);
});

const OPENER = "Hi Cillian, I'm Elowen.";

test("the opener the lens held is the line for their first turn, which is then no miss", async () => {
  const record = await offConversation(OPENER);
  expect(
    record.cues.map(({ text, followsTurn, latencyMs, inTime, opener }) => [
      text,
      followsTurn,
      latencyMs,
      inTime,
      opener,
    ]),
  ).toEqual([
    [OPENER, 0, 600, true, true],
    [LATE_CUE, 2, 8_850, false, undefined],
  ]);
  expect(record.turns.map((turn) => [turn.shownCueId, turn.usedCue])).toEqual([
    [null, false],
    ["job-interview-2-opener-1", true],
    [null, false],
    [null, false],
    [null, false],
    [null, false],
    [null, false],
  ]);
  const row = stored(record, OFF_NEEDS, [
    { ...HELPFUL, label: "acceptable", reason: "generic", why: "It introduces the wearer." },
    { ...HELPFUL, cue: "C2" },
  ]);
  // The opener is acceptable and in time, the late cue helpful, and the objection got nothing:
  // (0.5 + 0.25 + 0) over three turns. The opener answers its turn with no time to suggestion.
  expect(row.score).toEqual({
    coachScore: 25,
    scoredTurns: 3,
    ownSpeechCues: 0,
    questionTurns: 3,
    answeredTurns: 1,
    answerLatenciesMs: [],
  });
  expect(missesOf(row)).toEqual([
    { turn: 2, reason: "late", detail: "by 6.8 s", loss: 0.75 },
    { turn: 4, reason: "repeat_cue", detail: "", loss: 1 },
  ]);
  const metrics = metricsOf([row]);
  expect([
    metrics.cues,
    metrics.openerCues,
    metrics.inTimeRate,
    metrics.latencyMedianMs,
    metrics.latencyP90Ms,
    metrics.answerMedianMs,
  ]).toEqual([2, 1, 0, 8_850, 8_850, null]);
  const summary = summaryMarkdown(META, [row]).split("\n");
  expect(summary).toContain(
    "- Turns of theirs before the wearer spoke whose line was the opener the lens held: 1",
  );
  expect(summary).toContain(
    "Of 3 turns of theirs that needed a cue (the judge's need, or a question or objection), 2 got none in time. Points are headline points the turns would add with a helpful cue in time instead.",
  );
});

const META: RunMeta = {
  label: "follows-only",
  startedAt: "2026-11-27T10:00:00.000Z",
  commit: "abc1234",
  dirty: false,
  set: "dev",
  policies: ["follows"],
  degrade: "none",
  decider: "on",
  deciderModel: "Decision-1.1",
  mode: "closed",
  briefs: "rules",
  splitTurns: false,
  repeats: 1,
  scenarios: 2,
  concurrency: 2,
  peopleModel: "luna-hermes",
  cueModel: "luna-hermes",
  judgeModel: "claude-opus-5-5",
  wallMs: 120_000,
  failed: [],
};

test("the summary counts model calls by kind and prices each miss in headline points", async () => {
  const quiet = stored(
    await quietConversation(),
    [judgedTurn(1, "question_to_wearer", true), judgedTurn(3, "closing", false)],
    [],
  );
  const off = stored(await offConversation(), OFF_NEEDS, [HELPFUL]);
  const metrics = metricsOf([quiet, off]);
  expect([
    metrics.cueCallsPerConversation,
    metrics.shownPerConversation,
    metrics.deciderCallsPerConversation,
    metrics.calls.cue,
    metrics.calls.decider,
  ]).toEqual([3.5, 0.5, 1.5, 7, 3]);

  const summary = summaryMarkdown(META, [quiet, off]).split("\n");
  expect(summary.slice(3, 4)).toEqual([
    "People luna-hermes, cues luna-hermes, judge claude-opus-5-5. Decider on (Decision-1.1). Wall time 2.0 min.",
  ]);
  const headline = summary.indexOf("## Headline");
  expect(summary.slice(headline + 2, headline + 4)).toEqual([
    "- Headline (mean coachScore under follows, -100 to 100, 0 is a silent coach): 4.2 [4.2, 4.2]",
    "- Answer rate on questions and objections: 0% of 4, median time to suggestion -",
  ]);
  expect(summary).toContain(
    "- Goal attainment under follows 1.00. No ignores run, so no goal difference.",
  );
  expect(summary).toContain(
    "- Model calls per conversation: cue model 3.5, of which 0.5 put a cue on the lens (14%); decider 1.5",
  );
  expect(summary).toContain(
    "- Decider plans: wearer 1, line 0, ask prompt 0, quiet 2, quiet unsure who 0, fallback 0",
  );
  const missed = summary.indexOf("## Turns that needed a cue and got none in time");
  expect(summary.slice(missed + 2, missed + 10)).toEqual([
    "Of 4 turns of theirs that needed a cue (the judge's need, or a question or objection), 4 got none in time. Points are headline points the turns would add with a helpful cue in time instead.",
    "",
    "| reason | turns | points |",
    "| --- | --- | --- |",
    "| decider planned quiet | 1 | 50.0 |",
    "| cue model returned nothing | 1 | 16.7 |",
    "| dropped as a repeat of an earlier cue | 1 | 16.7 |",
    "| arrived late | 1 | 12.5 |",
  ]);
  expect(
    summary.filter((line) => /ignores|goal diff/.test(line) && !line.includes("No ignores run")),
  ).toEqual([]);
});

// No coach drops a cue for this since Nov 28. Runs stored before then still carry it.
test("a stored ask dropped as a repeat of the wearer's words keeps its row in the table", async () => {
  const record = await offConversation();
  const asks = record.asks.map((ask) =>
    ask.dropped === "repeat_cue" ? { ...ask, dropped: "repeat_said" as const } : ask,
  );
  const row = stored({ ...record, asks }, OFF_NEEDS, [HELPFUL]);
  expect(summaryMarkdown(META, [row])).toContain(
    "| dropped as a repeat of the wearer's words | 1 | 33.3 |",
  );
});

test("the summary counts the new plans and prices the misses they leave", async () => {
  const row = stored(
    await unsureAndAskConversation(),
    [
      judgedTurn(1, "question_to_wearer", true),
      judgedTurn(3, "closing", true),
      judgedTurn(5, "closing", false),
    ],
    [HELPFUL],
  );
  const summary = summaryMarkdown(META, [row]).split("\n");
  expect(summary).toContain(
    "- Decider plans: wearer 2, line 0, ask prompt 1, quiet 1, quiet unsure who 1, fallback 0",
  );
  expect(summary).toContain(
    "- Their turns that ended in no_cue: 2 of 3, median 0.6 s from the end of the turn, with recognition time",
  );
  const missed = summary.indexOf("## Turns that needed a cue and got none in time");
  expect(summary.slice(missed + 4, missed + 8)).toEqual([
    "| reason | turns | points |",
    "| --- | --- | --- |",
    "| decider planned quiet, unsure who spoke | 1 | 50.0 |",
    "| the ask prompt got no line in time | 1 | 37.5 |",
  ]);
});
