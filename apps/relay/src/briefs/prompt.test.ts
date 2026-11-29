import { BRIEF_SLOTS, fitsSlot } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { TIM_BRIEF_INPUT } from "../testing";
import type { BriefDraft } from "./draft";
import { BRIEF_JSON_SCHEMA, readBriefAnswer } from "./prompt";

const ANSWER = {
  person: {
    name: "Tim Cook",
    company: "Apple",
    headline: "CEO of Apple since 2011",
    companyLine: "Apple designs phones, computers, and the software they run.",
  },
  hooks: [{ text: "Said interns asked the hardest questions", source: "X, Nov 21" }],
  beliefs: ["Believes privacy is a human right", "Bets on students who ship"],
  history: ['Email Oct 1: "Thanks for the note"'],
  angle: ["You built StudyLoop with 1,200 weekly users; he wants builders"],
  opener: "Tim, your intern post stuck with me. I built StudyLoop.",
  ask: "Could I apply for a software internship at Apple?",
  avoid: ["Do not lead with your resume"],
  lessons: ["Lead with something you built."],
};

// Longer than any slot, with no sentence or clause inside it to cut back to.
const RUN_ON = "and it has users who come back every week ".repeat(5).trim();
// The line the owner's brief showed with an ellipsis, as the model wrote it.
const OWNER_ANGLE =
  "You write notes on speculative decoding, LLM inference work that fits an AI engineer internship at Cloudflare.";

function read(answer: unknown): BriefDraft {
  const reading = readBriefAnswer(answer, TIM_BRIEF_INPUT, "the brief");
  if (!reading.ok) throw new Error(reading.reason);
  return reading.value;
}

describe("readBriefAnswer", () => {
  test("keeps the company line and the beliefs beside the headline and the hooks", () => {
    const draft = read(ANSWER);
    expect(draft.person).toEqual({
      name: "Tim Cook",
      company: "Apple",
      headline: "CEO of Apple since 2011",
      companyLine: "Apple designs phones, computers, and the software they run.",
    });
    expect(draft.beliefs).toEqual([
      "Believes privacy is a human right",
      "Bets on students who ship",
    ]);
  });

  test("a brief with no company line and no beliefs has neither, and at most two beliefs are kept", () => {
    const bare = read({
      ...ANSWER,
      person: { ...ANSWER.person, companyLine: "  " },
      beliefs: undefined,
    });
    expect(bare.person).not.toHaveProperty("companyLine");
    expect(bare.beliefs).toEqual([]);
    const { companyLine: _, ...person } = ANSWER.person;
    expect(read({ ...ANSWER, person }).person).not.toHaveProperty("companyLine");
    expect(read({ ...ANSWER, beliefs: ["One", " ", "Two", "Three"] }).beliefs).toEqual([
      "One",
      "Two",
    ]);
  });

  test("the answer's schema asks for the company line and the beliefs", () => {
    expect(BRIEF_JSON_SCHEMA.required).toContain("beliefs");
    expect(BRIEF_JSON_SCHEMA.properties).toMatchObject({
      person: {
        properties: { companyLine: { type: "string" } },
        required: ["name", "company", "headline", "companyLine"],
      },
      beliefs: { type: "array", items: { type: "string" } },
    });
  });

  test("an angle line too long for its two lens lines is cut back to its clause", () => {
    expect(fitsSlot(OWNER_ANGLE, BRIEF_SLOTS.angle)).toBe(false);
    expect(read({ ...ANSWER, angle: [OWNER_ANGLE, "You ship weekly."] }).angle).toEqual([
      "You write notes on speculative decoding",
      "You ship weekly.",
    ]);
  });

  test("a hook and a belief too long for the lens are cut back alike, to a sentence before a clause", () => {
    const long = `Wants interns who ship. Said so twice this year, ${RUN_ON}`;
    const draft = read({
      ...ANSWER,
      hooks: [{ text: long, source: "X, Nov 21" }],
      beliefs: [long, `Believes in builders, ${RUN_ON}`],
    });
    expect(draft.hooks).toEqual([{ text: "Wants interns who ship.", source: "X, Nov 21" }]);
    expect(draft.beliefs).toEqual(["Wants interns who ship.", "Believes in builders"]);
  });

  test("a list line too long for the lens with no sentence or clause to cut back to is dropped", () => {
    const draft = read({
      ...ANSWER,
      hooks: [{ text: RUN_ON, source: "X, Nov 21" }, ...ANSWER.hooks],
      beliefs: [RUN_ON, "Bets on students who ship"],
      history: [RUN_ON, "Met at WWDC"],
      angle: [RUN_ON],
      avoid: [RUN_ON],
    });
    expect(draft).toMatchObject({
      hooks: ANSWER.hooks,
      beliefs: ["Bets on students who ship"],
      history: ["Met at WWDC"],
      angle: [],
      avoid: [],
    });
  });

  test("an ask or a company line that cannot be cut back is left out, and a lesson is never cut", () => {
    const lesson = `Lead with something you built, ${RUN_ON}`;
    const draft = read({
      ...ANSWER,
      person: { ...ANSWER.person, companyLine: RUN_ON },
      ask: RUN_ON,
      lessons: [lesson],
    });
    expect(draft.person).not.toHaveProperty("companyLine");
    expect([draft.ask, draft.lessons]).toEqual(["", []]);
    expect(
      readBriefAnswer(
        { ...ANSWER, lessons: [lesson] },
        { ...TIM_BRIEF_INPUT, playbook: [lesson] },
        "the brief",
      ),
    ).toMatchObject({ value: { lessons: [] } });
    expect(read({ ...ANSWER, ask: `Could I apply for an internship, ${RUN_ON}?` }).ask).toBe(
      "Could I apply for an internship",
    );
  });

  test("the headline and the opener are never left out: one too long keeps its sentence, or the words that fit", () => {
    const draft = read({
      ...ANSWER,
      person: { ...ANSWER.person, headline: RUN_ON },
      opener: `Tim, your intern post stuck with me. I built StudyLoop ${RUN_ON}.`,
    });
    expect(draft.opener).toBe("Tim, your intern post stuck with me.");
    expect(draft.person.headline).toBe(
      "and it has users who come back every week and it has users who come back every week and it has users who come",
    );
    expect(fitsSlot(draft.person.headline, BRIEF_SLOTS.headline)).toBe(true);
  });

  test("no line of the brief ends in an ellipsis, however long the model wrote it: each is cut back to its clause", () => {
    const long = (lead: string) => `${lead} builders who ship, ${RUN_ON}. ${RUN_ON}`;
    const draft = read({
      person: {
        name: long("Tim"),
        company: long("Apple"),
        role: long("CEO"),
        headline: long("Leads"),
        companyLine: long("Apple hires"),
      },
      hooks: [{ text: long("Praised"), source: "X, Nov 21" }],
      beliefs: [long("Believes in"), RUN_ON],
      history: [long("Met")],
      angle: [long("You are among"), OWNER_ANGLE],
      opener: long("Tim, I hear you like"),
      ask: long("Could I join the"),
      avoid: [long("Do not mock")],
      lessons: ["Lead with something you built."],
    });
    expect(JSON.stringify(draft)).not.toContain("...");
    expect(draft).toEqual<BriefDraft>({
      person: {
        name: "Tim builders who ship",
        company: "Apple builders who ship",
        role: "CEO builders who ship",
        headline: "Leads builders who ship",
        companyLine: "Apple hires builders who ship",
      },
      hooks: [{ text: "Praised builders who ship", source: "X, Nov 21" }],
      beliefs: ["Believes in builders who ship"],
      history: ["Met builders who ship"],
      angle: ["You are among builders who ship", "You write notes on speculative decoding"],
      opener: "Tim, I hear you like builders who ship",
      ask: "Could I join the builders who ship",
      avoid: ["Do not mock builders who ship"],
      lessons: ["Lead with something you built."],
    });
  });
});
