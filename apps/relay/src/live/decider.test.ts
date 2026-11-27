import { describe, expect, test } from "vitest";
import type { TurnDecision } from "../ports/decider";
import { TIM_BRIEF } from "../testing";
import { deciderInput, planTurn, sidesByOrder, type TurnPlan } from "./decider";

const decision = (overrides: Partial<TurnDecision>): TurnDecision => ({
  speaker: "them",
  speakerProbability: 0.99,
  kind: "question",
  needsLine: 0.95,
  turnedAgainst: 0.1,
  ...overrides,
});

describe("planTurn", () => {
  test.each<[string, "me" | "them" | null, TurnDecision | null, TurnPlan]>([
    ["no decision", null, null, { type: "fallback" }],
    ["a turn already the wearer's", "me", decision({}), { type: "wearer" }],
    ["a tagged turn of theirs with no decision", "them", null, { type: "fallback" }],
    [
      "a tagged turn of theirs keeps its side whatever the decider says",
      "them",
      decision({ speaker: "me", speakerProbability: 0.99, kind: "objection" }),
      { type: "line", kind: "objection", risk: false },
    ],
    [
      "a tagged turn of theirs that needs no line",
      "them",
      decision({ speakerProbability: 0.6, needsLine: 0.2 }),
      { type: "quiet" },
    ],
    [
      "the wearer at exactly the speaker minimum",
      null,
      decision({ speaker: "me", speakerProbability: 0.9 }),
      { type: "wearer" },
    ],
    [
      "the wearer just below the speaker minimum",
      null,
      decision({ speaker: "me", speakerProbability: 0.8999 }),
      { type: "fallback" },
    ],
    [
      "theirs just below the speaker minimum",
      null,
      decision({ speakerProbability: 0.8999 }),
      { type: "fallback" },
    ],
    [
      "theirs at exactly the need minimum",
      null,
      decision({ needsLine: 0.6, kind: "opening" }),
      { type: "line", kind: "opening", risk: false },
    ],
    [
      "theirs just below the need minimum",
      null,
      decision({ needsLine: 0.5999 }),
      { type: "quiet" },
    ],
  ])("%s", (_label, known, decided, plan) => {
    expect(planTurn(known, null, decided)).toEqual(plan);
  });

  test.each<[string, "me" | "them" | null, "me" | "them" | null, TurnDecision | null, TurnPlan]>([
    [
      "a wearer's voice agrees with the decider's wearer",
      null,
      "me",
      decision({ speaker: "me", speakerProbability: 0.95 }),
      { type: "wearer" },
    ],
    [
      "a wearer's voice overrules the decider's sure other",
      null,
      "me",
      decision({ speaker: "them", speakerProbability: 0.98, kind: "statement" }),
      { type: "fallback" },
    ],
    [
      "a wearer's voice overrules the decider's other at certainty",
      null,
      "me",
      decision({ speaker: "them", speakerProbability: 1 }),
      { type: "fallback" },
    ],
    [
      "their voice agrees with the decider's other",
      null,
      "them",
      decision({ speaker: "them", kind: "objection" }),
      { type: "line", kind: "objection", risk: false },
    ],
    [
      "their voice overrules the decider's sure wearer",
      null,
      "them",
      decision({ speaker: "me", speakerProbability: 0.99 }),
      { type: "fallback" },
    ],
    [
      "an agreeing voice does not lift an unsure decider",
      null,
      "them",
      decision({ speakerProbability: 0.8999 }),
      { type: "fallback" },
    ],
    [
      "no trusted voice leaves the decider's sure other to decide",
      null,
      null,
      decision({ speaker: "them", speakerProbability: 0.98, needsLine: 0.2 }),
      { type: "quiet" },
    ],
    [
      "no trusted voice leaves the decider's sure wearer to decide",
      null,
      null,
      decision({ speaker: "me", speakerProbability: 0.98 }),
      { type: "wearer" },
    ],
    [
      "a role tag still wins over a disagreeing voice",
      "them",
      "me",
      decision({ speaker: "them", needsLine: 0.9, kind: "question" }),
      { type: "line", kind: "question", risk: false },
    ],
    ["a wearer's voice with no decision falls back", null, "me", null, { type: "fallback" }],
  ])("%s", (_label, known, voice, decided, plan) => {
    expect(planTurn(known, voice, decided)).toEqual(plan);
  });
});

describe("planTurn when no line is needed and the speaker is not settled", () => {
  test.each<[string, "me" | "them" | null, TurnDecision, TurnPlan]>([
    [
      "an unsure decider just below the need minimum is quiet, unsure who",
      null,
      decision({ speakerProbability: 0.7, needsLine: 0.5999 }),
      { type: "quiet_unsure" },
    ],
    [
      "an unsure decider at exactly the need minimum falls back",
      null,
      decision({ speakerProbability: 0.7, needsLine: 0.6 }),
      { type: "fallback" },
    ],
    [
      "a voice that overrules the decider, with no line needed, is quiet, unsure who",
      "me",
      decision({ speaker: "them", speakerProbability: 0.98, needsLine: 0.02, kind: "closing" }),
      { type: "quiet_unsure" },
    ],
    [
      "a voice that overrules the decider, with a line needed, falls back",
      "me",
      decision({ speaker: "them", speakerProbability: 0.98, needsLine: 0.6 }),
      { type: "fallback" },
    ],
    [
      "a sure wearer with no line needed is still the wearer's",
      null,
      decision({ speaker: "me", speakerProbability: 0.95, needsLine: 0.1 }),
      { type: "wearer" },
    ],
  ])("%s", (_label, voice, decided, plan) => {
    expect(planTurn(null, voice, decided)).toEqual(plan);
  });
});

describe("planTurn and the recover flag", () => {
  test.each<[string, TurnDecision, TurnPlan]>([
    [
      "a line at exactly the recover minimum is a recovery",
      decision({ kind: "objection", turnedAgainst: 0.5 }),
      { type: "line", kind: "objection", risk: true },
    ],
    [
      "a line just below the recover minimum is not",
      decision({ kind: "objection", turnedAgainst: 0.4999 }),
      { type: "line", kind: "objection", risk: false },
    ],
    [
      "a quiet turn is never a recovery, however far it turned",
      decision({ kind: "statement", needsLine: 0.3, turnedAgainst: 0.99 }),
      { type: "quiet" },
    ],
  ])("%s", (_label, decided, plan) => {
    expect(planTurn(null, null, decided)).toEqual(plan);
  });
});

describe("sidesByOrder", () => {
  test.each<[string, Array<"me" | "them" | "unknown">, Array<"me" | "them">]>([
    ["nothing to decide", [], []],
    ["decided turns keep their side", ["me", "them", "them"], ["me", "them", "them"]],
    [
      "undecided turns alternate after a decided one",
      ["them", "unknown", "unknown"],
      ["them", "me", "them"],
    ],
    [
      "undecided turns before the first decided one alternate back from it",
      ["unknown", "unknown", "me"],
      ["me", "them", "me"],
    ],
    [
      "each gap counts from the turn before it",
      ["me", "unknown", "me", "unknown"],
      ["me", "them", "me", "them"],
    ],
    [
      "with nothing decided the wearer opened",
      ["unknown", "unknown", "unknown"],
      ["me", "them", "me"],
    ],
  ])("%s", (_label, speakers, sides) => {
    expect(sidesByOrder(speakers)).toEqual(sides);
  });
});

describe("deciderInput", () => {
  test("carries the wearer, the goal, the person, earlier turns, the turn, and shown lines", () => {
    const wearer = { name: "Om Alve", summary: "Builds StudyLoop." };
    const turns = [
      { speaker: "me" as const, text: "Hi Tim.", atMs: 0 },
      { speaker: "unknown" as const, text: "Hello. What do you build?", atMs: 1 },
      { speaker: "unknown" as const, text: "A planner.", atMs: 2 },
    ];
    expect(
      deciderInput({ wearer, brief: TIM_BRIEF, turns }, 1, ["SAY: Lead with StudyLoop."]),
    ).toEqual({
      wearer,
      goal: "an internship",
      other: { name: "Tim Cook", role: "CEO", company: "Apple" },
      turns: [{ speaker: "me", text: "Hi Tim." }],
      latest: "Hello. What do you build?",
      shown: ["SAY: Lead with StudyLoop."],
    });
    expect(deciderInput({ wearer: null, brief: null, turns }, 0, [])).toEqual({
      wearer: null,
      goal: "",
      other: null,
      turns: [],
      latest: "Hi Tim.",
      shown: [],
    });
  });
});
