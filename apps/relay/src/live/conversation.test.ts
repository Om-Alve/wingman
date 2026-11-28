import { describe, expect, test } from "vitest";
import { ALEX, ELENA, TIM_BRIEF } from "../testing";
import {
  type Added,
  addFinal,
  endedTurns,
  type FinalSegment,
  liveHints,
  profileTerms,
  turnSoFar,
} from "./conversation";

describe("addFinal", () => {
  const seg = (voice: number | null, text: string, turnEnd: boolean): FinalSegment => ({
    voice,
    role: "unknown",
    text,
    turnEnd,
  });

  function run(steps: readonly FinalSegment[]): Added {
    let added: Added = { turns: [], facts: [], turnOpen: false, ended: [] };
    const ended: number[] = [];
    steps.forEach((step, index) => {
      added = addFinal(added.turns, added.facts, added.turnOpen, step, 1_000 * (index + 1));
      ended.push(...added.ended);
    });
    return { ...added, ended };
  }

  test("finals from one voice join one turn until a turn end, and a new voice starts a turn", () => {
    expect(
      run([
        seg(0, "Hi, I'm Om.", false),
        seg(0, " I build apps. ", true),
        seg(0, "Big fan.", true),
        seg(1, "Thanks.", false),
        seg(0, "Sure.", false),
        seg(0, "", true),
        seg(1, "What do you build?", false),
      ]),
    ).toEqual({
      turns: [
        { speaker: "unknown", text: "Hi, I'm Om. I build apps.", atMs: 1_000 },
        { speaker: "unknown", text: "Big fan.", atMs: 3_000 },
        { speaker: "unknown", text: "Thanks.", atMs: 4_000 },
        { speaker: "unknown", text: "Sure.", atMs: 5_000 },
        { speaker: "unknown", text: "What do you build?", atMs: 7_000 },
      ],
      facts: [
        { voice: 0, roles: ["unknown", "unknown"] },
        { voice: 0, roles: ["unknown"] },
        { voice: 1, roles: ["unknown"] },
        { voice: 0, roles: ["unknown"] },
        { voice: 1, roles: ["unknown"] },
      ],
      turnOpen: true,
      ended: [0, 1, 2, 3],
    });
  });

  test("each segment's role is kept with its turn", () => {
    const added = run([
      { voice: 0, role: "self", text: "Hi.", turnEnd: false },
      { voice: 0, role: "unknown", text: "I'm Om.", turnEnd: true },
    ]);
    expect(added.facts).toEqual([{ voice: 0, roles: ["self", "unknown"] }]);
  });

  test("an empty final adds no turn and only closes the open one", () => {
    expect(run([seg(1, "  ", false)])).toEqual({
      turns: [],
      facts: [],
      turnOpen: false,
      ended: [],
    });
    const added = run([seg(1, "So", false), seg(1, "", true), seg(1, "anyway.", true)]);
    expect(added.turns).toEqual([
      { speaker: "unknown", text: "So", atMs: 1_000 },
      { speaker: "unknown", text: "anyway.", atMs: 3_000 },
    ]);
    expect(added.ended).toEqual([0, 1]);
  });

  test("a few words from another voice mid-sentence do not split the open turn", () => {
    expect(
      run([
        seg(1, "I joined Apple in 2010 and", false),
        seg(0, "Mm-hm.", false),
        seg(1, "then moved to the Watch team, where", false),
        seg(0, "makes sense", true),
      ]),
    ).toEqual({
      turns: [
        {
          speaker: "unknown",
          text: "I joined Apple in 2010 and then moved to the Watch team, where",
          atMs: 1_000,
        },
      ],
      facts: [{ voice: 1, roles: ["unknown", "unknown"] }],
      turnOpen: false,
      ended: [0],
    });
  });

  test("the glasses' roles tell an interjection apart when the recogniser has no voices", () => {
    const added = run([
      { voice: null, role: "other", text: "We are hiring for", turnEnd: false },
      { voice: null, role: "self", text: "Oh nice", turnEnd: false },
      { voice: null, role: "other", text: "the platform team.", turnEnd: true },
    ]);
    expect(added.turns.map((turn) => turn.text)).toEqual(["We are hiring for the platform team."]);
    expect(added.facts).toEqual([{ voice: null, roles: ["other", "other"] }]);
  });

  test.each<[string, string, string]>([
    ["after a finished sentence", "We are hiring.", "Yeah."],
    ["after a question", "Do you like Swift?", "Yeah."],
    ["when it asks something", "We are hiring for", "Which team?"],
    ["when it says more than two words", "We are hiring for", "I applied already"],
  ])("another voice takes its own turn %s", (_label, open, reply) => {
    const added = run([seg(1, open, false), seg(0, reply, true)]);
    expect(added.turns.map((turn) => turn.text)).toEqual([open, reply]);
    expect(added.ended).toEqual([0, 1]);
  });

  test("turnSoFar shows the open turn as it stands while someone else interjects", () => {
    const { turns, facts, turnOpen } = run([seg(1, "I joined Apple and", false)]);
    expect(turnSoFar(turns, facts, turnOpen, 0, "yeah")).toBe("I joined Apple and");
    expect(turnSoFar(turns, facts, turnOpen, 1, "left")).toBe("I joined Apple and left");
    expect(turnSoFar(turns, facts, turnOpen, 0, "I did too")).toBe("I did too");
  });

  test("endedTurns leaves out an open last turn", () => {
    const open = run([seg(0, "Hi.", true), seg(1, "So", false)]);
    expect(endedTurns(open)).toBe(1);
    expect(endedTurns({ ...open, turnOpen: false })).toBe(2);
  });
});

const OM = {
  name: "Om Alve",
  summary: [
    "Om Alve. AI Engineer at TurboML, building inference systems.",
    "Built smolGPT, a minimal GPT in PyTorch, and wrote about it in March.",
    "- Python, TypeScript, and Swift. Om ships every week.",
  ].join("\n"),
};

describe("liveHints", () => {
  test("lists the person, their company, the profile's name and names, then contact names, without duplicates", () => {
    expect(
      liveHints(TIM_BRIEF, OM, "Om", [ELENA, ALEX, { ...ALEX, id: "tim", name: "Tim Cook" }]),
    ).toEqual([
      "Tim Cook",
      "Apple",
      "Om Alve",
      "TurboML",
      "smolGPT",
      "PyTorch",
      "TypeScript",
      "Engineer",
      "Swift",
      "Elena Volkova",
      "Alex Chen",
    ]);
  });

  test("without a profile the account name stands in, and with neither only contact names", () => {
    expect(liveHints(null, null, "Om", [ALEX])).toEqual(["Om", "Alex Chen"]);
    expect(liveHints(null, null, null, [ALEX])).toEqual(["Alex Chen"]);
  });

  test("keeps at most 50 hints", () => {
    const many = Array.from({ length: 60 }, (_, n) => ({
      ...ALEX,
      id: `p${n}`,
      name: `Person ${n}`,
    }));
    const hints = liveHints(TIM_BRIEF, null, "Om", many);
    expect(hints).toHaveLength(50);
    expect(hints.at(-1)).toBe("Person 46");
  });
});

describe("profileTerms", () => {
  test.each<[string, string, string[]]>([
    [
      "mixed case first, then capitalised words mid-sentence",
      OM.summary,
      ["TurboML", "smolGPT", "PyTorch", "TypeScript", "Engineer", "Swift"],
    ],
    [
      "no sentence openers, months, or the wearer's own name",
      "Built it. Om Alve wrote Kite in March at Acme.",
      ["Kite", "Acme"],
    ],
    ["all caps and short words are left out", "Uses AI and GPT on AWS at MIT, via Go.", []],
    [
      "at most ten",
      Array.from({ length: 12 }, (_, n) => `uses Tool${String.fromCharCode(65 + n)}x`).join(" "),
      [
        "ToolAx",
        "ToolBx",
        "ToolCx",
        "ToolDx",
        "ToolEx",
        "ToolFx",
        "ToolGx",
        "ToolHx",
        "ToolIx",
        "ToolJx",
      ],
    ],
  ])("%s", (_label, summary, terms) => {
    expect(profileTerms(summary, "Om Alve")).toEqual(terms);
  });

  test("reads only the first 1500 characters", () => {
    expect(profileTerms(`${"word ".repeat(300)}uses TurboML`, "Om")).toEqual([]);
  });
});
