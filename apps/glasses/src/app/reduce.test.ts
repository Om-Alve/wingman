import type { ServerMessage } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import type { InputType } from "../input/input";
import { type Effect, reduce, type Step } from "./reduce";
import type { AppState, BaseScreen, IntrosScreen, ListeningScreen, RadarScreen } from "./state";
import {
  ALEX,
  ELENA,
  ELENA_ALEX,
  MAYA_ELENA,
  NO_MEETING,
  NOW_MS,
  RADAR,
  stateOn,
} from "./test-fixtures";

const press = (state: AppState, input: InputType): Step => reduce(state, { type: "input", input });
const receive = (state: AppState, message: ServerMessage): Step =>
  reduce(state, { type: "server", message });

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

  test("plan and executed are ignored", () => {
    const state = stateOn(radarAt(0));
    expect(
      receive(state, {
        type: "plan",
        plan: {
          id: "plan-1",
          kind: "WARM_INTRO",
          title: "Intro Elena to Alex",
          items: [
            { id: "i1", enabled: true, action: { kind: "TG_OPT_IN", to: "alexchen", text: "Hi" } },
          ],
        },
      }),
    ).toEqual(unchanged(state));
    expect(
      receive(state, { type: "executed", planId: "plan-1", results: [{ itemId: "i1", ok: true }] }),
    ).toEqual(unchanged(state));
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

  test("CONNECTED removes the entry, counts it, and clamps the cursor", () => {
    const connected = { ...MAYA_ELENA, status: "CONNECTED" as const };
    expect(update(stateOn(introsAt(1)), connected)).toEqual(
      unchanged(
        stateOn(introsAt(0), {
          radar: { ...RADAR, pendingIntros: [ELENA_ALEX], connectedToday: 6 },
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

  test("DECLINED removes the entry without counting it", () => {
    const declined = { ...ELENA_ALEX, status: "DECLINED" as const };
    expect(update(stateOn(radarAt(2)), declined)).toEqual(
      unchanged(stateOn(radarAt(2), { radar: { ...RADAR, pendingIntros: [MAYA_ELENA] } })),
    );
  });

  test("an update for an unknown intro changes nothing", () => {
    const stranger = { ...ELENA_ALEX, id: "intro-unknown", status: "CONNECTED" as const };
    expect(update(stateOn(radarAt(0)), stranger)).toEqual(unchanged(stateOn(radarAt(0))));
  });
});

test("tick sets the clock", () => {
  expect(reduce(stateOn(radarAt(0)), { type: "tick", nowMs: NOW_MS + 60_000 })).toEqual(
    unchanged(stateOn(radarAt(0), { nowMs: NOW_MS + 60_000 })),
  );
});
