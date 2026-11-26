import { describe, expect, test } from "vitest";
import { TIM_BRIEF_INPUT, TIM_POST } from "../testing";
import { type BriefDraft, writeBriefByRules } from "./draft";

describe("writeBriefByRules", () => {
  test("a full input yields hooks newest first, the record, the profile angle, and the goal", () => {
    expect(writeBriefByRules(TIM_BRIEF_INPUT)).toEqual<BriefDraft>({
      person: { name: "Tim Cook", company: "Apple", headline: "CEO of Apple" },
      hooks: [
        { text: "Our interns asked the hardest questions!", source: "X, Nov 21" },
        {
          text: "Congratulations to the Swift Student Challenge winners.",
          source: "LinkedIn, Nov 18",
        },
        {
          text: "Students in Detroit showed me apps for their neighborhoods.",
          source: "LinkedIn, Nov 4",
        },
        {
          text: "Cook said shipping matters more than a perfect resume.",
          source: "Interview, Oct 2",
        },
      ],
      history: ['Email Oct 1: "Thanks for the note"', "Met at WWDC"],
      angle: ["You: Student who writes Swift.", "You: Built StudyLoop with 1,200 weekly users."],
      opener: "Hi Tim, I'm Demo. I saw our interns asked the hardest questions.",
      ask: "Could we talk about an internship?",
      avoid: [],
      lessons: ["Lead with something you built.", "Ask one specific question first."],
    });
  });

  test("with no profile the angle asks for one and the opener greets without a name", () => {
    const draft = writeBriefByRules({ ...TIM_BRIEF_INPUT, profile: null });
    expect([draft.angle, draft.opener]).toEqual([
      ["Add your profile in Notion for a tailored angle"],
      "Hi Tim, nice to meet you. I saw our interns asked the hardest questions.",
    ]);
  });

  test("with no findings, no record, no goal, and no playbook it is a bare greeting", () => {
    expect(
      writeBriefByRules({
        ...TIM_BRIEF_INPUT,
        goal: "",
        playbook: [],
        record: null,
        personFinding: null,
        posts: [],
        web: [],
        social: [],
      }),
    ).toEqual<BriefDraft>({
      person: { name: "Tim Cook", company: "Apple", headline: "Tim Cook at Apple" },
      hooks: [],
      history: [],
      angle: ["You: Student who writes Swift.", "You: Built StudyLoop with 1,200 weekly users."],
      opener: "Hi Tim, I'm Demo.",
      ask: "",
      avoid: [],
      lessons: [],
    });
  });

  test("without a company or a person finding the headline is the name", () => {
    const draft = writeBriefByRules({ ...TIM_BRIEF_INPUT, company: "", personFinding: null });
    expect(draft.person).toEqual({ name: "Tim Cook", company: "", headline: "Tim Cook" });
  });

  test("hook text is the first sentence cut to 110 characters, and at most 4 hooks", () => {
    const long = {
      ...TIM_POST,
      text: `${"The Swift Student Challenge winners shipped real apps ".repeat(3)}today. Second sentence.`,
    };
    const draft = writeBriefByRules({
      ...TIM_BRIEF_INPUT,
      posts: [long, TIM_POST, TIM_POST, TIM_POST],
      social: [],
      web: [],
    });
    expect(draft.hooks.map((hook) => hook.text.length)).toEqual([110, 55, 55, 55]);
    expect(draft.hooks[0]?.text).toBe(
      "The Swift Student Challenge winners shipped real apps The Swift Student Challenge winners shipped real apps...",
    );
  });
});
