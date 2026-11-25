import {
  type ActionPlan,
  enabledItemIds,
  type ServerMessage,
  togglePlanItem,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import type { InputType } from "../input/input";
import { type AppEvent, type Effect, reduce, type Step } from "./reduce";
import {
  type AppState,
  type BaseScreen,
  COUNTDOWN_MS,
  type CountdownScreen,
  type IntrosScreen,
  type ListeningScreen,
  type PreviewScreen,
  type RadarScreen,
} from "./state";
import {
  ALEX,
  ELENA,
  ELENA_ALEX,
  INTRO_PLAN,
  MAYA_ELENA,
  NO_MEETING,
  NOW_MS,
  RADAR,
  stateOn,
} from "./test-fixtures";

const press = (state: AppState, input: InputType, atMs = state.nowMs): Step =>
  reduce(state, { type: "input", input, atMs });
const receive = (state: AppState, message: ServerMessage): Step =>
  reduce(state, { type: "server", message });
const tick = (state: AppState, nowMs: number): Step => reduce(state, { type: "tick", nowMs });

const OPEN_MIC: Effect[] = [
  { type: "mic", open: true },
  { type: "send", message: { type: "audio_start" } },
];
const CLOSE_MIC: Effect[] = [
  { type: "mic", open: false },
  { type: "send", message: { type: "audio_stop" } },
];

const recording = (returnTo: BaseScreen, transcript = ""): ListeningScreen => ({
  kind: "listening",
  phase: "recording",
  transcript,
  returnTo,
});
const thinking = (returnTo: BaseScreen, transcript = ""): ListeningScreen => ({
  kind: "listening",
  phase: "thinking",
  transcript,
  returnTo,
});

const radarAt = (cursor: number): RadarScreen => ({ kind: "radar", cursor });
const introsAt = (cursor: number): IntrosScreen => ({ kind: "intros", cursor });
const dossierOf = (dossier = ALEX, page = 0): BaseScreen => ({ kind: "dossier", dossier, page });

const unchanged = (state: AppState): Step => ({ state, effects: [] });

describe("radar gestures", () => {
  test.each([
    ["scroll_down moves down", radarAt(0), "scroll_down", radarAt(1)],
    ["scroll_down clamps at the last item", radarAt(2), "scroll_down", radarAt(2)],
    ["scroll_up moves up", radarAt(2), "scroll_up", radarAt(1)],
    ["scroll_up clamps at the first item", radarAt(0), "scroll_up", radarAt(0)],
    ["tap on the open item opens the next-up dossier", radarAt(0), "tap", dossierOf(ALEX)],
    ["tap on pending intros opens the intro list", radarAt(2), "tap", introsAt(0)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual({ state: stateOn(to), effects: [] });
  });

  test("tap on Speak starts listening and remembers the cursor", () => {
    expect(press(stateOn(radarAt(1)), "tap")).toEqual({
      state: stateOn(recording({ kind: "radar", cursor: 1 })),
      effects: OPEN_MIC,
    });
  });

  test("hold_start starts listening from any item", () => {
    expect(press(stateOn(radarAt(2)), "hold_start")).toEqual({
      state: stateOn(recording({ kind: "radar", cursor: 2 })),
      effects: OPEN_MIC,
    });
  });

  test("double_tap exits the plugin", () => {
    expect(press(stateOn(radarAt(1)), "double_tap")).toEqual({
      state: stateOn(radarAt(1)),
      effects: [{ type: "exit" }],
    });
  });

  test.each(["hold_end", "foreground_enter", "foreground_exit", "exit"] as const)(
    "%s does nothing",
    (input) => {
      expect(press(stateOn(radarAt(1)), input)).toEqual(unchanged(stateOn(radarAt(1))));
    },
  );

  test("without a next meeting the menu is Speak then Pending intros", () => {
    const state = stateOn(radarAt(0), { radar: NO_MEETING });
    expect(press(state, "tap")).toEqual({
      state: stateOn(recording({ kind: "radar", cursor: 0 }), { radar: NO_MEETING }),
      effects: OPEN_MIC,
    });
    expect(press(stateOn(radarAt(1), { radar: NO_MEETING }), "scroll_down")).toEqual(
      unchanged(stateOn(radarAt(1), { radar: NO_MEETING })),
    );
    expect(press(stateOn(radarAt(1), { radar: NO_MEETING }), "tap")).toEqual(
      unchanged(stateOn(introsAt(0), { radar: NO_MEETING })),
    );
  });
});

describe("intros gestures", () => {
  test.each([
    ["scroll_down moves down", introsAt(0), "scroll_down", introsAt(1)],
    ["scroll_down clamps at the last intro", introsAt(1), "scroll_down", introsAt(1)],
    ["scroll_up moves up", introsAt(1), "scroll_up", introsAt(0)],
    ["scroll_up clamps at the first intro", introsAt(0), "scroll_up", introsAt(0)],
    ["tap does nothing", introsAt(1), "tap", introsAt(1)],
    ["hold_start does nothing", introsAt(1), "hold_start", introsAt(1)],
    ["double_tap returns to radar on Pending intros", introsAt(1), "double_tap", radarAt(2)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test("double_tap without a next meeting lands on the shorter menu's intros item", () => {
    expect(press(stateOn(introsAt(0), { radar: NO_MEETING }), "double_tap")).toEqual(
      unchanged(stateOn(radarAt(1), { radar: NO_MEETING })),
    );
  });

  test("scrolling an empty list keeps the cursor at 0", () => {
    const radar = { ...RADAR, pendingIntros: [] };
    expect(press(stateOn(introsAt(0), { radar }), "scroll_down")).toEqual(
      unchanged(stateOn(introsAt(0), { radar })),
    );
  });
});

describe("dossier gestures", () => {
  test.each([
    ["scroll_down shows older touchpoints", dossierOf(ALEX, 0), "scroll_down", dossierOf(ALEX, 1)],
    ["scroll_down clamps at the last page", dossierOf(ALEX, 1), "scroll_down", dossierOf(ALEX, 1)],
    ["scroll_up returns to the summary", dossierOf(ALEX, 1), "scroll_up", dossierOf(ALEX, 0)],
    ["scroll_up clamps at the summary", dossierOf(ALEX, 0), "scroll_up", dossierOf(ALEX, 0)],
    ["double_tap returns to radar", dossierOf(ALEX, 1), "double_tap", radarAt(0)],
    ["hold_end does nothing", dossierOf(ALEX, 1), "hold_end", dossierOf(ALEX, 1)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test.each(["tap", "hold_start"] as const)(
    "%s starts listening from the current page",
    (input) => {
      expect(press(stateOn(dossierOf(ELENA, 1)), input)).toEqual({
        state: stateOn(recording(dossierOf(ELENA, 1))),
        effects: OPEN_MIC,
      });
    },
  );
});

describe("listening gestures", () => {
  const from = dossierOf(ELENA, 1);

  test.each(["tap", "hold_end"] as const)("%s stops recording and waits", (input) => {
    expect(press(stateOn(recording(from, "Elena")), input)).toEqual({
      state: stateOn(thinking(from, "Elena")),
      effects: CLOSE_MIC,
    });
  });

  test("double_tap while recording cancels back to where listening started", () => {
    expect(press(stateOn(recording(radarAt(1))), "double_tap")).toEqual({
      state: stateOn(radarAt(1)),
      effects: CLOSE_MIC,
    });
  });

  test("double_tap while thinking returns to where listening started", () => {
    expect(press(stateOn(thinking(from)), "double_tap")).toEqual(unchanged(stateOn(from)));
  });

  test.each(["scroll_up", "scroll_down", "hold_start", "foreground_exit"] as const)(
    "%s while recording does nothing",
    (input) => {
      expect(press(stateOn(recording(from)), input)).toEqual(unchanged(stateOn(recording(from))));
    },
  );

  test.each(["tap", "hold_start", "hold_end", "scroll_down", "foreground_enter", "exit"] as const)(
    "%s while thinking does nothing",
    (input) => {
      expect(press(stateOn(thinking(from)), input)).toEqual(unchanged(stateOn(thinking(from))));
    },
  );

  test("foreground_enter while recording reopens the mic", () => {
    expect(press(stateOn(recording(from)), "foreground_enter")).toEqual({
      state: stateOn(recording(from)),
      effects: [{ type: "mic", open: true }],
    });
  });

  test("exit while recording closes the mic and nothing else", () => {
    expect(press(stateOn(recording(from)), "exit")).toEqual({
      state: stateOn(recording(from)),
      effects: [{ type: "mic", open: false }],
    });
  });

  test("a full hold returns to the screen it started from", () => {
    const start = stateOn(dossierOf(ALEX, 1));
    const held = press(start, "hold_start").state;
    const released = press(held, "hold_end").state;
    expect(press(released, "double_tap")).toEqual(unchanged(start));
  });
});

describe("notice", () => {
  test("the next input clears it", () => {
    expect(press(stateOn(radarAt(0), { notice: "Relay down" }), "scroll_down")).toEqual(
      unchanged(stateOn(radarAt(1))),
    );
  });
});

describe("server messages", () => {
  test("snapshot replaces the radar and clamps the radar cursor", () => {
    expect(
      receive(stateOn(radarAt(2), { radar: { ...NO_MEETING, pendingIntros: [] } }), {
        type: "snapshot",
        radar: NO_MEETING,
      }),
    ).toEqual(unchanged(stateOn(radarAt(1), { radar: NO_MEETING })));
  });

  test("snapshot clamps the intros cursor, also behind the listening screen", () => {
    const radar = { ...RADAR, pendingIntros: [MAYA_ELENA] };
    expect(receive(stateOn(introsAt(1)), { type: "snapshot", radar })).toEqual(
      unchanged(stateOn(introsAt(0), { radar })),
    );
    expect(
      receive(stateOn(recording({ kind: "intros", cursor: 1 })), { type: "snapshot", radar }),
    ).toEqual(unchanged(stateOn(recording({ kind: "intros", cursor: 0 }), { radar })));
  });

  test("transcript updates the listening screen", () => {
    expect(
      receive(stateOn(recording(radarAt(0))), {
        type: "transcript",
        text: "Elena from",
        final: false,
      }),
    ).toEqual(unchanged(stateOn(recording(radarAt(0), "Elena from"))));
  });

  test("transcript is ignored outside listening", () => {
    expect(
      receive(stateOn(radarAt(0)), { type: "transcript", text: "Elena", final: true }),
    ).toEqual(unchanged(stateOn(radarAt(0))));
  });

  test.each([
    ["radar", radarAt(2)],
    ["intros", introsAt(1)],
    ["another dossier", dossierOf(ALEX, 1)],
    ["thinking", thinking(radarAt(0), "Elena from TonX")],
  ] as const)("dossier opens from %s", (_, from) => {
    expect(receive(stateOn(from), { type: "dossier", dossier: ELENA })).toEqual(
      unchanged(stateOn(dossierOf(ELENA, 0))),
    );
  });

  test("dossier while recording opens it and closes the mic", () => {
    expect(receive(stateOn(recording(radarAt(0))), { type: "dossier", dossier: ELENA })).toEqual({
      state: stateOn(dossierOf(ELENA, 0)),
      effects: [{ type: "mic", open: false }],
    });
  });

  test("error sets the notice", () => {
    expect(
      receive(stateOn(radarAt(1)), {
        type: "error",
        code: "upstream_failed",
        message: "Relay down",
      }),
    ).toEqual(unchanged(stateOn(radarAt(1), { notice: "Relay down" })));
  });

  test("error while thinking returns to where listening started", () => {
    expect(
      receive(stateOn(thinking(dossierOf(ALEX, 1))), {
        type: "error",
        code: "not_found",
        message: 'No match for "Bob"',
      }),
    ).toEqual(unchanged(stateOn(dossierOf(ALEX, 1), { notice: 'No match for "Bob"' })));
  });

  test("error while recording returns and closes the mic", () => {
    expect(
      receive(stateOn(recording(radarAt(1))), {
        type: "error",
        code: "upstream_failed",
        message: "STT failed",
      }),
    ).toEqual({
      state: stateOn(radarAt(1), { notice: "STT failed" }),
      effects: [{ type: "mic", open: false }],
    });
  });

  test.each([
    [
      "every result ok",
      [
        { itemId: "opt-in", ok: true },
        { itemId: "log", ok: true },
      ],
      "Sent 2/2",
    ],
    [
      "a failure with detail",
      [
        { itemId: "opt-in", ok: true },
        { itemId: "log", ok: false, detail: "Notion is down" },
      ],
      "Failed: Notion is down",
    ],
    [
      "a failure without detail",
      [
        { itemId: "opt-in", ok: false },
        { itemId: "log", ok: false, detail: "Notion is down" },
      ],
      "Failed: opt-in",
    ],
  ])("executed with %s sets the notice and keeps the screen", (_, results, notice) => {
    expect(
      receive(stateOn(dossierOf(ELENA, 0), { notice: "Sending..." }), {
        type: "executed",
        planId: "plan-1",
        results,
      }),
    ).toEqual(unchanged(stateOn(dossierOf(ELENA, 0), { notice })));
  });

  test("dossier during a countdown is ignored", () => {
    const state = stateOn(countdown());
    expect(receive(state, { type: "dossier", dossier: ALEX })).toEqual(unchanged(state));
  });
});

describe("intro_update", () => {
  const update = (state: AppState, intro: typeof ELENA_ALEX) =>
    receive(state, { type: "intro_update", intro });

  test("a still-pending update replaces the entry in place", () => {
    const changed = { ...ELENA_ALEX, context: "G2 distribution in MENA" };
    expect(update(stateOn(introsAt(1)), changed)).toEqual(
      unchanged(
        stateOn(introsAt(1), { radar: { ...RADAR, pendingIntros: [changed, MAYA_ELENA] } }),
      ),
    );
  });

  test("CONNECTED removes the entry, counts it, clamps the cursor, and says so", () => {
    const connected = { ...MAYA_ELENA, status: "CONNECTED" as const };
    expect(update(stateOn(introsAt(1)), connected)).toEqual(
      unchanged(
        stateOn(introsAt(0), {
          radar: { ...RADAR, pendingIntros: [ELENA_ALEX], connectedToday: 6 },
          notice: "Intro live: Maya <-> Elena",
          resolvedIntroIds: ["intro-maya-elena"],
        }),
      ),
    );
  });

  test("a repeated CONNECTED update counts once", () => {
    const connected = { ...ELENA_ALEX, status: "CONNECTED" as const };
    const once = update(stateOn(radarAt(0)), connected).state;
    expect(update(once, connected)).toEqual(unchanged(once));
    expect(once.radar).toEqual({ ...RADAR, pendingIntros: [MAYA_ELENA], connectedToday: 6 });
  });

  test("DECLINED removes the entry without counting it and says so", () => {
    const declined = { ...ELENA_ALEX, status: "DECLINED" as const };
    expect(update(stateOn(radarAt(2)), declined)).toEqual(
      unchanged(
        stateOn(radarAt(2), {
          radar: { ...RADAR, pendingIntros: [MAYA_ELENA] },
          notice: "Intro declined: Elena <-> Alex",
          resolvedIntroIds: ["intro-elena-alex"],
        }),
      ),
    );
  });

  test("an unknown PENDING_OPT_IN intro goes to the front without a notice", () => {
    const sent = { ...ELENA_ALEX, id: "intro-plan-1", context: "Even G2 distribution" };
    expect(update(stateOn(radarAt(0), { notice: "Sent 2/2" }), sent)).toEqual(
      unchanged(
        stateOn(radarAt(0), {
          radar: { ...RADAR, pendingIntros: [sent, ELENA_ALEX, MAYA_ELENA] },
          notice: "Sent 2/2",
        }),
      ),
    );
  });

  test("an unknown CONNECTED intro still counts", () => {
    const stranger = { ...ELENA_ALEX, id: "intro-unknown", status: "CONNECTED" as const };
    expect(update(stateOn(radarAt(0)), stranger)).toEqual(
      unchanged(
        stateOn(radarAt(0), {
          radar: { ...RADAR, connectedToday: 6 },
          notice: "Intro live: Elena <-> Alex",
          resolvedIntroIds: ["intro-unknown"],
        }),
      ),
    );
  });

  test("an unknown DRAFT intro changes nothing", () => {
    const draft = { ...ELENA_ALEX, id: "intro-unknown", status: "DRAFT" as const };
    expect(update(stateOn(radarAt(0)), draft)).toEqual(unchanged(stateOn(radarAt(0))));
  });
});

test("tick sets the clock", () => {
  expect(tick(stateOn(radarAt(0)), NOW_MS + 60_000)).toEqual(
    unchanged(stateOn(radarAt(0), { nowMs: NOW_MS + 60_000 })),
  );
});

const OPT_IN_OFF = togglePlanItem(INTRO_PLAN, "opt-in");
const NOTHING_ON = togglePlanItem(OPT_IN_OFF, "log");

const previewOf = (overrides: Partial<PreviewScreen> = {}): PreviewScreen => ({
  kind: "preview",
  plan: INTRO_PLAN,
  cursor: 0,
  holdStartedAtMs: null,
  returnTo: dossierOf(ELENA, 0),
  ...overrides,
});

function countdown(endsAtMs = NOW_MS + COUNTDOWN_MS, plan: ActionPlan = INTRO_PLAN) {
  const screen: CountdownScreen = {
    kind: "countdown",
    plan,
    endsAtMs,
    returnTo: dossierOf(ELENA, 0),
  };
  return screen;
}

const DISCARD: Effect[] = [{ type: "send", message: { type: "discard", planId: "plan-1" } }];
const EXECUTE: Effect[] = [
  { type: "send", message: { type: "execute", planId: "plan-1", itemIds: ["opt-in", "log"] } },
];

describe("plan arrives", () => {
  test.each([
    ["radar", radarAt(2), radarAt(2)],
    ["intros", introsAt(1), introsAt(1)],
    ["a dossier", dossierOf(ALEX, 1), dossierOf(ALEX, 1)],
    ["thinking", thinking(dossierOf(ELENA, 0), "Intro Elena to Alex"), dossierOf(ELENA, 0)],
    ["another preview", previewOf({ cursor: 2, returnTo: introsAt(1) }), introsAt(1)],
  ] as const)("from %s it opens the preview on Send", (_, from, returnTo) => {
    expect(receive(stateOn(from), { type: "plan", plan: INTRO_PLAN })).toEqual(
      unchanged(stateOn(previewOf({ returnTo }))),
    );
  });

  test("while recording it opens the preview and closes the mic", () => {
    expect(receive(stateOn(recording(radarAt(1))), { type: "plan", plan: INTRO_PLAN })).toEqual({
      state: stateOn(previewOf({ returnTo: radarAt(1) })),
      effects: [{ type: "mic", open: false }],
    });
  });

  test("during a countdown it is ignored", () => {
    const state = stateOn(countdown());
    expect(receive(state, { type: "plan", plan: OPT_IN_OFF })).toEqual(unchanged(state));
  });

  test("a plan that arrived while listening returns to the pre-listening screen", () => {
    const planned = receive(stateOn(thinking(dossierOf(ALEX, 1))), {
      type: "plan",
      plan: INTRO_PLAN,
    }).state;
    expect(press(planned, "double_tap")).toEqual({
      state: stateOn(dossierOf(ALEX, 1)),
      effects: DISCARD,
    });
    const counting = press(planned, "tap").state;
    expect(tick(counting, NOW_MS + COUNTDOWN_MS)).toEqual({
      state: stateOn(dossierOf(ALEX, 1), { nowMs: NOW_MS + COUNTDOWN_MS, notice: "Sending..." }),
      effects: EXECUTE,
    });
  });
});

describe("preview gestures", () => {
  test.each([
    ["scroll_down moves to the first item", previewOf(), "scroll_down", previewOf({ cursor: 1 })],
    [
      "scroll_down clamps at the last item",
      previewOf({ cursor: 2 }),
      "scroll_down",
      previewOf({ cursor: 2 }),
    ],
    ["scroll_up moves up", previewOf({ cursor: 2 }), "scroll_up", previewOf({ cursor: 1 })],
    ["scroll_up clamps at Send", previewOf(), "scroll_up", previewOf()],
    [
      "tap on an item turns it off",
      previewOf({ cursor: 1 }),
      "tap",
      previewOf({ cursor: 1, plan: OPT_IN_OFF }),
    ],
    [
      "tap on an off item turns it on",
      previewOf({ cursor: 1, plan: OPT_IN_OFF }),
      "tap",
      previewOf({ cursor: 1 }),
    ],
    [
      "hold_start records when the press began",
      previewOf({ cursor: 2 }),
      "hold_start",
      previewOf({ cursor: 2, holdStartedAtMs: NOW_MS }),
    ],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test("tap on Send starts the countdown from the input time", () => {
    const atMs = NOW_MS + 123;
    expect(press(stateOn(previewOf({ plan: OPT_IN_OFF })), "tap", atMs)).toEqual(
      unchanged(stateOn(countdown(NOW_MS + 5123, OPT_IN_OFF), { nowMs: atMs })),
    );
  });

  test("tap on Send with nothing selected stays on the preview", () => {
    expect(press(stateOn(previewOf({ plan: NOTHING_ON })), "tap")).toEqual(
      unchanged(stateOn(previewOf({ plan: NOTHING_ON }), { notice: "Nothing selected" })),
    );
  });

  test("a hold shorter than 2000 ms does not start the countdown", () => {
    const holding = stateOn(previewOf({ cursor: 1, holdStartedAtMs: NOW_MS }));
    expect(press(holding, "hold_end", NOW_MS + 1999)).toEqual(
      unchanged(
        stateOn(previewOf({ cursor: 1 }), { nowMs: NOW_MS + 1999, notice: "Hold 2s to send" }),
      ),
    );
  });

  test("a hold of exactly 2000 ms starts the countdown from any row", () => {
    const holding = stateOn(previewOf({ cursor: 1, holdStartedAtMs: NOW_MS }));
    expect(press(holding, "hold_end", NOW_MS + 2000)).toEqual(
      unchanged(stateOn(countdown(NOW_MS + 7000), { nowMs: NOW_MS + 2000 })),
    );
  });

  test("a long hold with nothing selected does not start the countdown", () => {
    const holding = stateOn(previewOf({ plan: NOTHING_ON, holdStartedAtMs: NOW_MS }));
    expect(press(holding, "hold_end", NOW_MS + 3000)).toEqual(
      unchanged(
        stateOn(previewOf({ plan: NOTHING_ON }), {
          nowMs: NOW_MS + 3000,
          notice: "Nothing selected",
        }),
      ),
    );
  });

  test("a release with no recorded press is ignored and keeps the notice", () => {
    const state = stateOn(previewOf(), { notice: "Cancelled" });
    expect(press(state, "hold_end")).toEqual(unchanged(state));
  });

  test("double_tap discards the plan and returns", () => {
    expect(press(stateOn(previewOf({ cursor: 2 })), "double_tap")).toEqual({
      state: stateOn(dossierOf(ELENA, 0)),
      effects: DISCARD,
    });
  });

  test.each(["foreground_enter", "foreground_exit", "exit"] as const)(
    "%s does nothing",
    (input) => {
      expect(press(stateOn(previewOf()), input)).toEqual(unchanged(stateOn(previewOf())));
    },
  );
});

describe("countdown", () => {
  const ends = NOW_MS + COUNTDOWN_MS;

  test.each([
    "tap",
    "double_tap",
    "scroll_up",
    "scroll_down",
    "hold_start",
    "foreground_exit",
    "exit",
  ] as const)("%s cancels back to the preview, and the deadline then sends nothing", (input) => {
    const cancelled = press(stateOn(countdown()), input, NOW_MS + 1000);
    expect(cancelled).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: NOW_MS + 1000, notice: "Cancelled" })),
    );
    expect(tick(cancelled.state, ends).effects).toEqual([]);
    expect(tick(cancelled.state, ends + 60_000).effects).toEqual([]);
  });

  test("an input after the deadline but before the tick still cancels", () => {
    expect(press(stateOn(countdown()), "scroll_down", ends + 10)).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: ends + 10, notice: "Cancelled" })),
    );
  });

  test.each(["hold_end", "foreground_enter"] as const)(
    "%s changes nothing but the clock, and the countdown still runs",
    (input) => {
      const state = stateOn(countdown(), { notice: "Intro live: Maya <-> Elena" });
      const after = press(state, input, NOW_MS + 1000);
      expect(after).toEqual(unchanged({ ...state, nowMs: NOW_MS + 1000 }));
      expect(tick(after.state, ends).effects).toEqual(EXECUTE);
    },
  );

  test("only the tick at the deadline sends, exactly once", () => {
    const state = stateOn(countdown());
    expect(tick(state, NOW_MS + 250)).toEqual(
      unchanged(stateOn(countdown(), { nowMs: NOW_MS + 250 })),
    );
    expect(tick(state, ends - 1)).toEqual(unchanged(stateOn(countdown(), { nowMs: ends - 1 })));
    const fired = tick(state, ends);
    expect(fired).toEqual({
      state: stateOn(dossierOf(ELENA, 0), { nowMs: ends, notice: "Sending..." }),
      effects: EXECUTE,
    });
    expect(tick(fired.state, ends + 250)).toEqual(unchanged({ ...fired.state, nowMs: ends + 250 }));
  });

  test("a late tick sends only the enabled items", () => {
    expect(tick(stateOn(countdown(ends, OPT_IN_OFF)), ends + 900).effects).toEqual([
      { type: "send", message: { type: "execute", planId: "plan-1", itemIds: ["log"] } },
    ]);
  });
});

describe("execute safety", () => {
  const INPUTS: readonly InputType[] = [
    "tap",
    "double_tap",
    "scroll_up",
    "scroll_down",
    "hold_start",
    "hold_end",
    "foreground_enter",
    "foreground_exit",
    "exit",
  ];
  const GAPS_MS = [0, 1, 250, 1999, 2000, 4999, 5000, 7000];
  const PLANS = [INTRO_PLAN, OPT_IN_OFF, NOTHING_ON];
  // Ticks are weighted up so that many sequences reach a countdown deadline.
  const EVENTS = [...INPUTS, "tick", "tick", "tick"] as const;

  // Park-Miller generator: the sequences look random but are the same on every run.
  function generator(seed: number) {
    let value = seed;
    return (bound: number) => {
      value = (value * 16807) % 2147483647;
      return value % bound;
    };
  }

  function pick<T>(next: (bound: number) => number, values: readonly T[]): T {
    const value = values[next(values.length)];
    if (value === undefined) throw new Error("empty choice");
    return value;
  }

  test("execute appears only on a tick that ends a countdown, and on every such tick", () => {
    const next = generator(20261125);
    const counts = { executes: 0, cancelled: 0 };
    for (let sequence = 0; sequence < 20_000; sequence++) {
      let clock = NOW_MS;
      let state = stateOn(previewOf({ plan: pick(next, PLANS), cursor: next(3) }));
      const length = 1 + next(6);
      for (let index = 0; index < length; index++) {
        clock += pick(next, GAPS_MS);
        const kind = pick(next, EVENTS);
        const event: AppEvent =
          kind === "tick"
            ? { type: "tick", nowMs: clock }
            : { type: "input", input: kind, atMs: clock };
        const before = state;
        const step = reduce(before, event);
        const executes = step.effects.filter(
          (effect) => effect.type === "send" && effect.message.type === "execute",
        );
        expect(executes).toEqual(
          event.type === "tick" &&
            before.screen.kind === "countdown" &&
            clock >= before.screen.endsAtMs
            ? [
                {
                  type: "send",
                  message: {
                    type: "execute",
                    planId: "plan-1",
                    itemIds: enabledItemIds(before.screen.plan),
                  },
                },
              ]
            : [],
        );
        if (before.screen.kind === "countdown" && step.state.notice === "Cancelled") {
          counts.cancelled++;
        }
        counts.executes += executes.length;
        state = step.state;
      }
    }
    expect(counts.executes).toBeGreaterThan(50);
    expect(counts.cancelled).toBeGreaterThan(500);
  });
});
