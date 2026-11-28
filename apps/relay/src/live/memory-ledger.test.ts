import type { Brief, IfAsked } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TIM_BRIEF } from "../testing";
import {
  type ConversationLedger,
  createLedgerRefiner,
  EMPTY_LEDGER,
  extractLedgerUpdate,
  formatLedgerContext,
  LEDGER_LIMITS,
  LEDGER_REFINE_SYSTEM,
  type LedgerGenerateRequest,
  type LedgerRefinement,
  type LedgerTurn,
  mergedPreparedAnswers,
  mergeRefinement,
  readLedgerRefinement,
} from "./memory-ledger";

const WEARER = {
  wearerName: "Om Alve",
  wearerSummary:
    "Builds StudyLoop in Swift, an iOS planner with 1,200 weekly users. Interned at Mintline shipping the refund flow.",
};

const extract = (turns: LedgerTurn[], ledger: ConversationLedger = EMPTY_LEDGER) =>
  extractLedgerUpdate(ledger, turns, TIM_BRIEF, WEARER);

const them = (text: string): LedgerTurn => ({ speaker: "them", text });
const me = (text: string): LedgerTurn => ({ speaker: "me", text });
const names = (ledger: ConversationLedger) => ledger.mentionedPeople.map(({ name }) => name);

describe("extractLedgerUpdate: people", () => {
  test("keeps a referral with the clause said after the name", () => {
    const ledger = extract([
      me("I'd love to work on on-device models."),
      them("You should ask Sam McAndish from the AI department, he runs that."),
    ]);
    expect(ledger.mentionedPeople).toEqual([
      { name: "Sam McAndish", context: "from the AI department", turnIndex: 1 },
    ]);
  });

  test("takes the context from the clause that follows the name", () => {
    const ledger = extract([
      them("Talk to Sarah Chen on Infra."),
      them("Or email Alex Rivera about the summer program."),
      them("We hire through Priya Shah, our head of design."),
      them("I know Jordan Lee."),
    ]);
    expect(ledger.mentionedPeople).toEqual([
      { name: "Sarah Chen", context: "on Infra", turnIndex: 0 },
      { name: "Alex Rivera", context: "about the summer program", turnIndex: 1 },
      { name: "Priya Shah", context: "our head of design", turnIndex: 2 },
      { name: "Jordan Lee", context: "", turnIndex: 3 },
    ]);
  });

  test("never starts a name with the word that starts a sentence", () => {
    const ledger = extract([them("Ask Sam McAndish. Thanks Sarah. Great Question.")]);
    expect(names(ledger)).toEqual(["Sam McAndish"]);
  });

  test("never lists the wearer, the other person, or names from the brief and profile", () => {
    const ledger = extract([
      me("Hi, I'm Om Alve and I met Tim Cook once."),
      them("Loved the Swift Student Challenge this year."),
      me("I built it at Mintline Labs, then demoed it at Apple Park."),
    ]);
    expect(ledger.mentionedPeople).toEqual([]);
  });

  test("handles possessives, curly quotes, and Mc, Mac, and O' surnames", () => {
    const ledger = extract([
      them("I think Sam McAndish\u2019s team is hiring."),
      them("You could ask Ryan O'Brien or Lucy MacDonald."),
    ]);
    expect(ledger.mentionedPeople).toEqual([
      { name: "Sam McAndish", context: "team is hiring", turnIndex: 0 },
      { name: "Ryan O'Brien", context: "or Lucy MacDonald", turnIndex: 1 },
      { name: "Lucy MacDonald", context: "", turnIndex: 1 },
    ]);
  });
});

describe("extractLedgerUpdate: commitments", () => {
  test("keeps each side's promises, as the debrief reads them", () => {
    const ledger = extract([
      me("Yeah, totally. I'll send you the deck tonight."),
      them("Great. I will pass it to the team."),
      { speaker: "unknown", text: "I'll be right back." },
    ]);
    expect(ledger.commitments).toEqual([
      "Wearer: I'll send you the deck tonight",
      "Them: I will pass it to the team",
    ]);
  });

  test("caps a long promise", () => {
    const ledger = extract([
      me(
        "I'll send you the full write-up of the StudyLoop retention analysis with every weekly cohort chart.",
      ),
    ]);
    const [line = ""] = ledger.commitments;
    expect(line.length).toBeLessThanOrEqual(LEDGER_LIMITS.lineChars);
    expect(line.startsWith("Wearer: I'll send you the full write-up")).toBe(true);
  });

  test("drops a repeat in any case", () => {
    const ledger = extract([
      me("I'll send the deck."),
      me("i'll SEND the deck!"),
      them("I'll send the deck."),
    ]);
    expect(ledger.commitments).toEqual(["Wearer: I'll send the deck"]);
  });
});

describe("extractLedgerUpdate: covered points", () => {
  test("keeps the wearer's numbers, profile projects, and ask, and nothing of theirs", () => {
    const ledger = extract([
      me("So StudyLoop has 1,200 weekly users now. I love coffee."),
      them("We have 40 interns at Apple."),
      me("At Mintline I shipped the refund flow end to end."),
      me("Could I apply for a software engineering internship next summer?"),
      me("What does your team work on?"),
    ]);
    expect(ledger.coveredPoints).toEqual([
      "So StudyLoop has 1,200 weekly users now.",
      "At Mintline I shipped the refund flow end to end.",
      "Ask made: Could I apply for a software engineering internship next summer?",
    ]);
  });

  test("drops a point the wearer repeats in other words", () => {
    const ledger = extract([
      me("StudyLoop has 1,200 weekly users."),
      me("Yeah StudyLoop has 1,200 weekly users."),
    ]);
    expect(ledger.coveredPoints).toEqual(["StudyLoop has 1,200 weekly users."]);
  });
});

describe("extractLedgerUpdate: bookkeeping", () => {
  test("reads only turns after updatedThroughTurn and returns the same ledger with none", () => {
    const first = extract([me("StudyLoop has 1,200 weekly users.")]);
    expect(first.updatedThroughTurn).toBe(1);
    expect(extract([me("StudyLoop has 1,200 weekly users.")], first)).toBe(first);
    const second = extract(
      [me("Rewritten turn with 99 numbers."), them("Ask Sam McAndish.")],
      first,
    );
    expect(second.updatedThroughTurn).toBe(2);
    expect(second.coveredPoints).toEqual(["StudyLoop has 1,200 weekly users."]);
    expect(second.mentionedPeople).toEqual([{ name: "Sam McAndish", context: "", turnIndex: 1 }]);
  });

  test("caps every list, keeping the earliest", () => {
    const projects = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota"];
    const people = [
      "Ava Brown",
      "Ben Clark",
      "Cleo Davis",
      "Dan Evans",
      "Eve Foster",
      "Finn Gray",
      "Gus Hill",
    ];
    const things = ["deck", "resume", "link", "video", "notes", "slides", "code", "demo"];
    const ledger = extract([
      ...projects.map((project, at) => me(`The ${project} project reached ${at + 1}00 users.`)),
      ...people.map((name) => them(`Ask ${name} about it.`)),
      ...things.map((thing) => them(`I'll send the ${thing} soon.`)),
    ]);
    expect(ledger.coveredPoints).toHaveLength(LEDGER_LIMITS.coveredPoints);
    expect(ledger.coveredPoints[0]).toBe("The alpha project reached 100 users.");
    expect(names(ledger)).toEqual(people.slice(0, LEDGER_LIMITS.mentionedPeople));
    expect(ledger.commitments).toHaveLength(LEDGER_LIMITS.commitments);
    expect(ledger.updatedThroughTurn).toBe(24);
  });

  test("works without a brief or a wearer", () => {
    const ledger = extractLedgerUpdate(
      EMPTY_LEDGER,
      [them("Talk to Sarah Chen on Infra. I'll intro you.")],
      null,
    );
    expect(ledger.mentionedPeople).toEqual([
      { name: "Sarah Chen", context: "on Infra", turnIndex: 0 },
    ]);
    expect(ledger.commitments).toEqual(["Them: I'll intro you"]);
  });

  test("reads each new turn in well under a millisecond", () => {
    const script = [
      me("StudyLoop has 1,200 weekly users and I built it in Swift."),
      them("Nice. You should ask Sam McAndish from the AI department about that."),
      me("I'll send you the TestFlight link tonight."),
      them("Let's set up a call next week. Email me your resume."),
    ];
    const turns = Array.from({ length: 200 }, (_, at) => script[at % script.length] ?? me(""));
    let ledger = EMPTY_LEDGER;
    const started = performance.now();
    for (let end = 1; end <= turns.length; end += 1) ledger = extract(turns.slice(0, end), ledger);
    expect((performance.now() - started) / turns.length).toBeLessThan(1);
    expect(ledger.updatedThroughTurn).toBe(200);
  });
});

const LEDGER: ConversationLedger = {
  coveredPoints: ["StudyLoop has 1,200 weekly users.", "Shipped Mintline refund flow."],
  mentionedPeople: [
    { name: "Sam McAndish", context: "AI department", turnIndex: 4 },
    { name: "Alex Rivera", context: "", turnIndex: 6 },
  ],
  commitments: ["Wearer: I'll send the deck tonight", "Them: Email me your resume"],
  rollingIfAsked: [],
  updatedThroughTurn: 9,
};

describe("formatLedgerContext", () => {
  test("is empty for an empty ledger", () => {
    expect(formatLedgerContext(EMPTY_LEDGER)).toBe("");
  });

  test("lists people, commitments, and covered points on their own lines", () => {
    expect(formatLedgerContext(LEDGER)).toBe(
      [
        "People mentioned: Sam McAndish (AI department); Alex Rivera",
        "Commitments: Wearer: I'll send the deck tonight; Them: Email me your resume",
        "Wearer already covered: StudyLoop has 1,200 weekly users.; Shipped Mintline refund flow.",
      ].join("\n"),
    );
  });

  test("fits the limit with whole items, giving every section a turn", () => {
    expect(formatLedgerContext(LEDGER, 160)).toBe(
      [
        "People mentioned: Sam McAndish (AI department)",
        "Commitments: Wearer: I'll send the deck tonight",
        "Wearer already covered: StudyLoop has 1,200 weekly users.",
      ].join("\n"),
    );
  });

  test("stays under the 350 character default, in plain ASCII", () => {
    const full: ConversationLedger = {
      ...LEDGER,
      coveredPoints: Array.from(
        { length: 8 },
        (_, at) => `Point ${at} \u2014 shipped \u201cthing\u201d to ${at}0 users`,
      ),
      commitments: Array.from({ length: 6 }, (_, at) => `Them: I\u2019ll send item ${at} soon`),
    };
    const summary = formatLedgerContext(full);
    expect(summary.length).toBeLessThanOrEqual(LEDGER_LIMITS.summaryChars);
    expect(summary).toMatch(/^[\x20-\x7e\n]*$/);
    expect(summary).toContain('Point 0 - shipped "thing" to 00 users');
  });
});

const SCALE: IfAsked = {
  question: "Have you shipped at scale?",
  answer: "Cite StudyLoop 1,200 weekly users",
};
const ROLLING: IfAsked = {
  question: "How did you get those users?",
  answer: "Mention App Store launch",
};

describe("mergedPreparedAnswers", () => {
  test("puts the brief's answers first, then rolling ones, without repeated questions", () => {
    const brief: Brief = { ...TIM_BRIEF, ifAsked: [SCALE] };
    const ledger = {
      ...EMPTY_LEDGER,
      rollingIfAsked: [ROLLING, { question: "have you SHIPPED at scale", answer: "Other" }],
    };
    expect(mergedPreparedAnswers(brief, ledger)).toEqual([SCALE, ROLLING]);
  });

  test("serves rolling answers without a brief, and a brief without rolling ones", () => {
    expect(mergedPreparedAnswers(null, { ...EMPTY_LEDGER, rollingIfAsked: [ROLLING] })).toEqual([
      ROLLING,
    ]);
    expect(mergedPreparedAnswers({ ...TIM_BRIEF, ifAsked: [SCALE] }, EMPTY_LEDGER)).toEqual([
      SCALE,
    ]);
  });

  test("caps the bank the matcher chooses from", () => {
    const bank = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, at) => ({
        question: `${prefix} question ${at}?`,
        answer: "Cite StudyLoop users",
      }));
    const brief: Brief = { ...TIM_BRIEF, ifAsked: bank("Brief", 12) };
    const merged = mergedPreparedAnswers(brief, {
      ...EMPTY_LEDGER,
      rollingIfAsked: bank("Rolling", 6),
    });
    expect(merged).toHaveLength(LEDGER_LIMITS.preparedAnswers);
    expect(merged.at(-1)?.question).toBe("Rolling question 3?");
  });
});

describe("readLedgerRefinement", () => {
  test("reads an object or JSON inside text, filling missing lists", () => {
    expect(readLedgerRefinement({ commitments: ["Them: Email me"] })).toEqual({
      coveredPoints: [],
      mentionedPeople: [],
      commitments: ["Them: Email me"],
      rollingIfAsked: [],
    });
    const fenced =
      '```json\n{"coveredPoints":["Cited 1,200 users"],"mentionedPeople":[{"name":"Sam McAndish"}]}\n```';
    expect(readLedgerRefinement(fenced)).toEqual({
      coveredPoints: ["Cited 1,200 users"],
      mentionedPeople: [{ name: "Sam McAndish", context: "" }],
      commitments: [],
      rollingIfAsked: [],
    });
  });

  test("drops a malformed list and rejects an unreadable answer", () => {
    expect(
      readLedgerRefinement({ coveredPoints: "nope", commitments: ["ok"] })?.coveredPoints,
    ).toEqual([]);
    expect(readLedgerRefinement("no json here")).toBeNull();
    expect(readLedgerRefinement("{broken")).toBeNull();
    expect(readLedgerRefinement(null)).toBeNull();
  });
});

describe("mergeRefinement", () => {
  const empty: LedgerRefinement = {
    coveredPoints: [],
    mentionedPeople: [],
    commitments: [],
    rollingIfAsked: [],
  };

  test("keeps rolling answers that fit the lens as 3 to 5 word cues, newest first", () => {
    const old: IfAsked = { question: "Why Apple?", answer: "Learn Swift tooling at source" };
    const merged = mergeRefinement(
      { ...LEDGER, rollingIfAsked: [old] },
      {
        ...empty,
        rollingIfAsked: [
          { question: "How did you get those users?", answer: "Mention App Store launch" },
          { question: "Did StudyLoop make money?", answer: "Admit" },
          { question: "x".repeat(60), answer: "Cite StudyLoop weekly users" },
          { question: "What was hardest at Mintline?", answer: "Cite refund flow edge cases" },
          { question: "Who else uses it?", answer: "Mention classmates at Dubai uni" },
          { question: "Why Apple?", answer: "Prefer hardware plus software craft" },
        ],
      },
      TIM_BRIEF,
    );
    expect(merged.rollingIfAsked).toEqual([
      { question: "How did you get those users?", answer: "Mention App Store launch" },
      { question: "What was hardest at Mintline?", answer: "Cite refund flow edge cases" },
      { question: "Who else uses it?", answer: "Mention classmates at Dubai uni" },
      old,
    ]);
  });

  test("caps rolling answers at six and never moves updatedThroughTurn", () => {
    let ledger = LEDGER;
    for (const round of [0, 1, 2]) {
      const rollingIfAsked = [0, 1, 2].map((at) => {
        const n = round * 3 + at;
        return { question: `Round ${round} question ${at}?`, answer: `Cite w${n}a w${n}b w${n}c` };
      });
      ledger = mergeRefinement(ledger, { ...empty, rollingIfAsked }, TIM_BRIEF);
    }
    expect(ledger.rollingIfAsked).toHaveLength(LEDGER_LIMITS.rollingIfAsked);
    expect(ledger.rollingIfAsked[0]?.question).toBe("Round 2 question 0?");
    expect(ledger.updatedThroughTurn).toBe(LEDGER.updatedThroughTurn);
  });

  test("adds new people, points, and commitments, skipping repeats, own names, and junk", () => {
    const merged = mergeRefinement(
      LEDGER,
      {
        coveredPoints: ["studyloop has 1,200 weekly users", "Interned at Mintline in 2026"],
        mentionedPeople: [
          { name: "Sam McAndish", context: "AI dept" },
          { name: "Priya Shah", context: "design lead" },
          { name: "Tim Cook", context: "" },
          { name: "Om", context: "" },
          { name: "not a name", context: "" },
          { name: "Robert'); DROP TABLE", context: "" },
        ],
        commitments: ["Them: email me your resume", "Wearer: Send TestFlight link"],
        rollingIfAsked: [],
      },
      TIM_BRIEF,
      "Om Alve",
    );
    expect(merged.coveredPoints).toEqual([...LEDGER.coveredPoints, "Interned at Mintline in 2026"]);
    expect(merged.mentionedPeople).toEqual([
      ...LEDGER.mentionedPeople,
      { name: "Priya Shah", context: "design lead", turnIndex: 8 },
    ]);
    expect(merged.commitments).toEqual([...LEDGER.commitments, "Wearer: Send TestFlight link"]);
  });

  test("a full name upgrades a lone first name the ledger holds", () => {
    const ledger = {
      ...EMPTY_LEDGER,
      mentionedPeople: [{ name: "Sam", context: "AI team", turnIndex: 2 }],
    };
    const merged = mergeRefinement(
      ledger,
      { ...empty, mentionedPeople: [{ name: "Sam McAndish", context: "" }] },
      TIM_BRIEF,
    );
    expect(merged.mentionedPeople).toEqual([
      { name: "Sam McAndish", context: "AI team", turnIndex: 2 },
    ]);
  });
});

type Call = {
  request: LedgerGenerateRequest;
  resolve(answer: unknown): void;
  reject(error: Error): void;
};

describe("createLedgerRefiner", () => {
  let calls: Call[];
  let ledger: ConversationLedger;
  const generate = (request: LedgerGenerateRequest) =>
    new Promise<unknown>((resolve, reject) => calls.push({ request, resolve, reject }));
  const refiner = (timeoutMs?: number) =>
    createLedgerRefiner({
      generate,
      read: () => ledger,
      write: (next) => {
        ledger = next;
      },
      wearerName: "Om Alve",
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
  const TURNS = [me("StudyLoop has 1,200 weekly users."), them("How did you get them?")];
  const ANSWER = {
    rollingIfAsked: [{ question: "Did you pay for ads?", answer: "Credit word of mouth" }],
    mentionedPeople: [{ name: "Sam McAndish", context: "AI department" }],
  };
  const turns = (count: number) => Array.from({ length: count }, (_, at) => me(`Turn ${at}`));

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    ledger = EMPTY_LEDGER;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("does nothing without a generator", async () => {
    const write = vi.fn();
    const quiet = createLedgerRefiner({ generate: null, read: () => ledger, write });
    await quiet.refresh(TURNS, TIM_BRIEF, WEARER.wearerSummary);
    expect(write).not.toHaveBeenCalled();
    expect(quiet.busy()).toBe(false);
  });

  test("asks with the profile and brief, and merges into the ledger as it is when the answer lands", async () => {
    const done = refiner().refresh(TURNS, TIM_BRIEF, WEARER.wearerSummary);
    const [call] = calls;
    expect(call?.request.system).toBe(LEDGER_REFINE_SYSTEM);
    expect(call?.request.user).toContain("Wearer profile: Builds StudyLoop in Swift");
    expect(call?.request.user).toContain("Brief on Tim Cook, Apple: CEO of Apple");
    expect(call?.request.user).toContain("Them: How did you get them?");
    // The structural extractor moves the ledger on while the call is out.
    ledger = extractLedgerUpdate(ledger, TURNS, TIM_BRIEF, WEARER);
    call?.resolve(JSON.stringify(ANSWER));
    await done;
    expect(ledger).toEqual({
      coveredPoints: ["StudyLoop has 1,200 weekly users."],
      mentionedPeople: [{ name: "Sam McAndish", context: "AI department", turnIndex: 1 }],
      commitments: [],
      rollingIfAsked: [{ question: "Did you pay for ads?", answer: "Credit word of mouth" }],
      updatedThroughTurn: 2,
    });
  });

  test("skips a refresh with fewer than two new turns since the last call", async () => {
    const refine = refiner();
    await refine.refresh(turns(1), TIM_BRIEF, "");
    expect(calls).toHaveLength(0);
    const first = refine.refresh(turns(2), TIM_BRIEF, "");
    calls[0]?.resolve({});
    await first;
    await refine.refresh(turns(3), TIM_BRIEF, "");
    expect(calls).toHaveLength(1);
    const second = refine.refresh(turns(4), TIM_BRIEF, "");
    expect(calls).toHaveLength(2);
    calls[1]?.resolve({});
    await second;
  });

  test("keeps one call in flight and runs the newest waiting refresh once after it", async () => {
    const refine = refiner();
    const all = [2, 3, 4, 5].map((count) => refine.refresh(turns(count), TIM_BRIEF, ""));
    expect(refine.busy()).toBe(true);
    expect(calls).toHaveLength(1);
    calls[0]?.resolve({});
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.request.user).toContain("Wearer: Turn 4");
    calls[1]?.resolve({});
    await Promise.all(all);
    expect(calls).toHaveLength(2);
    expect(refine.busy()).toBe(false);
  });

  test("drops a waiting refresh with too few new turns", async () => {
    const refine = refiner();
    const all = [2, 3].map((count) => refine.refresh(turns(count), TIM_BRIEF, ""));
    calls[0]?.resolve({});
    await Promise.all(all);
    expect(calls).toHaveLength(1);
  });

  test("ignores a call that times out, and aborts its signal", async () => {
    const done = refiner(500).refresh(TURNS, TIM_BRIEF, "");
    await vi.advanceTimersByTimeAsync(500);
    await done;
    expect(calls[0]?.request.signal.aborted).toBe(true);
    calls[0]?.resolve(ANSWER);
    await vi.advanceTimersByTimeAsync(0);
    expect(ledger).toBe(EMPTY_LEDGER);
  });

  test("ignores a failed call, an unreadable answer, and a generator that throws at once", async () => {
    const refine = refiner();
    const failed = refine.refresh(turns(2), TIM_BRIEF, "");
    calls[0]?.reject(new Error("model down"));
    await expect(failed).resolves.toBeUndefined();
    const unreadable = refine.refresh(turns(4), TIM_BRIEF, "");
    calls[1]?.resolve("not json");
    await unreadable;
    const throwing = createLedgerRefiner({
      generate: () => {
        throw new Error("boom");
      },
      read: () => ledger,
      write: (next) => {
        ledger = next;
      },
    });
    await expect(throwing.refresh(TURNS, TIM_BRIEF, "")).resolves.toBeUndefined();
    expect(ledger).toBe(EMPTY_LEDGER);
  });

  test("abort stops the call in flight, drops what waits, and ends later refreshes", async () => {
    const refine = refiner();
    const all = [2, 4].map((count) => refine.refresh(turns(count), TIM_BRIEF, ""));
    refine.abort();
    await Promise.all(all);
    expect(calls[0]?.request.signal.aborted).toBe(true);
    calls[0]?.resolve(ANSWER);
    await refine.refresh(turns(8), TIM_BRIEF, "");
    expect(calls).toHaveLength(1);
    expect(ledger).toBe(EMPTY_LEDGER);
    expect(refine.busy()).toBe(false);
  });
});
