import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { TIM_BRIEF } from "../testing";
import type { CueInput } from "./cue";
import { createOpenAiCompatCue } from "./llm-openai";

type Captured = { url: string; init: RequestInit };

const INPUT: CueInput = {
  goal: "an internship",
  wearer: { name: "Om Alve", summary: "Built StudyLoop, an iOS planner with 1,200 weekly users." },
  brief: TIM_BRIEF,
  turns: Array.from({ length: 20 }, (_, n) => ({
    speaker: n % 2 === 0 ? ("me" as const) : ("them" as const),
    text: `turn number ${n}`,
  })),
  cues: [],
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

function cueWith(answer: () => Promise<Response>, reasoningEffort = "none") {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer();
  };
  const cue = createOpenAiCompatCue({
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
    const { cue, calls } = cueWith(async () => reply("SAY: I built StudyLoop."));
    expect(await cue(INPUT)).toEqual({ kind: "say", text: "I built StudyLoop." });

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
      "reasoning_effort",
    ]);
    expect(sent).toMatchObject({
      model: "luna-hermes",
      max_completion_tokens: 400,
      reasoning_effort: "none",
    });
    expect(messages(calls[0]).map((message) => message.role)).toEqual(["system", "user"]);
  });

  test("an empty reasoning effort leaves the parameter out", async () => {
    const { cue, calls } = cueWith(async () => reply("NONE"), "");
    await cue(INPUT);
    expect(body(calls[0])).not.toHaveProperty("reasoning_effort");
  });

  test("the user message carries the profile and the last turn, and at most 12 turns", async () => {
    const { cue, calls } = cueWith(async () => reply("NONE"));
    await cue(INPUT);
    const message = userMessage(calls[0]);

    expect(message).toContain("Built StudyLoop, an iOS planner with 1,200 weekly users.");
    expect(message.endsWith("Them: turn number 19")).toBe(true);
    expect(message.match(/turn number \d+/g)).toEqual(
      Array.from({ length: 12 }, (_, n) => `turn number ${n + 8}`),
    );
  });

  test("NONE is no cue and logs nothing", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { cue } = cueWith(async () => reply("NONE"));
    expect(await cue(INPUT)).toBeNull();
    expect(warned).not.toHaveBeenCalled();
  });

  test("curly quotes and dashes come back as ASCII", async () => {
    const { cue } = cueWith(async () => reply("SAY: \u201cIt\u2019s live \u2014 try it.\u201d"));
    expect(await cue(INPUT)).toEqual({ kind: "say", text: "It's live - try it." });
  });

  test.each<[string, () => Promise<Response>, string]>([
    [
      "an HTTP error",
      async () => new Response('{"error":{"code":"429"}}', { status: 429 }),
      "HTTP 429",
    ],
    ["a garbage answer", async () => reply("Maybe mention turn number 19?"), "unparseable answer"],
    ["an empty answer", async () => reply(null), "unparseable answer"],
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
