import type { Intent } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { ALEX, ELENA } from "../testing";
import { createRuleBasedLlm } from "./llm";

const llm = createRuleBasedLlm();

describe("rule-based LLM routeIntent", () => {
  test.each<[string, Intent]>([
    [
      "Intro Elena from TonX to Alex about Even G2 distribution.",
      {
        kind: "WARM_INTRO",
        personA: "Elena from TonX",
        personB: "Alex",
        context: "Even G2 distribution",
      },
    ],
    [
      "introduce elena to alex",
      { kind: "WARM_INTRO", personA: "elena", personB: "alex", context: "a quick intro" },
    ],
    [
      "Connect Maya with Alex re: seed round",
      { kind: "WARM_INTRO", personA: "Maya", personB: "Alex", context: "seed round" },
    ],
    [
      "INTRO Elena and Alex regarding the Dubai trip!",
      { kind: "WARM_INTRO", personA: "Elena", personB: "Alex", context: "the Dubai trip" },
    ],
    [
      "intro Elena to Alex on G2 apps?",
      { kind: "WARM_INTRO", personA: "Elena", personB: "Alex", context: "G2 apps" },
    ],
    ["Elena from TonX", { kind: "LOOKUP", query: "Elena from TonX" }],
    ["Check @alexchen", { kind: "LOOKUP", query: "@alexchen" }],
    ["who is Elena?", { kind: "LOOKUP", query: "Elena" }],
    ["Look up Alex Chen", { kind: "LOOKUP", query: "Alex Chen" }],
    ["lookup Maya", { kind: "LOOKUP", query: "Maya" }],
    ["find the TonX person", { kind: "LOOKUP", query: "the TonX person" }],
    ["  Elena...  ", { kind: "LOOKUP", query: "Elena.." }],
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
    ).toEqual({ kind: "LOOKUP", query: "Alina from tonics" });
  });
});

describe("rule-based LLM draftOptIn", () => {
  test("asks person B about person A by first name and company", async () => {
    expect(
      await llm.draftOptIn({ personA: ELENA, personB: ALEX, context: "Even G2 distribution" }),
    ).toBe("Want an intro to Elena (TonX) re: Even G2 distribution?");
  });
});

describe("rule-based LLM draftIntro", () => {
  test("introduces each person to the other with role and company", async () => {
    expect(
      await llm.draftIntro({ personA: ELENA, personB: ALEX, context: "Even G2 distribution" }),
    ).toBe(
      "Elena, meet Alex (Partner at Sequoia). Alex, meet Elena (Head of Ecosystem at TonX). " +
        "You two should talk about Even G2 distribution.",
    );
  });

  test("omits a missing role", async () => {
    const { role: _role, ...alexWithoutRole } = ALEX;
    expect(
      await llm.draftIntro({ personA: ELENA, personB: alexWithoutRole, context: "seed rounds" }),
    ).toBe(
      "Elena, meet Alex (Sequoia). Alex, meet Elena (Head of Ecosystem at TonX). " +
        "You two should talk about seed rounds.",
    );
  });
});
