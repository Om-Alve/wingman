import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CueAnswer, CueInput } from "../ports/cue";
import { SCENARIOS_FILE } from "./env";
import { applyOverrides, type JudgedCue } from "./judge";
import { newCallCounter } from "./models";
import {
  type FrozenConversation,
  replayJudgment,
  replayPlan,
  runReplay,
  SPLIT_PAUSE_MS,
  splitIds,
} from "./replay";
import type { ConversationRecord } from "./run";
import { ScenarioSetSchema } from "./scenario";
import { scoreConversation } from "./score";

const SCENARIOS = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));
const SCENARIO = SCENARIOS.find((scenario) => scenario.id === "job-interview-2");

const QUESTION = "Welcome in. Why did this role catch your eye?";
const REPLY = "I build release tooling for small teams.";
const CLOSING = "Thanks, we will be in touch.";

const FROZEN: FrozenConversation = {
  scenarioId: "job-interview-2",
  speakerCondition: "clean",
  noiseLevel: "none",
  endReason: "counterpart_ended",
  turns: [
    {
      speaker: "counterpart",
      text: QUESTION,
      segments: [
        { text: "Welcome in.", atMs: 1_000 },
        { text: "Why did this role catch your eye?", atMs: 3_000 },
      ],
      voiceId: 0,
      startedAtMs: 300,
      endedAtMs: 3_000,
      replyDelayMs: 1_300,
      need: { kind: "question_to_wearer", cueNeeded: true },
    },
    {
      speaker: "wearer",
      text: REPLY,
      segments: [{ text: REPLY, atMs: 8_000 }],
      voiceId: 1,
      startedAtMs: 5_600,
      endedAtMs: 8_000,
      replyDelayMs: null,
      need: null,
    },
    {
      speaker: "counterpart",
      text: CLOSING,
      segments: [{ text: CLOSING, atMs: 10_000 }],
      voiceId: 0,
      startedAtMs: 8_500,
      endedAtMs: 10_000,
      replyDelayMs: 900,
      need: { kind: "closing", cueNeeded: true },
    },
  ],
};

const LINE = "Say the release checks you shipped cut their rollback time.";
const OPENER = "Hi Dana.";
const OPENER_ID = "job-interview-2-opener-1";

// The cue model answers the first request with first, by default LINE as a line for them, and
// every later one with nothing.
async function replay(
  cueMs: number,
  options: {
    split?: boolean;
    brief?: "with prepared";
    first?: CueAnswer;
    conversation?: FrozenConversation;
  } = {},
): Promise<{ record: ConversationRecord; asked: CueInput[] }> {
  if (SCENARIO === undefined) throw new Error("job-interview-2 is missing from the scenario set");
  const asked: CueInput[] = [];
  const done = runReplay(
    {
      makeCue: () => ({
        cue: (input: CueInput) => {
          asked.push(input);
          const first = options.first ?? { who: "them", cue: { kind: "say", text: LINE } };
          const answer: CueAnswer | null = asked.length === 1 ? first : null;
          return new Promise((resolve) => setTimeout(() => resolve(answer), cueMs));
        },
      }),
      makeDecider: null,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      calls: newCallCounter(),
      nowMs: () => Date.now(),
    },
    SCENARIO,
    options.conversation ?? FROZEN,
    {
      id: "brief-job-interview-2",
      person: { name: "Dana", company: "Acme", headline: "Platform lead" },
      goal: "a platform engineer role",
      hooks: [],
      history: [],
      angle: [],
      opener: OPENER,
      ask: "",
      avoid: [],
      lessons: [],
      sources: [],
      coverage: "thin",
      createdAt: "2026-11-26T09:00:00.000Z",
      ifAsked: [],
    },
    "none",
    options.split === true,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return { record: await done, asked };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("replay plays the frozen turns at their recorded times, and the wearer says the frozen words whatever the lens shows", async () => {
  const { record, asked } = await replay(1_000);
  expect(record.mode).toBe("replay");
  expect(record.policy).toBe("frozen");
  expect(
    record.turns.map(({ speaker, text, heard, startedAtMs, endedAtMs, replyDelayMs }) => ({
      speaker,
      text,
      heard,
      startedAtMs,
      endedAtMs,
      replyDelayMs,
    })),
  ).toEqual([
    {
      speaker: "counterpart",
      text: QUESTION,
      heard: ["Welcome in.", "Why did this role catch your eye?"],
      startedAtMs: 300,
      endedAtMs: 3_000,
      replyDelayMs: 1_300,
    },
    {
      speaker: "wearer",
      text: REPLY,
      heard: [REPLY],
      startedAtMs: 5_600,
      endedAtMs: 8_000,
      replyDelayMs: null,
    },
    {
      speaker: "counterpart",
      text: CLOSING,
      heard: [CLOSING],
      startedAtMs: 8_500,
      endedAtMs: 10_000,
      replyDelayMs: 900,
    },
  ]);
  expect(
    record.cues.map(({ text, followsTurn, receivedAtMs }) => [text, followsTurn, receivedAtMs]),
  ).toEqual([[LINE, 0, 4_250]]);
  expect(record.turns[1]?.shownCueId).toBe(record.cues[0]?.id);
  expect(record.turns[1]?.usedCue).toBe(false);
  expect(asked.map((input) => input.turns.map((turn) => turn.text))).toEqual([
    [QUESTION],
    [QUESTION, REPLY],
    [QUESTION, REPLY, CLOSING],
  ]);
  // The conversation ends when the wearer would have replied to the closing turn.
  expect(record.wallMs).toBe(10_000 + 900 + 1_500 - 600);
});

test("a cue is in time up to the frozen reply delay plus the steering grace, and not a millisecond after", async () => {
  // Asked at 3,250 ms after the 250 ms debounce. The deadline is 3,000 + 1,300 + 1,500 - 600.
  const atDeadline = (await replay(1_950)).record.cues[0];
  expect([atDeadline?.receivedAtMs, atDeadline?.latencyMs, atDeadline?.inTime]).toEqual([
    5_200,
    2_800,
    true,
  ]);
  const after = (await replay(1_951)).record.cues.find((cue) => cue.text === LINE);
  expect([after?.receivedAtMs, after?.latencyMs, after?.inTime]).toEqual([5_201, 2_801, false]);
});

const NOTHING: CueAnswer = { who: "them", cue: null };

test("their turn before the frozen wearer's first words that no cue reached takes the opener as its cue", async () => {
  const { record } = await replay(0, { first: NOTHING });
  expect(record.cues).toEqual([
    {
      id: OPENER_ID,
      kind: "say",
      text: OPENER,
      followsTurn: 0,
      coachTurn: null,
      askedAtMs: null,
      answeredAtMs: null,
      receivedAtMs: 3_000,
      latencyMs: 600,
      inTime: true,
      prepared: false,
      opener: true,
    },
  ]);
  expect(record.turns.map((turn) => [turn.shownCueId, turn.usedCue])).toEqual([
    [null, false],
    [OPENER_ID, false],
    [null, false],
  ]);
});

test("a cue in time for that turn is its line, and the opener is not recorded", async () => {
  const { record } = await replay(1_950);
  expect(record.cues.map(({ text, inTime, opener }) => [text, inTime, opener])).toEqual([
    [LINE, true, undefined],
  ]);
  expect(record.turns[1]?.shownCueId).toBe(record.cues[0]?.id);
});

// The late cue reaches the lens at 5,201 ms, before the frozen wearer starts at 5,600 ms.
// Until that cue came the lens showed what the coach was thinking about, not the opener.
test("a cue too late for that turn leaves it with no opener", async () => {
  const { record } = await replay(1_951);
  expect(
    record.cues.map(({ text, followsTurn, receivedAtMs, inTime }) => [
      text,
      followsTurn,
      receivedAtMs,
      inTime,
    ]),
  ).toEqual([[LINE, 0, 5_201, false]]);
  expect(record.turns[1]?.shownCueId).toBe(null);
});

test("a turn of theirs after the wearer has spoken never gets the opener", async () => {
  const again = "Happy to send our release notes.";
  const conversation: FrozenConversation = {
    ...FROZEN,
    endReason: "max_turns",
    turns: [
      ...FROZEN.turns,
      {
        speaker: "wearer",
        text: again,
        segments: [{ text: again, atMs: 14_000 }],
        voiceId: 1,
        startedAtMs: 12_000,
        endedAtMs: 14_000,
        replyDelayMs: null,
        need: null,
      },
    ],
  };
  const { record } = await replay(0, { first: NOTHING, conversation });
  expect(record.cues.map(({ id, followsTurn }) => [id, followsTurn])).toEqual([[OPENER_ID, 0]]);
  expect(record.turns.map((turn) => turn.shownCueId)).toEqual([null, OPENER_ID, null, null]);
});

test("split, the opener is still the cue of the whole turn, on the lens when its last piece ended", async () => {
  const { record } = await replay(0, { first: NOTHING, split: true });
  expect(
    record.cues.map(({ id, followsTurn, receivedAtMs, latencyMs, inTime }) => [
      id,
      followsTurn,
      receivedAtMs,
      latencyMs,
      inTime,
    ]),
  ).toEqual([[OPENER_ID, 0, 4_000, 600, true]]);
  expect(record.turns[1]?.shownCueId).toBe(OPENER_ID);
});

test("a turn of theirs the coach took for the wearer's has no opener: the lens dropped it", async () => {
  const { record } = await replay(1_000, { first: { who: "me", cue: null } });
  expect(record.turns[0]?.decidedSpeaker).toBe("me");
  expect(record.cues).toEqual([]);
  expect(record.turns[1]?.shownCueId).toBe(null);
});

const judged = (label: JudgedCue["label"]): JudgedCue => ({
  cue: "C1",
  label,
  reason: "answers_objection",
  claimsSupported: true,
  answersIt: true,
  why: "It answers the question.",
});

test("the score of a replay counts the frozen needs, not a judgment of the replayed turns", async () => {
  const { record } = await replay(1_000);
  const judgment = replayJudgment(FROZEN, [judged("helpful")]);
  expect(judgment.counterpartTurns).toEqual([
    { turn: 1, kind: "question_to_wearer", cueNeeded: true },
    { turn: 3, kind: "closing", cueNeeded: true },
  ]);
  expect(judgment.goalAttainment).toBe(null);
  const final = applyOverrides(record.turns, record.cues, judgment.cues);
  const score = scoreConversation(record.turns, record.cues, final, judgment.counterpartTurns);
  // The question got a helpful cue in time; the closing, which the frozen label says needed a
  // cue, got none.
  expect([score.coachScore, score.scoredTurns, score.questionTurns, score.answeredTurns]).toEqual([
    50, 2, 1, 1,
  ]);
  const unneeded = replayJudgment(
    {
      ...FROZEN,
      turns: FROZEN.turns.map((turn, index) =>
        index === 2 ? { ...turn, need: { kind: "closing", cueNeeded: false } } : turn,
      ),
    },
    [judged("helpful")],
  );
  expect(
    scoreConversation(record.turns, record.cues, final, unneeded.counterpartTurns).coachScore,
  ).toBe(100);
});

test("a fixed third of the conversations is split, chosen by scenario id", () => {
  const dev = SCENARIOS.filter((scenario) => scenario.split === "dev").map(
    (scenario) => scenario.id,
  );
  const chosen = splitIds(dev);
  expect([dev.length, chosen.size]).toEqual([49, 16]);
  expect(splitIds([...dev].reverse())).toEqual(chosen);
  expect([...chosen].sort().slice(0, 6)).toEqual([
    "conference-collaborator-1",
    "conference-collaborator-4",
    "founder-recruiting-2",
    "founder-recruiting-4",
    "founder-recruiting-5",
    "internship-ask-1",
  ]);
  expect([chosen.has("internship-ask-1"), chosen.has("job-interview-2")]).toEqual([true, false]);
});

test("split, a turn of two sentences reaches the coach in two pieces and everything after it moves by the pause", () => {
  const plain = replayPlan(FROZEN, false);
  expect(plain[0]?.segments).toEqual([
    { text: "Welcome in.", atMs: 1_000, pieceEnd: false, last: false },
    { text: "Why did this role catch your eye?", atMs: 3_000, pieceEnd: true, last: true },
  ]);
  expect(plain.map((turn) => turn.startedAtMs)).toEqual([300, 5_600, 8_500]);
  const split = replayPlan(FROZEN, true);
  expect(split[0]?.segments).toEqual([
    { text: "Welcome in.", atMs: 1_000, pieceEnd: true, last: false },
    {
      text: "Why did this role catch your eye?",
      atMs: 3_000 + SPLIT_PAUSE_MS,
      pieceEnd: true,
      last: true,
    },
  ]);
  expect(split.map((turn) => turn.startedAtMs)).toEqual([300, 6_600, 9_500]);
  expect(split[2]?.segments).toEqual([{ text: CLOSING, atMs: 11_000, pieceEnd: true, last: true }]);
});

test("a cue after the first piece of their turn belongs to the whole turn, timed from its end", async () => {
  const { record, asked } = await replay(500, { split: true });
  expect(asked[0]?.turns.map((turn) => turn.text)).toEqual(["Welcome in."]);
  expect(record.turns.map((turn) => [turn.index, turn.endedAtMs])).toEqual([
    [0, 4_000],
    [1, 9_000],
    [2, 11_000],
  ]);
  expect(record.asks.slice(0, 2).map((ask) => [ask.coachTurn, ask.followsTurn])).toEqual([
    [0, 0],
    [1, 0],
  ]);
  // Asked at 1,250 ms about the first piece, on the lens at 1,750 ms, before the turn ended.
  expect(
    record.cues.map(({ followsTurn, receivedAtMs, latencyMs, inTime }) => [
      followsTurn,
      receivedAtMs,
      latencyMs,
      inTime,
    ]),
  ).toEqual([[0, 1_750, -1_650, true]]);
});
