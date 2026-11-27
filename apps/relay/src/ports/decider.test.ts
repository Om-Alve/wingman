import { describe, expect, test } from "vitest";
import { createFakeDecider, type DeciderInput } from "./decider";

const INPUT: DeciderInput = {
  wearer: null,
  goal: "an internship",
  other: null,
  turns: [],
  latest: "",
  shown: [],
};

describe("fake decider", () => {
  test.each<[DeciderInput["turns"], string, object]>([
    [[], "Hi, I'm Tim.", { speaker: "them", speakerProbability: 0.5, kind: "statement" }],
    [
      [{ speaker: "me", text: "Hi Tim." }],
      "What do you build?",
      { speaker: "them", speakerProbability: 0.9, kind: "question", needsLine: 0.8 },
    ],
    [
      [{ speaker: "them", text: "What do you build?" }],
      "An iOS planner.",
      {
        speaker: "me",
        speakerProbability: 0.9,
        kind: "statement",
        needsLine: 0.2,
        turnedAgainst: 0.1,
      },
    ],
    [
      [{ speaker: "me", text: "We are faster." }],
      "Speed is not a moat.",
      { speaker: "them", kind: "statement", turnedAgainst: 0.9 },
    ],
    [
      [{ speaker: "me", text: "Could I intern?" }],
      "I'm not sure we take students.",
      { speaker: "them", kind: "objection" },
    ],
  ])("after %j, %j is %j", async (turns, latest, expected) => {
    const decided = await createFakeDecider().decide({ ...INPUT, turns, latest });
    expect(decided).toMatchObject(expected);
  });
});
