import { afterEach, describe, expect, test, vi } from "vitest";
import type { DeciderInput, MatchInput } from "./decider";
import { createMicrosoftDecider, DECISION_WORDING } from "./decider-microsoft";

type Captured = { url: string; init: RequestInit };

const INPUT: DeciderInput = {
  wearer: { name: "Om Alve", summary: "Built StudyLoop, an iOS planner with 1,200 weekly users." },
  goal: "an internship",
  other: { name: "Tim Cook", role: "CEO", company: "Apple" },
  turns: [
    { speaker: "me", text: "Tim, I built StudyLoop." },
    { speaker: "them", text: "Nice. How many people use it?" },
    { speaker: "unknown", text: "About twelve hundred a week." },
  ],
  latest: "Why should we take a student who has never worked at scale?",
  shown: ["SAY: StudyLoop has 1,200 weekly users."],
  ask: "Could I apply for an internship next summer?",
};

const GOOD_ANSWER = {
  model: "microsoft-decision-1.1",
  answers: {
    speaker: {
      type: "choice",
      choice: "other",
      confidence: 0.94,
      probabilities: { wearer: 0.03, other: 0.97 },
    },
    kind: {
      type: "choice",
      choice: "objection",
      confidence: 0.6,
      probabilities: {
        question_to_wearer: 0.2,
        objection: 0.8,
        opening_for_the_ask: 0,
        statement: 0,
        closing: 0,
      },
    },
    needs_line: { type: "noul", noul: 0.91 },
    turned_against: { type: "noul", noul: 0.12 },
    ask_made: { type: "noul", noul: 0.07 },
  },
  usage: { input_tokens: 412, output_tokens: 3 },
};

function deciderWith(answer: (init: RequestInit) => Promise<Response>) {
  const calls: Captured[] = [];
  const decider = createMicrosoftDecider({
    baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1/",
    apiKey: "decision-test-key",
    model: "Decision-1.1",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return answer(init);
    },
  });
  return { decider, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Microsoft decider", () => {
  test("posts the state and five questions to systemone with the api-key header", async () => {
    const { decider, calls } = deciderWith(async () => json(GOOD_ANSWER));
    await decider.decide(INPUT);

    expect(calls.map(({ url, init }) => [url, init.method, init.headers])).toEqual([
      [
        "https://res.example.services.ai.azure.com/providers/microsoft/v1/systemone",
        "POST",
        { "Content-Type": "application/json", "api-key": "decision-test-key" },
      ],
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "Decision-1.1",
      state: {
        wearer: "Om Alve. Built StudyLoop, an iOS planner with 1,200 weekly users.",
        wearer_goal: "an internship",
        other_person: "Tim Cook, CEO at Apple",
        conversation_so_far: [
          "wearer: Tim, I built StudyLoop.",
          "other: Nice. How many people use it?",
          "someone: About twelve hundred a week.",
        ],
        lines_shown_to_wearer: ["SAY: StudyLoop has 1,200 weekly users."],
        latest_turn: "Why should we take a student who has never worked at scale?",
      },
      questions: {
        speaker: {
          type: "choice",
          instructions: DECISION_WORDING.speaker.instructions,
          criteria: {
            wearer:
              "The wearer said it. It fits their background or goal, answers what the other person just said, or asks the other person to repeat or explain something.",
            other:
              "The other person said it. It fits their role, or asks about or reacts to the wearer.",
          },
        },
        kind: {
          type: "choice",
          instructions: DECISION_WORDING.kind.instructions,
          criteria: {
            objection:
              "The other person doubts, challenges, or pushes back on the wearer, even when it is phrased as a question",
            question_to_wearer:
              "The other person asks the wearer for information, with no doubt or challenge in it",
            opening_for_the_ask:
              "The other person invites the wearer to say what they want or offers help",
            statement:
              "The other person shares information or small talk that needs no particular reply",
            closing: "The other person is ending the conversation",
          },
        },
        needs_line: {
          type: "noul",
          instructions: DECISION_WORDING.needsLine.instructions,
          criteria: {
            true: "A hard question about the wearer's experience, evidence, or fit; an objection or doubt; a clear opening to make the ask; or a referral, contact name, or concrete next step the wearer should confirm or act on",
            false:
              "Small talk, an easy question, routine scheduling, plain agreement, or the end of the conversation",
          },
        },
        turned_against: {
          type: "noul",
          instructions:
            "Assume the other person said latest_turn. Has the conversation just turned against the wearer?",
          criteria: {
            true: "The other person dismisses the wearer, loses patience, or has caught the wearer's last answer as weak, vague, or wrong",
            false:
              "A friendly or neutral turn, a fair question, a first doubt about the idea, or a polite close",
          },
        },
        ask_made: {
          type: "noul",
          instructions: [
            'The wearer came to ask the other person for this: "Could I apply for an internship next summer?". Has the wearer already asked for it, in any words, at any point so far?',
            "What the wearer has said so far, oldest first:",
            "- Tim, I built StudyLoop.",
          ].join("\n"),
        },
      },
    });
  });

  test("with no ask the goal stands in, and a wearer who has said nothing is shown as such", async () => {
    const { decider, calls } = deciderWith(async () => json(GOOD_ANSWER));
    await decider.decide({ ...INPUT, ask: "", turns: [] });
    expect(JSON.parse(String(calls[0]?.init.body)).questions.ask_made.instructions).toBe(
      [
        'The wearer came to ask the other person for this: "an internship". Has the wearer already asked for it, in any words, at any point so far?',
        "What the wearer has said so far, oldest first:",
        "(nothing yet)",
      ].join("\n"),
    );
  });

  test("options go out in the tuned order, since their order moves the answers", async () => {
    const { decider, calls } = deciderWith(async () => json(GOOD_ANSWER));
    await decider.decide(INPUT);
    const { questions } = JSON.parse(String(calls[0]?.init.body));
    expect(Object.keys(questions.speaker.criteria)).toEqual(["wearer", "other"]);
    expect(Object.keys(questions.kind.criteria)).toEqual([
      "objection",
      "question_to_wearer",
      "opening_for_the_ask",
      "statement",
      "closing",
    ]);
  });

  test("a good answer becomes one decision, with the chosen side's probability", async () => {
    const { decider } = deciderWith(async () => json(GOOD_ANSWER));
    expect(await decider.decide(INPUT)).toEqual({
      speaker: "them",
      speakerProbability: 0.97,
      kind: "objection",
      needsLine: 0.91,
      turnedAgainst: 0.12,
      askMade: 0.07,
    });
  });

  test("the state keeps the last six turns and three shown lines, and says what is missing", async () => {
    const { decider, calls } = deciderWith(async () => json(GOOD_ANSWER));
    await decider.decide({
      wearer: null,
      goal: "",
      other: null,
      turns: Array.from({ length: 9 }, (_, n) => ({ speaker: "unknown", text: `turn ${n}` })),
      latest: "Hello?",
      shown: ["one", "two", "three", "four"],
      ask: "",
    });
    expect(JSON.parse(String(calls[0]?.init.body)).state).toEqual({
      wearer: "unknown",
      wearer_goal: "(none stated)",
      other_person: "unknown",
      conversation_so_far: [3, 4, 5, 6, 7, 8].map((n) => `someone: turn ${n}`),
      lines_shown_to_wearer: ["two", "three", "four"],
      latest_turn: "Hello?",
    });
  });

  test.each<[string, () => Promise<Response>, string]>([
    ["a 429", async () => json({ error: { code: "429" } }, 429), "HTTP 429"],
    [
      "an answer missing a question",
      async () => json({ answers: { speaker: GOOD_ANSWER.answers.speaker } }),
      "response failed the schema",
    ],
    [
      "an answer that names an option it was not given",
      async () =>
        json({
          answers: {
            ...GOOD_ANSWER.answers,
            kind: { type: "choice", choice: "insult", probabilities: { insult: 1 } },
          },
        }),
      "answer names an unknown option",
    ],
    ["a body that is not JSON", async () => new Response("<html>"), "request failed: SyntaxError"],
  ])("%s is no decision and one warning without turn text", async (_label, answer, reason) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { decider } = deciderWith(answer);
    expect(await decider.decide(INPUT)).toBeNull();
    expect(warned.mock.calls).toEqual([[`[relay] decider Decision-1.1 failed: ${reason}`]]);
  });

  test("warm opens two parallel connections with GET of the base URL and ignores how they end", async () => {
    const { decider, calls } = deciderWith(async () => {
      throw new TypeError("fetch failed");
    });
    decider.warm();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map(({ url, init }) => [url, init])).toEqual([
      ["https://res.example.services.ai.azure.com/providers/microsoft/v1/", { method: "GET" }],
      ["https://res.example.services.ai.azure.com/providers/microsoft/v1/", { method: "GET" }],
    ]);
  });

  test("a request that outlasts 1,200 ms is aborted, is no decision, and warms a replacement socket", async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { decider, calls } = deciderWith((init) => {
      if (init.method === "GET") return Promise.resolve(new Response("ok"));
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    });
    const decided = decider.decide(INPUT);
    await vi.advanceTimersByTimeAsync(1_199);
    expect(warned).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(await decided).toBeNull();
    expect(warned.mock.calls).toEqual([
      ["[relay] decider Decision-1.1 failed: timed out after 1200 ms"],
    ]);
    expect(calls.map(({ url, init }) => [url, init.method])).toEqual([
      ["https://res.example.services.ai.azure.com/providers/microsoft/v1/systemone", "POST"],
      ["https://res.example.services.ai.azure.com/providers/microsoft/v1/", "GET"],
    ]);
  });

  test("a transport failure warms a replacement socket, while HTTP and JSON errors do not", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const transport = deciderWith(async (init) => {
      if (init.method === "GET") return new Response("ok");
      throw new TypeError("fetch failed");
    });
    expect(await transport.decider.decide(INPUT)).toBeNull();
    expect(transport.calls.map(({ init }) => init.method)).toEqual(["POST", "GET"]);

    const httpError = deciderWith(async () => json({ error: "rate limit" }, 429));
    expect(await httpError.decider.decide(INPUT)).toBeNull();
    expect(httpError.calls.map(({ init }) => init.method)).toEqual(["POST"]);

    const badJson = deciderWith(async () => new Response("<html>"));
    expect(await badJson.decider.decide(INPUT)).toBeNull();
    expect(badJson.calls.map(({ init }) => init.method)).toEqual(["POST"]);
  });
});

const MATCH_INPUT: MatchInput = {
  turns: [
    { speaker: "me", text: "Tim, I built StudyLoop." },
    { speaker: "them", text: "Nice." },
  ],
  latest: "Have you ever shipped something people use every day?",
  prepared: [
    { question: "Have you shipped at scale?", answer: "Cite 1,200 weekly users" },
    { question: "Why Apple?", answer: "Mention Swift every day" },
  ],
};

const matchAnswer = (choice: string, probabilities: Record<string, number>) => ({
  model: "microsoft-decision-1.1",
  answers: { asks: { type: "choice", choice, confidence: 0.9, probabilities } },
});

describe("Microsoft matcher", () => {
  test("posts one choice question: each prepared question in its own words with its answer, then none", async () => {
    const { decider, calls } = deciderWith(async () =>
      json(matchAnswer("none", { question_1: 0.1, question_2: 0, none: 0.9 })),
    );
    await decider.match(MATCH_INPUT);
    expect(calls.map(({ url, init }) => [url, init.method, init.headers])).toEqual([
      [
        "https://res.example.services.ai.azure.com/providers/microsoft/v1/systemone",
        "POST",
        { "Content-Type": "application/json", "api-key": "decision-test-key" },
      ],
    ]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      model: "Decision-1.1",
      state: {
        conversation_so_far: ["wearer: Tim, I built StudyLoop.", "other: Nice."],
        latest_turn: "Have you ever shipped something people use every day?",
      },
      questions: {
        asks: {
          type: "choice",
          instructions:
            "Before this conversation the wearer prepared answers to questions the other person might ask. Which of the prepared questions does latest_turn ask, in any words?",
          criteria: {
            question_1: "Have you shipped at scale? (prepared answer: Cite 1,200 weekly users)",
            question_2: "Why Apple? (prepared answer: Mention Swift every day)",
            none: "latest_turn asks none of the prepared questions, or follows up on an answer the wearer already gave",
          },
        },
      },
    });
  });

  test("the state keeps the last four turns", async () => {
    const { decider, calls } = deciderWith(async () => json(matchAnswer("none", { none: 1 })));
    await decider.match({
      ...MATCH_INPUT,
      turns: Array.from({ length: 6 }, (_, n) => ({ speaker: "unknown", text: `turn ${n}` })),
    });
    expect(JSON.parse(String(calls[0]?.init.body)).state.conversation_so_far).toEqual(
      [2, 3, 4, 5].map((n) => `someone: turn ${n}`),
    );
  });

  test.each<[string, string, Record<string, number>, number[], number]>([
    ["a match", "question_1", { question_1: 0.86, question_2: 0.04, none: 0.1 }, [0.86, 0.04], 0.1],
    ["none", "none", { question_1: 0.2, question_2: 0.05, none: 0.75 }, [0.2, 0.05], 0.75],
    ["an answer missing a question's probability", "none", { none: 1 }, [0, 0], 1],
    [
      "a split between two questions",
      "question_1",
      { question_1: 0.5, question_2: 0.45, none: 0.05 },
      [0.5, 0.45],
      0.05,
    ],
  ])(
    "%s becomes each question's probability, in order, and none's",
    async (_label, choice, odds, expected, none) => {
      const { decider } = deciderWith(async () => json(matchAnswer(choice, odds)));
      expect(await decider.match(MATCH_INPUT)).toEqual({
        probabilities: expected,
        noneProbability: none,
      });
    },
  );

  test("an answer missing none's probability leaves none what the questions do not take", async () => {
    const { decider } = deciderWith(async () =>
      json(matchAnswer("question_1", { question_1: 0.7, question_2: 0.2 })),
    );
    const match = await decider.match(MATCH_INPUT);
    expect(match?.probabilities).toEqual([0.7, 0.2]);
    expect(match?.noneProbability).toBeCloseTo(0.1, 10);
    const over = deciderWith(async () =>
      json(matchAnswer("question_1", { question_1: 0.7, question_2: 0.4 })),
    );
    expect((await over.decider.match(MATCH_INPUT))?.noneProbability).toBe(0);
  });

  test.each<[string, () => Promise<Response>, string]>([
    [
      "an answer with no asks question",
      async () => json(GOOD_ANSWER),
      "response failed the schema",
    ],
    [
      "an answer that names an option it was not given",
      async () => json(matchAnswer("question_3", { question_3: 1 })),
      "answer names an unknown option",
    ],
    ["a 500", async () => json({ error: "down" }, 500), "HTTP 500"],
  ])("%s is no match and one warning without turn text", async (_label, answer, reason) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { decider } = deciderWith(answer);
    expect(await decider.match(MATCH_INPUT)).toBeNull();
    expect(warned.mock.calls).toEqual([[`[relay] matcher Decision-1.1 failed: ${reason}`]]);
  });

  test("a match that outlasts 1,200 ms is aborted and is no match", async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { decider } = deciderWith(
      (init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const matched = decider.match(MATCH_INPUT);
    await vi.advanceTimersByTimeAsync(1_199);
    expect(warned).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(await matched).toBeNull();
    expect(warned.mock.calls).toEqual([
      ["[relay] matcher Decision-1.1 failed: timed out after 1200 ms"],
    ]);
  });
});
