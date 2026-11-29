import { expect, test } from "vitest";
import { createFakeDecider } from "../ports/decider";
import { TIM_BRIEF } from "../testing";
import { showConversation } from "./cli";
import { newTracked, startCoach, trackingSink } from "./coach";
import type { FinalCue } from "./judge";
import { newCallCounter } from "./models";
import { callLines, metricsOf, type StoredConversation } from "./report";
import type { CueRecord, TurnRecord } from "./run";

const PREPARED = "Yes. I can start in late November, three days a week.";

const turn = (index: number, speaker: TurnRecord["speaker"], endedAtMs: number): TurnRecord => ({
  index,
  speaker,
  text: speaker === "counterpart" ? "Can you work during term?" : "I think so.",
  heard: [],
  voiceId: speaker === "counterpart" ? 0 : 1,
  startedAtMs: endedAtMs - 2_000,
  endedAtMs,
  decidedSpeaker: null,
  replyDelayMs: speaker === "counterpart" ? 1_300 : null,
  shownCueId: null,
  usedCue: false,
});

function lensAt(nowMs: number, newestTheirs: number | null) {
  const tracked = newTracked();
  tracked.turns.push(turn(0, "counterpart", 4_000), turn(1, "wearer", 9_000));
  tracked.newestTheirs = newestTheirs;
  let clock = nowMs;
  const sink = trackingSink(tracked, {
    degrade: "none",
    restatement: "I'm Ana.",
    prepared: [PREPARED],
    now: () => clock,
    later: () => undefined,
  });
  return {
    tracked,
    send(text: string, atMs: number) {
      clock = atMs;
      sink.send({ type: "cue", cue: { id: `c-${atMs}`, kind: "say", text } });
    },
  };
}

test("a prepared answer with no request behind it follows the newest finished turn of theirs and is marked", () => {
  const lens = lensAt(0, 0);
  lens.send(PREPARED, 4_800);
  lens.send("A line nobody asked for.", 5_000);
  expect(lens.tracked.cues).toEqual([
    {
      id: "c-4800",
      kind: "say",
      text: PREPARED,
      receivedAtMs: 4_800,
      followsTurn: 0,
      coachTurn: null,
      askedAtMs: null,
      answeredAtMs: null,
      prepared: true,
      latencyMs: 1_400,
      inTime: true,
    },
  ]);
  expect(lens.tracked.cueErrors).toEqual(["cue matched no request"]);
});

test("a cue a request wrote is not a prepared answer, even with the same text", () => {
  const lens = lensAt(0, 0);
  lens.tracked.coachToGym.push(0);
  lens.tracked.asks.push({
    coachTurn: 0,
    askedAtMs: 4_250,
    answeredAtMs: 5_000,
    who: "them",
    draft: { kind: "say", text: PREPARED },
    sent: false,
    dropped: null,
  });
  lens.send(PREPARED, 5_000);
  expect(lens.tracked.cues.map((cue) => [cue.prepared, cue.coachTurn, cue.askedAtMs])).toEqual([
    [false, 0, 4_250],
  ]);
});

const unjudged = (turns: TurnRecord[], cues: CueRecord[]): StoredConversation => ({
  scenarioId: "internship-ask-1",
  mode: "replay",
  policy: "frozen",
  split: false,
  repeat: 0,
  degrade: "none",
  speakerCondition: "clean",
  noiseLevel: "none",
  turns,
  cues,
  endReason: "counterpart_ended",
  wallMs: 12_000,
  asks: [],
  decisions: [],
  noCues: [],
  cueErrors: [],
  useCase: "internship_ask",
  judgment: null,
  judgeError: "not judged",
  final: null,
  score: null,
  calls: { people: 0, cue: 0, decider: 0, judge: 0, generate: 0 },
});

const judged = (row: StoredConversation, final: FinalCue[]): StoredConversation => ({
  ...row,
  judgment: {
    cues: [],
    counterpartTurns: [],
    goalAttainment: null,
    goalQuote: "",
    goalReason: "",
  },
  final,
  score: {
    coachScore: 0,
    scoredTurns: 1,
    ownSpeechCues: 0,
    questionTurns: 0,
    answeredTurns: 0,
    answerLatenciesMs: [],
  },
});

test("the summary counts prepared answers with their time from the turn, and show marks them", () => {
  const lens = lensAt(0, 0);
  lens.send(PREPARED, 4_800);
  const row = unjudged(lens.tracked.turns, lens.tracked.cues);
  const metrics = metricsOf([judged(row, [])]);
  expect([metrics.preparedCues, metrics.preparedMedianMs]).toEqual([1, 1_400]);
  const shown = showConversation(row, undefined).split("\n");
  expect(shown.filter((line) => line.includes("C1"))).toEqual([
    `  >> C1 SAY (prepared answer): ${PREPARED}`,
  ]);
  expect(shown).toContain("     [no request; on the lens 4.8 s]");
  expect(shown[0]).toBe(
    "== internship-ask-1 (internship_ask), replay, degrade none, speaker ids clean, noise none, decider off",
  );
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// The opener and the reply that echoes the prepared answer are the wearer's by rule, so only the
// other person's turns go to the decider.
test("each decision records the plan the coach made once its decision and match settled", async () => {
  const brief = {
    ...TIM_BRIEF,
    ifAsked: [{ question: "Why do you want Apple?", answer: "Mention Swift since high school" }],
  };
  const coach = await startCoach({
    deps: {
      makeCue: () => ({ cue: async () => ({ who: "them", cue: null }) }),
      makeDecider: createFakeDecider,
      live: { resumeGraceMs: 60_000, maxMinutes: 5, cueDebounceMs: 0, cueMinGapMs: 0 },
      calls: newCallCounter(),
    },
    scenarioId: "plans",
    brief,
    wearer: { name: "Om Alve", summary: "Student who writes Swift." },
    degrade: "none",
    restatement: "",
    now: () => 0,
  });
  const lines = [
    { speaker: "wearer", text: TIM_BRIEF.opener },
    { speaker: "counterpart", text: "Why do you want Apple, of all places?" },
    { speaker: "wearer", text: "I have written Swift since high school." },
    { speaker: "counterpart", text: "Nice weather today." },
  ] as const;
  for (const [index, line] of lines.entries()) {
    const turn = coach.open({ index, ...line, voiceId: index % 2, replyDelayMs: null });
    coach.hear(turn, line.text, true, true);
    await settle();
  }
  const { decisions, cues, cueErrors } = coach.finish();
  expect(decisions.map(({ turn, plan }) => [turn, plan])).toEqual([
    [1, "prepared"],
    [3, "quiet"],
  ]);
  // The matcher is asked only while a prepared answer is unused.
  expect(decisions.map(({ match }) => match)).toEqual([
    { index: 0, probability: 0.95, none: null },
    undefined,
  ]);
  expect(cues.map(({ text, prepared, followsTurn }) => [text, prepared, followsTurn])).toEqual([
    ["Mention Swift since high school", true, 1],
  ]);
  expect(cueErrors).toEqual([]);
});

const OPENER_CUE: CueRecord = {
  id: "internship-ask-1-opener-1",
  kind: "say",
  text: TIM_BRIEF.opener,
  followsTurn: 0,
  coachTurn: null,
  askedAtMs: null,
  answeredAtMs: null,
  receivedAtMs: 4_000,
  latencyMs: 600,
  inTime: true,
  prepared: false,
  opener: true,
};

// Their turn ended at 4 s with a reply delay of 1.3 s, so a cue 4.5 s after it is late.
const LATE_CUE: CueRecord = {
  id: "c-7900",
  kind: "say",
  text: "Offer three days a week",
  followsTurn: 0,
  coachTurn: 0,
  askedAtMs: 4_250,
  answeredAtMs: 7_900,
  receivedAtMs: 7_900,
  latencyMs: 4_500,
  inTime: false,
  prepared: false,
};

const ACCEPTABLE: FinalCue = {
  label: "acceptable",
  reason: "generic",
  claimsSupported: true,
  answersIt: false,
  judgeLabel: "acceptable",
  judgeReason: "generic",
};

test("the summary counts the opener apart, leaves it out of latency and the in-time rate, and show marks it", () => {
  const turns = [
    turn(0, "counterpart", 4_000),
    { ...turn(1, "wearer", 9_000), shownCueId: OPENER_CUE.id, usedCue: true },
  ];
  const row = unjudged(turns, [OPENER_CUE, LATE_CUE]);
  const metrics = metricsOf([judged(row, [ACCEPTABLE, ACCEPTABLE])]);
  expect([
    metrics.cues,
    metrics.openerCues,
    metrics.inTimeRate,
    metrics.latencyMedianMs,
    metrics.latencyP90Ms,
  ]).toEqual([2, 1, 0, 4_500, 4_500]);
  expect(callLines(metrics)).toContain(
    "- Turns of theirs before the wearer spoke whose line was the opener the lens held: 1",
  );
  const shown = showConversation(row, undefined).split("\n");
  expect(shown.filter((line) => line.includes("C1"))).toEqual([
    `  >> C1 SAY (the opener, already on the lens): ${TIM_BRIEF.opener}`,
    "     [7.0-9.0 s; voice 1, decided -; used C1]",
  ]);
  expect(shown).toContain("     [no request; on the lens 4.0 s]");
  expect(shown).toContain("     [600 ms, in time; unjudged]");
});

test("show says a wearer who spoke first used the opener on the lens, which is no cue", () => {
  const first = { ...turn(0, "wearer", 4_000), usedCue: true };
  const shown = showConversation(unjudged([first], []), undefined).split("\n");
  expect(shown).toContain("     [2.0-4.0 s; voice 1, decided -; used the opener on the lens]");
});

async function coachWith(opener: string) {
  let clock = 0;
  const coach = await startCoach({
    deps: {
      makeCue: () => ({ cue: async () => ({ who: "them", cue: null }) }),
      makeDecider: null,
      live: { resumeGraceMs: 60_000, maxMinutes: 5, cueDebounceMs: 0, cueMinGapMs: 0 },
      calls: newCallCounter(),
    },
    scenarioId: "opens",
    brief: { ...TIM_BRIEF, opener },
    wearer: { name: "Om Alve", summary: "Student who writes Swift." },
    degrade: "none",
    restatement: "",
    now: () => clock,
  });
  clock = 2_000;
  const asked = coach.open({
    index: 0,
    speaker: "counterpart",
    text: "What brings you over today?",
    voiceId: 0,
    replyDelayMs: 1_300,
  });
  clock = 4_000;
  coach.hear(asked, asked.text, true, true);
  await settle();
  clock = 5_500;
  return { coach, asked };
}

test("the opener is recorded as the cue of the turn it is given: on the lens when the turn ended, in time, and marked", async () => {
  const { coach, asked } = await coachWith(TIM_BRIEF.opener);
  const record = coach.opener(asked, 6_200);
  expect(record).toEqual({
    id: "opens-opener-1",
    kind: "say",
    text: TIM_BRIEF.opener,
    followsTurn: 0,
    coachTurn: null,
    askedAtMs: null,
    answeredAtMs: null,
    receivedAtMs: 4_000,
    latencyMs: 600,
    inTime: true,
    prepared: false,
    opener: true,
  });
  const { cues, cueErrors } = coach.finish();
  expect(cues).toEqual([record]);
  expect(cueErrors).toEqual([]);
});

test("a brief with no opener gives no opener cue", async () => {
  const { coach, asked } = await coachWith("");
  expect(coach.opener(asked, 6_200)).toBe(null);
  expect(coach.finish().cues).toEqual([]);
});

// The coach ended its wait on the turn at 4,000 ms. Until then the lens shows what it is thinking
// about, not the opener.
test("the opener is not the line of a turn the coach was still working on", async () => {
  const { coach, asked } = await coachWith(TIM_BRIEF.opener);
  expect(coach.opener(asked, 3_999)).toBe(null);
  expect(coach.finish().cues).toEqual([]);
});
