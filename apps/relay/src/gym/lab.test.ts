import { readFileSync } from "node:fs";
import type { Brief } from "@backchannel/shared";
import { expect, test } from "vitest";
import type { CueAnswer, CueInput } from "../ports/cue";
import { SCENARIOS_FILE } from "./env";
import { runLab } from "./lab";
import { newCallCounter } from "./models";
import type { FrozenConversation, FrozenTurn } from "./replay";
import { ScenarioSetSchema } from "./scenario";

const SCENARIOS = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));
const SCENARIO = SCENARIOS.find((scenario) => scenario.id === "job-interview-2");

const theirs = (text: string, atMs: number, need: FrozenTurn["need"]): FrozenTurn => ({
  speaker: "counterpart",
  text,
  segments: [{ text, atMs }],
  voiceId: 0,
  startedAtMs: atMs - 2_000,
  endedAtMs: atMs,
  replyDelayMs: 900,
  need,
});

const mine = (text: string, atMs: number): FrozenTurn => ({
  speaker: "wearer",
  text,
  segments: [{ text, atMs }],
  voiceId: 1,
  startedAtMs: atMs - 2_000,
  endedAtMs: atMs,
  replyDelayMs: null,
  need: null,
});

const FROZEN: FrozenConversation = {
  scenarioId: "job-interview-2",
  speakerCondition: "clean",
  noiseLevel: "none",
  endReason: "counterpart_ended",
  turns: [
    theirs("Why did this role catch your eye?", 3_000, {
      kind: "question_to_wearer",
      cueNeeded: true,
    }),
    mine("I build release tooling that cut rollback time for small teams.", 8_000),
    theirs("Small teams are not our scale. Why would that carry over?", 13_000, {
      kind: "objection",
      cueNeeded: false,
    }),
    mine("Fair point.", 16_000),
    theirs("Good to know.", 19_000, { kind: "statement", cueNeeded: false }),
    theirs("Thanks, we will be in touch.", 22_000, { kind: "closing", cueNeeded: false }),
  ],
};

const BRIEF: Brief = {
  id: "brief-job-interview-2",
  person: { name: "Dana", company: "Acme", headline: "Platform lead" },
  goal: "a platform engineer role",
  hooks: [],
  history: [],
  angle: [],
  opener: "Hi Dana.",
  ask: "",
  avoid: [],
  lessons: [],
  sources: [],
  coverage: "thin",
  createdAt: "2026-11-26T09:00:00.000Z",
  ifAsked: [],
};

async function lab(answers: ReadonlyArray<string | null>) {
  if (SCENARIO === undefined) throw new Error("job-interview-2 is missing from the scenario set");
  const asked: CueInput[] = [];
  const record = await runLab(
    {
      makeCue: () => ({
        cue: async (input: CueInput): Promise<CueAnswer | null> => {
          const text = answers[asked.length] ?? null;
          asked.push(input);
          return text === null ? null : { who: "them", cue: { kind: "say", text } };
        },
      }),
      calls: newCallCounter(),
      nowMs: () => 0,
    },
    SCENARIO,
    FROZEN,
    BRIEF,
  );
  return { record, asked };
}

test("the lab asks once about each turn of theirs that needed a line, and counts each cue in time", async () => {
  const { record, asked } = await lab(["Cite rollback tooling win", "Cite 40-service migration"]);
  expect(asked.map((input) => input.turns.length)).toEqual([1, 3]);
  expect(asked.map((input) => input.theirs)).toEqual([true, true]);
  expect(asked[1]?.turns.map((turn) => turn.speaker)).toEqual(["them", "me", "them"]);
  expect(asked[1]?.cues).toEqual([{ kind: "say", text: "Cite rollback tooling win" }]);
  expect(asked[1]?.avoid).toEqual([
    "I build release tooling that cut rollback time for small teams.",
    "Cite rollback tooling win",
  ]);
  expect(record.mode).toBe("lab");
  expect(
    record.cues.map(({ text, followsTurn, receivedAtMs, inTime }) => ({
      text,
      followsTurn,
      receivedAtMs,
      inTime,
    })),
  ).toEqual([
    { text: "Cite rollback tooling win", followsTurn: 0, receivedAtMs: 3_000, inTime: true },
    { text: "Cite 40-service migration", followsTurn: 2, receivedAtMs: 13_000, inTime: true },
  ]);
});

test("a line that repeats an earlier cue gets one retry told what it repeated, and a second repeat sends nothing", async () => {
  const repeat = "Cite lead of pager rotation";
  const retried = await lab(["Cite pager rotation lead", repeat, "Cite 40-service migration"]);
  expect(retried.asked.map((input) => input.turns.length)).toEqual([1, 3, 3]);
  expect(retried.asked.map((input) => input.theirs)).toEqual([true, true, true]);
  expect(retried.asked[2]?.avoid).toEqual([
    "I build release tooling that cut rollback time for small teams.",
    "Cite pager rotation lead",
    repeat,
  ]);
  expect(retried.record.asks.map(({ sent, dropped }) => ({ sent, dropped }))).toEqual([
    { sent: true, dropped: null },
    { sent: false, dropped: "repeat_cue" },
    { sent: true, dropped: null },
  ]);
  expect(retried.record.cues.map((cue) => cue.text)).toEqual([
    "Cite pager rotation lead",
    "Cite 40-service migration",
  ]);

  const dropped = await lab(["Cite pager rotation lead", repeat, repeat]);
  expect(dropped.record.cues.map((cue) => cue.text)).toEqual(["Cite pager rotation lead"]);
  expect(dropped.record.asks.map((ask) => ask.dropped)).toEqual([null, "repeat_cue", "repeat_cue"]);
});
