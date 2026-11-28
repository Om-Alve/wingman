import { describe, expect, test } from "vitest";
import { TIM_BRIEF_INPUT, TIM_POST } from "../testing";
import {
  type BriefDraft,
  keepIfAsked,
  lensLineCount,
  prepareAnswersByRules,
  writeBriefByRules,
} from "./draft";

const SAID = {
  opener: "Hi Satya, I'm Om. I build agent replay tools at TurboML.",
  ask: "Could I intern on your inference team next summer?",
};
const QUESTION = "Who uses it today?";
const ANSWER = "Three teams run it in CI. Which team would you pilot it with?";
const CUE = "Cite three CI teams";

describe("lensLineCount", () => {
  test.each([
    ["", 0],
    ["Fair question. What would you need to see from me first?", 1],
    ["I have weekly users, not retention yet. Which number would you want to see?", 2],
    [
      "I would rather show you than tell you. My interpretability notes cover speculative decoding methods.",
      3,
    ],
    ["x".repeat(57), 2],
  ])("%j needs %i lines of 56", (text, lines) => {
    expect(lensLineCount(text)).toBe(lines);
  });
});

describe("prepareAnswersByRules", () => {
  test("with a goal and a profile it prepares a concession and the profile's first sentence", () => {
    expect(prepareAnswersByRules(TIM_BRIEF_INPUT)).toEqual([
      { question: "Why should I help you?", answer: "Ask what they need first" },
      { question: "Tell me about yourself.", answer: "Student who writes Swift." },
    ]);
  });

  test("with no goal only the profile item is left, and with no profile either nothing is", () => {
    expect([
      prepareAnswersByRules({ ...TIM_BRIEF_INPUT, goal: "" }),
      prepareAnswersByRules({ ...TIM_BRIEF_INPUT, goal: "", profile: null }),
    ]).toEqual([
      [{ question: "Tell me about yourself.", answer: "Student who writes Swift." }],
      [],
    ]);
  });
});

describe("keepIfAsked", () => {
  test("a question of 53 characters is kept and one of 54 is dropped, not cut", () => {
    const question = "Why would a team of three ever beat Microsoft at this";
    expect(question.length).toBe(53);
    expect(
      keepIfAsked(
        [
          { question, answer: CUE },
          { question: `${question}?`, answer: "Admit gap, offer to learn" },
        ],
        SAID,
      ),
    ).toEqual([{ question, answer: CUE }]);
  });

  test("an answer written as sentences is cut to a memory cue", () => {
    expect(keepIfAsked([{ question: QUESTION, answer: ANSWER }], SAID)).toEqual([
      { question: QUESTION, answer: "Three teams run in CI" },
    ]);
  });

  test("an empty question or answer is dropped", () => {
    expect(
      keepIfAsked(
        [
          { question: "  ", answer: CUE },
          { question: QUESTION, answer: " \n " },
          { question: '""', answer: CUE },
        ],
        SAID,
      ),
    ).toEqual([]);
  });

  test("a question asked again, in any case or punctuation, is dropped and the first kept", () => {
    expect(
      keepIfAsked(
        [
          { question: QUESTION, answer: CUE },
          { question: "who uses it today", answer: "Admit no users yet" },
          { question: "Who uses it, today?!", answer: "Name the three teams" },
        ],
        SAID,
      ),
    ).toEqual([{ question: QUESTION, answer: CUE }]);
  });

  const NAMES = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike";
  const bank = (questions: readonly string[]) =>
    questions.map((question, at) => ({ question, answer: `Cite ${NAMES.split(" ")[at]}` }));

  test("the bank stops at twelve", () => {
    const questions = Array.from({ length: 13 }, (_, at) => `Question ${at + 1}?`);
    expect(keepIfAsked(bank(questions), SAID).map((item) => item.question)).toEqual(
      questions.slice(0, 12),
    );
  });

  test("a dropped item makes room for the next, still up to twelve", () => {
    const questions = Array.from({ length: 13 }, (_, at) => (at === 1 ? "" : `Q${at + 1}?`));
    expect(keepIfAsked(bank(questions), SAID).map((item) => item.question)).toEqual(
      questions.filter((question) => question !== ""),
    );
  });

  test("an answer the live repeat rule would drop after the opener or the ask is dropped", () => {
    expect(
      keepIfAsked(
        [
          { question: "Opener again?", answer: "Mention TurboML agent replay tools" },
          { question: "Half?", answer: "Cite agent tools, voice" },
          { question: "Ask again?", answer: "Intern on inference team next summer" },
          { question: "One shared word?", answer: "Cite agent eval wins, latency" },
        ],
        SAID,
      ),
    ).toEqual([{ question: "One shared word?", answer: "Cite agent eval wins, latency" }]);
  });

  test("an answer that says again what an earlier answer in the bank said is dropped", () => {
    expect(
      keepIfAsked(
        [
          { question: "How fast is it?", answer: "Cite 40ms p95 proof" },
          { question: "Is it fast under load?", answer: "Mention 40ms p95 latency" },
          { question: "Have you shipped it?", answer: "Admit gap, offer to learn" },
        ],
        SAID,
      ),
    ).toEqual([
      { question: "How fast is it?", answer: "Cite 40ms p95 proof" },
      { question: "Have you shipped it?", answer: "Admit gap, offer to learn" },
    ]);
  });

  test("an empty ask is never matched, and text is reduced to flat ASCII", () => {
    expect(
      keepIfAsked(
        [
          {
            question: "  \u201cWhy you?\u201d ",
            answer: "Because I\u2019ve\n built it \u2014 twice.",
          },
        ],
        { opener: "Hi.", ask: "" },
      ),
    ).toEqual([{ question: "Why you?", answer: "Because I've built it - twice." }]);
  });
});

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

  test("hook text is the first sentence cut to 95 characters, and at most 4 hooks", () => {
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
    expect(draft.hooks.map((hook) => hook.text.length)).toEqual([92, 55, 55, 55]);
    expect(draft.hooks[0]?.text).toBe(
      "The Swift Student Challenge winners shipped real apps The Swift Student Challenge winners...",
    );
  });
});
