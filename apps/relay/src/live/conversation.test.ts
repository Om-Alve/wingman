import type { Speaker } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { ALEX, ELENA, TIM_BRIEF } from "../testing";
import { addFinal, EMPTY_SPEAKER_MAP, liveHints, mapSpeaker, type Turn } from "./conversation";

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

describe("liveHints", () => {
  test("lists the person, their company, the wearer, then contact names, without duplicates", () => {
    expect(
      liveHints(TIM_BRIEF, "Om Alve", [ELENA, ALEX, { ...ALEX, id: "tim", name: "Tim Cook" }]),
    ).toEqual(["Tim Cook", "Apple", "Om Alve", "Elena Volkova", "Alex Chen"]);
  });

  test("with no brief and no wearer name, only contact names", () => {
    expect(liveHints(null, null, [ALEX])).toEqual(["Alex Chen"]);
  });

  test("keeps at most 50 hints", () => {
    const many = Array.from({ length: 60 }, (_, n) => ({
      ...ALEX,
      id: `p${n}`,
      name: `Person ${n}`,
    }));
    const hints = liveHints(TIM_BRIEF, "Om", many);
    expect(hints).toHaveLength(50);
    expect(hints.at(-1)).toBe("Person 46");
  });
});
