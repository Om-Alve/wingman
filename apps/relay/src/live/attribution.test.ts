import { describe, expect, test } from "vitest";
import {
  type Decision,
  decideAfterModel,
  decideBeforeModel,
  effectiveVoice,
  type FinishedTurn,
  learn,
  NO_VOTES,
  type Side,
  trustedSide,
  type VoiceVotes,
  voiceMapHealthy,
  vote,
  type Who,
} from "./attribution";

const OPENER = "Dana, I build computer-use and search agents at TurboML.";

function votesOf(sides: readonly Side[]): VoiceVotes {
  return sides.reduce((voices, side) => vote(voices, 1, side), NO_VOTES);
}

describe("trustedSide", () => {
  test.each<[readonly Side[], Side | null]>([
    [[], null],
    [["me"], null],
    [["me", "me"], "me"],
    [["them", "them", "them"], "them"],
    [["me", "them"], null],
    [["me", "me", "them"], null],
    [["me", "me", "me", "them"], null],
    [["them", "me", "me", "me"], null],
    [["them", "me", "me", "me", "me"], "me"],
    [["me", "me", "them", "them", "them", "them"], "them"],
  ])("votes %j trust %j", (sides, expected) => {
    expect(trustedSide(votesOf(sides), 1)).toBe(expected);
  });

  test("a voice with no id, or another id, is never trusted", () => {
    const voices = votesOf(["me", "me"]);
    expect([trustedSide(voices, null), trustedSide(voices, 2)]).toEqual([null, null]);
    expect(vote(voices, null, "them")).toBe(voices);
  });

  test("only decisions by role, echo, model, or decider teach the map", () => {
    const voices = votesOf(["me"]);
    const byVoice: Decision = { speaker: "me", by: "voice" };
    const byOrder: Decision = { speaker: "me", by: "order" };
    const byModel: Decision = { speaker: "me", by: "model" };
    const byDecider: Decision = { speaker: "me", by: "decider" };
    expect(trustedSide(learn(voices, 1, byVoice), 1)).toBeNull();
    expect(trustedSide(learn(voices, 1, byOrder), 1)).toBeNull();
    expect(trustedSide(learn(voices, 1, byModel), 1)).toBe("me");
    expect(trustedSide(learn(voices, 1, byDecider), 1)).toBe("me");
  });
});

describe("a recogniser that merged both voices into one", () => {
  const ONE_VOICE = votesOf(["me", "me"]);
  const TWO_VOICES = vote(ONE_VOICE, 2, "them");

  test.each<[string, VoiceVotes, number, boolean]>([
    ["one voice over five turns is still early", ONE_VOICE, 5, true],
    ["one voice over six turns has collapsed", ONE_VOICE, 6, false],
    ["no voice at all over six turns has collapsed", NO_VOTES, 6, false],
    ["two voices over many turns are healthy", TWO_VOICES, 40, true],
    ["no turns yet", NO_VOTES, 0, true],
  ])("%s", (_label, voices, turns, healthy) => {
    expect(voiceMapHealthy(voices, turns)).toBe(healthy);
  });

  test("the one voice is trusted early, and no longer once six turns share it", () => {
    expect(effectiveVoice(ONE_VOICE, 1, 5)).toBe("me");
    expect(effectiveVoice(ONE_VOICE, 1, 6)).toBeNull();
    expect(trustedSide(ONE_VOICE, 1)).toBe("me");
  });

  test("a map with two voices trusts each as before", () => {
    expect([effectiveVoice(TWO_VOICES, 1, 40), effectiveVoice(TWO_VOICES, 2, 40)]).toEqual([
      "me",
      null,
    ]);
    const settled = vote(TWO_VOICES, 2, "them");
    expect([effectiveVoice(settled, 1, 40), effectiveVoice(settled, 2, 40)]).toEqual([
      "me",
      "them",
    ]);
    expect(effectiveVoice(settled, null, 40)).toBeNull();
  });
});

const TRUSTED: VoiceVotes = new Map<number, Side[]>([
  [0, ["me", "me"]],
  [1, ["them", "them"]],
  [2, ["me", "them"]],
]);

const turn = (text: string, role: FinishedTurn["role"], voice: number | null): FinishedTurn => ({
  text,
  role,
  voice,
});

describe("decideBeforeModel", () => {
  test.each<[string, FinishedTurn, Decision | null]>([
    ["the Even app's self tag", turn("Mine does.", "self", 1), { speaker: "me", by: "role" }],
    ["the Even app's other tag", turn(OPENER, "other", 0), { speaker: "them", by: "role" }],
    [
      "a line the lens showed, on any voice",
      turn("Dana, I build computer use and search agents at Turbo ML.", "unknown", 1),
      { speaker: "me", by: "echo" },
    ],
    [
      "a short turn on a trusted voice",
      turn("Sure.", "unknown", 1),
      { speaker: "them", by: "voice" },
    ],
    [
      "a short turn on the wearer's voice",
      turn("Yeah, right.", "unknown", 0),
      { speaker: "me", by: "voice" },
    ],
    [
      "a short question on a trusted voice waits for the model",
      turn("Really?", "unknown", 0),
      null,
    ],
    [
      "a question about projects on the wearer's trusted voice waits for the model",
      turn("Can you tell me more about your projects?", "unknown", 0),
      null,
    ],
    [
      "a two-content-word statement on a trusted voice waits for the model",
      turn("Tell me about StudyLoop.", "unknown", 0),
      null,
    ],
    ["a short turn on an untrusted voice", turn("Sure.", "unknown", 2), null],
    ["a short turn with no voice id", turn("Sure.", "unknown", null), null],
    [
      "a long turn on a trusted voice waits for the model",
      turn("Our fan-out shares one budget across every tool call in the plan.", "unknown", 1),
      null,
    ],
  ])("%s", (_label, finished, expected) => {
    expect(decideBeforeModel(finished, [OPENER], TRUSTED)).toEqual(expected);
  });
});

describe("decideAfterModel", () => {
  test.each<[Who | null, number | null, Decision | null]>([
    ["me", 1, { speaker: "me", by: "model" }],
    ["them", 0, { speaker: "them", by: "model" }],
    ["unsure", 1, { speaker: "them", by: "voice" }],
    ["unsure", 0, { speaker: "me", by: "voice" }],
    ["unsure", 2, null],
    ["unsure", null, null],
    [null, 1, { speaker: "them", by: "voice" }],
    [null, 2, null],
  ])("the model says %j on voice %j", (who, voice, expected) => {
    expect(decideAfterModel(who, voice, TRUSTED)).toEqual(expected);
  });
});
