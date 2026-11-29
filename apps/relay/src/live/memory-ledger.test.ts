import { describe, expect, test } from "vitest";
import { TIM_BRIEF } from "../testing";
import {
  type ConversationLedger,
  EMPTY_LEDGER,
  extractLedgerUpdate,
  formatLedgerContext,
  LEDGER_LIMITS,
  type LedgerTurn,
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
