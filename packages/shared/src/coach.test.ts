import { describe, expect, test } from "vitest";
import type { Brief, ConversationSummary, Debrief, LensSlot } from "./index";
import {
  BRIEF_LIMITS,
  BRIEF_SLOTS,
  BriefSchema,
  ConversationSummarySchema,
  CueSchema,
  DebriefSchema,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  fitsSlot,
  IF_ASKED_LIMITS,
  ResearchStatusSchema,
  ResearchStepSchema,
  SpeakerSchema,
} from "./index";

const ok = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

describe("fixtures parse", () => {
  test("FIXTURE_BRIEF is a complete rich brief with every array filled", () => {
    expect(BriefSchema.parse(FIXTURE_BRIEF)).toEqual(FIXTURE_BRIEF);
    expect(FIXTURE_BRIEF.person.name).toBe("Elena Volkova");
    expect(FIXTURE_BRIEF.goal).toBe("get a Demo Day slot");
    expect(FIXTURE_BRIEF.coverage).toBe("rich");
    const arrays = [
      FIXTURE_BRIEF.hooks,
      FIXTURE_BRIEF.beliefs ?? [],
      FIXTURE_BRIEF.history,
      FIXTURE_BRIEF.angle,
      FIXTURE_BRIEF.avoid,
      FIXTURE_BRIEF.lessons,
      FIXTURE_BRIEF.sources,
    ];
    expect(arrays.map((array) => array.length > 0)).toEqual(arrays.map(() => true));
    expect(FIXTURE_BRIEF.person.companyLine).toBe(
      "TonX funds and mentors early teams building on TON",
    );
    expect(JSON.stringify(FIXTURE_BRIEF)).toMatch(/^[\x20-\x7e]*$/);
  });

  test("FIXTURE_CUES are three cues of different kinds", () => {
    expect(FIXTURE_CUES.map((cue) => CueSchema.parse(cue))).toEqual(FIXTURE_CUES);
    expect(FIXTURE_CUES.map((cue) => cue.kind)).toEqual(["say", "ask", "steer"]);
  });

  test("FIXTURE_DEBRIEF is complete with two lessons", () => {
    expect(DebriefSchema.parse(FIXTURE_DEBRIEF)).toEqual(FIXTURE_DEBRIEF);
    expect(FIXTURE_DEBRIEF.lessons).toHaveLength(2);
  });
});

describe("Brief", () => {
  test("trims strings and allows an empty goal, ask, and company", () => {
    const parsed = BriefSchema.parse({
      ...FIXTURE_BRIEF,
      person: { name: "  Tim Cook ", company: "", headline: "CEO of Apple" },
      goal: " ",
      ask: "",
    });
    expect(parsed.person).toEqual({ name: "Tim Cook", company: "", headline: "CEO of Apple" });
    expect([parsed.goal, parsed.ask]).toEqual(["", ""]);
  });

  test("allows every list to be empty", () => {
    const thin: Brief = {
      ...FIXTURE_BRIEF,
      hooks: [],
      history: [],
      angle: [],
      avoid: [],
      lessons: [],
      sources: [],
      coverage: "thin",
    };
    expect(ok(BriefSchema, thin)).toBe(true);
  });

  const invalid: Array<[string, unknown]> = [
    ["empty person name", { ...FIXTURE_BRIEF, person: { ...FIXTURE_BRIEF.person, name: " " } }],
    ["empty headline", { ...FIXTURE_BRIEF, person: { ...FIXTURE_BRIEF.person, headline: "" } }],
    ["empty role", { ...FIXTURE_BRIEF, person: { ...FIXTURE_BRIEF.person, role: "" } }],
    ["empty opener", { ...FIXTURE_BRIEF, opener: "  " }],
    ["empty hook source", { ...FIXTURE_BRIEF, hooks: [{ text: "Posted", source: "" }] }],
    ["blank angle line", { ...FIXTURE_BRIEF, angle: [""] }],
    ["unknown coverage", { ...FIXTURE_BRIEF, coverage: "full" }],
    ["date without offset", { ...FIXTURE_BRIEF, createdAt: "2026-11-26T09:30:00" }],
    [
      "ftp source url",
      { ...FIXTURE_BRIEF, sources: [{ title: "Files", url: "ftp://tonx.example/a" }] },
    ],
    [
      "javascript source url",
      { ...FIXTURE_BRIEF, sources: [{ title: "Bad", url: "javascript:alert(1)" }] },
    ],
    ["relative source url", { ...FIXTURE_BRIEF, sources: [{ title: "Rel", url: "/demo-day" }] }],
  ];

  test.each(invalid)("rejects %s", (_label, value) => {
    expect(ok(BriefSchema, value)).toBe(false);
  });

  const hook = (i: number) => ({ text: `Hook ${i}`, source: "LinkedIn, Nov 18" });
  const line = (i: number) => `Line ${i}`;
  const source = (i: number) => ({ title: `Source ${i}`, url: `https://example.com/${i}` });
  const limits: Array<[keyof Brief, number, (i: number) => unknown]> = [
    ["hooks", 4, hook],
    ["beliefs", 2, line],
    ["history", 3, line],
    ["angle", 3, line],
    ["avoid", 2, line],
    ["lessons", 2, line],
    ["sources", 8, source],
  ];

  test.each(limits)("%s holds at most %i", (field, max, make) => {
    expect(ok(BriefSchema, { ...FIXTURE_BRIEF, [field]: times(max, make) })).toBe(true);
    expect(ok(BriefSchema, { ...FIXTURE_BRIEF, [field]: times(max + 1, make) })).toBe(false);
  });

  test("a brief stored before it had a company line or beliefs still parses, without either", () => {
    const { beliefs: _, ...stored } = FIXTURE_BRIEF;
    const { companyLine: __, ...person } = FIXTURE_BRIEF.person;
    const parsed = BriefSchema.parse({ ...stored, person });
    expect(parsed).not.toHaveProperty("beliefs");
    expect(parsed.person).not.toHaveProperty("companyLine");
    expect(parsed.person).toEqual(person);
  });

  test("the company line and the beliefs are trimmed, and neither may be blank", () => {
    const brief = {
      ...FIXTURE_BRIEF,
      person: { ...FIXTURE_BRIEF.person, companyLine: " TonX funds teams on TON " },
      beliefs: [" Believes in real users "],
    };
    const parsed = BriefSchema.parse(brief);
    expect([parsed.person.companyLine, parsed.beliefs]).toEqual([
      "TonX funds teams on TON",
      ["Believes in real users"],
    ]);
    expect(ok(BriefSchema, { ...brief, beliefs: [" "] })).toBe(false);
    expect(ok(BriefSchema, { ...brief, person: { ...brief.person, companyLine: " " } })).toBe(
      false,
    );
  });

  test("every line of the fixture brief fits its slot on the lens", () => {
    const { person } = FIXTURE_BRIEF;
    const lines: Array<[string, LensSlot]> = [
      [person.headline, BRIEF_SLOTS.headline],
      [person.companyLine ?? "", BRIEF_SLOTS.companyLine],
      [FIXTURE_BRIEF.goal, BRIEF_SLOTS.goal],
      [FIXTURE_BRIEF.opener, BRIEF_SLOTS.opener],
      [FIXTURE_BRIEF.ask, BRIEF_SLOTS.ask],
      ...FIXTURE_BRIEF.hooks.map(({ text }): [string, LensSlot] => [text, BRIEF_SLOTS.hook]),
      ...[
        [FIXTURE_BRIEF.beliefs ?? [], BRIEF_SLOTS.belief] as const,
        [FIXTURE_BRIEF.history, BRIEF_SLOTS.history] as const,
        [FIXTURE_BRIEF.angle, BRIEF_SLOTS.angle] as const,
        [FIXTURE_BRIEF.avoid, BRIEF_SLOTS.avoid] as const,
        [FIXTURE_BRIEF.lessons, BRIEF_SLOTS.lesson] as const,
      ].flatMap(([texts, slot]) => texts.map((text): [string, LensSlot] => [text, slot])),
    ];
    expect(lines.filter(([text, slot]) => !fitsSlot(text, slot))).toEqual([]);
  });

  test("a brief without prepared answers parses with an empty list", () => {
    const { ifAsked: _, ...before } = FIXTURE_BRIEF;
    expect(before).not.toHaveProperty("ifAsked");
    expect(BriefSchema.parse(before).ifAsked).toEqual([]);
  });

  test("ifAsked holds twelve items of a 53-character question and a 110-character answer", () => {
    expect(BRIEF_LIMITS.ifAsked).toBe(12);
    expect(IF_ASKED_LIMITS).toEqual({ question: 53, answer: 110, answerLines: 2 });
    const item = (i: number) => ({ question: `${i}`.padEnd(53, "q"), answer: "a".repeat(110) });
    const brief = { ...FIXTURE_BRIEF, ifAsked: times(12, item) };
    expect(BriefSchema.parse(brief).ifAsked).toEqual(times(12, item));
    expect(ok(BriefSchema, { ...FIXTURE_BRIEF, ifAsked: times(13, item) })).toBe(false);
  });

  test.each<[string, unknown]>([
    ["a 54-character question", { question: "q".repeat(54), answer: "Yes." }],
    ["a 111-character answer", { question: "Why?", answer: "a".repeat(111) }],
    ["an empty question", { question: " ", answer: "Yes." }],
    ["an empty answer", { question: "Why?", answer: "" }],
    ["a missing answer", { question: "Why?" }],
  ])("ifAsked rejects %s", (_label, item) => {
    expect(ok(BriefSchema, { ...FIXTURE_BRIEF, ifAsked: [item] })).toBe(false);
  });
});

describe("Cue", () => {
  test("accepts exactly 140 characters and rejects 141", () => {
    expect(ok(CueSchema, { id: "c", kind: "fact", text: "x".repeat(140) })).toBe(true);
    expect(ok(CueSchema, { id: "c", kind: "fact", text: "x".repeat(141) })).toBe(false);
  });

  test("keeps risk when it is set and leaves it out when it is not", () => {
    expect(CueSchema.parse({ id: "c", kind: "say", text: "Hi", risk: true })).toEqual({
      id: "c",
      kind: "say",
      text: "Hi",
      risk: true,
    });
    expect(CueSchema.parse({ id: "c", kind: "say", text: "Hi" })).toEqual({
      id: "c",
      kind: "say",
      text: "Hi",
    });
  });

  const invalid: Array<[string, unknown]> = [
    ["risk that is not a boolean", { id: "c", kind: "say", text: "Hi", risk: "yes" }],
    ["unknown kind", { id: "c", kind: "joke", text: "Ha" }],
    ["empty text", { id: "c", kind: "say", text: "  " }],
    ["empty id", { id: "", kind: "say", text: "Hi" }],
  ];

  test.each(invalid)("rejects %s", (_label, value) => {
    expect(ok(CueSchema, value)).toBe(false);
  });
});

describe("enums", () => {
  test("ResearchStep lists the seven steps", () => {
    expect(ResearchStepSchema.options).toEqual([
      "profile",
      "playbook",
      "people",
      "posts",
      "web",
      "x",
      "writing",
    ]);
    expect(ok(ResearchStepSchema, "linkedin")).toBe(false);
  });

  test("ResearchStatus lists the four statuses", () => {
    expect(ResearchStatusSchema.options).toEqual(["started", "done", "skipped", "failed"]);
    expect(ok(ResearchStatusSchema, "timeout")).toBe(false);
  });

  test("Speaker is me, them, or unknown", () => {
    expect(SpeakerSchema.options).toEqual(["me", "them", "unknown"]);
    expect(ok(SpeakerSchema, "both")).toBe(false);
  });
});

describe("Debrief", () => {
  test("allows an empty next step and empty lists", () => {
    const bare: Debrief = {
      ...FIXTURE_DEBRIEF,
      outcome: "unclear",
      wentWell: [],
      improve: [],
      commitments: [],
      nextStep: "",
      lessons: [],
    };
    expect(ok(DebriefSchema, bare)).toBe(true);
  });

  const invalid: Array<[string, unknown]> = [
    ["unknown outcome", { ...FIXTURE_DEBRIEF, outcome: "won" }],
    ["empty recap", { ...FIXTURE_DEBRIEF, recap: "" }],
    ["unknown commitment owner", { ...FIXTURE_DEBRIEF, commitments: [{ owner: "us", text: "x" }] }],
    ["empty commitment text", { ...FIXTURE_DEBRIEF, commitments: [{ owner: "me", text: " " }] }],
  ];

  test.each(invalid)("rejects %s", (_label, value) => {
    expect(ok(DebriefSchema, value)).toBe(false);
  });

  const line = (i: number) => `Line ${i}`;
  const commitment = (i: number) => ({ owner: "me", text: `Promise ${i}` });
  const limits: Array<[keyof Debrief, number, (i: number) => unknown]> = [
    ["wentWell", 3, line],
    ["improve", 3, line],
    ["commitments", 5, commitment],
    ["lessons", 2, line],
  ];

  test.each(limits)("%s holds at most %i", (field, max, make) => {
    expect(ok(DebriefSchema, { ...FIXTURE_DEBRIEF, [field]: times(max, make) })).toBe(true);
    expect(ok(DebriefSchema, { ...FIXTURE_DEBRIEF, [field]: times(max + 1, make) })).toBe(false);
  });
});

describe("ConversationSummary", () => {
  const summary: ConversationSummary = {
    conversationId: "conv-elena-volkova",
    personName: "Elena Volkova",
    company: "TonX",
    goal: "get a Demo Day slot",
    outcome: "progress",
    atIso: "2026-11-26T10:15:00.000Z",
  };

  test("accepts a summary with an empty goal", () => {
    expect(ConversationSummarySchema.parse({ ...summary, goal: "" })).toEqual({
      ...summary,
      goal: "",
    });
  });

  const invalid: Array<[string, unknown]> = [
    ["empty person name", { ...summary, personName: "" }],
    ["unknown outcome", { ...summary, outcome: "won" }],
    ["date without offset", { ...summary, atIso: "2026-11-26" }],
  ];

  test.each(invalid)("rejects %s", (_label, value) => {
    expect(ok(ConversationSummarySchema, value)).toBe(false);
  });
});
