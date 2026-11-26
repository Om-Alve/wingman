import type { Speaker } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { ALEX, ELENA, TIM_BRIEF } from "../testing";
import {
  addFinal,
  EMPTY_SPEAKER_MAP,
  liveHints,
  mapSpeaker,
  profileTerms,
  type Turn,
} from "./conversation";

describe("mapSpeaker", () => {
  test("the first id heard is the wearer, every other id is them, and null is unknown", () => {
    const ids = [null, 3, 3, 0, 1, null, 3];
    let map = EMPTY_SPEAKER_MAP;
    const speakers: Speaker[] = [];
    for (const id of ids) {
      const mapped = mapSpeaker(map, id);
      map = mapped.map;
      speakers.push(mapped.speaker);
    }

    expect(speakers).toEqual(["unknown", "me", "me", "them", "them", "unknown", "me"]);
    expect(map).toEqual({ wearer: 3 });
  });
});

describe("addFinal", () => {
  type Step = { speaker: Speaker; text: string; turnEnd: boolean };

  function run(steps: readonly Step[]) {
    let turns: Turn[] = [];
    let turnOpen = false;
    steps.forEach((step, index) => {
      ({ turns, turnOpen } = addFinal(turns, turnOpen, step, 1_000 * (index + 1)));
    });
    return { turns, turnOpen };
  }

  test("consecutive finals from one speaker merge into one turn until a turn end", () => {
    expect(
      run([
        { speaker: "me", text: "Hi, I'm Om.", turnEnd: false },
        { speaker: "me", text: " I build apps. ", turnEnd: true },
        { speaker: "me", text: "Big fan.", turnEnd: true },
        { speaker: "them", text: "Thanks.", turnEnd: false },
        { speaker: "me", text: "Sure.", turnEnd: false },
        { speaker: "me", text: "", turnEnd: true },
        { speaker: "them", text: "What do you build?", turnEnd: false },
      ]),
    ).toEqual({
      turns: [
        { speaker: "me", text: "Hi, I'm Om. I build apps.", atMs: 1_000 },
        { speaker: "me", text: "Big fan.", atMs: 3_000 },
        { speaker: "them", text: "Thanks.", atMs: 4_000 },
        { speaker: "me", text: "Sure.", atMs: 5_000 },
        { speaker: "them", text: "What do you build?", atMs: 7_000 },
      ],
      turnOpen: true,
    });
  });

  test("an empty final adds no turn and only closes the open one", () => {
    expect(run([{ speaker: "them", text: "  ", turnEnd: false }])).toEqual({
      turns: [],
      turnOpen: false,
    });
    expect(
      run([
        { speaker: "them", text: "So", turnEnd: false },
        { speaker: "them", text: "", turnEnd: true },
        { speaker: "them", text: "anyway.", turnEnd: true },
      ]).turns,
    ).toEqual([
      { speaker: "them", text: "So", atMs: 1_000 },
      { speaker: "them", text: "anyway.", atMs: 3_000 },
    ]);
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
