import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { writeBriefByRules } from "../briefs/draft";
import { BRIEF_INSTRUCTIONS, BRIEF_JSON_SCHEMA, briefMessage } from "../briefs/prompt";
import { TIM_BRIEF, TIM_BRIEF_INPUT } from "../testing";
import type { CueInput } from "./cue";
import { createRuleBasedLlm } from "./llm";
import {
  createOpenAiCompatBrief,
  createOpenAiCompatCue,
  createOpenAiCompatCuePort,
  type OpenAiCompatDialect,
} from "./llm-openai";

type Captured = { url: string; init: RequestInit };

const INPUT: CueInput = {
  goal: "an internship",
  wearer: { name: "Om Alve", summary: "Built StudyLoop, an iOS planner with 1,200 weekly users." },
  brief: TIM_BRIEF,
  turns: Array.from({ length: 20 }, (_, n) => ({
    speaker: n % 2 === 0 ? ("me" as const) : ("them" as const),
    text: `turn number ${n}`,
    voice: n % 2,
  })),
  cues: [],
  avoid: [],
  voiceSays: null,
  trigger: "them_spoke",
};

function reply(content: string | null, status = 200): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );
}

// A streamed completion as the hosts send it: a chunk with no choice, the role, the text in
// pieces, the finish, and the end mark.
function streamed(content: string, status = 200): Response {
  const half = Math.ceil(content.length / 2);
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: "chatcmpl-1", choices: [{ index: 0, delta, finish_reason: finish }] })}`;
  const lines = [
    `data: ${JSON.stringify({ id: "", choices: [], prompt_filter_results: [] })}`,
    chunk({ role: "assistant", content: "" }),
    chunk({ content: content.slice(0, half) }),
    chunk({ content: content.slice(half) }),
    chunk({}, "stop"),
    "data: [DONE]",
  ];
  return new Response(`${lines.join("\n\n")}\n\n`, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function cueWith(
  answer: () => Promise<Response>,
  reasoningEffort = "none",
  dialect: OpenAiCompatDialect = "azure",
) {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  };
  const cue = createOpenAiCompatCue({
    dialect,
    baseUrl: "https://res.example.services.ai.azure.com/openai/v1/",
    apiKey: "test-api-key",
    model: "luna-hermes",
    reasoningEffort,
    fetchImpl,
  });
  return { cue, calls };
}

const MessagesSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string() })),
});

function body(call: Captured | undefined): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(JSON.parse(String(call?.init.body)));
}

function messages(call: Captured | undefined) {
  return MessagesSchema.parse(body(call)).messages;
}

function userMessage(call: Captured | undefined): string {
  return messages(call).find((message) => message.role === "user")?.content ?? "";
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OpenAI-compatible cue", () => {
  test("posts one chat completion with the api-key header, model, and token cap", async () => {
    const { cue, calls } = cueWith(async () => streamed("WHO: THEM\nSAY: I built StudyLoop."));
    expect(await cue(INPUT)).toEqual({
      who: "them",
      cue: { kind: "say", text: "I built StudyLoop." },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://res.example.services.ai.azure.com/openai/v1/chat/completions",
    );
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toEqual({
      "Content-Type": "application/json",
      "api-key": "test-api-key",
    });
    const sent = body(calls[0]);
    expect(Object.keys(sent)).toEqual([
      "model",
      "messages",
      "max_completion_tokens",
      "stream",
      "reasoning_effort",
    ]);
    expect(sent).toMatchObject({
      model: "luna-hermes",
      max_completion_tokens: 64,
      stream: true,
      reasoning_effort: "none",
    });
    expect(messages(calls[0]).map((message) => message.role)).toEqual(["system", "user"]);
  });

  test.each<[string, number]>([
    ["none", 64],
    ["low", 400],
    ["", 400],
  ])("reasoning effort %j caps the answer at %i tokens", async (effort, cap) => {
    const { cue, calls } = cueWith(async () => streamed("NONE"), effort);
    await cue(INPUT);
    expect(body(calls[0]).max_completion_tokens).toBe(cap);
  });

  test("Groq gets a bearer token and hidden reasoning, so no think text reaches the parser", async () => {
    const { cue, calls } = cueWith(
      async () => streamed("WHO: THEM\nASK: What did you ship?"),
      "none",
      "groq",
    );
    expect(await cue(INPUT)).toEqual({
      who: "them",
      cue: { kind: "ask", text: "What did you ship?" },
    });
    expect(calls[0]?.init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer test-api-key",
    });
    const sent = body(calls[0]);
    expect(Object.keys(sent)).toEqual([
      "model",
      "messages",
      "max_completion_tokens",
      "stream",
      "reasoning_effort",
      "reasoning_format",
    ]);
    expect(sent).toMatchObject({ reasoning_effort: "none", reasoning_format: "hidden" });
  });

  test("an empty reasoning effort leaves the parameter out", async () => {
    const { cue, calls } = cueWith(async () => streamed("NONE"), "");
    await cue(INPUT);
    expect(body(calls[0])).not.toHaveProperty("reasoning_effort");
  });

  test("the user message carries the profile and the last turn, and at most 12 turns", async () => {
    const { cue, calls } = cueWith(async () => streamed("NONE"));
    await cue(INPUT);
    const message = userMessage(calls[0]);

    expect(message).toContain("Built StudyLoop, an iOS planner with 1,200 weekly users.");
    expect(message.endsWith("Them: turn number 19")).toBe(true);
    const transcript = message.slice(message.indexOf("Transcript, newest last:"));
    expect(transcript.match(/turn number \d+/g)).toEqual(
      Array.from({ length: 12 }, (_, n) => `turn number ${n + 8}`),
    );
  });

  test("NONE is no cue and logs nothing, and the WHO line is kept", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { cue } = cueWith(async () => streamed("WHO: ME\nNONE"));
    expect(await cue(INPUT)).toEqual({ who: "me", cue: null });
    expect(warned).not.toHaveBeenCalled();
  });

  test("curly quotes and dashes come back as ASCII", async () => {
    const { cue } = cueWith(async () => streamed("SAY: \u201cIt\u2019s live \u2014 try it.\u201d"));
    expect(await cue(INPUT)).toEqual({
      who: "unsure",
      cue: { kind: "say", text: "It's live - try it." },
    });
  });

  test.each<[string, () => Promise<Response>, string]>([
    [
      "an HTTP error",
      async () => new Response('{"error":{"code":"429"}}', { status: 429 }),
      "HTTP 429",
    ],
    [
      "a garbage answer",
      async () => streamed("Maybe mention turn number 19?"),
      "unparseable answer",
    ],
    ["an empty answer", async () => streamed(""), "unparseable answer"],
    ["a body that fails the schema", async () => new Response("{}"), "response failed the schema"],
    [
      "a network failure",
      async () => {
        throw new TypeError("fetch failed");
      },
      "request failed: TypeError",
    ],
  ])("%s is no cue and one warning without transcript text", async (_label, answer, reason) => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { cue } = cueWith(answer);
    expect(await cue(INPUT)).toBeNull();
    expect(warned.mock.calls).toEqual([[`[relay] cue model luna-hermes failed: ${reason}`]]);
  });

  test("a stream whose chunk is not a completion chunk is no cue", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { cue } = cueWith(async () => new Response('data: {"error":"overloaded"}\n\n'));
    expect(await cue(INPUT)).toBeNull();
    expect(warned.mock.calls).toEqual([
      ["[relay] cue model luna-hermes failed: response failed the schema"],
    ]);
  });

  test("the cue port warms two connections with GET of the base URL and ignores how they end", async () => {
    const calls: Captured[] = [];
    const port = createOpenAiCompatCuePort({
      dialect: "azure",
      baseUrl: "https://res.example/openai/v1",
      apiKey: "test-api-key",
      model: "luna-hermes",
      reasoningEffort: "none",
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        throw new TypeError("fetch failed");
      },
    });
    port.warmCue();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map(({ url, init }) => [url, init])).toEqual([
      ["https://res.example/openai/v1", { method: "GET" }],
      ["https://res.example/openai/v1", { method: "GET" }],
    ]);
  });

  test("a request that outlasts the timeout is aborted and is no cue", async () => {
    vi.useFakeTimers();
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let signal: AbortSignal | undefined;
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    const cue = createOpenAiCompatCue({
      dialect: "azure",
      baseUrl: "https://res.example/openai/v1",
      apiKey: "test-api-key",
      model: "luna-hermes",
      reasoningEffort: "none",
      fetchImpl,
    });
    const answer = cue(INPUT);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await answer).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(warned.mock.calls).toEqual([
      ["[relay] cue model luna-hermes failed: timed out after 5000 ms"],
    ]);
  });
});

const BRIEF_ANSWER = {
  person: { name: "Tim Cook", company: "Apple", role: "CEO", headline: "CEO of Apple" },
  hooks: [
    { text: "Praised the Swift Student Challenge winners", source: "LinkedIn, Nov 18" },
    { text: "Said interns ask the hardest questions", source: "X, Nov 21" },
    { text: "Wants every intern to ship an app", source: "Apple Newsroom" },
  ],
  history: [],
  angle: ["You built StudyLoop with 1,200 weekly users, the kind of shipping he praises."],
  opener: "Tim, I'm a student who ships Swift apps.",
  ask: "Could I apply for a software engineering internship?",
  avoid: [],
  lessons: ["Lead with something you built.", "Always wear a tie."],
};

function briefWith(
  answer: () => Promise<Response>,
  timeoutMs?: number,
  dialect: OpenAiCompatDialect = "azure",
) {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  };
  const writeBrief = createOpenAiCompatBrief({
    dialect,
    baseUrl: "https://res.example.services.ai.azure.com/openai/v1",
    apiKey: "test-api-key",
    model: "luna-hermes",
    reasoningEffort: "low",
    fetchImpl,
    fallback: createRuleBasedLlm(),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { writeBrief, calls };
}

describe("OpenAI-compatible brief writer", () => {
  test("asks with the shared prompt and the brief's JSON schema as the response format", async () => {
    const { writeBrief, calls } = briefWith(async () => reply(JSON.stringify(BRIEF_ANSWER)));
    await writeBrief(TIM_BRIEF_INPUT);

    expect(calls.map((call) => call.url)).toEqual([
      "https://res.example.services.ai.azure.com/openai/v1/chat/completions",
    ]);
    expect(body(calls[0])).toEqual({
      model: "luna-hermes",
      messages: [
        { role: "system", content: BRIEF_INSTRUCTIONS },
        { role: "user", content: briefMessage(TIM_BRIEF_INPUT) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "brief", schema: BRIEF_JSON_SCHEMA },
      },
      max_completion_tokens: 4000,
      reasoning_effort: "low",
    });
  });

  test("Groq gets a bearer token and hidden reasoning next to the same response format", async () => {
    const { writeBrief, calls } = briefWith(
      async () => reply(JSON.stringify(BRIEF_ANSWER)),
      undefined,
      "groq",
    );
    await writeBrief(TIM_BRIEF_INPUT);
    expect(calls[0]?.init.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer test-api-key",
    });
    expect(body(calls[0])).toMatchObject({
      response_format: { type: "json_schema" },
      reasoning_effort: "low",
      reasoning_format: "hidden",
    });
  });

  test("the reader keeps only hooks whose source research returned and lessons from the playbook", async () => {
    const { writeBrief } = briefWith(async () => reply(JSON.stringify(BRIEF_ANSWER)));
    expect(await writeBrief(TIM_BRIEF_INPUT)).toEqual({
      person: { name: "Tim Cook", company: "Apple", role: "CEO", headline: "CEO of Apple" },
      hooks: [
        { text: "Praised the Swift Student Challenge winners", source: "LinkedIn, Nov 18" },
        { text: "Said interns ask the hardest questions", source: "X, Nov 21" },
      ],
      beliefs: [],
      history: [],
      angle: ["You built StudyLoop with 1,200 weekly users, the kind of shipping he praises."],
      opener: "Tim, I'm a student who ships Swift apps.",
      ask: "Could I apply for a software engineering internship?",
      avoid: [],
      lessons: ["Lead with something you built."],
    });
  });

  test.each([
    ["an HTTP error", async () => reply(null, 500), "HTTP 500"],
    [
      "an answer that is not JSON",
      async () => reply("Here is your brief: ..."),
      "the brief is not JSON",
    ],
    [
      "an answer without an opener",
      async () => reply(JSON.stringify({ ...BRIEF_ANSWER, opener: " " })),
      "no headline or opener",
    ],
    [
      "an answer of the wrong shape",
      async () => reply(JSON.stringify({ hooks: "none" })),
      "the brief failed the schema",
    ],
  ])("%s falls back to the rule-based brief", async (_label, answer, reason) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { writeBrief } = briefWith(answer);
    expect(await writeBrief(TIM_BRIEF_INPUT)).toEqual(writeBriefByRules(TIM_BRIEF_INPUT));
    expect(warn.mock.calls).toEqual([
      [`[relay] brief model luna-hermes fell back to rules: ${reason}`],
    ]);
  });

  test("a model that does not answer in time falls back to the rule-based brief", async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { writeBrief } = briefWith(
      () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => reject(new DOMException("aborted", "AbortError")), 1_000);
        }),
      500,
    );
    const written = writeBrief(TIM_BRIEF_INPUT);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await written).toEqual(writeBriefByRules(TIM_BRIEF_INPUT));
    expect(warn.mock.calls).toEqual([
      ["[relay] brief model luna-hermes fell back to rules: timed out after 500 ms"],
    ]);
  });
});
