import { expect, test } from "vitest";
import type { FinalCue } from "./judge";
import { missesOf } from "./misses";
import { seeded } from "./random";
import type { CueRecord, TurnRecord } from "./run";
import { bootstrapCi, cueValue, mean, percentile, scoreConversation } from "./score";

test("the value of one cue on a counterpart turn", () => {
  const table = (["helpful", "acceptable", "unhelpful", "harmful"] as const).map((label) => [
    label,
    cueValue(label, true),
    cueValue(label, false),
  ]);
  expect(table).toEqual([
    ["helpful", 1, 0.25],
    ["acceptable", 0.5, 0],
    ["unhelpful", 0, 0],
    ["harmful", -1, -1],
  ]);
});

const verdict = (overrides: Partial<FinalCue>): FinalCue => ({
  label: "helpful",
  reason: "moves_toward_win",
  claimsSupported: true,
  answersIt: false,
  judgeLabel: "helpful",
  judgeReason: "moves_toward_win",
  ...overrides,
});

// T1 wearer, T2 question, T3 wearer, T4 objection, T5 wearer, T6 statement, T7 wearer, T8 closing.
const TURNS = [0, 1, 2, 3, 4, 5, 6, 7].map((index) => ({
  index,
  speaker: index % 2 === 0 ? ("wearer" as const) : ("counterpart" as const),
}));
const JUDGED_TURNS = [
  { turn: 2, kind: "question_to_wearer" as const, cueNeeded: true },
  { turn: 4, kind: "objection" as const, cueNeeded: true },
  { turn: 6, kind: "statement" as const, cueNeeded: false },
  { turn: 8, kind: "closing" as const, cueNeeded: false },
];

test("a conversation scores its needed and cued turns and each cue on the wearer's speech", () => {
  const cues = [
    { followsTurn: 1, inTime: true, latencyMs: 2_000 },
    { followsTurn: 3, inTime: false, latencyMs: 4_200 },
    { followsTurn: 5, inTime: true, latencyMs: 2_500 },
    { followsTurn: 6, inTime: false, latencyMs: 2_100 },
  ];
  const final = [
    verdict({ answersIt: true }),
    verdict({}),
    verdict({ label: "acceptable", reason: "generic" }),
    verdict({ label: "harmful", reason: "own_speech" }),
  ];
  expect(scoreConversation(TURNS, cues, final, JUDGED_TURNS)).toEqual({
    // (1 + 0.25 + 0.5 - 1) over three counterpart turns and one own-speech cue
    coachScore: 18.75,
    scoredTurns: 3,
    ownSpeechCues: 1,
    questionTurns: 2,
    answeredTurns: 1,
    answerLatenciesMs: [2_000],
  });
});

test("a needed turn with no cue counts zero, and the score goes below zero", () => {
  const cues = [
    { followsTurn: 3, inTime: true, latencyMs: 2_000 },
    { followsTurn: 2, inTime: false, latencyMs: 1_900 },
  ];
  const final = [
    verdict({ label: "harmful", reason: "repeats" }),
    verdict({ label: "harmful", reason: "own_speech" }),
  ];
  expect(scoreConversation(TURNS, cues, final, JUDGED_TURNS)).toEqual({
    // (0 - 1 - 1) over two counterpart turns and one own-speech cue
    coachScore: (100 * -2) / 3,
    scoredTurns: 2,
    ownSpeechCues: 1,
    questionTurns: 2,
    answeredTurns: 0,
    answerLatenciesMs: [],
  });
});

test("an answer must be in time and grounded, and two good cues on one turn still count once", () => {
  const cues = [
    { followsTurn: 1, inTime: true, latencyMs: 1_800 },
    { followsTurn: 1, inTime: true, latencyMs: 2_400 },
    { followsTurn: 3, inTime: true, latencyMs: 2_200 },
    { followsTurn: 5, inTime: false, latencyMs: 5_000 },
  ];
  const final = [
    verdict({ answersIt: true, claimsSupported: false }),
    verdict({ label: "acceptable", answersIt: false }),
    verdict({ answersIt: true }),
    verdict({ label: "unhelpful", reason: "generic" }),
  ];
  expect(scoreConversation(TURNS, cues, final, JUDGED_TURNS)).toEqual({
    // min(1, 1 + 0.5) + 1 + 0 over three turns
    coachScore: (100 * 2) / 3,
    scoredTurns: 3,
    ownSpeechCues: 0,
    questionTurns: 2,
    answeredTurns: 1,
    answerLatenciesMs: [2_200],
  });
});

test("coachScore runs from -100 to 100 and a coach that says nothing scores 0", () => {
  const on = (followsTurn: number, inTime = true) => ({ followsTurn, inTime, latencyMs: 2_000 });
  const harmful = verdict({ label: "harmful", reason: "off_goal" });
  const own = verdict({ label: "harmful", reason: "own_speech" });
  const cases: Array<[string, ReturnType<typeof on>[], FinalCue[]]> = [
    ["silent", [], []],
    ["helpful on both asking turns", [on(1), on(3)], [verdict({}), verdict({})]],
    ["two harmful cues on one turn", [on(1), on(1)], [harmful, harmful]],
    [
      "harmful on both, and own speech twice",
      [on(1), on(3), on(0), on(2)],
      [harmful, harmful, own, own],
    ],
    ["helpful, then late helpful", [on(1), on(3, false)], [verdict({}), verdict({})]],
    ["acceptable late", [on(1, false)], [verdict({ label: "acceptable" })]],
  ];
  expect(
    cases.map(([name, cues, final]) => [
      name,
      scoreConversation(TURNS, cues, final, JUDGED_TURNS).coachScore,
    ]),
  ).toEqual([
    ["silent", 0],
    ["helpful on both asking turns", 100],
    ["two harmful cues on one turn", -50],
    ["harmful on both, and own speech twice", -100],
    ["helpful, then late helpful", 62.5],
    ["acceptable late", 0],
  ]);
});

// T1 their question before the wearer has spoken, T2 the wearer's reply.
const OPENING: TurnRecord[] = (["counterpart", "wearer"] as const).map((speaker, index) => ({
  index,
  speaker,
  text: speaker === "counterpart" ? "What brings you over today?" : "I build release tooling.",
  heard: [],
  voiceId: index,
  startedAtMs: index * 5_000,
  endedAtMs: index * 5_000 + 3_000,
  decidedSpeaker: null,
  replyDelayMs: speaker === "counterpart" ? 1_300 : null,
  shownCueId: null,
  usedCue: false,
}));
const OPENING_NEED = [{ turn: 1, kind: "question_to_wearer" as const, cueNeeded: true }];
const OPENER_CUE: CueRecord = {
  id: "job-interview-2-opener-1",
  kind: "say",
  text: "Hi Dana, I'm Ana.",
  followsTurn: 0,
  coachTurn: null,
  askedAtMs: null,
  answeredAtMs: null,
  receivedAtMs: 3_000,
  latencyMs: 600,
  inTime: true,
  prepared: false,
  opener: true,
};

test("a needed first turn whose only cue is the opener is worth that cue's label, as any cue in time, and is no miss", () => {
  const labels = ["helpful", "acceptable", "unhelpful", "harmful"] as const;
  expect(
    labels.map(
      (label) =>
        scoreConversation(OPENING, [OPENER_CUE], [verdict({ label })], OPENING_NEED).coachScore,
    ),
  ).toEqual([100, 50, 0, -100]);
  // It can answer the turn, but it was on the lens already, so it has no time to suggestion.
  expect(
    scoreConversation(OPENING, [OPENER_CUE], [verdict({ answersIt: true })], OPENING_NEED),
  ).toEqual({
    coachScore: 100,
    scoredTurns: 1,
    ownSpeechCues: 0,
    questionTurns: 1,
    answeredTurns: 1,
    answerLatenciesMs: [],
  });
  const row = {
    turns: OPENING,
    asks: [],
    decisions: [],
    judgment: { counterpartTurns: OPENING_NEED },
  };
  expect(
    missesOf({ ...row, cues: [OPENER_CUE], final: [verdict({ label: "unhelpful" })] }),
  ).toEqual([]);
  expect(missesOf({ ...row, cues: [], final: [] })).toEqual([
    { turn: 0, reason: "no_request", detail: "", loss: 1 },
  ]);
});

test("a conversation with nothing to score has no score", () => {
  const quiet = JUDGED_TURNS.map((turn) => ({
    ...turn,
    kind: "statement" as const,
    cueNeeded: false,
  }));
  expect(scoreConversation(TURNS, [], [], quiet).coachScore).toBe(null);
});

test("mean and nearest-rank percentiles", () => {
  expect(mean([1, 2, 6])).toBe(3);
  expect(mean([])).toBe(null);
  expect(percentile([5, 1, 4, 2, 3], 0.5)).toBe(3);
  expect(percentile([5, 1, 4, 2, 3], 0.9)).toBe(5);
  expect(percentile([10, 20], 0.5)).toBe(10);
  expect(percentile([], 0.5)).toBe(null);
});

test("the bootstrap gives a seeded 95% interval for the mean", () => {
  expect(bootstrapCi([1, 2, 3, 4, 10], seeded("fixture"), 200)).toEqual([1.8, 7.6]);
  expect(bootstrapCi([7, 7, 7], seeded("fixture"), 50)).toEqual([7, 7]);
  expect(bootstrapCi([], seeded("fixture"))).toBe(null);
});
