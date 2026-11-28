import { describe, expect, test } from "vitest";
import type { TurnDecision } from "../ports/decider";
import { TIM_BRIEF } from "../testing";
import {
  deciderInput,
  matchInput,
  planTurn,
  preparedMatch,
  sidesByOrder,
  type TurnPlan,
} from "./decider";

const decision = (overrides: Partial<TurnDecision>): TurnDecision => ({
  speaker: "them",
  speakerProbability: 0.99,
  kind: "question",
  needsLine: 0.95,
  turnedAgainst: 0.1,
  askMade: 0.9,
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
    expect(planTurn(known, null, decided, true)).toEqual(plan);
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
    expect(planTurn(known, voice, decided, true)).toEqual(plan);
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
    expect(planTurn(null, voice, decided, true)).toEqual(plan);
  });
});

describe("planTurn when they close before the wearer has asked", () => {
  const closing = (overrides: Partial<TurnDecision>) =>
    decision({ kind: "closing", needsLine: 0.1, askMade: 0.1, ...overrides });

  test.each<[string, "me" | "them" | null, TurnDecision, boolean, TurnPlan]>([
    ["a quiet close with the ask not made prompts it", null, closing({}), true, { type: "ask" }],
    [
      "just below the ask-made maximum prompts it",
      null,
      closing({ askMade: 0.2999 }),
      true,
      { type: "ask" },
    ],
    [
      "at exactly the ask-made maximum stays quiet",
      null,
      closing({ askMade: 0.3 }),
      true,
      { type: "quiet" },
    ],
    [
      "a conversation that already prompted the ask, or has no goal, stays quiet",
      null,
      closing({}),
      false,
      { type: "quiet" },
    ],
    [
      "a quiet turn that is not a close stays quiet",
      null,
      closing({ kind: "statement" }),
      true,
      { type: "quiet" },
    ],
    [
      "a close that needs a line gets the line for its kind",
      null,
      closing({ needsLine: 0.8 }),
      true,
      { type: "line", kind: "closing", risk: false },
    ],
    [
      "a close tagged as theirs prompts it too",
      "them",
      closing({ speaker: "me", speakerProbability: 0.6 }),
      true,
      { type: "ask" },
    ],
    [
      "a close with the speaker unsure stays quiet, unsure who",
      null,
      closing({ speakerProbability: 0.7 }),
      true,
      { type: "quiet_unsure" },
    ],
  ])("%s", (_label, known, decided, askable, plan) => {
    expect(planTurn(known, null, decided, askable)).toEqual(plan);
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
    expect(planTurn(null, null, decided, true)).toEqual(plan);
  });
});

describe("planTurn under the need experiment", () => {
  const LINE: TurnPlan = { type: "line", kind: "statement", risk: false };
  const RECOVER: TurnPlan = { type: "line", kind: "statement", risk: true };
  const QUIET: TurnPlan = { type: "quiet" };
  test.each<[string, Partial<TurnDecision>, TurnPlan, TurnPlan]>([
    ["need at exactly 0.45", { needsLine: 0.45 }, LINE, QUIET],
    ["need just below 0.45", { needsLine: 0.4499 }, QUIET, QUIET],
    [
      "against at exactly 0.5, with little need",
      { needsLine: 0.2, turnedAgainst: 0.5 },
      RECOVER,
      QUIET,
    ],
    ["against just below 0.5", { needsLine: 0.2, turnedAgainst: 0.4999 }, QUIET, QUIET],
    ["need at 0.6, as before", { needsLine: 0.6 }, LINE, LINE],
  ])("%s: on, then off", (_label, overrides, on, off) => {
    const decided = decision({ kind: "statement", ...overrides });
    expect(planTurn(null, null, decided, true, null, true)).toEqual(on);
    expect(planTurn(null, null, decided, true, null, false)).toEqual(off);
    expect(planTurn(null, null, decided, true)).toEqual(off);
  });

  test.each<[string, Partial<TurnDecision>, TurnPlan, TurnPlan]>([
    ["need at exactly 0.45", { needsLine: 0.45 }, { type: "fallback" }, { type: "quiet_unsure" }],
    [
      "against at exactly 0.5",
      { needsLine: 0.2, turnedAgainst: 0.5 },
      { type: "fallback" },
      { type: "quiet_unsure" },
    ],
  ])(
    "an unsure speaker, %s: the combined call when on, quiet when off",
    (_label, overrides, on, off) => {
      const decided = decision({ speakerProbability: 0.7, ...overrides });
      expect(planTurn(null, null, decided, true, null, true)).toEqual(on);
      expect(planTurn(null, null, decided, true, null, false)).toEqual(off);
    },
  );
});

describe("preparedMatch", () => {
  test.each<[string, number[], number[], object | null]>([
    ["at exactly the match minimum", [0.1, 0.8, 0], [], { index: 1, probability: 0.8 }],
    ["just below the match minimum", [0.1, 0.7999, 0], [], null],
    ["the likeliest question wins", [0.05, 0.9, 0.05], [], { index: 1, probability: 0.9 }],
    ["a question already answered gets nothing", [0.05, 0.93, 0], [1], null],
    ["and the next likeliest is not taken in its place", [0.82, 0.9, 0], [1], null],
    ["no question at all", [], [], null],
  ])("%s", (_label, probabilities, used, expected) => {
    expect(preparedMatch({ probabilities }, new Set(used))).toEqual(expected);
  });

  test("no match is no prepared answer", () => {
    expect(preparedMatch(null, new Set())).toBeNull();
  });
});

describe("preparedMatch when two prepared questions split the probability", () => {
  test.each<[string, number[], number, number[], object | null]>([
    [
      "the clear leader of a sure split gets its answer",
      [0.55, 0.4, 0],
      0.05,
      [],
      { index: 0, probability: 0.55 },
    ],
    [
      "a leader at exactly the split minimum and lead",
      [0.25, 0.35, 0.3],
      0.1,
      [],
      { index: 1, probability: 0.35 },
    ],
    ["a leader just below the split minimum", [0.3499, 0.29, 0.29], 0.0701, [], null],
    ["a lead just below the split lead", [0.5, 0.4501, 0], 0.0499, [], null],
    ["a tie is no answer", [0.475, 0.475, 0], 0.05, [], null],
    [
      "none at exactly one minus the match minimum",
      [0.45, 0.35, 0],
      0.2,
      [],
      { index: 0, probability: 0.45 },
    ],
    ["none just above one minus the match minimum", [0.45, 0.3499, 0], 0.2001, [], null],
    [
      "a used leader gets no answer, and the runner-up is not taken",
      [0.55, 0.4, 0],
      0.05,
      [0],
      null,
    ],
    [
      "a used runner-up does not stop the leader",
      [0.55, 0.4, 0],
      0.05,
      [1],
      { index: 0, probability: 0.55 },
    ],
    ["a sure none is no answer", [0.06, 0.04], 0.9, [], null],
    [
      "a question at the match minimum needs no lead",
      [0.8, 0.2],
      0,
      [],
      { index: 0, probability: 0.8 },
    ],
  ])("%s", (_label, probabilities, noneProbability, used, expected) => {
    expect(preparedMatch({ probabilities, noneProbability }, new Set(used))).toEqual(expected);
  });

  test("without a none probability only the match minimum counts", () => {
    expect(preparedMatch({ probabilities: [0.55, 0.4, 0] }, new Set())).toBeNull();
  });
});

describe("planTurn with a prepared question asked", () => {
  const asked = { index: 2, probability: 0.93 };
  test.each<[string, "me" | "them" | null, TurnDecision | null, TurnPlan]>([
    [
      "a sure turn of theirs gets the prepared answer though it needs no line",
      null,
      decision({ needsLine: 0.1, kind: "statement" }),
      { type: "prepared", index: 2, probability: 0.93, risk: false },
    ],
    [
      "a tagged turn of theirs gets it whatever the decider's speaker",
      "them",
      decision({ speaker: "me", speakerProbability: 0.99 }),
      { type: "prepared", index: 2, probability: 0.93, risk: false },
    ],
    [
      "a turn gone against the wearer gets it as a recovery",
      null,
      decision({ turnedAgainst: 0.5 }),
      { type: "prepared", index: 2, probability: 0.93, risk: true },
    ],
    [
      "a close before the ask gets the prepared answer, not the ask",
      null,
      decision({ kind: "closing", needsLine: 0.1, askMade: 0.1 }),
      { type: "prepared", index: 2, probability: 0.93, risk: false },
    ],
    ["the wearer's turn gets nothing", null, decision({ speaker: "me" }), { type: "wearer" }],
    ["a tagged wearer's turn gets nothing", "me", decision({}), { type: "wearer" }],
    [
      "an unsure speaker falls back as before",
      null,
      decision({ speakerProbability: 0.7 }),
      { type: "fallback" },
    ],
    [
      "an unsure speaker who needs no line stays quiet as before",
      null,
      decision({ speakerProbability: 0.7, needsLine: 0.1 }),
      { type: "quiet_unsure" },
    ],
    ["no decision falls back as before", "them", null, { type: "fallback" }],
  ])("%s", (_label, known, decided, expected) => {
    expect(planTurn(known, null, decided, true, asked)).toEqual(expected);
  });

  test("a trusted voice that disagrees leaves the speaker unsure, so no prepared answer", () => {
    expect(planTurn(null, "me", decision({}), true, asked)).toEqual({ type: "fallback" });
  });
});

describe("matchInput", () => {
  test("carries the earlier turns, the turn, and the brief's prepared answers in order", () => {
    const ifAsked = [
      { question: "Have you shipped at scale?", answer: "Cite 1,200 weekly users" },
      { question: "Why Apple?", answer: "Mention Swift every day" },
    ];
    const brief = { ...TIM_BRIEF, ifAsked };
    const turns = [
      { speaker: "me" as const, text: "Hi Tim.", atMs: 0 },
      { speaker: "them" as const, text: "Hello.", atMs: 1 },
      { speaker: "unknown" as const, text: "Have you shipped anything big?", atMs: 2 },
      { speaker: "unknown" as const, text: "Later.", atMs: 3 },
    ];
    expect(matchInput({ brief, turns }, 2)).toEqual({
      turns: [
        { speaker: "me", text: "Hi Tim." },
        { speaker: "them", text: "Hello." },
      ],
      latest: "Have you shipped anything big?",
      prepared: ifAsked,
    });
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
  test("carries the wearer, the goal, the person, earlier turns, the turn, shown lines, and the ask", () => {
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
      ask: "Could I apply for a software engineering internship next summer?",
    });
    expect(deciderInput({ wearer, brief: { ...TIM_BRIEF, ask: "" }, turns }, 1, []).ask).toBe(
      "an internship",
    );
    expect(deciderInput({ wearer: null, brief: null, turns }, 0, [])).toEqual({
      wearer: null,
      goal: "",
      other: null,
      turns: [],
      latest: "Hi Tim.",
      shown: [],
      ask: "",
    });
  });
});
