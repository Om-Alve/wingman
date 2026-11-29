import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CueAnswer, CueDraft } from "../ports/cue";
import type { Who } from "./conditions";
import { SCENARIOS_FILE } from "./env";
import { newCallCounter } from "./models";
import type { Policy } from "./people";
import { briefFor, type ConversationRecord, goalFor, runConversation, WALL_LIMIT_MS } from "./run";
import { ScenarioSetSchema } from "./scenario";

const scenarios = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));

test("the coach gets the goal from the wearer's side, as the product would", () => {
  const goals = [
    "founder-recruiting-4",
    "partnership-ask-2",
    "unhappy-renewal-2",
    "owner-session-1",
  ].map((id) => {
    const scenario = scenarios.find((candidate) => candidate.id === id);
    return scenario === undefined ? null : goalFor(scenario);
  });
  expect(goals).toEqual([
    "get Elias to consider joining us as our first senior infrastructure engineer",
    "get Kellan's team to approve a 12-store, eight-week pilot starting in February",
    "secure Alderwick Routes' renewal for one year at the current annual price",
    "a summer 2027 internship on his team",
  ]);
  expect(scenarios.filter((scenario) => /^(?:you|your)\b/i.test(goalFor(scenario)))).toEqual([]);
});

// Clean voice ids and no recognition noise.
const SCENARIO = scenarios.find((scenario) => scenario.id === "job-interview-2");

const OPENER = "Hi Cillian, I'm Elowen.";
const LINE = "Say the release checks you shipped cut their rollback time.";

// Two turns of theirs that each leave the wearer to reply, then their goodbye. The cue model
// answers the first request with firstCue and every later one with nothing.
async function converse(
  opensWith: Who,
  policy: Policy,
  options: { firstCue?: CueAnswer; opener?: string } = {},
): Promise<{ record: ConversationRecord; handed: Array<CueDraft | null> }> {
  if (SCENARIO === undefined) throw new Error("job-interview-2 is missing from the scenario set");
  const scenario = { ...SCENARIO, hidden: { ...SCENARIO.hidden, opensWith } };
  const counterpart = [
    { line: "Why did this role catch your eye?", ended: false },
    { line: "What would you change first on our team?", ended: false },
  ];
  const handed: Array<CueDraft | null> = [];
  let requests = 0;
  const done = runConversation(
    {
      people: {
        counterpart: async () => counterpart.shift() ?? { line: "Goodbye.", ended: true },
        wearer: async (_scenario, _spoken, cue) => {
          handed.push(cue);
          return "I build deployment tooling for small teams.";
        },
      },
      makeCue: () => ({
        cue: async () => (requests++ === 0 ? (options.firstCue ?? null) : null),
      }),
      makeDecider: null,
      live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
      calls: newCallCounter(),
      nowMs: () => Date.now(),
    },
    scenario,
    policy,
    "none",
    { ...briefFor(scenario).brief, opener: options.opener ?? OPENER },
  );
  await vi.advanceTimersByTimeAsync(WALL_LIMIT_MS);
  return { record: await done, handed };
}

const shownAndUsed = (record: ConversationRecord) =>
  record.turns.map((turn) => [turn.speaker, turn.shownCueId, turn.usedCue]);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a wearer who speaks first and follows the lens is handed the opener, which is no turn's cue", async () => {
  const { record, handed } = await converse("wearer", "follows");
  expect(handed).toEqual([{ kind: "say", text: OPENER }, null, null]);
  expect(shownAndUsed(record)).toEqual([
    ["wearer", null, true],
    ["counterpart", null, false],
    ["wearer", null, false],
    ["counterpart", null, false],
    ["wearer", null, false],
    ["counterpart", null, false],
  ]);
  expect(record.cues).toEqual([]);
});

test("a wearer who speaks first and ignores the lens is handed nothing", async () => {
  const { record, handed } = await converse("wearer", "ignores");
  expect(handed).toEqual([null, null, null]);
  expect(record.turns.map((turn) => turn.usedCue)).toEqual([
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
  expect(record.cues).toEqual([]);
});

test("a wearer who speaks first with no opener in the brief is handed nothing", async () => {
  const { record, handed } = await converse("wearer", "follows", { opener: "" });
  expect(handed).toEqual([null, null, null]);
  expect(record.turns[0]?.usedCue).toBe(false);
});

test("their turn before the wearer's first words that no cue reached takes the opener, and no later turn does", async () => {
  const { record, handed } = await converse("counterpart", "follows");
  expect(record.cues).toEqual([
    {
      id: "job-interview-2-opener-1",
      kind: "say",
      text: OPENER,
      followsTurn: 0,
      coachTurn: null,
      askedAtMs: null,
      answeredAtMs: null,
      receivedAtMs: 2_333,
      latencyMs: 600,
      inTime: true,
      prepared: false,
      opener: true,
    },
  ]);
  expect(record.turns[0]?.endedAtMs).toBe(2_333);
  expect(handed).toEqual([{ kind: "say", text: OPENER }, null]);
  expect(shownAndUsed(record)).toEqual([
    ["counterpart", null, false],
    ["wearer", "job-interview-2-opener-1", true],
    ["counterpart", null, false],
    ["wearer", null, false],
    ["counterpart", null, false],
  ]);
});

test("the opener is that turn's cue whatever the wearer does, and a wearer who ignores the lens is not shown it", async () => {
  const { record, handed } = await converse("counterpart", "ignores");
  expect(record.cues.map(({ text, followsTurn, opener }) => [text, followsTurn, opener])).toEqual([
    [OPENER, 0, true],
  ]);
  expect(handed).toEqual([null, null]);
  expect(shownAndUsed(record).slice(0, 2)).toEqual([
    ["counterpart", null, false],
    ["wearer", null, false],
  ]);
});

test("a cue in time for their first turn is the line on the lens, and the opener is not recorded", async () => {
  const { record, handed } = await converse("counterpart", "follows", {
    firstCue: { who: "them", cue: { kind: "say", text: LINE } },
  });
  expect(
    record.cues.map(({ text, followsTurn, inTime, opener }) => [text, followsTurn, inTime, opener]),
  ).toEqual([[LINE, 0, true, undefined]]);
  expect(handed).toEqual([{ kind: "say", text: LINE }, null]);
  expect(record.turns[1]?.shownCueId).toBe(record.cues[0]?.id);
});

test("a turn of theirs the coach took for the wearer's has no opener: the lens dropped it", async () => {
  const { record, handed } = await converse("counterpart", "follows", {
    firstCue: { who: "me", cue: null },
  });
  expect(record.turns[0]?.decidedSpeaker).toBe("me");
  expect(record.cues).toEqual([]);
  expect(handed).toEqual([null, null]);
});
