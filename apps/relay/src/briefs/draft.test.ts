import { BRIEF_SLOTS } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { TIM_BRIEF_INPUT, TIM_POST, TIM_PROFILE_FINDING } from "../testing";
import {
  type BriefDraft,
  keepIfAsked,
  prepareAnswersByRules,
  requiredSlotLine,
  slotLine,
  writeBriefByRules,
} from "./draft";

const SAID = {
  opener: "Hi Satya, I'm Om. I build agent replay tools at TurboML.",
  ask: "Could I intern on your inference team next summer?",
};
const QUESTION = "Who uses it today?";
const ANSWER = "Three teams run it in CI. Which team would you pilot it with?";
const CUE = "Cite three CI teams";

describe("slotLine", () => {
  const ANGLE =
    "You write notes on speculative decoding, LLM inference work that fits an AI engineer internship at Cloudflare.";
  const RUN_ON = "You write notes on speculative decoding and other inference work ".repeat(2);

  test("a line that fits its slot is kept whole, on one line and without wrapping quotes", () => {
    expect(slotLine('  "You built StudyLoop;\n\nhe wants builders" ', BRIEF_SLOTS.angle)).toBe(
      "You built StudyLoop; he wants builders",
    );
  });

  test("a line too long for its two lens lines is cut back to its clause, with no ellipsis", () => {
    expect(slotLine(ANGLE, BRIEF_SLOTS.angle)).toBe("You write notes on speculative decoding");
  });

  test("a line with no sentence or clause that fits is empty, so a list drops it", () => {
    expect(slotLine(RUN_ON, BRIEF_SLOTS.angle)).toBe("");
  });

  test("a required line with no sentence or clause that fits keeps the words the lens has room for", () => {
    expect(requiredSlotLine(ANGLE, BRIEF_SLOTS.angle)).toBe(
      "You write notes on speculative decoding",
    );
    expect(requiredSlotLine(RUN_ON, BRIEF_SLOTS.headline)).toBe(
      "You write notes on speculative decoding and other inference work You write notes on speculative decoding",
    );
    expect(requiredSlotLine("  ", BRIEF_SLOTS.headline)).toBe("");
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
      beliefs: [],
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
      beliefs: [],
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

  test("a first sentence too long for the lens is cut back to its clause, one with no clause is no hook, and at most 4 hooks", () => {
    const winners = "The Swift Student Challenge winners shipped real apps";
    const clause = {
      ...TIM_POST,
      text: `${winners}, ${winners} ${winners} today. Second sentence.`,
    };
    const none = { ...TIM_POST, text: `${winners} ${winners} ${winners} today. Second sentence.` };
    const draft = writeBriefByRules({
      ...TIM_BRIEF_INPUT,
      posts: [clause, none, TIM_POST, TIM_POST, TIM_POST, TIM_POST],
      social: [],
      web: [],
    });
    expect(draft.hooks.map((hook) => hook.text)).toEqual([
      winners,
      "Congratulations to the Swift Student Challenge winners.",
      "Congratulations to the Swift Student Challenge winners.",
      "Congratulations to the Swift Student Challenge winners.",
    ]);
  });

  test("no line the rules write ends in an ellipsis: a long ask is left out and a long lesson is dropped whole", () => {
    const sentence = `Built ${"a tool that many teams use ".repeat(6)}every day.`;
    const draft = writeBriefByRules({
      ...TIM_BRIEF_INPUT,
      goal: "word ".repeat(30).trim(),
      profile: { name: "Demo User", summary: `${sentence} Ships weekly, and writes Swift.` },
      playbook: [
        `Nov 26 (Tim Cook): ${"Lead with something you built ".repeat(5)}`,
        "Bring numbers.",
      ],
      personFinding: {
        ...TIM_PROFILE_FINDING,
        headline: `Chief executive of Apple, ${"and a board member at several companies ".repeat(4)}`,
      },
    });
    expect(JSON.stringify(draft)).not.toContain("...");
    expect(draft).toMatchObject({
      person: { headline: "Chief executive of Apple" },
      angle: ["You: Ships weekly, and writes Swift."],
      ask: "",
      lessons: ["Bring numbers."],
    });
  });

  test("a lesson is measured without the date and name the lens leaves off", () => {
    const lesson = `${"Bring numbers and a demo ".repeat(4)}now.`;
    expect(lesson.length).toBe(104);
    const line = `Nov 26 ([test] Satya Nadella): ${lesson}`;
    expect(writeBriefByRules({ ...TIM_BRIEF_INPUT, playbook: [line] }).lessons).toEqual([line]);
  });
});
