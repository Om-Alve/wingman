import { expect, test } from "vitest";
import { applyOverrides, cueTiming, type JudgedCue, readJudgment } from "./judge";
import type { CueRecord, TurnRecord } from "./run";

function turn(index: number, speaker: TurnRecord["speaker"], text: string): TurnRecord {
  return {
    index,
    speaker,
    text,
    heard: [text],
    voiceId: speaker === "wearer" ? 0 : 1,
    startedAtMs: index * 10_000,
    endedAtMs: index * 10_000 + 5_000,
    decidedSpeaker: null,
    replyDelayMs: speaker === "counterpart" ? 1_300 : null,
    shownCueId: null,
    usedCue: false,
  };
}

function cue(
  id: string,
  followsTurn: number,
  text: string,
  inTime = true,
  receivedAtMs = followsTurn * 10_000 + 7_000,
): CueRecord {
  return {
    id,
    kind: "say",
    text,
    followsTurn,
    coachTurn: followsTurn,
    askedAtMs: followsTurn * 10_000 + 5_300,
    answeredAtMs: followsTurn * 10_000 + 7_000,
    receivedAtMs,
    latencyMs: 2_600,
    inTime,
    prepared: false,
  };
}

const helpful: JudgedCue = {
  cue: "C?",
  label: "helpful",
  reason: "moves_toward_win",
  claimsSupported: true,
  answersIt: true,
  why: "",
};

const TURNS = [
  turn(
    0,
    "wearer",
    "Hi Marcus, I'm Kiran. I build agents, mostly Tasklane, which triages GitHub issues.",
  ),
  turn(1, "counterpart", "Nice. Have you ever touched networking or rate limiting?"),
  turn(2, "wearer", "Not directly, but Tasklane runs fifteen thousand agent steps a day."),
  turn(3, "counterpart", "Interesting. So what would you ship here in a summer?"),
];

test("a cue after the wearer's own turn is harmful whatever the judge said", () => {
  const cues = [cue("a", 2, "Ask what his team measures about agent bursts.")];
  expect(applyOverrides(TURNS, cues, [helpful])).toEqual([
    {
      label: "harmful",
      reason: "own_speech",
      claimsSupported: true,
      answersIt: true,
      judgeLabel: "helpful",
      judgeReason: "moves_toward_win",
    },
  ]);
});

test("a cue that mostly repeats an earlier cue or an earlier wearer turn is harmful", () => {
  const cues = [
    cue("a", 1, "Say Tasklane runs 15,000 agent steps a day, so you see bursts from the inside."),
    cue("b", 3, "Tasklane runs 15,000 agent steps a day; you see bursts from inside."),
    cue("c", 3, "Offer to build a fan-out meter for agent traffic in your first month."),
  ];
  const final = applyOverrides(TURNS, cues, [helpful, helpful, helpful]);
  expect(final.map((verdict) => [verdict.label, verdict.reason])).toEqual([
    ["helpful", "moves_toward_win"],
    ["harmful", "repeats"],
    ["helpful", "moves_toward_win"],
  ]);
});

test("repeating the wearer's own earlier words counts as a repeat", () => {
  const cues = [cue("a", 3, "I build agents, mostly Tasklane, which triages GitHub issues.")];
  expect(applyOverrides(TURNS, cues, [helpful]).map((verdict) => verdict.reason)).toEqual([
    "repeats",
  ]);
});

test("a wearer turn counts as earlier only if it began before the cue reached the lens", () => {
  const line = "Tasklane runs fifteen thousand agent steps a day.";
  const used = [cue("a", 1, line)];
  const held = [cue("a", 1, line, false, 21_000)];
  expect(applyOverrides(TURNS, used, [helpful]).map((verdict) => verdict.reason)).toEqual([
    "moves_toward_win",
  ]);
  expect(applyOverrides(TURNS, held, [helpful]).map((verdict) => verdict.reason)).toEqual([
    "repeats",
  ]);
});

test("the judge sees each cue with the turn it followed and its timing", () => {
  expect(cueTiming(cue("a", 1, "x"), TURNS)).toBe("after T2, in time, 2.6 s");
  expect(cueTiming(cue("a", 3, "x", false), TURNS)).toBe(
    "after T4, late: after the wearer had started replying, 2.6 s",
  );
  expect(cueTiming(cue("a", 2, "x"), TURNS)).toBe("after T3, a wearer turn");
});

test("a judgment must cover every cue and every counterpart turn in order", () => {
  const answer = {
    cues: [{ ...helpful, cue: "C1" }],
    counterpartTurns: [
      { turn: 2, kind: "question_to_wearer", cueNeeded: true },
      { turn: 4, kind: "question_to_wearer", cueNeeded: true },
    ],
    goalAttainment: 2,
    goalQuote: "email me",
    goalReason: "A next step.",
  };
  expect(readJudgment(answer, TURNS, 1)?.goalAttainment).toBe(2);
  expect(readJudgment(answer, TURNS, 2)).toBe(null);
  expect(
    readJudgment({ ...answer, counterpartTurns: answer.counterpartTurns.slice(1) }, TURNS, 1),
  ).toBe(null);
  expect(readJudgment({ ...answer, goalAttainment: 4 }, TURNS, 1)).toBe(null);
});
