import type { Intent } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import { type BriefDraft, writeBriefByRules } from "../briefs/draft";
import { type DebriefDraft, type DebriefInput, debriefByRules } from "../debrief/draft";
import { ALEX, ELENA, TIM_BRIEF, TIM_BRIEF_INPUT, TIM_POST, TIM_PROFILE_FINDING } from "../testing";
import { tidy } from "../text";
import { CUE_SYSTEM, type CueInput, cueUserMessage } from "./cue";
import {
  createRuleBasedLlm,
  type FollowUpDraft,
  type FollowUpInput,
  type KnownPerson,
} from "./llm";
import {
  createClaudeLlm,
  debriefTranscript,
  type MessagesClient,
  type MessagesRequest,
  type MessagesResponse,
} from "./llm-claude";

const MODEL = "claude-haiku-5-5";
const BRIEF_MODEL = "claude-opus-5-5";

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
  return createClaudeLlm({
    client,
    model: MODEL,
    briefModel: BRIEF_MODEL,
    fallback: createRuleBasedLlm(),
  });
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
  test("asks for the route_intent tool without forcing it and sends the known people and the transcript", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Elena Volkova" }));
    await claude(client).routeIntent({ transcript: "Alina from tonics", knownPeople: KNOWN });

    expect(client.calls).toHaveLength(1);
    const [call] = client.calls;
    const request = call?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.max_tokens).toBe(1000);
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tool_choice).toBeUndefined();
    expect(request?.system).toContain(
      "Always answer by calling the route_intent tool exactly once. Never answer in plain text.",
    );
    expect(request?.tools).toEqual([expect.objectContaining({ name: "route_intent" })]);
    expect(request?.messages).toEqual([
      {
        role: "user",
        content:
          "Known people:\n- Alex Chen, Sequoia\n- Elena Volkova, TonX\n\nTranscript: Alina from tonics",
      },
    ]);
    expect(["temperature", "top_p", "thinking"].filter((key) => key in (request ?? {}))).toEqual(
      [],
    );
  });

  test("says so when the wearer has no known people", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Zed" }));
    await claude(client).routeIntent({ transcript: "who is Zed", knownPeople: [] });
    expect(client.calls[0]?.request.messages).toEqual([
      { role: "user", content: "Known people:\n(none)\n\nTranscript: who is Zed" },
    ]);
  });

  test("the tool schema names the five kinds", async () => {
    const client = answering(toolCall({ kind: "LOOKUP", query: "Alex Chen" }));
    await claude(client).routeIntent({ transcript: "Check Alex", knownPeople: KNOWN });
    const tool = client.calls[0]?.request.tools?.[0];
    expect(tool !== undefined && "input_schema" in tool && tool.input_schema).toMatchObject({
      type: "object",
      required: ["kind"],
      properties: { kind: { enum: ["BRIEF", "LOOKUP", "WARM_INTRO", "FOLLOW_UP", "UNKNOWN"] } },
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
      "BRIEF",
      { kind: "BRIEF", person: "Tim Cook", company: "Apple", goal: "an internship" },
      { kind: "BRIEF", person: "Tim Cook", company: "Apple", goal: "an internship" },
    ],
    [
      "BRIEF without a company",
      { kind: "BRIEF", person: "Tim Cook", goal: "pitch our seed round" },
      { kind: "BRIEF", person: "Tim Cook", company: "", goal: "pitch our seed round" },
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
      briefModel: BRIEF_MODEL,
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

describe("Claude planFollowUp", () => {
  const INPUT: FollowUpInput = {
    person: ELENA,
    asks: ["send her our deck", "suggest coffee Thursday at 11"],
    now: new Date("2026-11-25T10:00:00.000Z"),
    timeZone: "Asia/Dubai",
    deckUrl: "https://example.com/deck",
  };
  const RULES_DRAFT: FollowUpDraft = {
    message:
      "Great meeting you, Elena. Here is our deck: https://example.com/deck " +
      "Are you free for coffee Thursday at 11?",
    note: "send her our deck; suggest coffee Thursday at 11",
    meeting: {
      title: "Coffee with Elena",
      startIso: "2026-11-26T11:00:00+04:00",
      endIso: "2026-11-26T11:30:00+04:00",
    },
  };
  const MEETING = {
    title: "Coffee with Elena",
    startIso: "2026-11-26T11:00:00+04:00",
    endIso: "2026-11-26T11:30:00+04:00",
  };

  function followUpCall(input: unknown): MessagesResponse {
    return {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name: "plan_follow_up", input }],
    };
  }

  test("asks for the plan_follow_up tool and sends the person, the asks, the deck, and local now", async () => {
    const client = answering(followUpCall({ message: "Hi Elena", note: "deck", meeting: MEETING }));
    await claude(client).planFollowUp(INPUT);

    expect(client.calls).toHaveLength(1);
    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.max_tokens).toBe(2000);
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tool_choice).toBeUndefined();
    expect(request?.system).toContain(
      "Always answer by calling the plan_follow_up tool exactly once. Never answer in plain text.",
    );
    const tool = request?.tools?.[0];
    expect(tool !== undefined && "input_schema" in tool && tool.input_schema).toMatchObject({
      type: "object",
      required: ["message", "note"],
      properties: {
        message: { type: "string" },
        note: { type: "string" },
        meeting: { type: "object", required: ["title", "startIso", "endIso"] },
      },
    });
    expect(request?.system).toContain(
      "The message is at most 400 characters. No emojis, no markdown.",
    );
    expect(request?.system).toContain("a one-line CRM note of the asks, at most 200 characters.");
    expect(request?.messages).toEqual([
      {
        role: "user",
        content:
          "Person: Elena Volkova, Head of Ecosystem at TonX\n" +
          "Asks:\n" +
          "- send her our deck\n" +
          "- suggest coffee Thursday at 11\n" +
          "Deck URL: https://example.com/deck\n" +
          "Now: Wednesday 2026-11-25T14:00:00+04:00 (Asia/Dubai)",
      },
    ]);
  });

  test("says so when there is no deck URL", async () => {
    const client = answering(followUpCall({ message: "Hi Elena", note: "thanks" }));
    await claude(client).planFollowUp({ ...INPUT, asks: ["thanks"], deckUrl: null });
    expect(String(client.calls[0]?.request.messages[0]?.content)).toContain("\nDeck URL: none\n");
  });

  test("a valid tool call is tidied and returned", async () => {
    const llm = claude(
      answering(
        followUpCall({
          message: "  Great to meet you, Elena.\n\nDeck: https://example.com/deck  ",
          note: "Sent deck; coffee Thu 11:00",
          meeting: MEETING,
        }),
      ),
    );
    expect(await llm.planFollowUp(INPUT)).toEqual({
      message: "Great to meet you, Elena. Deck: https://example.com/deck",
      note: "Sent deck; coffee Thu 11:00",
      meeting: MEETING,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([
    ["omitted", {}],
    ["null", { meeting: null }],
  ])("a meeting that is %s gives no meeting", async (_label, extra) => {
    const llm = claude(
      answering(followUpCall({ message: "Thanks, Alex.", note: "thanks", ...extra })),
    );
    expect(await llm.planFollowUp(INPUT)).toEqual({
      message: "Thanks, Alex.",
      note: "thanks",
      meeting: null,
    });
  });

  test("an over-long message and note are cut at 400 and 200 characters", async () => {
    const draft = await claude(
      answering(followUpCall({ message: "word ".repeat(120), note: "note ".repeat(60) })),
    ).planFollowUp(INPUT);
    expect([draft.message.length, draft.note.length]).toEqual([397, 197]);
    expect([draft.message.endsWith("word..."), draft.note.endsWith("note...")]).toEqual([
      true,
      true,
    ]);
  });

  test.each<[string, MessagesClient, string]>([
    [
      "an API error",
      fakeClient(() => Promise.reject(new Error("boom"))),
      "[relay] llm planFollowUp fell back to rules: request failed: Error",
    ],
    [
      "a start time in the past",
      answering(
        followUpCall({
          message: "Hi",
          note: "coffee",
          meeting: {
            ...MEETING,
            startIso: "2026-11-25T13:00:00+04:00",
            endIso: "2026-11-25T13:30:00+04:00",
          },
        }),
      ),
      "[relay] llm planFollowUp fell back to rules: meeting starts in the past",
    ],
    [
      "an end before the start",
      answering(
        followUpCall({
          message: "Hi",
          note: "coffee",
          meeting: { ...MEETING, endIso: "2026-11-26T10:30:00+04:00" },
        }),
      ),
      "[relay] llm planFollowUp fell back to rules: meeting ends before it starts",
    ],
    [
      "a start without an offset",
      answering(
        followUpCall({
          message: "Hi",
          note: "coffee",
          meeting: { ...MEETING, startIso: "Thursday 11am" },
        }),
      ),
      "[relay] llm planFollowUp fell back to rules: plan_follow_up input failed the schema",
    ],
    [
      "a blank message",
      answering(followUpCall({ message: "  ", note: "coffee" })),
      "[relay] llm planFollowUp fell back to rules: no message or note",
    ],
    [
      "no tool call",
      answering(textReply("Here is a follow-up")),
      "[relay] llm planFollowUp fell back to rules: no plan_follow_up tool call (stop reason end_turn)",
    ],
  ])("%s falls back to the rules", async (_label, client, warning) => {
    expect(await claude(client).planFollowUp(INPUT)).toEqual(RULES_DRAFT);
    expect(warn.mock.calls).toEqual([[warning]]);
  });
});

describe("Claude writeBrief", () => {
  const RULES_BRIEF = writeBriefByRules(TIM_BRIEF_INPUT);

  function briefCall(input: unknown): MessagesResponse {
    return {
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "Here is the brief." },
        { type: "tool_use", name: "write_brief", input },
      ],
    };
  }

  const VALID = {
    person: {
      name: "Tim Cook",
      company: "Apple",
      role: "CEO",
      headline: "CEO of Apple since 2011",
    },
    hooks: [{ text: "Said interns asked the hardest questions", source: "X, Nov 21" }],
    history: ['Email Oct 1: "Thanks for the note"'],
    angle: ["You built StudyLoop with 1,200 weekly users; he wants builders"],
    opener: "Tim, your intern post stuck with me. I built StudyLoop.",
    ask: "Could I apply for a software internship at Apple?",
    avoid: ["Do not lead with your resume"],
    lessons: ["Lead with something you built."],
  };

  test("sends one request to the brief model with the profile, every finding label, the record, and the playbook", async () => {
    const client = answering(briefCall(VALID));
    await claude(client).writeBrief(TIM_BRIEF_INPUT);

    expect(client.calls).toHaveLength(1);
    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-opus-5-5");
    expect(request?.max_tokens).toBe(4000);
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tool_choice).toBeUndefined();
    expect(request?.tools).toEqual([expect.objectContaining({ name: "write_brief" })]);
    expect(request?.system).toContain(
      "Always answer by calling the write_brief tool exactly once. Never answer in plain text.",
    );
    expect(request?.system).toContain(
      "Never state anything about the wearer that the profile does not say.",
    );
    expect(request?.system).toContain("Nothing may be invented.");
    expect(request?.system).toContain(
      "A lesson about how to ask, answer, or back up a claim applies here even though it came from a different conversation.",
    );
    expect(request?.messages).toEqual([
      {
        role: "user",
        content: [
          "Today: 2026-11-26",
          "",
          "Wearer: Demo Wearer",
          "Wearer profile:",
          "Student who writes Swift. Built StudyLoop with 1,200 weekly users. Interned at Mintline.",
          "",
          "Goal: an internship",
          "Person: Tim Cook",
          "Company: Apple",
          "",
          "Professional profile:",
          "CEO of Apple",
          '- Label "LinkedIn profile". Tim Cook | LinkedIn: Tim Cook is the CEO of Apple.',
          "",
          "Recent posts:",
          '- Label "LinkedIn, Nov 4", dated 2026-11-04. Tim Cook on LinkedIn: Detroit: Students in Detroit showed me apps for their neighborhoods.',
          '- Label "LinkedIn, Nov 18", dated 2026-11-18. Tim Cook on LinkedIn: Swift Student Challenge: Congratulations to the Swift Student Challenge winners. Keep building.',
          "",
          "Posts on X:",
          '- Label "X, Nov 21", dated 2026-11-21. Tim Cook on X: Our interns asked the hardest questions! That is what we hope for.',
          "",
          "Web pages:",
          '- Label "Interview, Oct 2", dated 2026-10-02. Tim Cook on early-career engineers: Cook said shipping matters more than a perfect resume. He wants builders.',
          "",
          "The wearer's own record of this person:",
          '- Last touchpoint: Email Oct 1: "Thanks for the note"',
          "- Note: Met at WWDC",
          "",
          "Playbook:",
          "- Lead with something you built.",
          "- Ask one specific question first.",
          "- Bring numbers.",
        ].join("\n"),
      },
    ]);
  });

  test("a professional profile reaches the prompt cut near 1200 characters, other findings near 500", async () => {
    const client = answering(briefCall(VALID));
    const long = (word: string) => `${word} `.repeat(300).trim();
    await claude(client).writeBrief({
      ...TIM_BRIEF_INPUT,
      personFinding: {
        headline: "CEO of Apple",
        finding: { ...TIM_PROFILE_FINDING.finding, label: "LinkedIn", text: long("profile") },
      },
      posts: [{ ...TIM_POST, text: long("post") }],
      social: [],
      web: [],
    });
    const lines = String(client.calls[0]?.request.messages[0]?.content).split("\n");
    const profileLine = lines.find((line) => line.startsWith('- Label "LinkedIn".')) ?? "";
    const postLine = lines.find((line) => line.startsWith('- Label "LinkedIn, Nov 18"')) ?? "";
    expect(profileLine.slice(profileLine.indexOf("| LinkedIn: ") + 12)).toHaveLength(1194);
    expect(postLine.slice(postLine.indexOf("Challenge: ") + 11)).toHaveLength(497);
  });

  test("says so when there is no profile, research, record, or playbook", async () => {
    const client = answering(briefCall(VALID));
    await claude(client).writeBrief({
      ...TIM_BRIEF_INPUT,
      company: "",
      goal: "",
      profile: null,
      playbook: [],
      record: null,
      personFinding: null,
      posts: [],
      web: [],
      social: [],
    });
    expect(client.calls[0]?.request.messages[0]?.content).toBe(
      [
        "Today: 2026-11-26",
        "",
        "Wearer profile: (none)",
        "",
        "Goal: (none stated)",
        "Person: Tim Cook",
        "Company: (not named)",
        "",
        "Professional profile:",
        "(none)",
        "",
        "Recent posts:",
        "(none)",
        "",
        "Posts on X:",
        "(none)",
        "",
        "Web pages:",
        "(none)",
        "",
        "The wearer's own record of this person:",
        "(none)",
        "",
        "Playbook:",
        "(none)",
      ].join("\n"),
    );
  });

  test("a valid tool call is tidied; hooks need a known label and lessons a playbook line", async () => {
    const draft = await claude(
      answering(
        briefCall({
          person: { name: " Tim  Cook ", company: "Apple", role: "  ", headline: '"CEO of Apple"' },
          hooks: [
            { text: "  Said interns asked\nthe hardest questions ", source: "[X, Nov 21]" },
            { text: "Loves the iPhone", source: "Wikipedia" },
            { text: "   ", source: "LinkedIn, Nov 18" },
          ],
          history: ["  ", "Emailed in October"],
          angle: ["You built StudyLoop;\n\nhe wants builders"],
          opener: "  Hi Tim.  ",
          ask: "\u201cCould I apply?\u201d",
          avoid: [],
          lessons: ["Bring numbers", "Always smile."],
        }),
      ),
    ).writeBrief(TIM_BRIEF_INPUT);

    expect(draft).toEqual<BriefDraft>({
      person: { name: "Tim Cook", company: "Apple", headline: "CEO of Apple" },
      hooks: [{ text: "Said interns asked the hardest questions", source: "X, Nov 21" }],
      history: ["Emailed in October"],
      angle: ["You built StudyLoop; he wants builders"],
      opener: "Hi Tim.",
      ask: "Could I apply?",
      avoid: [],
      lessons: ["Bring numbers"],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("tells the model the 95-character lens limit and the one specific avoid line, and holds it to both", async () => {
    const client = answering(
      briefCall({
        ...VALID,
        angle: [`You built StudyLoop; ${"and it has users ".repeat(6)}`],
        hooks: [{ text: `Said interns ${"asked hard questions ".repeat(5)}`, source: "X, Nov 21" }],
        avoid: ["Do not lead with your resume", "Do not be late"],
      }),
    );
    const draft = await claude(client).writeBrief(TIM_BRIEF_INPUT);
    const system = String(client.calls[0]?.request.system);
    expect(system).toContain("each hook 95, each angle line 95");
    expect(system).toContain(
      "The lens shows two lines of about 100 characters, so write each hook and each angle line in at most 95 characters. Aim for 12 words or fewer, because a longer line is cut off mid-sentence.",
    );
    expect(system).toContain(
      "avoid: at most 1 line on what not to do with this person, when a finding, the goal, the record, or a playbook line supports a specific one, such as a topic the findings show is sensitive for them or a mistake this goal invites. A generic warning is worse than none",
    );
    expect(draft.angle.map((line) => line.length)).toEqual([95]);
    expect(draft.hooks.map((hook) => hook.text.length)).toEqual([89]);
    expect(draft.avoid).toEqual(["Do not lead with your resume"]);
  });

  test("keeps the role when given and falls back to the input's name and company when blank", async () => {
    const draft = await claude(
      answering(briefCall({ ...VALID, person: { ...VALID.person, name: "", company: "" } })),
    ).writeBrief(TIM_BRIEF_INPUT);
    expect(draft.person).toEqual({
      name: "Tim Cook",
      company: "Apple",
      role: "CEO",
      headline: "CEO of Apple since 2011",
    });
  });

  test("lists are cut to the lens limits and long lines to their character limits", async () => {
    const hook = { text: "Said interns asked the hardest questions", source: "X, Nov 21" };
    const draft = await claude(
      answering(
        briefCall({
          ...VALID,
          person: { ...VALID.person, headline: "word ".repeat(30) },
          hooks: Array.from({ length: 6 }, () => hook),
          history: ["a", "b", "c", "d"],
          angle: ["one", "two", "three", "four", "five"],
          opener: "word ".repeat(50),
          avoid: ["x", "y", "z"],
          lessons: [
            "Lead with something you built.",
            "Ask one specific question first.",
            "Bring numbers.",
          ],
        }),
      ),
    ).writeBrief(TIM_BRIEF_INPUT);

    expect({
      hooks: draft.hooks.length,
      history: draft.history,
      angle: draft.angle,
      avoid: draft.avoid,
      lessons: draft.lessons,
      headline: draft.person.headline.length,
      opener: draft.opener.length,
    }).toEqual({
      hooks: 4,
      history: ["a", "b", "c"],
      angle: ["one", "two", "three"],
      avoid: ["x"],
      lessons: ["Lead with something you built.", "Ask one specific question first."],
      headline: 77,
      opener: 157,
    });
  });

  test.each<[string, MessagesClient, string]>([
    [
      "an API error",
      fakeClient(() => Promise.reject(new Error("boom"))),
      "[relay] llm writeBrief fell back to rules: request failed: Error",
    ],
    [
      "no tool call",
      answering(textReply("Tim Cook is the CEO of Apple.")),
      "[relay] llm writeBrief fell back to rules: no write_brief tool call (stop reason end_turn)",
    ],
    [
      "hooks of the wrong shape",
      answering(briefCall({ ...VALID, hooks: ["Said interns asked hard questions"] })),
      "[relay] llm writeBrief fell back to rules: write_brief input failed the schema",
    ],
    [
      "a missing opener",
      answering(briefCall({ ...VALID, opener: undefined })),
      "[relay] llm writeBrief fell back to rules: write_brief input failed the schema",
    ],
    [
      "a blank headline",
      answering(briefCall({ ...VALID, person: { ...VALID.person, headline: " " } })),
      "[relay] llm writeBrief fell back to rules: no headline or opener",
    ],
  ])("%s falls back to the rules", async (_label, client, warning) => {
    expect(await claude(client).writeBrief(TIM_BRIEF_INPUT)).toEqual(RULES_BRIEF);
    expect(warn.mock.calls).toEqual([[warning]]);
  });

  test("a brief gets 25 seconds by default, then falls back to the rules", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const written = claude(client).writeBrief(TIM_BRIEF_INPUT);
    await vi.advanceTimersByTimeAsync(24_999);
    expect(client.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await written).toEqual(RULES_BRIEF);
    expect(client.calls[0]?.signal.aborted).toBe(true);
    expect(warn.mock.calls).toEqual([
      ["[relay] llm writeBrief fell back to rules: timed out after 25000 ms"],
    ]);
  });

  test("a custom brief timeout applies", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const written = createClaudeLlm({
      client,
      model: MODEL,
      briefModel: BRIEF_MODEL,
      fallback: createRuleBasedLlm(),
      briefTimeoutMs: 2_000,
    }).writeBrief(TIM_BRIEF_INPUT);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await written).toEqual(RULES_BRIEF);
    expect(warn.mock.calls).toEqual([
      ["[relay] llm writeBrief fell back to rules: timed out after 2000 ms"],
    ]);
  });
});

describe("Claude planFollowUp timeout", () => {
  test("a follow-up plan gets 8 seconds before it falls back", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const planned = claude(client).planFollowUp({
      person: ELENA,
      asks: ["thanks"],
      now: new Date("2026-11-25T10:00:00.000Z"),
      timeZone: "Asia/Dubai",
      deckUrl: null,
    });
    await vi.advanceTimersByTimeAsync(7_999);
    expect(client.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await planned).message).toBe("Great meeting you, Elena. Thanks.");
    expect(warn.mock.calls).toEqual([
      ["[relay] llm planFollowUp fell back to rules: timed out after 8000 ms"],
    ]);
  });
});

describe("Claude cue", () => {
  const CUE_INPUT: CueInput = {
    goal: "an internship",
    wearer: { name: "Om Alve", summary: "Built StudyLoop with 1,200 weekly users." },
    brief: null,
    turns: [{ speaker: "them", text: "What do you build?" }],
    cues: [],
    trigger: "them_spoke",
  };

  test("sends the cue prompt on the fast model and parses the one line", async () => {
    const client = answering(textReply("SAY: I built StudyLoop."));
    expect(await claude(client).cue(CUE_INPUT)).toEqual({
      kind: "say",
      text: "I built StudyLoop.",
    });

    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.system).toBe(CUE_SYSTEM);
    expect(request?.tools).toBeUndefined();
    expect(request?.messages).toEqual([{ role: "user", content: cueUserMessage(CUE_INPUT) }]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("NONE is no cue and no warning", async () => {
    expect(await claude(answering(textReply("NONE"))).cue(CUE_INPUT)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  test.each<[string, MessagesResponse, string]>([
    ["a garbage answer", textReply("Tell him about StudyLoop"), "unparseable answer"],
    [
      "thinking that used every token",
      { stop_reason: "max_tokens", content: [{ type: "thinking" }] },
      "stop reason max_tokens",
    ],
  ])("%s is no cue, never the rules, with one warning", async (_label, response, reason) => {
    expect(
      await claude(answering(response)).cue({ ...CUE_INPUT, trigger: "requested" }),
    ).toBeNull();
    expect(warn.mock.calls).toEqual([[`[relay] llm cue failed: ${reason}`]]);
  });

  test("a cue that outlasts 8 seconds is aborted and is no cue", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise(() => undefined));
    const answer = claude(client).cue(CUE_INPUT);
    await vi.advanceTimersByTimeAsync(8_000);

    expect(await answer).toBeNull();
    expect(client.calls[0]?.signal.aborted).toBe(true);
    expect(warn.mock.calls).toEqual([["[relay] llm cue failed: timed out after 8000 ms"]]);
  });
});

describe("Claude debrief", () => {
  const INPUT: DebriefInput = {
    goal: "an internship",
    wearer: { name: "Om Alve", summary: "Built StudyLoop with 1,200 weekly users." },
    brief: TIM_BRIEF,
    playbook: ["Nov 20 (Alex Chen): Lead with something you built.", "Bring numbers."],
    turns: [
      { speaker: "me", text: "Hi Tim, I built StudyLoop." },
      { speaker: "them", text: "Send me the link and I'll pass it on." },
      { speaker: "unknown", text: "Sure." },
    ],
    cues: [{ id: "c1", kind: "say", text: "Mention the 1,200 weekly users." }],
    minutes: 3,
  };

  const RULES_DEBRIEF = debriefByRules(INPUT);

  function debriefCall(input: unknown): MessagesResponse {
    return {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name: "write_debrief", input }],
    };
  }

  const VALID = {
    outcome: "progress",
    recap: "Tim asked for the StudyLoop link and offered to pass it on.",
    wentWell: ["You led with StudyLoop and he asked for the link"],
    improve: ["Ask who will read it before you hand it over"],
    commitments: [
      { owner: "them", text: "Pass the link on" },
      { owner: "me", text: "Send the StudyLoop link" },
    ],
    nextStep: "Send Tim the StudyLoop link today",
    lessons: ["Name the person who decides before you make the ask."],
  };

  test("sends one request to the brief model with the goal, profile, brief, playbook, cues, and transcript", async () => {
    const client = answering(debriefCall(VALID));
    await claude(client).debrief(INPUT);

    expect(client.calls).toHaveLength(1);
    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-opus-5-5");
    expect(request?.max_tokens).toBe(4000);
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tool_choice).toBeUndefined();
    expect(request?.tools).toEqual([expect.objectContaining({ name: "write_debrief" })]);
    for (const rule of [
      "Always answer by calling the write_debrief tool exactly once. Never answer in plain text.",
      "Speaker labels come from speech recognition and can be wrong",
      "achieved only when the other person agreed to the thing itself, progress when a concrete next step exists, missed when the ask was declined or never made, unclear otherwise.",
      "Phrase each improve line as what to do next time, not as what went wrong.",
      "commitments: only things someone explicitly said they would do. A suggestion is not a commitment unless the other side said they would do it.",
      "the single most useful thing for the wearer to do within two days",
      "that they could apply in a different conversation with a different person and a different goal. Phrase it as an instruction, ground it in something that happened here",
      "Never restate a line that is already in the playbook.",
      "If the transcript is too thin to judge, say so in the recap and return no lessons.",
      "Aim for 16 words or fewer in each wentWell, improve, and commitment line, and 12 or fewer in each lesson, because a longer line is cut off mid-sentence.",
    ]) {
      expect(request?.system).toContain(rule);
    }
    expect(request?.messages).toEqual([
      {
        role: "user",
        content: [
          "Goal: an internship",
          "Length: 3 minutes",
          "",
          "Wearer: Om Alve",
          "Wearer profile:",
          "Built StudyLoop with 1,200 weekly users.",
          "",
          "Brief on Tim Cook, Apple:",
          "Headline: CEO of Apple",
          "Planned ask: Could I apply for a software engineering internship next summer?",
          "",
          "Playbook:",
          "- Nov 20 (Alex Chen): Lead with something you built.",
          "- Bring numbers.",
          "",
          "Cues shown to the wearer, oldest first:",
          "- SAY: Mention the 1,200 weekly users.",
          "",
          "Transcript, oldest first:",
          "Wearer: Hi Tim, I built StudyLoop.",
          "Them: Send me the link and I'll pass it on.",
          "Unknown: Sure.",
        ].join("\n"),
      },
    ]);
  });

  test("says so when there is no goal, profile, brief, playbook, or cue", async () => {
    const client = answering(debriefCall(VALID));
    await claude(client).debrief({
      ...INPUT,
      goal: "",
      wearer: null,
      brief: null,
      playbook: [],
      cues: [],
      minutes: 1,
    });
    expect(client.calls[0]?.request.messages[0]?.content).toBe(
      [
        "Goal: (none stated)",
        "Length: 1 minute",
        "",
        "Wearer profile: (none)",
        "",
        "Brief: (none)",
        "",
        "Playbook:",
        "(none)",
        "",
        "Cues shown to the wearer, oldest first:",
        "(none)",
        "",
        "Transcript, oldest first:",
        "Wearer: Hi Tim, I built StudyLoop.",
        "Them: Send me the link and I'll pass it on.",
        "Unknown: Sure.",
      ].join("\n"),
    );
  });

  test("a long transcript keeps the newest turns that fit and says how many were left out", () => {
    const turns = Array.from({ length: 300 }, (_, index) => ({
      speaker: "them" as const,
      text: `${"word ".repeat(18)}${index}`,
    }));
    const lines = debriefTranscript(turns);
    expect(lines[0]).toBe("(139 earlier turns omitted)");
    expect(lines).toHaveLength(162);
    expect(lines[1]).toBe(`Them: ${"word ".repeat(18)}139`);
    expect(lines.at(-1)).toBe(`Them: ${"word ".repeat(18)}299`);
  });

  test("a valid tool call is parsed and tidied", async () => {
    const debrief = await claude(
      answering(
        debriefCall({
          ...VALID,
          recap: "  Tim asked for\nthe link.  ",
          wentWell: ["  ", "You led with StudyLoop"],
          commitments: [{ owner: "me", text: " Send the link " }],
        }),
      ),
    ).debrief(INPUT);
    expect(debrief).toEqual<DebriefDraft>({
      outcome: "progress",
      recap: "Tim asked for the link.",
      wentWell: ["You led with StudyLoop"],
      improve: ["Ask who will read it before you hand it over"],
      commitments: [{ owner: "me", text: "Send the link" }],
      nextStep: "Send Tim the StudyLoop link today",
      lessons: ["Name the person who decides before you make the ask."],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("lists are cut to the contract limits, lines to their character limits, and long lessons and playbook repeats dropped", async () => {
    const debrief = await claude(
      answering(
        debriefCall({
          ...VALID,
          recap: "word ".repeat(60),
          wentWell: ["a", "b", "c", "d"],
          improve: ["e", "f", "g", "h"],
          commitments: Array.from({ length: 7 }, (_, index) => ({
            owner: "me",
            text: `Do ${index}`,
          })),
          lessons: [
            "Lead with something you built.",
            "bring numbers",
            `Ask ${"very ".repeat(30)}early.`,
            "Name the decider.",
            "Third lesson.",
          ],
        }),
      ),
    ).debrief(INPUT);
    expect({
      recap: debrief.recap.length,
      wentWell: debrief.wentWell,
      improve: debrief.improve,
      commitments: debrief.commitments.map((commitment) => commitment.text),
      lessons: debrief.lessons,
    }).toEqual({
      recap: 197,
      wentWell: ["a", "b", "c"],
      improve: ["e", "f", "g"],
      commitments: ["Do 0", "Do 1", "Do 2", "Do 3", "Do 4"],
      lessons: ["Name the decider.", "Third lesson."],
    });
  });

  test.each<[string, MessagesClient, string]>([
    [
      "an API error",
      fakeClient(() => Promise.reject(new Error("boom"))),
      "[relay] llm debrief fell back to rules: request failed: Error",
    ],
    [
      "no tool call",
      answering(textReply("It went well.")),
      "[relay] llm debrief fell back to rules: no write_debrief tool call (stop reason end_turn)",
    ],
    [
      "an outcome outside the four",
      answering(debriefCall({ ...VALID, outcome: "great" })),
      "[relay] llm debrief fell back to rules: write_debrief input failed the schema",
    ],
    [
      "commitments of the wrong shape",
      answering(debriefCall({ ...VALID, commitments: ["Send the link"] })),
      "[relay] llm debrief fell back to rules: write_debrief input failed the schema",
    ],
    [
      "a blank recap",
      answering(debriefCall({ ...VALID, recap: "  " })),
      "[relay] llm debrief fell back to rules: no recap",
    ],
  ])("%s falls back to the rules", async (_label, client, warning) => {
    expect(await claude(client).debrief(INPUT)).toEqual(RULES_DEBRIEF);
    expect(warn.mock.calls).toEqual([[warning]]);
  });

  test("a debrief gets 40 seconds, then falls back to the rules", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const written = claude(client).debrief(INPUT);
    await vi.advanceTimersByTimeAsync(39_999);
    expect(client.calls[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await written).toEqual(RULES_DEBRIEF);
    expect(client.calls[0]?.signal.aborted).toBe(true);
    expect(warn.mock.calls).toEqual([
      ["[relay] llm debrief fell back to rules: timed out after 40000 ms"],
    ]);
  });
});
