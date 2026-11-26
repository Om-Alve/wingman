import {
  type ActionPlan,
  type Brief,
  enabledItemIds,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  type ServerMessage,
  togglePlanItem,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import type { InputType } from "../input/input";
import type { ScanResult } from "../scan/scan";
import { type AppEvent, type Effect, reduce, type Step } from "./reduce";
import {
  type AppState,
  type BaseScreen,
  type BriefScreen,
  COUNTDOWN_MS,
  type CountdownScreen,
  type DebriefScreen,
  type IntrosScreen,
  type LinkStatus,
  type ListeningScreen,
  type LiveScreen,
  type PreviewScreen,
  type RadarScreen,
  type ResearchEntry,
  type ResearchingScreen,
  radarItemLabel,
  radarMenu,
  type ScanningScreen,
  type Screen,
  STALE_TICK_MS,
  shouldForwardAudio,
  type WrappingScreen,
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

const researching = (returnTo: BaseScreen, steps: ResearchEntry[]): ResearchingScreen => ({
  kind: "researching",
  steps,
  returnTo,
});
const briefOn = (returnTo: BaseScreen, page = 0, brief: Brief = FIXTURE_BRIEF): BriefScreen => ({
  kind: "brief",
  brief,
  page,
  returnTo,
});
const TIM_BRIEF: Brief = {
  ...FIXTURE_BRIEF,
  id: "brief-tim-cook",
  person: { ...FIXTURE_BRIEF.person, name: "Tim Cook", company: "Apple" },
};
const PEOPLE_STARTED: ResearchEntry = { step: "people", status: "started", detail: "" };
const progressOf = (entry: ResearchEntry): ServerMessage => ({
  type: "research_progress",
  ...entry,
});
const BRIEF_MESSAGE: ServerMessage = { type: "brief", brief: FIXTURE_BRIEF };

const unchanged = (state: AppState): Step => ({ state, effects: [] });
const SCAN: Effect[] = [{ type: "scan" }];
const RECONNECT: Effect[] = [{ type: "reconnect" }];
const PAUSED = "Cancelled (app was paused)";

describe("radar gestures", () => {
  test.each([
    ["scroll_down moves down", radarAt(0), "scroll_down", radarAt(1)],
    ["scroll_down clamps at the last item", radarAt(3), "scroll_down", radarAt(3)],
    ["scroll_up moves up", radarAt(3), "scroll_up", radarAt(2)],
    ["scroll_up clamps at the first item", radarAt(0), "scroll_up", radarAt(0)],
    ["tap on the open item opens the next-up dossier", radarAt(0), "tap", dossierOf(ALEX)],
    ["tap on pending intros opens the intro list", radarAt(3), "tap", introsAt(0)],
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

  test.each(["hold_end", "foreground_exit", "exit"] as const)("%s does nothing", (input) => {
    expect(press(stateOn(radarAt(1)), input)).toEqual(unchanged(stateOn(radarAt(1))));
  });

  test("without a next meeting the menu is Speak, Scan badge, then Pending intros", () => {
    const state = stateOn(radarAt(0), { radar: NO_MEETING });
    expect(press(state, "tap")).toEqual({
      state: stateOn(recording({ kind: "radar", cursor: 0 }), { radar: NO_MEETING }),
      effects: OPEN_MIC,
    });
    expect(press(stateOn(radarAt(1), { radar: NO_MEETING }), "tap")).toEqual({
      state: stateOn({ kind: "scanning", returnTo: radarAt(1) }, { radar: NO_MEETING }),
      effects: SCAN,
    });
    expect(press(stateOn(radarAt(2), { radar: NO_MEETING }), "scroll_down")).toEqual(
      unchanged(stateOn(radarAt(2), { radar: NO_MEETING })),
    );
    expect(press(stateOn(radarAt(2), { radar: NO_MEETING }), "tap")).toEqual(
      unchanged(stateOn(introsAt(0), { radar: NO_MEETING })),
    );
  });

  test.each([
    [
      "with a next meeting",
      RADAR,
      ["Open Alex dossier", "Speak", "Scan badge", "Pending intros (2)"],
    ],
    ["without a next meeting", NO_MEETING, ["Speak", "Scan badge", "Pending intros (2)"]],
  ] as const)("the menu %s", (_, radar, labels) => {
    expect(radarMenu(radar).map(radarItemLabel)).toEqual(labels);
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
    ["double_tap returns to radar on Pending intros", introsAt(1), "double_tap", radarAt(3)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test("double_tap without a next meeting lands on the shorter menu's intros item", () => {
    expect(press(stateOn(introsAt(0), { radar: NO_MEETING }), "double_tap")).toEqual(
      unchanged(stateOn(radarAt(2), { radar: NO_MEETING })),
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

  test.each(["tap", "hold_start", "hold_end", "scroll_down", "exit"] as const)(
    "%s while thinking does nothing",
    (input) => {
      expect(press(stateOn(thinking(from)), input)).toEqual(unchanged(stateOn(thinking(from))));
    },
  );

  test("foreground_enter while recording reopens the mic and reconnects", () => {
    expect(press(stateOn(recording(from)), "foreground_enter")).toEqual({
      state: stateOn(recording(from)),
      effects: [{ type: "mic", open: true }, { type: "reconnect" }],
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
      receive(stateOn(radarAt(3)), {
        type: "snapshot",
        radar: NO_MEETING,
      }),
    ).toEqual(unchanged(stateOn(radarAt(2), { radar: NO_MEETING })));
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

describe("coach messages off the live screen are ignored", () => {
  type CoachType = "live_state" | "heard" | "cue" | "debrief";
  const messages: { [K in CoachType]: Extract<ServerMessage, { type: K }> } = {
    live_state: { type: "live_state", state: "listening", conversationId: "conv-1" },
    heard: { type: "heard", speaker: "them", text: "What are your weekly users?", final: true },
    cue: { type: "cue", cue: FIXTURE_CUES[0] },
    debrief: {
      type: "debrief",
      debrief: FIXTURE_DEBRIEF,
      plan: {
        id: "plan-debrief",
        kind: "DEBRIEF",
        title: "Debrief with Elena",
        items: [
          {
            id: "lessons",
            enabled: true,
            action: { kind: "NOTION_ADD_LESSONS", lessons: FIXTURE_DEBRIEF.lessons },
          },
        ],
      },
    },
  };
  const states: Array<[string, AppState]> = [
    ["radar", stateOn(radarAt(1))],
    ["recording", stateOn(recording(radarAt(0), "Elena from"))],
    ["researching", stateOn(researching(radarAt(0), [PEOPLE_STARTED]))],
    ["brief", stateOn(briefOn(radarAt(0)))],
    ["countdown", stateOn(countdown())],
  ];

  test.each(
    Object.values(messages).flatMap((message) =>
      states.map(([label, state]) => [message.type, label, message, state] as const),
    ),
  )("%s on %s", (_type, _label, message, state) => {
    expect(receive(state, message)).toEqual(unchanged(state));
  });
});

describe("research_progress", () => {
  test.each<[string, Screen, BaseScreen]>([
    ["radar", radarAt(2), radarAt(2)],
    ["intros", introsAt(1), introsAt(1)],
    ["a dossier", dossierOf(ALEX, 1), dossierOf(ALEX, 1)],
    ["a brief", briefOn(radarAt(0), 2), briefOn(radarAt(0), 2)],
    ["thinking", thinking(dossierOf(ELENA, 0), "Tim Cook from Apple"), dossierOf(ELENA, 0)],
  ])("the first one opens the researching screen from %s", (_, from, returnTo) => {
    expect(receive(stateOn(from), progressOf(PEOPLE_STARTED))).toEqual(
      unchanged(stateOn(researching(returnTo, [PEOPLE_STARTED]))),
    );
  });

  test("while recording it opens the researching screen and closes the mic", () => {
    expect(receive(stateOn(recording(radarAt(1))), progressOf(PEOPLE_STARTED))).toEqual({
      state: stateOn(researching(radarAt(1), [PEOPLE_STARTED])),
      effects: [{ type: "mic", open: false }],
    });
  });

  test.each<[string, Screen]>([
    ["the preview", previewOf()],
    ["a countdown", countdown()],
    ["scanning", { kind: "scanning", returnTo: radarAt(2) }],
  ])("on %s it is ignored", (_, screen) => {
    expect(receive(stateOn(screen), progressOf(PEOPLE_STARTED))).toEqual(
      unchanged(stateOn(screen)),
    );
  });

  test("a new step is appended and a known step is updated in place", () => {
    const messages: ResearchEntry[] = [
      { step: "profile", status: "started", detail: "" },
      { step: "people", status: "started", detail: "" },
      { step: "x", status: "started", detail: "" },
      { step: "people", status: "done", detail: "Profile found" },
      { step: "profile", status: "done", detail: "Skills, resume" },
      { step: "x", status: "failed", detail: "Unavailable" },
      { step: "writing", status: "started", detail: "" },
    ];
    const final = messages.reduce(
      (state, entry) => receive(state, progressOf(entry)).state,
      stateOn(thinking(radarAt(1))),
    );
    expect(final).toEqual(
      stateOn(
        researching(radarAt(1), [
          { step: "profile", status: "done", detail: "Skills, resume" },
          { step: "people", status: "done", detail: "Profile found" },
          { step: "x", status: "failed", detail: "Unavailable" },
          { step: "writing", status: "started", detail: "" },
        ]),
      ),
    );
  });

  test("error while researching returns to where it started with the notice", () => {
    expect(
      receive(stateOn(researching(dossierOf(ALEX, 1), [PEOPLE_STARTED])), {
        type: "error",
        code: "upstream_failed",
        message: "Research failed",
      }),
    ).toEqual(unchanged(stateOn(dossierOf(ALEX, 1), { notice: "Research failed" })));
  });

  test("double_tap cancels back to where it started and drops the rest of the run", () => {
    expect(press(stateOn(researching(introsAt(1), [PEOPLE_STARTED])), "double_tap")).toEqual(
      unchanged(stateOn(introsAt(1), { dismissedResearch: true })),
    );
  });

  test("after a cancel, progress is dropped until the run's brief or an error ends it", () => {
    const dismissed = stateOn(dossierOf(ELENA, 0), { dismissedResearch: true });
    const done = progressOf({ ...PEOPLE_STARTED, status: "done", detail: "Profile found" });
    expect(receive(dismissed, done)).toEqual(unchanged(dismissed));
    expect(receive(dismissed, BRIEF_MESSAGE)).toEqual(unchanged(stateOn(dossierOf(ELENA, 0))));
    expect(
      receive(dismissed, { type: "error", code: "upstream_failed", message: "Research failed" }),
    ).toEqual(unchanged(stateOn(dossierOf(ELENA, 0), { notice: "Research failed" })));
    const ended = receive(dismissed, BRIEF_MESSAGE).state;
    expect(receive(ended, progressOf(PEOPLE_STARTED))).toEqual(
      unchanged(stateOn(researching(dossierOf(ELENA, 0), [PEOPLE_STARTED]))),
    );
  });

  test.each<LinkStatus>(["offline", "unpaired"])(
    "going %s ends a dismissed run, because its messages can no longer arrive",
    (status) => {
      expect(link(stateOn(radarAt(1), { dismissedResearch: true }), status)).toEqual(
        unchanged(stateOn(radarAt(1), { link: status })),
      );
    },
  );

  test.each<LinkStatus>(["connecting", "online"])("going %s keeps a dismissed run", (status) => {
    expect(link(stateOn(radarAt(1), { dismissedResearch: true }), status)).toEqual(
      unchanged(stateOn(radarAt(1), { link: status, dismissedResearch: true })),
    );
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end", "exit"] as const)(
    "%s does nothing",
    (input) => {
      const state = stateOn(researching(radarAt(1), [PEOPLE_STARTED]));
      expect(press(state, input)).toEqual(unchanged(state));
    },
  );

  test("a snapshot clamps the radar it returns to", () => {
    expect(
      receive(stateOn(researching(radarAt(3), [PEOPLE_STARTED])), {
        type: "snapshot",
        radar: NO_MEETING,
      }),
    ).toEqual(unchanged(stateOn(researching(radarAt(2), [PEOPLE_STARTED]), { radar: NO_MEETING })));
  });

  test("researching forwards no audio", () => {
    expect(shouldForwardAudio(stateOn(researching(radarAt(1), [PEOPLE_STARTED])))).toBe(false);
  });
});

describe("brief arrives", () => {
  test("on the researching screen it opens page 1 and keeps where research started", () => {
    expect(
      receive(stateOn(researching(dossierOf(ALEX, 1), [PEOPLE_STARTED])), BRIEF_MESSAGE),
    ).toEqual(unchanged(stateOn(briefOn(dossierOf(ALEX, 1)))));
  });

  test("while thinking it opens page 1", () => {
    expect(receive(stateOn(thinking(radarAt(1), "Elena, I want a slot")), BRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(briefOn(radarAt(1)))),
    );
  });

  test.each<[string, Screen]>([
    ["radar", radarAt(1)],
    ["intros", introsAt(1)],
    ["a dossier", dossierOf(ALEX, 1)],
    ["a brief", briefOn(radarAt(0), 2, TIM_BRIEF)],
    ["recording", recording(radarAt(1), "Tim")],
    ["the preview", previewOf()],
    ["a countdown", countdown()],
    ["scanning", { kind: "scanning", returnTo: radarAt(2) }],
  ])("on %s it is ignored", (_, screen) => {
    expect(receive(stateOn(screen), BRIEF_MESSAGE)).toEqual(unchanged(stateOn(screen)));
  });

  test("the rest of a run the wearer cancelled, brief included, does not open", () => {
    let state = press(
      stateOn(researching(dossierOf(ELENA, 0), [PEOPLE_STARTED])),
      "double_tap",
    ).state;
    const late: ServerMessage[] = [
      progressOf({ ...PEOPLE_STARTED, status: "done", detail: "Profile found" }),
      progressOf({ step: "writing", status: "started", detail: "" }),
      progressOf({ step: "writing", status: "done", detail: "Ready" }),
      BRIEF_MESSAGE,
    ];
    const screens: Screen[] = [];
    for (const message of late) {
      const step = receive(state, message);
      expect(step.effects).toEqual([]);
      state = step.state;
      screens.push(state.screen);
    }
    expect(screens).toEqual(late.map(() => dossierOf(ELENA, 0)));
    expect(state).toEqual(stateOn(dossierOf(ELENA, 0)));
  });

  test("a hold, its research, and its brief, then double_tap returns to the start", () => {
    const start = stateOn(dossierOf(ALEX, 1));
    const held = press(start, "hold_start").state;
    const released = press(held, "hold_end").state;
    const progressed = receive(released, progressOf(PEOPLE_STARTED)).state;
    const briefed = receive(progressed, BRIEF_MESSAGE).state;
    expect(briefed).toEqual(stateOn(briefOn(dossierOf(ALEX, 1))));
    expect(press(briefed, "double_tap")).toEqual(unchanged(start));
  });
});

describe("brief gestures", () => {
  test.each([
    ["scroll_down turns to page 2", briefOn(radarAt(1), 0), "scroll_down", briefOn(radarAt(1), 1)],
    ["scroll_down turns to page 4", briefOn(radarAt(1), 2), "scroll_down", briefOn(radarAt(1), 3)],
    ["scroll_down clamps at page 4", briefOn(radarAt(1), 3), "scroll_down", briefOn(radarAt(1), 3)],
    ["scroll_up turns back", briefOn(radarAt(1), 3), "scroll_up", briefOn(radarAt(1), 2)],
    ["scroll_up clamps at page 1", briefOn(radarAt(1), 0), "scroll_up", briefOn(radarAt(1), 0)],
    ["double_tap returns", briefOn(dossierOf(ALEX, 1), 2), "double_tap", dossierOf(ALEX, 1)],
    [
      "double_tap returns to an older brief for someone else",
      briefOn(briefOn(radarAt(1), 1, TIM_BRIEF), 2),
      "double_tap",
      briefOn(radarAt(1), 1, TIM_BRIEF),
    ],
    [
      "double_tap from a brief asked for again from itself goes to the radar",
      briefOn(briefOn(introsAt(1), 3), 0),
      "double_tap",
      radarAt(0),
    ],
    ["hold_end does nothing", briefOn(radarAt(1), 2), "hold_end", briefOn(radarAt(1), 2)],
    ["exit does nothing", briefOn(radarAt(1), 2), "exit", briefOn(radarAt(1), 2)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test("hold_start starts listening from the current page", () => {
    expect(press(stateOn(briefOn(radarAt(1), 2)), "hold_start")).toEqual({
      state: stateOn(recording(briefOn(radarAt(1), 2))),
      effects: OPEN_MIC,
    });
  });

  test("a new brief asked for from a brief returns to the older one", () => {
    const listening = press(stateOn(briefOn(radarAt(1), 2)), "hold_start").state;
    const stopped = press(listening, "hold_end").state;
    const researched = receive(stopped, progressOf(PEOPLE_STARTED)).state;
    expect(researched).toEqual(stateOn(researching(briefOn(radarAt(1), 2), [PEOPLE_STARTED])));
    const briefed = receive(researched, { type: "brief", brief: TIM_BRIEF }).state;
    expect(briefed).toEqual(stateOn(briefOn(briefOn(radarAt(1), 2), 0, TIM_BRIEF)));
    expect(press(briefed, "double_tap")).toEqual(unchanged(stateOn(briefOn(radarAt(1), 2))));
  });

  test("a snapshot clamps the radar behind a brief", () => {
    expect(
      receive(stateOn(briefOn(radarAt(3), 1)), { type: "snapshot", radar: NO_MEETING }),
    ).toEqual(unchanged(stateOn(briefOn(radarAt(2), 1), { radar: NO_MEETING })));
  });
});

const TIM_PAGE = briefOn(radarAt(1), 2, TIM_BRIEF);
const liveOn = (overrides: Partial<LiveScreen> = {}): LiveScreen => ({
  kind: "live",
  briefId: "brief-tim-cook",
  brief: TIM_BRIEF,
  phase: "listening",
  view: { kind: "cue" },
  cue: null,
  cueAtMs: null,
  cueRequestedAtMs: null,
  heard: null,
  startedAtMs: NOW_MS,
  endArmedAtMs: null,
  returnTo: TIM_PAGE,
  ...overrides,
});
const [SAY_CUE, ASK_CUE] = FIXTURE_CUES;
const MIC_ON: Effect = { type: "mic", open: true };
const MIC_OFF: Effect = { type: "mic", open: false };
const LIVE_START: Effect = {
  type: "send",
  message: { type: "live_start", briefId: "brief-tim-cook" },
};
const LIVE_STOP: Effect = { type: "send", message: { type: "live_stop" } };
const CUE_REQUEST: Effect = { type: "send", message: { type: "cue_request" } };
const ARMED = "2xTap again to end";
const heardOf = (
  text: string,
  speaker: "me" | "them" | "unknown" = "them",
  final = true,
): ServerMessage => ({ type: "heard", speaker, text, final });
const liveState = (state: "listening" | "ended"): ServerMessage => ({
  type: "live_state",
  state,
  conversationId: "conv-1",
});
const wrappingOn = (sinceMs = NOW_MS): WrappingScreen => ({
  kind: "wrapping",
  sinceMs,
  returnTo: TIM_PAGE,
});
const DEBRIEF_PLAN: ActionPlan = {
  id: "plan-2",
  kind: "DEBRIEF",
  title: "Debrief with Tim Cook",
  items: [
    {
      id: "conversation",
      enabled: true,
      action: { kind: "NOTION_SAVE_CONVERSATION", title: "Conversation with Tim Cook" },
    },
    { id: "person", enabled: true, action: { kind: "NOTION_UPDATE_PERSON", name: "Tim Cook" } },
    {
      id: "lessons",
      enabled: true,
      action: { kind: "NOTION_ADD_LESSONS", lessons: FIXTURE_DEBRIEF.lessons },
    },
    { id: "recap", enabled: true, action: { kind: "TG_SELF_MESSAGE", text: "Recap" } },
  ],
};
const DEBRIEF_MESSAGE: ServerMessage = {
  type: "debrief",
  debrief: FIXTURE_DEBRIEF,
  plan: DEBRIEF_PLAN,
};
const debriefOn = (overrides: Partial<DebriefScreen> = {}): DebriefScreen => ({
  kind: "debrief",
  debrief: FIXTURE_DEBRIEF,
  plan: DEBRIEF_PLAN,
  page: 0,
  discardArmedAtMs: null,
  ...overrides,
});

describe("starting a live conversation", () => {
  test("tap on a brief opens the mic, starts the conversation, and waits for the relay", () => {
    expect(press(stateOn(TIM_PAGE), "tap", NOW_MS + 40)).toEqual({
      state: stateOn(liveOn({ phase: "starting", startedAtMs: NOW_MS + 40 }), {
        nowMs: NOW_MS + 40,
      }),
      effects: [MIC_ON, LIVE_START],
    });
  });

  test("tap on a brief with the fixture link also starts", () => {
    expect(press(stateOn(TIM_PAGE, { link: "fixture" }), "tap").effects).toEqual([
      MIC_ON,
      LIVE_START,
    ]);
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap on a brief while %s stays on the brief and says Offline",
    (status) => {
      expect(press(stateOn(TIM_PAGE, { link: status }), "tap")).toEqual(
        unchanged(stateOn(TIM_PAGE, { link: status, notice: "Offline" })),
      );
    },
  );

  test("live_state listening moves starting to listening and changes nothing after", () => {
    expect(receive(stateOn(liveOn({ phase: "starting" })), liveState("listening"))).toEqual(
      unchanged(stateOn(liveOn())),
    );
    expect(receive(stateOn(liveOn()), liveState("listening"))).toEqual(
      unchanged(stateOn(liveOn())),
    );
    expect(receive(stateOn(liveOn({ phase: "ending" })), liveState("listening"))).toEqual(
      unchanged(stateOn(liveOn({ phase: "ending" }))),
    );
  });

  test.each(["starting", "listening", "ending"] as const)(
    "live_state ended in phase %s waits for the debrief and closes the mic",
    (phase) => {
      expect(
        receive(
          stateOn(liveOn({ phase, cue: SAY_CUE, cueAtMs: NOW_MS }), { nowMs: NOW_MS + 9000 }),
          liveState("ended"),
        ),
      ).toEqual({
        state: stateOn(wrappingOn(NOW_MS + 9000), { nowMs: NOW_MS + 9000 }),
        effects: [MIC_OFF],
      });
    },
  );
});

describe("heard and cue", () => {
  test.each([
    [
      "a final line from them",
      heardOf("How many users?"),
      { speaker: "them", text: "How many users?" },
    ],
    [
      "a final line from an unknown speaker",
      heardOf("Who else is here?", "unknown"),
      { speaker: "unknown", text: "Who else is here?" },
    ],
  ] as const)("%s is stored as heard", (_, message, heard) => {
    expect(receive(stateOn(liveOn()), message)).toEqual(unchanged(stateOn(liveOn({ heard }))));
  });

  test("a later final line replaces the earlier one", () => {
    const first = receive(stateOn(liveOn()), heardOf("How many users?")).state;
    expect(receive(first, heardOf("And retention?"))).toEqual(
      unchanged(stateOn(liveOn({ heard: { speaker: "them", text: "And retention?" } }))),
    );
  });

  test.each([
    ["an interim line from them", heardOf("How many", "them", false)],
    ["the wearer's own final line", heardOf("We have 1,200 users.", "me")],
    ["the wearer's own interim line", heardOf("We have", "me", false)],
  ] as const)("%s is ignored", (_, message) => {
    const state = stateOn(liveOn({ heard: { speaker: "them", text: "How many users?" } }));
    expect(receive(state, message)).toEqual(unchanged(state));
  });

  test("a cue is stored with its arrival time and answers a pending request", () => {
    const state = stateOn(liveOn({ cueRequestedAtMs: NOW_MS - 2000 }), { nowMs: NOW_MS + 500 });
    expect(receive(state, { type: "cue", cue: ASK_CUE })).toEqual(
      unchanged(stateOn(liveOn({ cue: ASK_CUE, cueAtMs: NOW_MS + 500 }), { nowMs: NOW_MS + 500 })),
    );
  });

  test("a cue replaces the cue on the lens", () => {
    const state = stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS - 9000 }));
    expect(receive(state, { type: "cue", cue: ASK_CUE })).toEqual(
      unchanged(stateOn(liveOn({ cue: ASK_CUE, cueAtMs: NOW_MS }))),
    );
  });

  test("a cue that arrives on a brief page says so and keeps the page", () => {
    const state = stateOn(liveOn({ view: { kind: "brief", page: 2 } }));
    expect(receive(state, { type: "cue", cue: SAY_CUE })).toEqual(
      unchanged(
        stateOn(liveOn({ view: { kind: "brief", page: 2 }, cue: SAY_CUE, cueAtMs: NOW_MS }), {
          notice: "New cue - scroll up",
        }),
      ),
    );
  });

  test.each([
    ["24999 ms", 24_999, liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS })],
    ["25000 ms", 25_000, liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS })],
    ["25001 ms", 25_001, liveOn()],
  ])("a cue %s old after a tick", (_, ageMs, screen) => {
    const state = stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS }), {
      nowMs: NOW_MS + ageMs - 250,
    });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs })),
    );
  });
});

describe("asking for a cue", () => {
  test("tap in the cue view sends cue_request and records when", () => {
    expect(press(stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS })), "tap", NOW_MS + 300)).toEqual({
      state: stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS, cueRequestedAtMs: NOW_MS + 300 }), {
        nowMs: NOW_MS + 300,
      }),
      effects: [CUE_REQUEST],
    });
  });

  test("tap in phase starting also asks", () => {
    expect(press(stateOn(liveOn({ phase: "starting" })), "tap").effects).toEqual([CUE_REQUEST]);
  });

  test("a second tap while a request is pending does nothing", () => {
    const state = stateOn(liveOn({ cueRequestedAtMs: NOW_MS - 1000 }));
    expect(press(state, "tap")).toEqual(unchanged(state));
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap while %s asks for nothing and says Offline",
    (status) => {
      expect(press(stateOn(liveOn(), { link: status }), "tap")).toEqual(
        unchanged(stateOn(liveOn(), { link: status, notice: "Offline" })),
      );
    },
  );

  test("tap on a brief page does nothing", () => {
    const state = stateOn(liveOn({ view: { kind: "brief", page: 1 } }));
    expect(press(state, "tap")).toEqual(unchanged(state));
  });

  test.each([
    ["8000 ms", 8000, liveOn({ cueRequestedAtMs: NOW_MS }), null],
    ["8001 ms", 8001, liveOn(), "No cue"],
  ])("a request unanswered for %s after a tick", (_, ageMs, screen, notice) => {
    const state = stateOn(liveOn({ cueRequestedAtMs: NOW_MS }), { nowMs: NOW_MS + ageMs - 250 });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs, notice })),
    );
  });

  test("after a timeout the next tap asks again", () => {
    const timedOut = tick(
      stateOn(liveOn({ cueRequestedAtMs: NOW_MS }), { nowMs: NOW_MS + 8000 }),
      NOW_MS + 8001,
    ).state;
    expect(press(timedOut, "tap", NOW_MS + 8100)).toEqual({
      state: stateOn(liveOn({ cueRequestedAtMs: NOW_MS + 8100 }), { nowMs: NOW_MS + 8100 }),
      effects: [CUE_REQUEST],
    });
  });
});

describe("scrolling while live", () => {
  const cueView = liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS });
  const onPage = (page: number) => ({ ...cueView, view: { kind: "brief", page } as const });

  test.each([
    ["scroll_down from the cue view opens brief page 1", cueView, "scroll_down", onPage(0)],
    ["scroll_down turns to the next page", onPage(0), "scroll_down", onPage(1)],
    ["scroll_down clamps at the last page", onPage(3), "scroll_down", onPage(3)],
    ["scroll_up turns back a page", onPage(2), "scroll_up", onPage(1)],
    ["scroll_up from brief page 1 returns to the cue", onPage(0), "scroll_up", cueView],
    ["scroll_up in the cue view stays", cueView, "scroll_up", cueView],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test.each(["scroll_up", "scroll_down"] as const)("%s without a brief does nothing", (input) => {
    const state = stateOn(liveOn({ brief: null, briefId: null }));
    expect(press(state, input)).toEqual(unchanged(state));
  });

  test("scroll_up back to the cue clears the new-cue notice", () => {
    expect(press(stateOn(onPage(0), { notice: "New cue - scroll up" }), "scroll_up")).toEqual(
      unchanged(stateOn(cueView)),
    );
  });
});

describe("ending a live conversation", () => {
  test("the first double_tap arms the end and stays live", () => {
    expect(press(stateOn(liveOn()), "double_tap", NOW_MS + 100)).toEqual(
      unchanged(
        stateOn(liveOn({ endArmedAtMs: NOW_MS + 100 }), { nowMs: NOW_MS + 100, notice: ARMED }),
      ),
    );
  });

  test("a second double_tap 3000 ms later closes the mic, sends live_stop, and ends", () => {
    const armed = stateOn(liveOn({ endArmedAtMs: NOW_MS }), { notice: ARMED });
    expect(press(armed, "double_tap", NOW_MS + 3000)).toEqual({
      state: stateOn(liveOn({ phase: "ending" }), { nowMs: NOW_MS + 3000 }),
      effects: [MIC_OFF, LIVE_STOP],
    });
  });

  test("a second double_tap 3001 ms later only arms again", () => {
    const armed = stateOn(liveOn({ endArmedAtMs: NOW_MS }), { notice: ARMED });
    expect(press(armed, "double_tap", NOW_MS + 3001)).toEqual(
      unchanged(
        stateOn(liveOn({ endArmedAtMs: NOW_MS + 3001 }), { nowMs: NOW_MS + 3001, notice: ARMED }),
      ),
    );
  });

  test("a single double_tap never sends live_stop", () => {
    const armed = press(stateOn(liveOn()), "double_tap").state;
    const later = [250, 1000, 3000, 3001, 6000].reduce(
      (state, offset) => tick(state, NOW_MS + offset).state,
      armed,
    );
    expect(later).toEqual(stateOn(liveOn(), { nowMs: NOW_MS + 6000 }));
  });

  test.each([
    ["3000 ms keeps the arm", 3000, liveOn({ endArmedAtMs: NOW_MS }), ARMED],
    ["3001 ms expires it and clears its notice", 3001, liveOn(), null],
  ])("a tick after %s", (_, ageMs, screen, notice) => {
    const armed = stateOn(liveOn({ endArmedAtMs: NOW_MS }), {
      nowMs: NOW_MS + ageMs - 250,
      notice: ARMED,
    });
    expect(tick(armed, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs, notice })),
    );
  });

  test("an expiring arm keeps a notice that replaced its own", () => {
    const armed = stateOn(liveOn({ endArmedAtMs: NOW_MS, view: { kind: "brief", page: 0 } }), {
      nowMs: NOW_MS + 3000,
      notice: "New cue - scroll up",
    });
    expect(tick(armed, NOW_MS + 3001)).toEqual(
      unchanged(
        stateOn(liveOn({ view: { kind: "brief", page: 0 } }), {
          nowMs: NOW_MS + 3001,
          notice: "New cue - scroll up",
        }),
      ),
    );
  });

  test.each<[InputType, LiveScreen, Effect[]]>([
    ["tap", liveOn({ cueRequestedAtMs: NOW_MS + 500 }), [CUE_REQUEST]],
    ["scroll_up", liveOn(), []],
    ["scroll_down", liveOn({ view: { kind: "brief", page: 0 } }), []],
    ["hold_start", liveOn(), []],
    ["hold_end", liveOn(), []],
    ["foreground_enter", liveOn(), [MIC_ON, { type: "reconnect" }]],
    ["foreground_exit", liveOn(), []],
    ["exit", liveOn(), [MIC_OFF]],
  ])("%s disarms the end and clears its notice", (input, screen, effects) => {
    const armed = stateOn(liveOn({ endArmedAtMs: NOW_MS }), { notice: ARMED });
    const step = press(armed, input, NOW_MS + 500);
    expect(step).toEqual({ state: stateOn(screen, { nowMs: NOW_MS + 500 }), effects });
    expect(press(step.state, "double_tap", NOW_MS + 600).effects).toEqual([]);
  });

  test("double_tap while ending leaves for the brief and closes the mic", () => {
    expect(press(stateOn(liveOn({ phase: "ending" })), "double_tap")).toEqual({
      state: stateOn(TIM_PAGE),
      effects: [MIC_OFF],
    });
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "exit"] as const)(
    "%s while ending does nothing",
    (input) => {
      const state = stateOn(liveOn({ phase: "ending", cue: SAY_CUE, cueAtMs: NOW_MS }));
      expect(press(state, input)).toEqual(unchanged(state));
    },
  );

  test("foreground_enter while ending only reconnects", () => {
    const state = stateOn(liveOn({ phase: "ending" }));
    expect(press(state, "foreground_enter")).toEqual({ state, effects: RECONNECT });
  });

  test("a whole conversation from the brief to its debrief", () => {
    const started = press(stateOn(TIM_PAGE), "tap").state;
    const listening = receive(started, liveState("listening")).state;
    const heard = receive(listening, heardOf("What are you building?")).state;
    const cued = receive(heard, { type: "cue", cue: SAY_CUE }).state;
    const armed = press(cued, "double_tap", NOW_MS + 1000).state;
    const ending = press(armed, "double_tap", NOW_MS + 1500);
    expect(ending.effects).toEqual([MIC_OFF, LIVE_STOP]);
    const ended = receive(ending.state, liveState("ended"));
    expect(ended).toEqual({
      state: stateOn(wrappingOn(NOW_MS + 1500), { nowMs: NOW_MS + 1500 }),
      effects: [MIC_OFF],
    });
    expect(receive(ended.state, DEBRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(debriefOn(), { nowMs: NOW_MS + 1500 })),
    );
  });
});

describe("other messages while live", () => {
  test.each<[string, ServerMessage]>([
    ["research_progress", progressOf(PEOPLE_STARTED)],
    ["brief", BRIEF_MESSAGE],
    ["dossier", { type: "dossier", dossier: ELENA }],
    ["plan", { type: "plan", plan: INTRO_PLAN }],
    ["transcript", { type: "transcript", text: "Tim Cook", final: true }],
  ])("%s is ignored", (_, message) => {
    for (const screen of [
      liveOn({ phase: "starting" }),
      liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS }),
      liveOn({ view: { kind: "brief", page: 1 } }),
      liveOn({ phase: "ending" }),
    ]) {
      expect(receive(stateOn(screen), message)).toEqual(unchanged(stateOn(screen)));
    }
  });

  test.each(["upstream_failed", "bad_message"] as const)(
    "error %s sets the notice and stays live",
    (code) => {
      const state = stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS }));
      expect(receive(state, { type: "error", code, message: "Cue model down" })).toEqual(
        unchanged(stateOn(liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS }), { notice: "Cue model down" })),
      );
    },
  );

  test.each(["unauthorized", "not_found"] as const)("error %s ends the session locally", (code) => {
    expect(receive(stateOn(liveOn()), { type: "error", code, message: "No conversation" })).toEqual(
      { state: stateOn(TIM_PAGE, { notice: "No conversation" }), effects: [MIC_OFF] },
    );
  });

  test("mic_failed keeps the conversation and says so", () => {
    expect(reduce(stateOn(liveOn()), { type: "mic_failed" })).toEqual(
      unchanged(stateOn(liveOn(), { notice: "Mic unavailable" })),
    );
  });

  test("a snapshot clamps the radar behind the brief the conversation returns to", () => {
    const screen = liveOn({ returnTo: briefOn(radarAt(3), 0, TIM_BRIEF) });
    expect(receive(stateOn(screen), { type: "snapshot", radar: NO_MEETING })).toEqual(
      unchanged(
        stateOn(liveOn({ returnTo: briefOn(radarAt(2), 0, TIM_BRIEF) }), { radar: NO_MEETING }),
      ),
    );
  });
});

describe("link status while live", () => {
  const cued = liveOn({ cue: SAY_CUE, cueAtMs: NOW_MS });

  test.each<LinkStatus>(["offline", "connecting"])("%s keeps the screen and its cue", (status) => {
    expect(link(stateOn(cued), status)).toEqual(unchanged(stateOn(cued, { link: status })));
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "online after %s starts the same conversation again",
    (status) => {
      expect(link(stateOn(cued, { link: status }), "online")).toEqual({
        state: stateOn(cued),
        effects: [LIVE_START],
      });
    },
  );

  test("online after offline resumes a conversation without a brief", () => {
    const bare = liveOn({ brief: null, briefId: null });
    expect(link(stateOn(bare, { link: "offline" }), "online").effects).toEqual([
      { type: "send", message: { type: "live_start", briefId: null } },
    ]);
  });

  test("online while already online sends nothing", () => {
    expect(link(stateOn(cued), "online")).toEqual(unchanged(stateOn(cued)));
  });

  test("online while ending sends nothing", () => {
    const ending = liveOn({ phase: "ending" });
    expect(link(stateOn(ending, { link: "offline" }), "online")).toEqual(
      unchanged(stateOn(ending)),
    );
  });

  test("unpaired closes the mic and leaves", () => {
    expect(link(stateOn(cued), "unpaired")).toEqual({
      state: stateOn(TIM_PAGE, { link: "unpaired" }),
      effects: [MIC_OFF],
    });
  });

  test("foreground_enter reopens the mic and reconnects, and exit closes it", () => {
    expect(press(stateOn(cued), "foreground_enter")).toEqual({
      state: stateOn(cued),
      effects: [MIC_ON, { type: "reconnect" }],
    });
    expect(press(stateOn(cued), "exit")).toEqual({ state: stateOn(cued), effects: [MIC_OFF] });
  });
});

describe("wrapping up", () => {
  test("a debrief opens page 1 of the debrief", () => {
    expect(receive(stateOn(wrappingOn()), DEBRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(debriefOn())),
    );
  });

  test("a debrief that arrives while ending, before live_state ended, opens it too", () => {
    expect(receive(stateOn(liveOn({ phase: "ending" })), DEBRIEF_MESSAGE)).toEqual({
      state: stateOn(debriefOn()),
      effects: [MIC_OFF],
    });
  });

  test.each<[string, Screen]>([
    ["radar", radarAt(1)],
    ["a brief", TIM_PAGE],
    ["live while starting", liveOn({ phase: "starting" })],
    ["live while listening", liveOn()],
    ["another debrief", debriefOn({ page: 2 })],
    ["the preview", previewOf({ plan: DEBRIEF_PLAN, returnTo: debriefOn() })],
    ["a countdown", countdown()],
    ["scanning", { kind: "scanning", returnTo: radarAt(2) }],
  ])("a debrief on %s is ignored", (_, screen) => {
    expect(receive(stateOn(screen), DEBRIEF_MESSAGE)).toEqual(unchanged(stateOn(screen)));
  });

  test.each([
    ["45000 ms keeps waiting", 45_000, wrappingOn(), null],
    ["45001 ms gives up on the radar", 45_001, radarAt(0), "No debrief"],
  ])("a tick after %s", (_, ageMs, screen, notice) => {
    const state = stateOn(wrappingOn(), { nowMs: NOW_MS + ageMs - 250 });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs, notice })),
    );
  });

  test("double_tap returns to the radar", () => {
    expect(press(stateOn(wrappingOn()), "double_tap")).toEqual(unchanged(stateOn(radarAt(0))));
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end", "exit"] as const)(
    "%s does nothing",
    (input) => {
      expect(press(stateOn(wrappingOn()), input)).toEqual(unchanged(stateOn(wrappingOn())));
    },
  );

  test("an error returns to the radar with its message", () => {
    expect(
      receive(stateOn(wrappingOn()), {
        type: "error",
        code: "upstream_failed",
        message: "Debrief failed",
      }),
    ).toEqual(unchanged(stateOn(radarAt(0), { notice: "Debrief failed" })));
  });

  test("wrapping and the debrief forward no audio", () => {
    expect(shouldForwardAudio(stateOn(wrappingOn()))).toBe(false);
    expect(shouldForwardAudio(stateOn(debriefOn()))).toBe(false);
  });
});

describe("messages a debrief does not take", () => {
  test.each<[string, ServerMessage]>([
    ["research_progress", progressOf(PEOPLE_STARTED)],
    ["brief", BRIEF_MESSAGE],
    ["dossier", { type: "dossier", dossier: ELENA }],
    ["plan", { type: "plan", plan: INTRO_PLAN }],
    ["live_state", liveState("listening")],
    ["heard", heardOf("Thanks for your time.")],
    ["cue", { type: "cue", cue: SAY_CUE }],
  ])("%s is ignored while wrapping up and on the debrief", (_, message) => {
    for (const screen of [wrappingOn(), debriefOn({ page: 1 })]) {
      expect(receive(stateOn(screen), message)).toEqual(unchanged(stateOn(screen)));
    }
  });

  test("an error on the debrief sets the notice and keeps it", () => {
    expect(
      receive(stateOn(debriefOn()), { type: "error", code: "upstream_failed", message: "Offline" }),
    ).toEqual(unchanged(stateOn(debriefOn(), { notice: "Offline" })));
  });
});

const DISCARD_ARMED = "2xTap again to discard";
const DISCARD_DEBRIEF: Effect = { type: "send", message: { type: "discard", planId: "plan-2" } };

describe("debrief gestures", () => {
  test.each([
    ["scroll_down turns to page 2", debriefOn(), "scroll_down", debriefOn({ page: 1 })],
    ["scroll_down turns to page 3", debriefOn({ page: 1 }), "scroll_down", debriefOn({ page: 2 })],
    ["scroll_down clamps at page 3", debriefOn({ page: 2 }), "scroll_down", debriefOn({ page: 2 })],
    ["scroll_up turns back", debriefOn({ page: 2 }), "scroll_up", debriefOn({ page: 1 })],
    ["scroll_up clamps at page 1", debriefOn(), "scroll_up", debriefOn()],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  test("scrolling a debrief with only its summary stays on page 1", () => {
    const bare = debriefOn({
      debrief: { ...FIXTURE_DEBRIEF, commitments: [], lessons: [], wentWell: [], improve: [] },
    });
    expect(press(stateOn(bare), "scroll_down")).toEqual(unchanged(stateOn(bare)));
  });

  test("tap opens the preview of its plan, which returns to the debrief", () => {
    const from = debriefOn({ page: 1 });
    expect(press(stateOn(from), "tap")).toEqual(
      unchanged(stateOn(previewOf({ plan: DEBRIEF_PLAN, returnTo: from }))),
    );
  });

  test("double_tap on that preview goes back to the debrief and discards nothing", () => {
    const from = debriefOn({ page: 1 });
    const preview = press(stateOn(from), "tap").state;
    const unchecked = press(press(preview, "scroll_down").state, "tap").state;
    expect(press(unchecked, "double_tap")).toEqual(unchanged(stateOn(from)));
  });

  test("double_tap on a preview of another plan over the debrief still discards it", () => {
    expect(press(stateOn(previewOf({ returnTo: debriefOn() })), "double_tap")).toEqual({
      state: stateOn(debriefOn()),
      effects: DISCARD,
    });
  });

  test("a cancelled countdown goes back to the preview, and its double_tap to the debrief", () => {
    const counting = press(press(stateOn(debriefOn()), "tap").state, "tap").state;
    expect(counting.screen).toEqual({
      kind: "countdown",
      plan: DEBRIEF_PLAN,
      endsAtMs: NOW_MS + 5000,
      returnTo: debriefOn(),
    });
    const cancelled = press(counting, "scroll_down").state;
    expect(press(cancelled, "double_tap")).toEqual(unchanged(stateOn(debriefOn())));
  });

  test("the first double_tap arms the discard", () => {
    expect(press(stateOn(debriefOn()), "double_tap", NOW_MS + 100)).toEqual(
      unchanged(
        stateOn(debriefOn({ discardArmedAtMs: NOW_MS + 100 }), {
          nowMs: NOW_MS + 100,
          notice: DISCARD_ARMED,
        }),
      ),
    );
  });

  test("a second double_tap 3000 ms later discards the plan and returns to the radar", () => {
    const armed = stateOn(debriefOn({ discardArmedAtMs: NOW_MS }), { notice: DISCARD_ARMED });
    expect(press(armed, "double_tap", NOW_MS + 3000)).toEqual({
      state: stateOn(radarAt(0), { nowMs: NOW_MS + 3000 }),
      effects: [DISCARD_DEBRIEF],
    });
  });

  test("a second double_tap 3001 ms later only arms again", () => {
    const armed = stateOn(debriefOn({ discardArmedAtMs: NOW_MS }), { notice: DISCARD_ARMED });
    expect(press(armed, "double_tap", NOW_MS + 3001)).toEqual(
      unchanged(
        stateOn(debriefOn({ discardArmedAtMs: NOW_MS + 3001 }), {
          nowMs: NOW_MS + 3001,
          notice: DISCARD_ARMED,
        }),
      ),
    );
  });

  test.each([
    ["3000 ms keeps the arm", 3000, debriefOn({ discardArmedAtMs: NOW_MS }), DISCARD_ARMED],
    ["3001 ms expires it and clears its notice", 3001, debriefOn(), null],
  ])("a tick after %s", (_, ageMs, screen, notice) => {
    const armed = stateOn(debriefOn({ discardArmedAtMs: NOW_MS }), {
      nowMs: NOW_MS + ageMs - 250,
      notice: DISCARD_ARMED,
    });
    expect(tick(armed, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs, notice })),
    );
  });

  test.each<[InputType, Screen, Effect[]]>([
    ["tap", previewOf({ plan: DEBRIEF_PLAN, returnTo: debriefOn() }), []],
    ["scroll_down", debriefOn({ page: 1 }), []],
    ["scroll_up", debriefOn(), []],
    ["hold_start", debriefOn(), []],
    ["foreground_enter", debriefOn(), [{ type: "reconnect" }]],
    ["exit", debriefOn(), []],
  ])("%s disarms the discard and clears its notice", (input, screen, effects) => {
    const armed = stateOn(debriefOn({ discardArmedAtMs: NOW_MS }), { notice: DISCARD_ARMED });
    expect(press(armed, input, NOW_MS + 500)).toEqual({
      state: stateOn(screen, { nowMs: NOW_MS + 500 }),
      effects,
    });
  });
});

describe("saving a debrief", () => {
  const ALL_OK = DEBRIEF_PLAN.items.slice(1).map((item) => ({ itemId: item.id, ok: true }));
  const executed = (results: Array<{ itemId: string; ok: boolean; detail?: string }>) =>
    ({ type: "executed", planId: "plan-2", results }) as const;

  test("the countdown sends execute and returns to the debrief", () => {
    const counting = stateOn(
      {
        kind: "countdown",
        plan: DEBRIEF_PLAN,
        endsAtMs: NOW_MS + 5000,
        returnTo: debriefOn({ page: 2 }),
      },
      { nowMs: NOW_MS + 4800 },
    );
    expect(tick(counting, NOW_MS + 5000)).toEqual({
      state: stateOn(debriefOn({ page: 2 }), { nowMs: NOW_MS + 5000, notice: "Sending..." }),
      effects: [
        {
          type: "send",
          message: {
            type: "execute",
            planId: "plan-2",
            itemIds: ["conversation", "person", "lessons", "recap"],
          },
        },
      ],
    });
  });

  test("every item ok says Saved and goes to the radar", () => {
    expect(receive(stateOn(debriefOn(), { notice: "Sending..." }), executed(ALL_OK))).toEqual(
      unchanged(stateOn(radarAt(0), { notice: "Saved 3/3" })),
    );
  });

  test("a failed item keeps the debrief and names the failure", () => {
    const results = [...ALL_OK.slice(0, 2), { itemId: "recap", ok: false, detail: "Bot down" }];
    expect(receive(stateOn(debriefOn()), executed(results))).toEqual(
      unchanged(stateOn(debriefOn(), { notice: "Failed: Bot down" })),
    );
  });

  test("a result for another plan only sets the usual notice", () => {
    expect(receive(stateOn(debriefOn()), { ...executed(ALL_OK), planId: "plan-1" })).toEqual(
      unchanged(stateOn(debriefOn(), { notice: "Sent 3/3" })),
    );
  });

  test("a result for a non-debrief plan with the same id only sets the usual notice", () => {
    const screen = debriefOn({ plan: { ...DEBRIEF_PLAN, kind: "FOLLOW_UP" } });
    expect(receive(stateOn(screen), executed(ALL_OK))).toEqual(
      unchanged(stateOn(screen, { notice: "Sent 3/3" })),
    );
  });
});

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
    expect(tick({ ...counting, nowMs: NOW_MS + 4000 }, NOW_MS + COUNTDOWN_MS)).toEqual({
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

  test.each(["foreground_exit", "exit"] as const)("%s does nothing", (input) => {
    expect(press(stateOn(previewOf()), input)).toEqual(unchanged(stateOn(previewOf())));
  });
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
    expect(press(stateOn(countdown(), { nowMs: ends - 250 }), "scroll_down", ends + 10)).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: ends + 10, notice: "Cancelled" })),
    );
  });

  test("hold_end changes nothing but the clock, and the countdown still runs", () => {
    const state = stateOn(countdown(), { notice: "Intro live: Maya <-> Elena" });
    const after = press(state, "hold_end", NOW_MS + 1000);
    expect(after).toEqual(unchanged({ ...state, nowMs: NOW_MS + 1000 }));
    expect(tick({ ...after.state, nowMs: ends - 250 }, ends).effects).toEqual(EXECUTE);
  });

  test("foreground_enter only reconnects, and the countdown still runs", () => {
    const state = stateOn(countdown(), { notice: "Intro live: Maya <-> Elena" });
    const after = press(state, "foreground_enter", NOW_MS + 1000);
    expect(after).toEqual({ state: { ...state, nowMs: NOW_MS + 1000 }, effects: RECONNECT });
    expect(tick({ ...after.state, nowMs: ends - 250 }, ends).effects).toEqual(EXECUTE);
  });

  test("only the tick at the deadline sends, exactly once", () => {
    const state = stateOn(countdown());
    expect(tick(state, NOW_MS + 250)).toEqual(
      unchanged(stateOn(countdown(), { nowMs: NOW_MS + 250 })),
    );
    const near = stateOn(countdown(), { nowMs: ends - 250 });
    expect(tick(near, ends - 1)).toEqual(unchanged(stateOn(countdown(), { nowMs: ends - 1 })));
    const fired = tick(near, ends);
    expect(fired).toEqual({
      state: stateOn(dossierOf(ELENA, 0), { nowMs: ends, notice: "Sending..." }),
      effects: EXECUTE,
    });
    expect(tick(fired.state, ends + 250)).toEqual(unchanged({ ...fired.state, nowMs: ends + 250 }));
  });

  test("a late tick sends only the enabled items", () => {
    const near = stateOn(countdown(ends, OPT_IN_OFF), { nowMs: ends - 250 });
    expect(tick(near, ends + 900).effects).toEqual([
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
  // Mostly gaps a running WebView produces, plus pauses just over and far over the stale limit.
  const GAPS_MS = [0, 250, 1000, 1500, 1500, 1500, 1501, 5000];
  const PLANS = [INTRO_PLAN, OPT_IN_OFF, NOTHING_ON];
  const LINKS: readonly LinkStatus[] = ["online", "offline", "connecting"];
  // Enough of the relay's side that a run can start a conversation, end it, and get a plan.
  const MESSAGES: readonly ServerMessage[] = [
    liveState("listening"),
    liveState("ended"),
    heardOf("How many users?"),
    { type: "cue", cue: SAY_CUE },
    { type: "plan", plan: INTRO_PLAN },
    { type: "error", code: "upstream_failed", message: "Cue model down" },
    { type: "error", code: "not_found", message: "No conversation" },
    DEBRIEF_MESSAGE,
    {
      type: "executed",
      planId: "plan-2",
      results: [{ itemId: "conversation", ok: true }],
    },
  ];
  // Ticks are weighted up so that many sequences reach a countdown deadline.
  const EVENTS: ReadonlyArray<InputType | "link" | "server" | "tick"> = [
    ...INPUTS,
    "link",
    "server",
    "server",
    ...Array.from({ length: 20 }, () => "tick" as const),
  ];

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
    const counts = {
      executes: 0,
      cancelled: 0,
      paused: 0,
      live: 0,
      ended: 0,
      debriefs: 0,
      debriefCountdowns: 0,
      debriefExecutes: 0,
    };
    const starts = (plan: ActionPlan): Screen[] => [
      previewOf({ plan, cursor: next(3) }),
      plan === NOTHING_ON ? previewOf({ plan }) : countdown(NOW_MS + COUNTDOWN_MS, plan),
      TIM_PAGE,
      liveOn({ phase: pick(next, ["starting", "listening", "ending"] as const) }),
      wrappingOn(),
      debriefOn({ page: next(3) }),
      {
        kind: "countdown",
        plan: DEBRIEF_PLAN,
        endsAtMs: NOW_MS + COUNTDOWN_MS,
        returnTo: debriefOn(),
      },
    ];
    for (let sequence = 0; sequence < 60_000; sequence++) {
      let clock = NOW_MS;
      let state = stateOn(pick(next, starts(pick(next, PLANS))));
      const length = 1 + next(20);
      for (let index = 0; index < length; index++) {
        clock += pick(next, GAPS_MS);
        const kind = pick(next, EVENTS);
        const event: AppEvent =
          kind === "tick"
            ? { type: "tick", nowMs: clock }
            : kind === "link"
              ? { type: "link", status: pick(next, LINKS) }
              : kind === "server"
                ? { type: "server", message: pick(next, MESSAGES) }
                : { type: "input", input: kind, atMs: clock };
        const before = state;
        const step = reduce(before, event);
        const executes = step.effects.filter(
          (effect) => effect.type === "send" && effect.message.type === "execute",
        );
        expect(executes).toEqual(
          event.type === "tick" &&
            before.screen.kind === "countdown" &&
            clock - before.nowMs <= STALE_TICK_MS &&
            clock >= before.screen.endsAtMs
            ? [
                {
                  type: "send",
                  message: {
                    type: "execute",
                    planId: before.screen.plan.id,
                    itemIds: enabledItemIds(before.screen.plan),
                  },
                },
              ]
            : [],
        );
        if (before.screen.kind === "countdown" && step.state.notice === "Cancelled") {
          counts.cancelled++;
        }
        if (before.screen.kind === "countdown" && step.state.notice === PAUSED) counts.paused++;
        if (step.state.screen.kind === "live") counts.live++;
        if (before.screen.kind === "live" && step.state.screen.kind !== "live") counts.ended++;
        if (step.state.screen.kind === "debrief") counts.debriefs++;
        if (
          before.screen.kind === "preview" &&
          before.screen.returnTo.kind === "debrief" &&
          step.state.screen.kind === "countdown"
        ) {
          counts.debriefCountdowns++;
        }
        if (before.screen.kind === "countdown" && before.screen.plan.kind === "DEBRIEF") {
          counts.debriefExecutes += executes.length;
        }
        counts.executes += executes.length;
        state = step.state;
      }
    }
    expect(counts.executes).toBeGreaterThan(200);
    expect(counts.cancelled).toBeGreaterThan(1000);
    expect(counts.paused).toBeGreaterThan(1000);
    expect(counts.live).toBeGreaterThan(10_000);
    expect(counts.ended).toBeGreaterThan(1000);
    expect(counts.debriefs).toBeGreaterThan(10_000);
    expect(counts.debriefCountdowns).toBeGreaterThan(500);
    expect(counts.debriefExecutes).toBeGreaterThan(100);
  });
});

const link = (state: AppState, status: LinkStatus): Step => reduce(state, { type: "link", status });

describe("link status", () => {
  test.each<LinkStatus>(["fixture", "unpaired", "connecting", "online", "offline"])(
    "%s is stored and changes nothing else on the radar",
    (status) => {
      expect(link(stateOn(radarAt(1), { notice: "Sent 2/2" }), status)).toEqual(
        unchanged(stateOn(radarAt(1), { notice: "Sent 2/2", link: status })),
      );
    },
  );

  test.each<LinkStatus>(["offline", "unpaired"])(
    "%s during a countdown cancels it, and the deadline then sends nothing",
    (status) => {
      const cancelled = link(stateOn(countdown()), status);
      expect(cancelled).toEqual(
        unchanged(stateOn(previewOf(), { link: status, notice: "Cancelled" })),
      );
      expect(tick({ ...cancelled.state, nowMs: NOW_MS + 4900 }, NOW_MS + 5000).effects).toEqual([]);
    },
  );

  test.each<LinkStatus>(["connecting", "online", "fixture"])(
    "%s during a countdown leaves it running",
    (status) => {
      expect(link(stateOn(countdown()), status)).toEqual(
        unchanged(stateOn(countdown(), { link: status })),
      );
    },
  );

  test("offline while recording keeps listening", () => {
    expect(link(stateOn(recording(radarAt(1))), "offline")).toEqual(
      unchanged(stateOn(recording(radarAt(1)), { link: "offline" })),
    );
  });

  test("unpaired while recording returns to where listening started and closes the mic", () => {
    expect(link(stateOn(recording(dossierOf(ALEX, 1))), "unpaired")).toEqual({
      state: stateOn(dossierOf(ALEX, 1), { link: "unpaired" }),
      effects: [{ type: "mic", open: false }],
    });
  });

  test("unpaired while thinking returns to where listening started", () => {
    expect(link(stateOn(thinking(radarAt(1))), "unpaired")).toEqual(
      unchanged(stateOn(radarAt(1), { link: "unpaired" })),
    );
  });
});

describe("send while not online", () => {
  test.each<LinkStatus>(["offline", "connecting"])(
    "tap on Send while %s starts no countdown and says Offline",
    (status) => {
      expect(press(stateOn(previewOf(), { link: status }), "tap")).toEqual(
        unchanged(stateOn(previewOf(), { link: status, notice: "Offline" })),
      );
    },
  );

  test.each<LinkStatus>(["offline", "connecting"])(
    "a 2-second hold while %s starts no countdown and says Offline",
    (status) => {
      const holding = stateOn(previewOf({ cursor: 1, holdStartedAtMs: NOW_MS }), { link: status });
      expect(press(holding, "hold_end", NOW_MS + 2000)).toEqual(
        unchanged(
          stateOn(previewOf({ cursor: 1 }), {
            link: status,
            nowMs: NOW_MS + 2000,
            notice: "Offline",
          }),
        ),
      );
    },
  );

  test("Offline wins over Nothing selected", () => {
    expect(press(stateOn(previewOf({ plan: NOTHING_ON }), { link: "offline" }), "tap")).toEqual(
      unchanged(stateOn(previewOf({ plan: NOTHING_ON }), { link: "offline", notice: "Offline" })),
    );
  });

  test("tap on Send with the fixture link starts the countdown", () => {
    expect(press(stateOn(previewOf(), { link: "fixture" }), "tap").state.screen).toEqual(
      countdown(),
    );
  });

  test("tap on Send while unpaired does nothing, because only double tap works unpaired", () => {
    const state = stateOn(previewOf(), { link: "unpaired" });
    expect(press(state, "tap")).toEqual(unchanged(state));
  });
});

describe("unpaired gestures", () => {
  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end"] as const)(
    "%s does nothing on the radar",
    (input) => {
      const state = stateOn(radarAt(0), { link: "unpaired", notice: "Unknown device token" });
      expect(press(state, input)).toEqual(unchanged(state));
    },
  );

  test.each([
    ["radar", radarAt(1)],
    ["a dossier", dossierOf(ALEX, 1)],
    ["the preview", previewOf()],
  ] as const)("double tap on %s exits", (_, screen) => {
    expect(press(stateOn(screen, { link: "unpaired" }), "double_tap")).toEqual({
      state: stateOn(screen, { link: "unpaired" }),
      effects: [{ type: "exit" }],
    });
  });
});

describe("reconnect on foreground_enter", () => {
  test.each([
    ["radar", radarAt(1), []],
    ["intros", introsAt(1), []],
    ["a dossier", dossierOf(ALEX, 1), []],
    ["recording", recording(radarAt(1)), [{ type: "mic", open: true }]],
    ["thinking", thinking(radarAt(1)), []],
    ["the preview", previewOf(), []],
    ["a countdown", countdown(), []],
  ] as const)("from %s", (_, screen, before) => {
    expect(press(stateOn(screen), "foreground_enter")).toEqual({
      state: stateOn(screen),
      effects: [...before, { type: "reconnect" }],
    });
  });

  test("while unpaired it still asks the link to reconnect", () => {
    const state = stateOn(radarAt(0), { link: "unpaired" });
    expect(press(state, "foreground_enter")).toEqual({ state, effects: RECONNECT });
  });
});

describe("stale tick guard", () => {
  const ends = NOW_MS + COUNTDOWN_MS;

  test("a jump of exactly 1500 ms past the deadline still sends", () => {
    expect(tick(stateOn(countdown(), { nowMs: ends - 1000 }), ends + 500)).toEqual({
      state: stateOn(dossierOf(ELENA, 0), { nowMs: ends + 500, notice: "Sending..." }),
      effects: EXECUTE,
    });
  });

  test("a jump of 1501 ms past the deadline cancels, and a later tick sends nothing", () => {
    const paused = tick(stateOn(countdown(), { nowMs: ends - 1001 }), ends + 500);
    expect(paused).toEqual(unchanged(stateOn(previewOf(), { nowMs: ends + 500, notice: PAUSED })));
    expect(tick(paused.state, ends + 750)).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: ends + 750, notice: PAUSED })),
    );
  });

  test("a jump of 1501 ms before the deadline also cancels", () => {
    expect(tick(stateOn(countdown()), NOW_MS + 1501)).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: NOW_MS + 1501, notice: PAUSED })),
    );
  });

  test("a jump outside a countdown only sets the clock", () => {
    expect(tick(stateOn(previewOf()), NOW_MS + 60_000)).toEqual(
      unchanged(stateOn(previewOf(), { nowMs: NOW_MS + 60_000 })),
    );
  });

  test("foreground_enter after a pause cancels the countdown before a tick can send it", () => {
    const back = press(stateOn(countdown()), "foreground_enter", ends + 3000);
    expect(back).toEqual({
      state: stateOn(previewOf(), { nowMs: ends + 3000, notice: PAUSED }),
      effects: RECONNECT,
    });
    expect(tick(back.state, ends + 3250).effects).toEqual([]);
  });
});

describe("audio gate", () => {
  test.each<[string, boolean, Screen]>([
    ["radar", false, radarAt(1)],
    ["intros", false, introsAt(0)],
    ["dossier", false, dossierOf(ALEX, 1)],
    ["listening while recording", true, recording(radarAt(1))],
    ["listening while thinking", false, thinking(radarAt(1))],
    ["preview", false, previewOf()],
    ["countdown", false, countdown()],
    ["live while starting", true, liveOn({ phase: "starting" })],
    ["live while listening", true, liveOn()],
    ["live on a brief page", true, liveOn({ view: { kind: "brief", page: 2 } })],
    ["live while ending", false, liveOn({ phase: "ending" })],
  ])("%s forwards audio: %s", (_, forwards, screen) => {
    expect(shouldForwardAudio(stateOn(screen))).toBe(forwards);
  });
});

describe("mic_failed", () => {
  const micFailed = (state: AppState): Step => reduce(state, { type: "mic_failed" });

  test("while recording it returns to the previous screen with the notice and no effects", () => {
    expect(micFailed(stateOn(recording(dossierOf(ELENA, 1), "Elena")))).toEqual({
      state: stateOn(dossierOf(ELENA, 1), { notice: "Mic unavailable" }),
      effects: [],
    });
  });

  test.each<[string, Screen]>([
    ["radar", radarAt(1)],
    ["intros", introsAt(0)],
    ["dossier", dossierOf(ALEX, 1)],
    ["listening while thinking", thinking(radarAt(1))],
    ["preview", previewOf()],
    ["countdown", countdown()],
  ])("on %s it changes nothing", (_, screen) => {
    const state = stateOn(screen, { notice: "Sent 2/2" });
    expect(micFailed(state)).toEqual(unchanged(stateOn(screen, { notice: "Sent 2/2" })));
  });
});

describe("scan badge", () => {
  const scanning = (returnTo = radarAt(2)): ScanningScreen => ({ kind: "scanning", returnTo });
  const result = (state: AppState, scanned: ScanResult): Step =>
    reduce(state, { type: "scan_result", result: scanned });
  const ELENA_HANDLE: ScanResult = { kind: "handle", handle: "elena_tonx" };
  const LOOKUP: Effect[] = [{ type: "send", message: { type: "lookup", query: "@elena_tonx" } }];

  test("tap on Scan badge opens the scanning screen and asks for a scan", () => {
    expect(press(stateOn(radarAt(2), { notice: "Sent 2/2" }), "tap")).toEqual({
      state: stateOn(scanning(radarAt(2))),
      effects: SCAN,
    });
  });

  test("tap on Scan badge with the fixture link also scans", () => {
    expect(press(stateOn(radarAt(2), { link: "fixture" }), "tap")).toEqual({
      state: stateOn(scanning(radarAt(2)), { link: "fixture" }),
      effects: SCAN,
    });
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap on Scan badge while %s stays on the radar and says Offline",
    (status) => {
      expect(press(stateOn(radarAt(2), { link: status }), "tap")).toEqual(
        unchanged(stateOn(radarAt(2), { link: status, notice: "Offline" })),
      );
    },
  );

  test("tap on Scan badge while unpaired does nothing, because only double tap works unpaired", () => {
    const state = stateOn(radarAt(2), { link: "unpaired" });
    expect(press(state, "tap")).toEqual(unchanged(state));
  });

  test("double_tap while scanning returns to the radar on Scan badge", () => {
    expect(press(stateOn(scanning()), "double_tap")).toEqual(unchanged(stateOn(radarAt(2))));
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end", "exit"] as const)(
    "%s while scanning does nothing",
    (input) => {
      expect(press(stateOn(scanning()), input)).toEqual(unchanged(stateOn(scanning())));
    },
  );

  test("a handle looks it up and waits on the thinking screen", () => {
    expect(result(stateOn(scanning()), ELENA_HANDLE)).toEqual({
      state: stateOn(thinking(radarAt(2), "@elena_tonx")),
      effects: LOOKUP,
    });
  });

  test("no_code returns to the radar and says no Telegram QR was found", () => {
    expect(result(stateOn(scanning()), { kind: "no_code" })).toEqual(
      unchanged(stateOn(radarAt(2), { notice: "No Telegram QR found" })),
    );
  });

  test("cancelled returns to the radar with no notice", () => {
    expect(result(stateOn(scanning()), { kind: "cancelled" })).toEqual(
      unchanged(stateOn(radarAt(2))),
    );
  });

  test("failed returns to the radar and says the camera is unavailable", () => {
    expect(result(stateOn(scanning()), { kind: "failed" })).toEqual(
      unchanged(stateOn(radarAt(2), { notice: "Camera unavailable" })),
    );
  });

  test.each<LinkStatus>(["offline", "connecting", "unpaired"])(
    "a handle that arrives while %s looks nothing up and says Offline",
    (status) => {
      expect(result(stateOn(scanning(), { link: status }), ELENA_HANDLE)).toEqual(
        unchanged(stateOn(radarAt(2), { link: status, notice: "Offline" })),
      );
    },
  );

  test("a result that arrives after the wearer cancelled is ignored", () => {
    const cancelled = press(stateOn(scanning()), "double_tap").state;
    for (const late of [ELENA_HANDLE, { kind: "no_code" }, { kind: "failed" }] as const) {
      expect(result(cancelled, late)).toEqual(unchanged(stateOn(radarAt(2))));
    }
  });

  test.each<[string, Screen]>([
    ["radar", radarAt(2)],
    ["a dossier", dossierOf(ALEX, 1)],
    ["thinking", thinking(radarAt(2), "@elena_tonx")],
    ["the preview", previewOf()],
    ["a countdown", countdown()],
  ])("a handle on %s changes nothing", (_, screen) => {
    expect(result(stateOn(screen), ELENA_HANDLE)).toEqual(unchanged(stateOn(screen)));
  });

  test("the relay's dossier after a scan opens it, as it does after voice", () => {
    const waiting = result(stateOn(scanning()), ELENA_HANDLE).state;
    expect(receive(waiting, { type: "dossier", dossier: ELENA })).toEqual(
      unchanged(stateOn(dossierOf(ELENA, 0))),
    );
  });

  test("the relay's error after a scan returns to the radar with its message", () => {
    const waiting = result(stateOn(scanning()), ELENA_HANDLE).state;
    expect(
      receive(waiting, { type: "error", code: "not_found", message: 'No match for "@elena_tonx"' }),
    ).toEqual(unchanged(stateOn(radarAt(2), { notice: 'No match for "@elena_tonx"' })));
  });

  test("double_tap while waiting for the lookup returns to the radar", () => {
    const waiting = result(stateOn(scanning()), ELENA_HANDLE).state;
    expect(press(waiting, "double_tap")).toEqual(unchanged(stateOn(radarAt(2))));
  });

  test("a snapshot while scanning clamps the radar it returns to", () => {
    expect(receive(stateOn(scanning(radarAt(3))), { type: "snapshot", radar: NO_MEETING })).toEqual(
      unchanged(stateOn(scanning(radarAt(2)), { radar: NO_MEETING })),
    );
  });

  test("scan_start on the radar does what a tap on Scan badge does, from any item", () => {
    expect(reduce(stateOn(radarAt(0), { notice: "Sent 2/2" }), { type: "scan_start" })).toEqual({
      state: stateOn(scanning(radarAt(0))),
      effects: SCAN,
    });
    expect(reduce(stateOn(radarAt(0), { link: "offline" }), { type: "scan_start" })).toEqual(
      unchanged(stateOn(radarAt(0), { link: "offline", notice: "Offline" })),
    );
  });

  test.each<[string, Screen]>([
    ["a dossier", dossierOf(ALEX, 1)],
    ["scanning", scanning()],
    ["the preview", previewOf()],
  ])("scan_start on %s changes nothing", (_, screen) => {
    expect(reduce(stateOn(screen), { type: "scan_start" })).toEqual(unchanged(stateOn(screen)));
  });

  test.each<[string, Screen]>([
    ["scanning", scanning()],
    ["thinking after a scan", thinking(radarAt(2), "@elena_tonx")],
  ])("%s forwards no audio", (_, screen) => {
    expect(shouldForwardAudio(stateOn(screen))).toBe(false);
  });
});
