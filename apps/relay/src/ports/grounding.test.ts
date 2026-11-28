import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createDecisionGrounding,
  GROUNDING_CONCURRENCY,
  GROUNDING_WORDING,
  keepSupported,
} from "./grounding";

const PROFILE = {
  name: "Om Alve",
  summary: "AI Engineer at TurboML.\nSkills\n- Infrastructure and Kubernetes.",
};

const SUPPORTED = { question: "What do you do?", answer: "I'm an AI Engineer at TurboML." };
const GOAL = "an internship on the inference team";
const PROMOTED = {
  question: "Do you run infrastructure?",
  answer: "At TurboML I run our Kubernetes infrastructure.",
};

const noul = (value: number) =>
  new Response(
    JSON.stringify({ answers: { supported: { type: "noul", noul: value } }, usage: {} }),
    { status: 200 },
  );

function groundingWith(
  supportOf: (answer: string, signal: AbortSignal) => Response | Promise<Response>,
) {
  const bodies: unknown[] = [];
  const grounding = createDecisionGrounding({
    baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1/",
    apiKey: "decision-test-key",
    model: "Decision-1.1",
    threshold: 0.5,
    timeoutMs: 1_000,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push({ url, headers: init.headers, body });
      return supportOf(body.state.wearer_answer, init.signal ?? new AbortController().signal);
    },
  });
  return { grounding, bodies };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("keepSupported", () => {
  test("keeps an answer at the threshold exactly and drops one just below it", () => {
    expect(keepSupported([SUPPORTED, PROMOTED], [0.5, 0.49], 0.5)).toEqual([SUPPORTED]);
  });

  test("keeps an answer whose check failed", () => {
    expect(keepSupported([SUPPORTED, PROMOTED], [0.9, null], 0.5)).toEqual([SUPPORTED, PROMOTED]);
  });
});

describe("decision grounding", () => {
  test("asks one question per answer with the profile, the goal, and the answer as state", async () => {
    const { grounding, bodies } = groundingWith(() => noul(0.9));
    await grounding.supported(PROFILE, GOAL, [SUPPORTED]);
    expect(bodies).toEqual([
      {
        url: "https://res.example.services.ai.azure.com/providers/microsoft/v1/systemone",
        headers: { "Content-Type": "application/json", "api-key": "decision-test-key" },
        body: {
          model: "Decision-1.1",
          state: {
            wearer_profile:
              "Om Alve.\nAI Engineer at TurboML.\nSkills\n- Infrastructure and Kubernetes.",
            wearer_goal: GOAL,
            question_asked: "What do you do?",
            wearer_answer: "I'm an AI Engineer at TurboML.",
          },
          questions: {
            supported: {
              type: "noul",
              instructions: GROUNDING_WORDING.instructions,
              criteria: GROUNDING_WORDING.criteria,
            },
          },
        },
      },
    ]);
  });

  test("drops the answer the model does not support and keeps the rest in order", async () => {
    const { grounding } = groundingWith((answer) => noul(answer === PROMOTED.answer ? 0.2 : 0.8));
    expect(await grounding.supported(PROFILE, GOAL, [PROMOTED, SUPPORTED])).toEqual([SUPPORTED]);
  });

  test("an answer at the threshold is kept and one just below is dropped", async () => {
    const { grounding } = groundingWith((answer) => noul(answer === PROMOTED.answer ? 0.499 : 0.5));
    expect(await grounding.supported(PROFILE, GOAL, [SUPPORTED, PROMOTED])).toEqual([SUPPORTED]);
  });

  test("with no profile and no goal the state says so", async () => {
    const { grounding, bodies } = groundingWith(() => noul(0.1));
    expect(await grounding.supported(null, "", [SUPPORTED])).toEqual([]);
    expect(bodies).toMatchObject([
      { body: { state: { wearer_profile: "(none)", wearer_goal: "(none stated)" } } },
    ]);
  });

  test("a bank of twelve is checked four at a time, and kept in its own order", async () => {
    const bank = Array.from({ length: 12 }, (_, at) => ({
      question: `Question ${at}?`,
      answer: `Cite proof ${at}`,
    }));
    let running = 0;
    let most = 0;
    const { grounding, bodies } = groundingWith(async (answer) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, answer.endsWith("0") ? 5 : 1));
      running -= 1;
      return noul(answer.endsWith("3") ? 0.1 : 0.9);
    });
    const kept = await grounding.supported(PROFILE, GOAL, bank);
    expect([GROUNDING_CONCURRENCY, most, bodies.length]).toEqual([4, 4, 12]);
    expect(kept).toEqual(bank.filter((_, at) => at !== 3));
  });

  test("an answer whose check fails or times out is kept, with a warning", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { grounding } = groundingWith((answer, signal) =>
      answer === PROMOTED.answer
        ? new Response("{}", { status: 500 })
        : new Promise<Response>((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("aborted"))),
          ),
    );
    const done = grounding.supported(PROFILE, GOAL, [SUPPORTED, PROMOTED]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await done).toEqual([SUPPORTED, PROMOTED]);
    expect(warn.mock.calls).toEqual([
      ["[relay] grounding Decision-1.1 failed: HTTP 500"],
      ["[relay] grounding Decision-1.1 failed: timed out after 1000 ms"],
    ]);
  });

  test("warm opens four parallel connections with GET of the base URL and ignores errors", async () => {
    const calls: Array<{ url: string; method: string | undefined }> = [];
    const grounding = createDecisionGrounding({
      baseUrl: "https://res.example.services.ai.azure.com/providers/microsoft/v1/",
      apiKey: "decision-test-key",
      model: "Decision-1.1",
      fetchImpl: async (url, init) => {
        calls.push({ url, method: init.method });
        throw new TypeError("fetch failed");
      },
    });
    grounding.warm();
    await vi.waitFor(() => expect(calls).toHaveLength(GROUNDING_CONCURRENCY));
    expect(calls).toEqual(
      Array.from({ length: GROUNDING_CONCURRENCY }, () => ({
        url: "https://res.example.services.ai.azure.com/providers/microsoft/v1/",
        method: "GET",
      })),
    );
  });
});
