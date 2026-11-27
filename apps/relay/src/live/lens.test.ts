import { describe, expect, test } from "vitest";
import { type LensEvent, NO_WAITS, noteLens, replyLens, type Waits } from "./lens";

function after(events: readonly LensEvent[], waits: Waits = NO_WAITS) {
  let current = waits;
  const outcomes = [];
  for (const event of events) {
    const step = noteLens(current, event);
    current = step.waits;
    outcomes.push(...step.outcomes);
  }
  return { waits: current, outcomes };
}

const shown = (item: number | "tap"): LensEvent => ({
  type: "shown",
  item,
  wait: item === "tap" ? { on: "cue", line: true, run: false } : { on: "decider" },
});

describe("what the lens waits on", () => {
  test("a quiet turn is told no_cue at once when nothing else expects a line", () => {
    const { waits } = after([
      shown(0),
      { type: "now", item: 0, wait: { on: "nothing", why: "quiet" } },
    ]);
    expect(replyLens(waits, false)).toEqual({
      waits: new Map(),
      outcomes: [{ item: 0, by: "no_cue", why: "quiet" }],
      noCue: true,
    });
  });

  test("a turn with no line waits while another is decided, then both end on one no_cue", () => {
    const { waits } = after([
      shown(0),
      shown(1),
      { type: "now", item: 0, wait: { on: "nothing", why: "quiet" } },
      { type: "now", item: 1, wait: { on: "decider" } },
    ]);
    expect(replyLens(waits, true).noCue).toBe(false);
    const decided = after([{ type: "now", item: 1, wait: { on: "nothing", why: "quiet" } }], waits);
    expect(replyLens(decided.waits, true).outcomes).toEqual([
      { item: 0, by: "no_cue", why: "quiet" },
      { item: 1, by: "no_cue", why: "quiet" },
    ]);
  });

  test("a turn with no line does not wait on a fallback call, which expects no line", () => {
    const { waits } = after([
      shown(0),
      shown(1),
      { type: "now", item: 0, wait: { on: "nothing", why: "repeat" } },
      { type: "now", item: 1, wait: { on: "cue", line: false, run: false } },
    ]);
    expect(replyLens(waits, false)).toEqual({
      waits: new Map([[1, { on: "cue", line: false, run: false }]]),
      outcomes: [{ item: 0, by: "no_cue", why: "repeat" }],
      noCue: true,
    });
  });

  test("a run that ends answers its target and the tap; the turns it carried wait for their own", () => {
    const { waits } = after([
      shown(0),
      shown(1),
      { type: "now", item: 0, wait: { on: "cue", line: true, run: false } },
      { type: "now", item: 1, wait: { on: "cue", line: false, run: false } },
      shown("tap"),
      { type: "run_started" },
      { type: "run_ended", why: "empty", stale: false, target: 1 },
    ]);
    expect(waits).toEqual(
      new Map<number | "tap", unknown>([
        [0, { on: "cue", line: true, run: false }],
        [1, { on: "nothing", why: "empty" }],
        ["tap", { on: "nothing", why: "empty" }],
      ]),
    );
    expect(replyLens(waits, false).noCue).toBe(false);
    expect(replyLens(waits, true).outcomes).toEqual([
      { item: 0, by: "no_cue", why: "unasked" },
      { item: 1, by: "no_cue", why: "empty" },
      { item: "tap", by: "no_cue", why: "empty" },
    ]);
  });

  test("a stale run leaves every wait it carried to the newer request", () => {
    const { waits } = after([
      shown(0),
      { type: "now", item: 0, wait: { on: "cue", line: true, run: false } },
      { type: "run_started" },
      { type: "run_ended", why: "empty", stale: true, target: 0 },
    ]);
    expect(waits).toEqual(new Map([[0, { on: "cue", line: true, run: false }]]));
  });

  test("a cue ends every wait, and the wearer's line ends only its own", () => {
    const first = after([shown(0), shown(1), shown("tap"), { type: "wearer", index: 1 }]);
    expect(first.outcomes).toEqual([{ item: 1, by: "wearer" }]);
    expect(after([{ type: "cue" }], first.waits).outcomes).toEqual([
      { item: 0, by: "cue" },
      { item: "tap", by: "cue" },
    ]);
  });

  test("nothing is sent when nothing ended without a line", () => {
    const { waits } = after([shown(0), { type: "now", item: 0, wait: { on: "decider" } }]);
    expect(replyLens(waits, true)).toEqual({ waits, outcomes: [], noCue: false });
    expect(replyLens(NO_WAITS, true).noCue).toBe(false);
  });
});
