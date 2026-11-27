import type { Intent } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { createRuleBasedLlm } from "./llm";

const llm = createRuleBasedLlm();

const named = (person: string, company = ""): Intent => ({
  kind: "BRIEF",
  person,
  company,
  goal: "",
});

describe("rule-based LLM routeIntent", () => {
  test.each<[string, Intent]>([
    ["Elena from TonX", named("Elena", "TonX")],
    ["Tim Cook from Apple", named("Tim Cook", "Apple")],
    ["tim cook at apple.", named("tim cook", "apple")],
    ["Check @alexchen", named("@alexchen")],
    ["who is Elena?", named("Elena")],
    ["Look up Alex Chen", named("Alex Chen")],
    ["lookup Maya", named("Maya")],
    ["Brief me on Satya Nadella from Microsoft", named("Satya Nadella", "Microsoft")],
    ["  Elena...  ", named("Elena")],
    ["Tim Cook", named("Tim Cook")],
    ["find the TonX person", { kind: "UNKNOWN", transcript: "find the TonX person" }],
    ["the quick brown fox jumps", { kind: "UNKNOWN", transcript: "the quick brown fox jumps" }],
    [
      "Some very long name of someone from TonX",
      { kind: "UNKNOWN", transcript: "Some very long name of someone from TonX" },
    ],
    ["", { kind: "UNKNOWN", transcript: "" }],
    ["   \t ", { kind: "UNKNOWN", transcript: "" }],
    ["?", { kind: "UNKNOWN", transcript: "" }],
  ])("%j", async (transcript, expected) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual(expected);
  });

  test("ignores known people", async () => {
    expect(
      await llm.routeIntent({
        transcript: "Alina from tonics",
        knownPeople: [{ name: "Elena Volkova", company: "TonX" }],
      }),
    ).toEqual(named("Alina", "tonics"));
  });
});

describe("rule-based LLM routeIntent for follow-ups, which the coach does not do", () => {
  test.each([
    "Great chat with Elena, send her our deck and suggest coffee Thursday at 11.",
    "follow up with Alex: send the deck, then book a call",
    "Tell Alex thanks for the advice",
  ])("%j is UNKNOWN", async (transcript) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual({
      kind: "UNKNOWN",
      transcript: transcript.replace(/[.?!]$/, ""),
    });
  });
});

describe("rule-based LLM routeIntent BRIEF", () => {
  const brief = (person: string, company: string, goal: string): Intent => ({
    kind: "BRIEF",
    person,
    company,
    goal,
  });

  test.each<[string, Intent]>([
    ["Tim Cook from Apple, I want an internship", brief("Tim Cook", "Apple", "an internship")],
    [
      "Tim Cook from Apple, I want to get an internship from him.",
      brief("Tim Cook", "Apple", "get an internship from him"),
    ],
    [
      "tim cook at apple i'd like to pitch our seed round",
      brief("tim cook", "apple", "pitch our seed round"),
    ],
    ["Tim Cook of Apple; I’d like a coffee", brief("Tim Cook", "Apple", "a coffee")],
    [
      "Alex Chen at Sequoia: I would like to pitch our seed round",
      brief("Alex Chen", "Sequoia", "pitch our seed round"),
    ],
    ["Elena from TonX. I need a Demo Day slot", brief("Elena", "TonX", "a Demo Day slot")],
    [
      "Elena from TonX, I'm trying to get a Demo Day slot",
      brief("Elena", "TonX", "get a Demo Day slot"),
    ],
    [
      "Elena from TonX, I am trying to get a Demo Day slot",
      brief("Elena", "TonX", "get a Demo Day slot"),
    ],
    [
      "Alex Chen, my goal is to raise our seed round",
      brief("Alex Chen", "", "raise our seed round"),
    ],
    [
      "Alex Chen: goal is a meeting with his partner",
      brief("Alex Chen", "", "a meeting with his partner"),
    ],
    [
      "Satya Nadella from Microsoft help me ask about Copilot jobs",
      brief("Satya Nadella", "Microsoft", "ask about Copilot jobs"),
    ],
    [
      "Satya Nadella from Microsoft, help me to pitch a developer tool",
      brief("Satya Nadella", "Microsoft", "pitch a developer tool"),
    ],
    [
      "Tim Cook, prepare me to ask for an internship",
      brief("Tim Cook", "", "ask for an internship"),
    ],
    ["Tim Cook, prepare me for a chat about hiring", brief("Tim Cook", "", "a chat about hiring")],
    ["Tim Cook, I want", { kind: "UNKNOWN", transcript: "Tim Cook, I want" }],
    ["Tim Cook from Apple", brief("Tim Cook", "Apple", "")],
    ["Tim Cook from Apple, prepare me for our meeting", brief("Tim Cook", "Apple", "our meeting")],
    [
      "Tim Cook I want an internship",
      { kind: "UNKNOWN", transcript: "Tim Cook I want an internship" },
    ],
  ])("%j", async (transcript, expected) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual(expected);
  });
});
