import { describe, expect, test } from "vitest";
import { TIM_BRIEF } from "../testing";
import { commitmentsOf, type DebriefDraft, type DebriefInput, debriefByRules } from "./draft";

const INPUT: DebriefInput = {
  goal: "an internship",
  wearer: null,
  brief: TIM_BRIEF,
  playbook: [],
  turns: [
    { speaker: "me", text: "Hi Tim, I'm Om. I build StudyLoop." },
    { speaker: "them", text: "Nice. Send me the TestFlight link. I'll pass it to the team." },
    { speaker: "me", text: "Thanks! I will send it tonight, with the usage numbers." },
    { speaker: "unknown", text: "I'll be right back." },
  ],
  cues: [],
  minutes: 4,
};

describe("debriefByRules", () => {
  test("writes an unclear recap with the person, the length, the goal, and the spoken commitments", () => {
    expect(debriefByRules(INPUT)).toEqual<DebriefDraft>({
      outcome: "unclear",
      recap: "Talked with Tim Cook for 4 minutes about an internship.",
      wentWell: [],
      improve: [],
      commitments: [
        { owner: "them", text: "I'll pass it to the team." },
        { owner: "me", text: "I will send it tonight, with the usage numbers." },
      ],
      nextStep: "I will send it tonight, with the usage numbers.",
      lessons: [],
    });
  });

  test("with no brief, no goal, and one minute it says so", () => {
    expect(
      debriefByRules({ ...INPUT, brief: null, goal: "", minutes: 1, turns: [] }),
    ).toEqual<DebriefDraft>({
      outcome: "unclear",
      recap: "Talked with them for 1 minute about no stated goal.",
      wentWell: [],
      improve: [],
      commitments: [],
      nextStep: "",
      lessons: [],
    });
  });

  test("the next step is empty when only they committed", () => {
    expect(
      debriefByRules({ ...INPUT, turns: [{ speaker: "them", text: "Let me send you a form." }] })
        .nextStep,
    ).toBe("");
  });
});

describe("commitmentsOf", () => {
  test("matches each phrase, curly apostrophes too, and skips turns without one", () => {
    expect(
      commitmentsOf([
        { speaker: "me", text: "I can send the deck." },
        { speaker: "them", text: "Let me send you the form" },
        { speaker: "me", text: "I\u2019ll follow up Friday." },
        { speaker: "them", text: "Sounds good. Illustrate it?" },
        { speaker: "me", text: "We will see." },
      ]),
    ).toEqual([
      { owner: "me", text: "I can send the deck." },
      { owner: "them", text: "Let me send you the form" },
      { owner: "me", text: "I'll follow up Friday." },
    ]);
  });

  test("cuts each commitment to 90 characters and keeps at most five", () => {
    const long = `I'll ${"really ".repeat(20)}send it.`;
    const commitments = commitmentsOf(
      Array.from({ length: 7 }, (_, index) => ({
        speaker: "me" as const,
        text: index === 0 ? long : `I will do thing ${index}.`,
      })),
    );
    expect(commitments.map((commitment) => commitment.text)).toEqual([
      "I'll really really really really really really really really really really really...",
      "I will do thing 1.",
      "I will do thing 2.",
      "I will do thing 3.",
      "I will do thing 4.",
    ]);
  });
});
