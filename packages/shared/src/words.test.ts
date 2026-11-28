import { describe, expect, test } from "vitest";
import { contentWords, cueKeyWords, echoes } from "./words";

const BURSTY =
  "Which Cloudflare team works on helping agent developers manage bursty traffic, retries, and rate limits?";
const INTERN =
  "What advice would you give someone aiming to intern at Cloudflare on AI agents or inference?";
const OPENER = "Dana, I build computer-use and search agents at TurboML.";

describe("contentWords", () => {
  test("drops filler and punctuation, splits hyphens, and stems lightly", () => {
    expect([
      ...contentWords("Retries, managing the rate-limits of our AGENTS' internship?"),
    ]).toEqual(["retry", "manag", "rate", "limit", "agent", "intern"]);
  });
});

describe("echoes", () => {
  test.each<[string, string, readonly string[], boolean]>([
    [
      "the owner's session: a cue read aloud with one word misheard",
      "Which Cloudflare team works on helping agent developers manage postage traffic and retry?",
      [BURSTY],
      true,
    ],
    [
      "the owner's session: the next cue read aloud",
      "What advice would you give someone aiming to intern at Cloudflare on AI agents or entrance?",
      [OPENER, BURSTY, INTERN],
      true,
    ],
    [
      "part of a line is enough when most of the turn is that line",
      "manage postage traffic and retry",
      ["manage bursty traffic, retries, and rate limits"],
      true,
    ],
    [
      "the brief's opener said with recognition errors",
      "Dana, I build computer use and search agents at Turbo ML.",
      [OPENER],
      true,
    ],
    [
      "an answer that reuses a few of the cue's words is not an echo",
      "We handle bursty traffic with a token bucket per agent run and a shared budget for retries.",
      [BURSTY],
      false,
    ],
    ["a short turn is never an echo", "Bursty traffic, right.", [BURSTY], false],
    [
      "a memory cue's point said in the wearer's own sentence",
      "Honestly our p95 is 40ms, and the proof is on the dashboard.",
      ["Cite 40ms p95 proof"],
      true,
    ],
    [
      "a memory cue's point among other shown lines",
      "At Stripe I led the payments migration, and it was a real win for us.",
      [OPENER, "Ask about Q3 budget", "Mention Stripe migration win"],
      true,
    ],
    [
      "a turn with only some of a memory cue's key words",
      "Our p95 is something we watch closely across every region.",
      ["Cite 40ms p95 proof"],
      false,
    ],
    [
      "a memory cue of two key words, which the other person may say again",
      "Honestly the Q3 bottleneck for us is hiring senior engineers.",
      ["Ask their Q3 bottleneck"],
      false,
    ],
    ["a short generic reply to a memory cue", "Sounds good.", ["Cite 40ms p95 proof"], false],
    ["a one-word reply to a memory cue", "Right.", ["Ask about Q3 budget"], false],
    ["nothing shown, nothing echoed", "Which team manages bursty traffic and retries?", [], false],
  ])("%s", (_label, text, shown, expected) => {
    expect(echoes(text, shown)).toBe(expected);
  });
});

describe("cueKeyWords", () => {
  test("drops the verb a cue leads with and filler, keeping names and numbers", () => {
    expect([...cueKeyWords("Cite 40ms p95 proof")]).toEqual(["40m", "p95", "proof"]);
    expect([...cueKeyWords("Mention Stripe migration win")]).toEqual(["strip", "migration", "win"]);
    expect([...cueKeyWords("Ask about their Q3 budget")]).toEqual(["q3", "budget"]);
  });
});

describe("echoes of a memory cue in the wearer's own words", () => {
  test("a 3-5 word memory cue expanded into a sentence", () => {
    expect(
      echoes(
        "At my last job we led the Stripe migration and it was a huge reliability win for checkout.",
        ["Mention Stripe migration win"],
      ),
    ).toBe(true);
  });

  test("not a short generic reply", () => {
    expect(echoes("Right, sounds good to me.", ["Mention Stripe migration win"])).toBe(false);
  });

  test("not a cue of two key words matched by key words alone", () => {
    expect(
      echoes("I have been thinking a lot about the Q3 bottleneck across our backend team.", [
        "Ask their Q3 bottleneck",
      ]),
    ).toBe(false);
  });
});
