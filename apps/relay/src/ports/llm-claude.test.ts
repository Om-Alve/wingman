import type { Intent } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import { ALEX, ELENA } from "../testing";
import { createRuleBasedLlm, type KnownPerson } from "./llm";
import {
  createClaudeLlm,
  type MessagesClient,
  type MessagesRequest,
  type MessagesResponse,
  tidy,
} from "./llm-claude";

const MODEL = "claude-haiku-5-5";

const KNOWN: KnownPerson[] = [
  { name: "Alex Chen", company: "Sequoia" },
  { name: "Elena Volkova", company: "TonX" },
];

type Call = { request: MessagesRequest; signal: AbortSignal };

type FakeClient = MessagesClient & { calls: Call[] };

function fakeClient(answer: () => Promise<MessagesResponse>): FakeClient {
  const calls: Call[] = [];
  return {
    calls,
    messages: {
      create(request, { signal }) {
        calls.push({ request, signal });
        return answer();
      },
    },
  };
}

function answering(response: MessagesResponse): FakeClient {
  return fakeClient(async () => response);
}

function toolCall(input: unknown): MessagesResponse {
  return {
    stop_reason: "tool_use",
    content: [{ type: "tool_use", name: "route_intent", input }],
  };
}

function textReply(text: string): MessagesResponse {
  return { stop_reason: "end_turn", content: [{ type: "text", text }] };
}

function claude(client: MessagesClient) {
  return createClaudeLlm({ client, model: MODEL, fallback: createRuleBasedLlm() });
}

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Claude routeIntent request", () => {
  test("forces the route_intent tool and sends the known people and the transcript", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Elena Volkova" }));
    await claude(client).routeIntent({ transcript: "Alina from tonics", knownPeople: KNOWN });

    expect(client.calls).toHaveLength(1);
    const [call] = client.calls;
    const request = call?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.max_tokens).toBe(300);
    expect(request?.tool_choice).toEqual({ type: "tool", name: "route_intent" });
    expect(request?.tools).toEqual([expect.objectContaining({ name: "route_intent" })]);
    expect(request?.messages).toEqual([
      {
        role: "user",
        content:
          "Known people:\n- Alex Chen, Sequoia\n- Elena Volkova, TonX\n\nTranscript: Alina from tonics",
      },
    ]);
    expect("temperature" in (request ?? {})).toBe(false);
  });

  test("says so when the wearer has no known people", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Zed" }));
    await claude(client).routeIntent({ transcript: "who is Zed", knownPeople: [] });
    expect(client.calls[0]?.request.messages).toEqual([
      { role: "user", content: "Known people:\n(none)\n\nTranscript: who is Zed" },
    ]);
  });

  test("the tool schema names the four kinds", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Alex Chen" }));
    await claude(client).routeIntent({ transcript: "Check Alex", knownPeople: KNOWN });
    const tool = client.calls[0]?.request.tools?.[0];
    expect(tool !== undefined && "input_schema" in tool && tool.input_schema).toMatchObject({
      type: "object",
      required: ["kind"],
      properties: { kind: { enum: ["LOOKUP", "WARM_INTRO", "FOLLOW_UP", "UNKNOWN"] } },
    });
  });
});

describe("Claude routeIntent parsing", () => {
  test.each<[string, unknown, Intent]>([
    [
      "LOOKUP",
      { kind: "LOOKUP", query: "Elena Volkova" },
      { kind: "LOOKUP", query: "Elena Volkova" },
    ],
    [
      "WARM_INTRO",
      { kind: "WARM_INTRO", personA: "Elena Volkova", personB: "Alex Chen", context: "G2" },
      { kind: "WARM_INTRO", personA: "Elena Volkova", personB: "Alex Chen", context: "G2" },
    ],
    [
      "FOLLOW_UP",
      { kind: "FOLLOW_UP", person: "Alex Chen", asks: ["send the deck", "book a call"] },
      { kind: "FOLLOW_UP", person: "Alex Chen", asks: ["send the deck", "book a call"] },
    ],
    [
      "UNKNOWN, with the original transcript",
      { kind: "UNKNOWN" },
      { kind: "UNKNOWN", transcript: "  what time is lunch  " },
    ],
    [
      "LOOKUP, dropping fields of other kinds",
      { kind: "LOOKUP", query: "Alex Chen", personA: "", asks: [] },
      { kind: "LOOKUP", query: "Alex Chen" },
    ],
  ])("%s", async (_label, input, expected) => {
    const transcript = "  what time is lunch  ";
    const llm = claude(answering(toolCall(input)));
    expect(await llm.routeIntent({ transcript, knownPeople: KNOWN })).toEqual(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  test("an empty or blank transcript returns UNKNOWN without a request", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Alex Chen" }));
    const llm = claude(client);
    expect(await llm.routeIntent({ transcript: "", knownPeople: KNOWN })).toEqual({
      kind: "UNKNOWN",
      transcript: "",
    });
    expect(await llm.routeIntent({ transcript: " \n\t ", knownPeople: KNOWN })).toEqual({
      kind: "UNKNOWN",
      transcript: "",
    });
    expect(client.calls).toEqual([]);
  });
});

describe("Claude routeIntent fallback", () => {
  const TRANSCRIPT = "Intro Elena to Alex about G2";
  const RULES_INTENT: Intent = {
    kind: "WARM_INTRO",
    personA: "Elena",
    personB: "Alex",
    context: "G2",
  };

  function route(client: MessagesClient) {
    return claude(client).routeIntent({ transcript: TRANSCRIPT, knownPeople: KNOWN });
  }

  function expectOneCleanWarning(expected: string) {
    expect(warn.mock.calls).toEqual([[expected]]);
    const line = String(warn.mock.calls[0]?.[0]);
    for (const secret of [TRANSCRIPT, "Elena", "Alex", "Volkova", "Chen", "TonX", "Sequoia"]) {
      expect(line).not.toContain(secret);
    }
  }

  test("an API error falls back to the rules", async () => {
    class OverloadedError extends Error {
      readonly status = 529;
    }
    const client = fakeClient(() =>
      Promise.reject(new OverloadedError(`overloaded: ${TRANSCRIPT}`)),
    );
    expect(await route(client)).toEqual(RULES_INTENT);
    expectOneCleanWarning(
      "[relay] llm routeIntent fell back to rules: request failed: OverloadedError 529",
    );
  });

  test("a timeout aborts the request and falls back to the rules", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const routed = route(client);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(client.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await routed).toEqual(RULES_INTENT);
    expect(client.calls[0]?.signal.aborted).toBe(true);
    expectOneCleanWarning("[relay] llm routeIntent fell back to rules: timed out after 4000 ms");
  });

  test("a custom timeout applies", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const llm = createClaudeLlm({
      client,
      model: MODEL,
      fallback: createRuleBasedLlm(),
      timeoutMs: 1_500,
    });
    const routed = llm.routeIntent({ transcript: TRANSCRIPT, knownPeople: KNOWN });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await routed).toEqual(RULES_INTENT);
    expectOneCleanWarning("[relay] llm routeIntent fell back to rules: timed out after 1500 ms");
  });

  test("a response without a tool call falls back to the rules", async () => {
    const client = answering({
      stop_reason: "end_turn",
      content: [{ type: "text", text: `I think you mean ${TRANSCRIPT}` }],
    });
    expect(await route(client)).toEqual(RULES_INTENT);
    expectOneCleanWarning(
      "[relay] llm routeIntent fell back to rules: no route_intent tool call (stop reason end_turn)",
    );
  });

  test.each<[string, unknown]>([
    ["an unknown kind", { kind: "SCHEDULE", person: "Alex Chen" }],
    ["a missing field", { kind: "WARM_INTRO", personA: "Elena Volkova", personB: "Alex Chen" }],
    ["a wrong field type", { kind: "FOLLOW_UP", person: "Alex Chen", asks: "the deck" }],
    ["a non-object input", "LOOKUP Elena"],
  ])("tool input with %s falls back to the rules", async (_label, input) => {
    await expect(route(answering(toolCall(input)))).resolves.toEqual(RULES_INTENT);
    expectOneCleanWarning(
      "[relay] llm routeIntent fell back to rules: route_intent input failed the schema",
    );
  });
});

describe("Claude draft requests", () => {
  test("draftOptIn sends one plain-text request about both people and the reason", async () => {
    const client = answering(textReply("Want an intro to Elena Volkova of TonX about G2?"));
    await claude(client).draftOptIn({ personA: ELENA, personB: ALEX, context: "G2 distribution" });

    expect(client.calls).toHaveLength(1);
    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.max_tokens).toBe(1000);
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tools).toBeUndefined();
    expect(request?.tool_choice).toBeUndefined();
    expect(request?.system).toContain(
      "At most 140 characters. No greeting, no emojis, no markdown.",
    );
    expect(request?.messages).toEqual([
      {
        role: "user",
        content:
          "Person A: Elena Volkova, Head of Ecosystem at TonX\n" +
          "Person B: Alex Chen, Partner at Sequoia\n" +
          "Reason: G2 distribution",
      },
    ]);
  });

  test("draftIntro asks for two or three sentences within 400 characters", async () => {
    const { role: _role, ...alexWithoutRole } = ALEX;
    const client = answering(textReply("Elena, Alex: meet."));
    await claude(client).draftIntro({
      personA: ELENA,
      personB: alexWithoutRole,
      context: "seed rounds",
    });

    const request = client.calls[0]?.request;
    expect(request?.system).toContain(
      "two or three sentences addressed to both people by first name",
    );
    expect(request?.system).toContain("At most 400 characters. No emojis, no markdown.");
    expect(request?.messages).toEqual([
      {
        role: "user",
        content:
          "Person A: Elena Volkova, Head of Ecosystem at TonX\n" +
          "Person B: Alex Chen at Sequoia\n" +
          "Reason: seed rounds",
      },
    ]);
  });

  test("returns the tidied reply", async () => {
    const llm = claude(
      answering(textReply('"Want an intro to Elena (TonX)\nabout G2 distribution?"')),
    );
    expect(await llm.draftOptIn({ personA: ELENA, personB: ALEX, context: "G2" })).toBe(
      "Want an intro to Elena (TonX) about G2 distribution?",
    );
    expect(warn).not.toHaveBeenCalled();
  });

  test("cuts an over-long opt-in at 140 characters", async () => {
    const long = `Would you like an intro to Elena Volkova, Head of Ecosystem at TonX, ${"about G2 distribution ".repeat(6)}?`;
    const drafted = await claude(answering(textReply(long))).draftOptIn({
      personA: ELENA,
      personB: ALEX,
      context: "G2",
    });
    expect(drafted).toBe(
      "Would you like an intro to Elena Volkova, Head of Ecosystem at TonX, about G2 distribution about G2 distribution about G2 distribution...",
    );
    expect(drafted.length).toBeLessThanOrEqual(140);
  });
});

describe("Claude draft fallback", () => {
  const INPUT = { personA: ELENA, personB: ALEX, context: "Even G2 distribution" };

  test("an API error on draftOptIn returns the rules' opt-in", async () => {
    const client = fakeClient(() => Promise.reject(new TypeError("fetch failed")));
    expect(await claude(client).draftOptIn(INPUT)).toBe(
      "Want an intro to Elena (TonX) re: Even G2 distribution?",
    );
    expect(warn.mock.calls).toEqual([
      ["[relay] llm draftOptIn fell back to rules: request failed: TypeError"],
    ]);
  });

  test("an API error on draftIntro returns the rules' intro", async () => {
    const client = fakeClient(() => Promise.reject(new Error("boom")));
    expect(await claude(client).draftIntro(INPUT)).toBe(
      "Elena, meet Alex (Partner at Sequoia). Alex, meet Elena (Head of Ecosystem at TonX). " +
        "You two should talk about Even G2 distribution.",
    );
    expect(warn.mock.calls).toEqual([
      ["[relay] llm draftIntro fell back to rules: request failed: Error"],
    ]);
  });

  test.each<[string, MessagesResponse, string]>([
    ["a blank reply", textReply('  "" \n'), "[relay] llm draftOptIn fell back to rules: no text"],
    [
      "a reply cut off at max_tokens",
      { stop_reason: "max_tokens", content: [{ type: "text", text: "Want an intro to" }] },
      "[relay] llm draftOptIn fell back to rules: stop reason max_tokens",
    ],
    [
      "a refusal",
      { stop_reason: "refusal", content: [] },
      "[relay] llm draftOptIn fell back to rules: stop reason refusal",
    ],
  ])("%s returns the rules' opt-in", async (_label, response, warning) => {
    expect(await claude(answering(response)).draftOptIn(INPUT)).toBe(
      "Want an intro to Elena (TonX) re: Even G2 distribution?",
    );
    expect(warn.mock.calls).toEqual([[warning]]);
  });
});

describe("tidy", () => {
  test.each<[string, string, number, string]>([
    ["already clean", "Want an intro to Elena (TonX)?", 140, "Want an intro to Elena (TonX)?"],
    ["newlines and runs of spaces", "  Hi Elena,\n\nmeet   Alex.\t ", 140, "Hi Elena, meet Alex."],
    ["wrapping double quotes", '"Want an intro?"', 140, "Want an intro?"],
    ["wrapping curly quotes", "\u201cWant an intro?\u201d", 140, "Want an intro?"],
    ["only one pair of quotes", "\"'quoted'\"", 140, "'quoted'"],
    ["inner quotes stay", 'Say "hi" to Alex', 140, 'Say "hi" to Alex'],
    ["exactly at the limit", "abcde fghij", 11, "abcde fghij"],
    ["over the limit, cut on a word boundary", "one two three four five", 16, "one two three..."],
    ["a space right at the cut keeps the whole word", "one two three four", 10, "one two..."],
    ["a single long word is cut hard", "abcdefghijklmnop", 8, "abcde..."],
    ["blank", " \n ", 140, ""],
  ])("%s", (_label, text, maxChars, expected) => {
    expect(tidy(text, maxChars)).toBe(expected);
  });
});
