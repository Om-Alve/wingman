import type { Intent } from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from "vitest";
import { type BriefDraft, writeBriefByRules } from "../briefs/draft";
import { briefMessage } from "../briefs/prompt";
import { type DebriefDraft, type DebriefInput, debriefByRules } from "../debrief/draft";
import { TIM_BRIEF, TIM_BRIEF_INPUT, TIM_POST, TIM_PROFILE_FINDING } from "../testing";
import { tidy } from "../text";
import { CUE_SYSTEM, type CueInput, cueUserMessage } from "./cue";
import { createRuleBasedLlm, type KnownPerson } from "./llm";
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
    const client = answering(toolCall({ kind: "BRIEF", person: "Elena Volkova", company: "TonX" }));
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
    const client = answering(toolCall({ kind: "BRIEF", person: "Zed" }));
    await claude(client).routeIntent({ transcript: "who is Zed", knownPeople: [] });
    expect(client.calls[0]?.request.messages).toEqual([
      { role: "user", content: "Known people:\n(none)\n\nTranscript: who is Zed" },
    ]);
  });

  test("the tool schema names the two kinds", async () => {
    const client = answering(toolCall({ kind: "BRIEF", person: "Alex Chen" }));
    await claude(client).routeIntent({ transcript: "Check Alex", knownPeople: KNOWN });
    const tool = client.calls[0]?.request.tools?.[0];
    expect(tool !== undefined && "input_schema" in tool && tool.input_schema).toMatchObject({
      type: "object",
      required: ["kind"],
      properties: { kind: { enum: ["BRIEF", "UNKNOWN"] } },
    });
  });
});

describe("Claude routeIntent parsing", () => {
  test.each<[string, unknown, Intent]>([
    [
      "BRIEF without a goal",
      { kind: "BRIEF", person: "Elena Volkova", company: "TonX" },
      { kind: "BRIEF", person: "Elena Volkova", company: "TonX", goal: "" },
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
      "UNKNOWN, dropping fields of other kinds",
      { kind: "UNKNOWN", person: "Alex Chen", goal: "x" },
      { kind: "UNKNOWN", transcript: "  what time is lunch  " },
    ],
  ])("%s", async (_label, input, expected) => {
    const transcript = "  what time is lunch  ";
    const llm = claude(answering(toolCall(input)));
    expect(await llm.routeIntent({ transcript, knownPeople: KNOWN })).toEqual(expected);
    expect(warn).not.toHaveBeenCalled();
  });

  test("an empty or blank transcript returns UNKNOWN without a request", async () => {
    const client = answering(toolCall({ kind: "BRIEF", person: "Alex Chen" }));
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
  const TRANSCRIPT = "Elena from TonX, I want a Demo Day slot";
  const RULES_INTENT: Intent = {
    kind: "BRIEF",
    person: "Elena",
    company: "TonX",
    goal: "a Demo Day slot",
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
    ["a kind that no longer exists", { kind: "FOLLOW_UP", person: "Alex Chen", asks: [] }],
    ["a missing field", { kind: "BRIEF", company: "Apple" }],
    ["a wrong field type", { kind: "BRIEF", person: "Tim Cook", goal: 3 }],
    ["a non-object input", "BRIEF Elena"],
  ])("tool input with %s falls back to the rules", async (_label, input) => {
    await expect(route(answering(toolCall(input)))).resolves.toEqual(RULES_INTENT);
    expectOneCleanWarning(
      "[relay] llm routeIntent fell back to rules: route_intent input failed the schema",
    );
  });
});

describe("tidy", () => {
  test.each<[string, string, number, string]>([
    ["already clean", "Want a coffee with Elena (TonX)?", 140, "Want a coffee with Elena (TonX)?"],
    ["newlines and runs of spaces", "  Hi Elena,\n\nmeet   Alex.\t ", 140, "Hi Elena, meet Alex."],
    ["wrapping double quotes", '"Want a coffee?"', 140, "Want a coffee?"],
    ["wrapping curly quotes", "\u201cWant a coffee?\u201d", 140, "Want a coffee?"],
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
      beliefs: [],
      history: ["Emailed in October"],
      angle: ["You built StudyLoop; he wants builders"],
      opener: "Hi Tim.",
      ask: "Could I apply?",
      avoid: [],
      lessons: ["Bring numbers"],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test("a lesson copied without the date and name the debrief wrote in front of it still counts", async () => {
    const draft = await claude(
      answering(
        briefCall({
          ...VALID,
          lessons: [
            "Back claims with evidence, not enthusiasm or speed.",
            "Nov 26 ([test] Satya Nadella): Ask who decides.",
            "Invented lesson.",
          ],
        }),
      ),
    ).writeBrief({
      ...TIM_BRIEF_INPUT,
      playbook: [
        "Nov 26 ([test] Satya Nadella): Ask who decides.",
        "Nov 26 ([test] Satya Nadella): Back claims with evidence, not enthusiasm or speed.",
      ],
    });
    expect(draft.lessons).toEqual([
      "Back claims with evidence, not enthusiasm or speed.",
      "Nov 26 ([test] Satya Nadella): Ask who decides.",
    ]);
  });

  test("tells the model the lens limits in words and the one specific avoid line, and holds it to both", async () => {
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
    expect(system).toContain(
      "The lens is narrow: one line of it holds about 8 words. Write the headline, companyLine, and each belief in 8 words or fewer, so each takes one line. Write each hook, history line, angle line, and avoid line, and the ask, in 12 words or fewer, so each takes at most two. A longer line is cut back to its last whole sentence or clause, or left out when it has none.",
    );
    expect(system).not.toContain("characters");
    expect(system).toContain(
      "avoid: at most 1 line on what not to do with this person, when a finding, the goal, the record, or a playbook line supports a specific one, such as a topic the findings show is sensitive for them or a mistake this goal invites. A generic warning is worse than none",
    );
    expect(draft.angle).toEqual(["You built StudyLoop"]);
    expect(draft.hooks).toEqual([]);
    expect(draft.avoid).toEqual(["Do not lead with your resume"]);
  });

  test("asks for the company line and the beliefs, and keeps what the model wrote of them", async () => {
    const client = answering(
      briefCall({
        ...VALID,
        person: {
          ...VALID.person,
          companyLine: " Apple designs phones, computers,\nand their software. ",
        },
        beliefs: ["Believes privacy is a human right", " ", "Bets on students who ship", "A third"],
      }),
    );
    const draft = await claude(client).writeBrief(TIM_BRIEF_INPUT);
    const system = String(client.calls[0]?.request.system);
    expect(system).toContain(
      "companyLine: what the company does, in one plain factual line a newcomer would understand, starting with the company's name and taken from the findings",
    );
    expect(system).toContain("Empty when no finding says what the company does.");
    expect(system).toContain(
      "A belief never repeats a hook: a hook is something they recently said or did that the wearer can mention, and a belief is what they hold to. Empty when no finding states one.",
    );
    expect(system).toContain("At most 4 hooks, 2 beliefs, 3 history lines");
    expect(client.calls[0]?.request.tools).toMatchObject([
      {
        input_schema: {
          properties: {
            person: { properties: { companyLine: { type: "string" } } },
            beliefs: { type: "array" },
          },
        },
      },
    ]);
    expect(draft.person.companyLine).toBe("Apple designs phones, computers, and their software.");
    expect(draft.beliefs).toEqual([
      "Believes privacy is a human right",
      "Bets on students who ship",
    ]);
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

  test("lists are cut to the lens limits, and a headline and an opener with no clause keep the words the lens has room for", async () => {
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
      headline: 109,
      opener: 164,
    });
    expect(JSON.stringify(draft)).not.toContain("...");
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

describe("Claude prepareAnswers", () => {
  const ITEMS = [
    { question: "Why an intern if you ship apps?", answer: "StudyLoop has 1,200 weekly users." },
  ];

  function answersCall(input: unknown): MessagesResponse {
    return {
      stop_reason: "tool_use",
      content: [{ type: "tool_use", name: "prepare_answers", input }],
    };
  }

  test("asks the brief model, beside the brief, with the brief's message and its own tool", async () => {
    const client = answering(answersCall({ ifAsked: ITEMS }));
    expect(await claude(client).prepareAnswers(TIM_BRIEF_INPUT)).toEqual(ITEMS);

    expect(client.calls).toHaveLength(1);
    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-opus-5-5");
    expect(request?.output_config).toEqual({ effort: "low" });
    expect(request?.tools).toEqual([
      expect.objectContaining({
        name: "prepare_answers",
        input_schema: expect.objectContaining({ required: ["ifAsked"] }),
      }),
    ]);
    const system = String(request?.system);
    for (const kind of [
      "The first two or three items are the broad, open questions the person is likeliest to ask first, whatever the goal, such as tell me about yourself, what the wearer has built, why they want this, or why the person should pick them.",
      "After them, cover all four kinds, likeliest first within each:",
      "1. hard questions about the wearer's experience, evidence, or results;",
      "2. objections, pushback, and scepticism, including the one the wearer would least like to hear",
      "3. probes into the wearer's projects, numbers, and fit for what they want;",
      "4. openings for the ask and next-step moments",
    ]) {
      expect(system).toContain(kind);
    }
    expect(system).toContain("answer: a memory cue of 3 to 5 words, never more than 6");
    expect(system).toContain(
      "Every claim about the wearer comes from the profile and playbook, word for word where numbers and names are concerned.",
    );
    expect(system).toContain(
      "No two questions cover the same ground and no two answers make the same point",
    );
    expect(system).toContain("At most 12 items, each question at most 45 characters");
    expect(system).toContain(
      "Always answer by calling the prepare_answers tool exactly once. Never answer in plain text.",
    );
    expect(request?.messages).toEqual([{ role: "user", content: briefMessage(TIM_BRIEF_INPUT) }]);
    expect(request?.messages[0]?.content).toContain("Goal: an internship");
  });

  test.each<[string, MessagesClient, string]>([
    [
      "an API error",
      fakeClient(() => Promise.reject(new Error("boom"))),
      "[relay] llm prepareAnswers failed: request failed: Error",
    ],
    [
      "no tool call",
      answering(textReply("Here are some questions.")),
      "[relay] llm prepareAnswers failed: no prepare_answers tool call (stop reason end_turn)",
    ],
    [
      "items of the wrong shape",
      answering(answersCall({ ifAsked: ["Why you?"] })),
      "[relay] llm prepareAnswers failed: prepare_answers input failed the schema",
    ],
  ])("%s gives no answers, not the rules' answers", async (_label, client, warning) => {
    expect(await claude(client).prepareAnswers(TIM_BRIEF_INPUT)).toEqual([]);
    expect(warn.mock.calls).toEqual([[warning]]);
  });

  test("answers that take longer than the brief's timeout are none", async () => {
    vi.useFakeTimers();
    const client = fakeClient(() => new Promise<MessagesResponse>(() => undefined));
    const prepared = claude(client).prepareAnswers(TIM_BRIEF_INPUT);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await prepared).toEqual([]);
    expect(client.calls[0]?.signal.aborted).toBe(true);
    expect(warn.mock.calls).toEqual([
      ["[relay] llm prepareAnswers failed: timed out after 25000 ms"],
    ]);
  });
});

describe("Claude cue", () => {
  const CUE_INPUT: CueInput = {
    goal: "an internship",
    wearer: { name: "Om Alve", summary: "Built StudyLoop with 1,200 weekly users." },
    brief: null,
    turns: [{ speaker: "unknown", text: "What do you build?", voice: 1 }],
    cues: [],
    avoid: [],
    voiceSays: null,
  };

  test("sends the cue prompt on the fast model and parses the two lines", async () => {
    const client = answering(textReply("WHO: THEM\nSAY: I built StudyLoop."));
    expect(await claude(client).cue(CUE_INPUT)).toEqual({
      who: "them",
      cue: { kind: "say", text: "I built StudyLoop." },
    });

    const request = client.calls[0]?.request;
    expect(request?.model).toBe("claude-haiku-5-5");
    expect(request?.system).toBe(CUE_SYSTEM);
    expect(request?.tools).toBeUndefined();
    expect(request?.messages).toEqual([{ role: "user", content: cueUserMessage(CUE_INPUT) }]);
    expect(warn).not.toHaveBeenCalled();
  });

  test("NONE is no cue and no warning", async () => {
    expect(await claude(answering(textReply("NONE"))).cue(CUE_INPUT)).toEqual({
      who: "unsure",
      cue: null,
    });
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
    const asked: CueInput = {
      ...CUE_INPUT,
      brief: TIM_BRIEF,
      turns: [{ speaker: "them", text: "What do you build?", voice: null }],
    };
    expect((await createRuleBasedLlm().cue(asked))?.cue).not.toBeNull();
    expect(await claude(answering(response)).cue(asked)).toBeNull();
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
