import {
  type ActionPlan,
  type Brief,
  enabledItemIds,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  type ServerMessage,
  type SpeakerRole,
  type StagedBrief,
  togglePlanItem,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import type { InputType } from "../input/input";
import { coachState } from "./coach";
import { type AppEvent, type Effect, reduce, type Step } from "./reduce";
import { render } from "./render";
import {
  type AppState,
  type BaseScreen,
  type BriefScreen,
  COUNTDOWN_MS,
  type CountdownScreen,
  type DebriefScreen,
  type HomeScreen,
  homeItemLabel,
  homeMenu,
  type LinkStatus,
  type ListeningScreen,
  type LiveScreen,
  outgoingFrame,
  type PreviewScreen,
  prepareUtterance,
  type ResearchEntry,
  type ResearchingScreen,
  type Screen,
  STALE_TICK_MS,
  shouldForwardAudio,
  type WrappingScreen,
} from "./state";
import {
  ALEX,
  NO_MEETING,
  NOW_MS,
  RADAR,
  RECENT,
  RECENT_ONLY,
  SAVE_PLAN,
  shown,
  stateOn,
  WITH_RECENT,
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

const homeAt = (cursor: number): HomeScreen => ({ kind: "home", cursor });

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
// A brief page for another person, to stand for any screen a wearer starts from.
const timPage = (page: number): BriefScreen => briefOn(homeAt(0), page, TIM_BRIEF);
const PEOPLE_STARTED: ResearchEntry = { step: "people", status: "started", detail: "" };
const progressOf = (entry: ResearchEntry): ServerMessage => ({
  type: "research_progress",
  ...entry,
});
const BRIEF_MESSAGE: ServerMessage = { type: "brief", brief: FIXTURE_BRIEF };

const unchanged = (state: AppState): Step => ({ state, effects: [] });
const RECONNECT: Effect[] = [{ type: "reconnect" }];
const PAUSED = "Cancelled (app was paused)";

describe("home menu", () => {
  test.each([
    [
      "a next meeting and recent talks",
      WITH_RECENT,
      ["Brief Alex", "Speak", "Coach me now", "Recent talks (3)"],
    ],
    ["a next meeting only", RADAR, ["Brief Alex", "Speak", "Coach me now"]],
    ["recent talks only", RECENT_ONLY, ["Speak", "Coach me now", "Recent talks (3)"]],
    ["neither", NO_MEETING, ["Speak", "Coach me now"]],
  ] as const)("with %s", (_, radar, labels) => {
    expect(homeMenu(radar).map(homeItemLabel)).toEqual(labels);
  });

  test.each([
    ["with a company", ALEX, "Alex Chen from Sequoia, prepare me for our meeting"],
    ["without a company", { ...ALEX, company: " " }, "Alex Chen, prepare me for our meeting"],
  ] as const)("the Brief item speaks for the wearer %s", (_, person, text) => {
    expect(prepareUtterance(person)).toBe(text);
  });
});

const stagedAs = (name: string, briefId: string): StagedBrief => ({
  briefId,
  name,
  company: "Apple",
  headline: "CEO at Apple",
  goal: "an internship",
  createdAt: "2026-11-25T09:58:00.000Z",
});
const TIM_STAGED = stagedAs("Tim Cook", "brief-tim-cook");
const STAGED = [TIM_STAGED, stagedAs("Jony Ive", "brief-jony"), stagedAs("Eddy Cue", "brief-eddy")];

describe("staged briefs on the home menu", () => {
  test("the two newest follow the meeting's Brief item, by full name", () => {
    expect(homeMenu({ ...WITH_RECENT, staged: STAGED }).map(homeItemLabel)).toEqual([
      "Brief Alex",
      "Ready: Tim Cook",
      "Ready: Jony Ive",
      "Speak",
      "Coach me now",
      "Recent talks (3)",
    ]);
    expect(homeMenu({ ...NO_MEETING, staged: [TIM_STAGED] }).map(homeItemLabel)).toEqual([
      "Ready: Tim Cook",
      "Speak",
      "Coach me now",
    ]);
  });

  test("tap opens the staged brief by id, waiting where a spoken brief does", () => {
    const radar = { ...RADAR, staged: STAGED };
    const tapped = press(stateOn(homeAt(1), { radar }), "tap");
    expect(tapped).toEqual({
      state: stateOn(thinking(homeAt(1), "Opening Tim Cook"), { radar }),
      effects: [{ type: "send", message: { type: "open_brief", briefId: "brief-tim-cook" } }],
    });
    const opened = receive(tapped.state, { type: "brief", brief: TIM_BRIEF });
    expect(opened).toEqual(unchanged(stateOn(briefOn(homeAt(1), 0, TIM_BRIEF), { radar })));
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap while %s sends nothing and says Offline",
    (link) => {
      const radar = { ...RADAR, staged: STAGED };
      expect(press(stateOn(homeAt(1), { radar, link }), "tap")).toEqual(
        unchanged(stateOn(homeAt(1), { radar, link, notice: "Offline" })),
      );
    },
  );

  test("a brief that is gone goes back home with the relay's notice", () => {
    const radar = { ...RADAR, staged: STAGED };
    const tapped = press(stateOn(homeAt(1), { radar }), "tap").state;
    expect(
      receive(tapped, { type: "error", code: "not_found", message: 'No brief with id "x"' }),
    ).toEqual(unchanged(stateOn(homeAt(1), { radar, notice: 'No brief with id "x"' })));
  });

  test("staging messages never move the lens, whatever screen it is on", () => {
    const screens: Screen[] = [homeAt(1), timPage(2), thinking(homeAt(0), "Elena")];
    for (const screen of screens) {
      const state = stateOn(screen);
      for (const message of [
        { type: "stage_progress", stageId: "s1", step: "people", status: "done", detail: "x" },
        { type: "brief_staged", stageId: "s1", staged: TIM_STAGED },
        { type: "stage_failed", stageId: "s1", message: "Did not catch that" },
      ] as const) {
        expect(receive(state, message)).toEqual(unchanged(state));
      }
    }
  });
});

describe("home gestures", () => {
  test.each([
    ["scroll_down moves down", homeAt(0), "scroll_down", homeAt(1)],
    ["scroll_down clamps at the last item", homeAt(2), "scroll_down", homeAt(2)],
    ["scroll_up moves up", homeAt(2), "scroll_up", homeAt(1)],
    ["scroll_up clamps at the first item", homeAt(0), "scroll_up", homeAt(0)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual({ state: stateOn(to), effects: [] });
  });

  test("tap on Brief Alex says the prepare request for him and waits on the thinking screen", () => {
    const text = "Alex Chen from Sequoia, prepare me for our meeting";
    expect(press(stateOn(homeAt(0)), "tap")).toEqual({
      state: stateOn(thinking(homeAt(0), text)),
      effects: [{ type: "send", message: { type: "utterance", text } }],
    });
  });

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap on Brief Alex while %s stays home and says Offline",
    (status) => {
      expect(press(stateOn(homeAt(0), { link: status }), "tap")).toEqual(
        unchanged(stateOn(homeAt(0), { link: status, notice: "Offline" })),
      );
    },
  );

  test("tap on Speak starts listening and remembers the cursor", () => {
    expect(press(stateOn(homeAt(1)), "tap")).toEqual({
      state: stateOn(recording(homeAt(1))),
      effects: OPEN_MIC,
    });
  });

  test.each<LinkStatus>(["online", "fixture"])(
    "tap on Coach me now while %s starts a conversation with no brief",
    (status) => {
      expect(press(stateOn(homeAt(2), { link: status }), "tap")).toEqual({
        state: stateOn(
          liveOn({
            briefId: null,
            brief: null,
            phase: "starting",
            wearerSpoke: false,
            returnTo: homeAt(2),
          }),
          { link: status },
        ),
        effects: [
          { type: "mic", open: true },
          { type: "send", message: { type: "live_start", briefId: null, roleTagged: true } },
        ],
      });
    },
  );

  test.each<LinkStatus>(["offline", "connecting"])(
    "tap on Coach me now while %s stays home and says Offline",
    (status) => {
      expect(press(stateOn(homeAt(2), { link: status }), "tap")).toEqual(
        unchanged(stateOn(homeAt(2), { link: status, notice: "Offline" })),
      );
    },
  );

  test("tap on Recent talks opens the list on the newest", () => {
    const state = stateOn(homeAt(3), { radar: WITH_RECENT });
    expect(press(state, "tap")).toEqual(
      unchanged(stateOn({ kind: "recent", cursor: 0 }, { radar: WITH_RECENT })),
    );
  });

  test("without a next meeting the first item is Speak", () => {
    expect(press(stateOn(homeAt(0), { radar: NO_MEETING }), "tap")).toEqual({
      state: stateOn(recording(homeAt(0)), { radar: NO_MEETING }),
      effects: OPEN_MIC,
    });
  });

  test("hold_start starts listening from any item", () => {
    expect(press(stateOn(homeAt(2)), "hold_start")).toEqual({
      state: stateOn(recording(homeAt(2))),
      effects: OPEN_MIC,
    });
  });

  test("double_tap exits the plugin", () => {
    expect(press(stateOn(homeAt(1)), "double_tap")).toEqual({
      state: stateOn(homeAt(1)),
      effects: [{ type: "exit" }],
    });
  });

  test.each(["hold_end", "foreground_exit", "exit"] as const)("%s does nothing", (input) => {
    expect(press(stateOn(homeAt(1)), input)).toEqual(unchanged(stateOn(homeAt(1))));
  });

  test("a conversation started from home that the relay finds too short lands back home", () => {
    const started = press(stateOn(homeAt(2)), "tap").state;
    const listening = receive(started, liveState("listening")).state;
    const armed = press(listening, "double_tap").state;
    const ending = press(armed, "double_tap").state;
    const wrapping = receive(ending, liveState("ended")).state;
    expect(wrapping.screen).toEqual(wrappingOn(NOW_MS, homeAt(2)));
    expect(
      receive(wrapping, { type: "error", code: "bad_message", message: "Too short to debrief" }),
    ).toEqual(unchanged(stateOn(homeAt(0), { notice: "Too short to debrief" })));
  });
});

describe("recent talks", () => {
  const recentAt = (cursor: number): Screen => ({ kind: "recent", cursor });
  const on = (cursor: number) => stateOn(recentAt(cursor), { radar: WITH_RECENT });

  test.each([
    ["scroll_down moves to an older talk", 0, "scroll_down", 1],
    ["scroll_down clamps at the oldest", 2, "scroll_down", 2],
    ["scroll_up moves to a newer talk", 2, "scroll_up", 1],
    ["scroll_up clamps at the newest", 0, "scroll_up", 0],
    ["tap does nothing", 1, "tap", 1],
    ["hold_start does nothing", 1, "hold_start", 1],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(on(from), input)).toEqual(unchanged(on(to)));
  });

  test("double_tap returns home on Recent talks", () => {
    expect(press(on(2), "double_tap")).toEqual(
      unchanged(stateOn(homeAt(3), { radar: WITH_RECENT })),
    );
    expect(press(stateOn(recentAt(1), { radar: RECENT_ONLY }), "double_tap")).toEqual(
      unchanged(stateOn(homeAt(2), { radar: RECENT_ONLY })),
    );
  });

  test("a snapshot clamps the cursor, and a list emptied by it returns to the first item", () => {
    const shorter = { ...WITH_RECENT, recent: RECENT.slice(0, 1) };
    expect(receive(on(2), { type: "snapshot", radar: shorter })).toEqual(
      unchanged(stateOn(recentAt(0), { radar: shorter })),
    );
    const emptied = receive(on(2), { type: "snapshot", radar: RADAR }).state;
    expect(press(emptied, "double_tap")).toEqual(unchanged(stateOn(homeAt(0))));
  });

  test("forwards no audio", () => {
    expect(shouldForwardAudio(on(0))).toBe(false);
  });
});

describe("listening gestures", () => {
  const from = timPage(2);

  test.each(["tap", "hold_end"] as const)("%s stops recording and waits", (input) => {
    expect(press(stateOn(recording(from, "Elena")), input)).toEqual({
      state: stateOn(thinking(from, "Elena")),
      effects: CLOSE_MIC,
    });
  });

  test("double_tap while recording closes the mic, then sends audio_cancel, not audio_stop", () => {
    expect(press(stateOn(recording(homeAt(1))), "double_tap")).toEqual({
      state: stateOn(homeAt(1)),
      effects: [
        { type: "mic", open: false },
        { type: "send", message: { type: "audio_cancel" } },
      ],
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
    const start = stateOn(timPage(1));
    const held = press(start, "hold_start").state;
    const released = press(held, "hold_end").state;
    expect(press(released, "double_tap")).toEqual(unchanged(start));
  });
});

describe("notice", () => {
  test("the next input clears it", () => {
    expect(press(stateOn(homeAt(0), { notice: "Relay down" }), "scroll_down")).toEqual(
      unchanged(stateOn(homeAt(1))),
    );
  });
});

describe("server messages", () => {
  test("snapshot replaces the radar and clamps the home cursor", () => {
    expect(
      receive(stateOn(homeAt(2)), {
        type: "snapshot",
        radar: NO_MEETING,
      }),
    ).toEqual(unchanged(stateOn(homeAt(1), { radar: NO_MEETING })));
  });

  test("transcript updates the listening screen", () => {
    expect(
      receive(stateOn(recording(homeAt(0))), {
        type: "transcript",
        text: "Elena from",
        final: false,
      }),
    ).toEqual(unchanged(stateOn(recording(homeAt(0), "Elena from"))));
  });

  test("transcript is ignored outside listening", () => {
    expect(receive(stateOn(homeAt(0)), { type: "transcript", text: "Elena", final: true })).toEqual(
      unchanged(stateOn(homeAt(0))),
    );
  });

  test("error sets the notice", () => {
    expect(
      receive(stateOn(homeAt(1)), {
        type: "error",
        code: "upstream_failed",
        message: "Relay down",
      }),
    ).toEqual(unchanged(stateOn(homeAt(1), { notice: "Relay down" })));
  });

  test("error while thinking returns to where listening started", () => {
    expect(
      receive(stateOn(thinking(timPage(1))), {
        type: "error",
        code: "not_found",
        message: 'No match for "Bob"',
      }),
    ).toEqual(unchanged(stateOn(timPage(1), { notice: 'No match for "Bob"' })));
  });

  test("error while recording returns and closes the mic", () => {
    expect(
      receive(stateOn(recording(homeAt(1))), {
        type: "error",
        code: "upstream_failed",
        message: "STT failed",
      }),
    ).toEqual({
      state: stateOn(homeAt(1), { notice: "STT failed" }),
      effects: [{ type: "mic", open: false }],
    });
  });

  test.each([
    [
      "every result ok",
      [
        { itemId: "conversation", ok: true },
        { itemId: "person", ok: true },
      ],
      "Sent 2/2",
    ],
    [
      "a failure with detail",
      [
        { itemId: "conversation", ok: true },
        { itemId: "person", ok: false, detail: "Notion is down" },
      ],
      "Failed: Notion is down",
    ],
    [
      "a failure without detail",
      [
        { itemId: "conversation", ok: false },
        { itemId: "person", ok: false, detail: "Notion is down" },
      ],
      "Failed: conversation",
    ],
  ])("executed with %s sets the notice and keeps the screen", (_, results, notice) => {
    expect(
      receive(stateOn(timPage(0), { notice: "Sending..." }), {
        type: "executed",
        planId: "plan-1",
        results,
      }),
    ).toEqual(unchanged(stateOn(timPage(0), { notice })));
  });
});

test("tick sets the clock", () => {
  expect(tick(stateOn(homeAt(0)), NOW_MS + 60_000)).toEqual(
    unchanged(stateOn(homeAt(0), { nowMs: NOW_MS + 60_000 })),
  );
});

const CONVERSATION_OFF = togglePlanItem(SAVE_PLAN, "conversation");
const NOTHING_ON = togglePlanItem(CONVERSATION_OFF, "person");

const previewOf = (overrides: Partial<PreviewScreen> = {}): PreviewScreen => ({
  kind: "preview",
  plan: SAVE_PLAN,
  cursor: 0,
  holdStartedAtMs: null,
  returnTo: timPage(0),
  ...overrides,
});

function countdown(endsAtMs = NOW_MS + COUNTDOWN_MS, plan: ActionPlan = SAVE_PLAN) {
  const screen: CountdownScreen = {
    kind: "countdown",
    plan,
    endsAtMs,
    returnTo: timPage(0),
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
    ["home", stateOn(homeAt(1))],
    ["recording", stateOn(recording(homeAt(0), "Elena from"))],
    ["researching", stateOn(researching(homeAt(0), [PEOPLE_STARTED]))],
    ["brief", stateOn(briefOn(homeAt(0)))],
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
    ["home", homeAt(1), homeAt(1)],
    ["a brief", briefOn(homeAt(0), 2), briefOn(homeAt(0), 2)],
    ["thinking", thinking(timPage(0), "Tim Cook from Apple"), timPage(0)],
  ])("the first one opens the researching screen from %s", (_, from, returnTo) => {
    expect(receive(stateOn(from), progressOf(PEOPLE_STARTED))).toEqual(
      unchanged(stateOn(researching(returnTo, [PEOPLE_STARTED]))),
    );
  });

  test("while recording it opens the researching screen and closes the mic", () => {
    expect(receive(stateOn(recording(homeAt(1))), progressOf(PEOPLE_STARTED))).toEqual({
      state: stateOn(researching(homeAt(1), [PEOPLE_STARTED])),
      effects: [{ type: "mic", open: false }],
    });
  });

  test.each<[string, Screen]>([
    ["the preview", previewOf()],
    ["a countdown", countdown()],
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
      stateOn(thinking(homeAt(1))),
    );
    expect(final).toEqual(
      stateOn(
        researching(homeAt(1), [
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
      receive(stateOn(researching(timPage(1), [PEOPLE_STARTED])), {
        type: "error",
        code: "upstream_failed",
        message: "Research failed",
      }),
    ).toEqual(unchanged(stateOn(timPage(1), { notice: "Research failed" })));
  });

  test("double_tap cancels back to where it started and drops the rest of the run", () => {
    expect(press(stateOn(researching(homeAt(1), [PEOPLE_STARTED])), "double_tap")).toEqual(
      unchanged(stateOn(homeAt(1), { dismissedResearch: true })),
    );
  });

  test("after a cancel, progress is dropped until the run's brief or an error ends it", () => {
    const dismissed = stateOn(timPage(0), { dismissedResearch: true });
    const done = progressOf({ ...PEOPLE_STARTED, status: "done", detail: "Profile found" });
    expect(receive(dismissed, done)).toEqual(unchanged(dismissed));
    expect(receive(dismissed, BRIEF_MESSAGE)).toEqual(unchanged(stateOn(timPage(0))));
    expect(
      receive(dismissed, { type: "error", code: "upstream_failed", message: "Research failed" }),
    ).toEqual(unchanged(stateOn(timPage(0), { notice: "Research failed" })));
    const ended = receive(dismissed, BRIEF_MESSAGE).state;
    expect(receive(ended, progressOf(PEOPLE_STARTED))).toEqual(
      unchanged(stateOn(researching(timPage(0), [PEOPLE_STARTED]))),
    );
  });

  test.each<LinkStatus>(["offline", "unpaired"])(
    "going %s ends a dismissed run, because its messages can no longer arrive",
    (status) => {
      expect(link(stateOn(homeAt(1), { dismissedResearch: true }), status)).toEqual(
        unchanged(stateOn(homeAt(1), { link: status })),
      );
    },
  );

  test.each<LinkStatus>(["connecting", "online"])("going %s keeps a dismissed run", (status) => {
    expect(link(stateOn(homeAt(1), { dismissedResearch: true }), status)).toEqual(
      unchanged(stateOn(homeAt(1), { link: status, dismissedResearch: true })),
    );
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end", "exit"] as const)(
    "%s does nothing",
    (input) => {
      const state = stateOn(researching(homeAt(1), [PEOPLE_STARTED]));
      expect(press(state, input)).toEqual(unchanged(state));
    },
  );

  test("a snapshot clamps the home screen it returns to", () => {
    expect(
      receive(stateOn(researching(homeAt(2), [PEOPLE_STARTED])), {
        type: "snapshot",
        radar: NO_MEETING,
      }),
    ).toEqual(unchanged(stateOn(researching(homeAt(1), [PEOPLE_STARTED]), { radar: NO_MEETING })));
  });

  test("researching forwards no audio", () => {
    expect(shouldForwardAudio(stateOn(researching(homeAt(1), [PEOPLE_STARTED])))).toBe(false);
  });
});

describe("brief arrives", () => {
  test("on the researching screen it opens page 1 and keeps where research started", () => {
    expect(receive(stateOn(researching(timPage(1), [PEOPLE_STARTED])), BRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(briefOn(timPage(1)))),
    );
  });

  test("while thinking it opens page 1", () => {
    expect(receive(stateOn(thinking(homeAt(1), "Elena, I want a slot")), BRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(briefOn(homeAt(1)))),
    );
  });

  test.each<[string, Screen]>([
    ["home", homeAt(1)],
    ["a brief", briefOn(homeAt(0), 2, TIM_BRIEF)],
    ["recording", recording(homeAt(1), "Tim")],
    ["the preview", previewOf()],
    ["a countdown", countdown()],
  ])("on %s it is ignored", (_, screen) => {
    expect(receive(stateOn(screen), BRIEF_MESSAGE)).toEqual(unchanged(stateOn(screen)));
  });

  test("the rest of a run the wearer cancelled, brief included, does not open", () => {
    let state = press(stateOn(researching(timPage(0), [PEOPLE_STARTED])), "double_tap").state;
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
    expect(screens).toEqual(late.map(() => timPage(0)));
    expect(state).toEqual(stateOn(timPage(0)));
  });

  test("a hold, its research, and its brief, then double_tap returns to the start", () => {
    const start = stateOn(timPage(1));
    const held = press(start, "hold_start").state;
    const released = press(held, "hold_end").state;
    const progressed = receive(released, progressOf(PEOPLE_STARTED)).state;
    const briefed = receive(progressed, BRIEF_MESSAGE).state;
    expect(briefed).toEqual(stateOn(briefOn(timPage(1))));
    expect(press(briefed, "double_tap")).toEqual(unchanged(start));
  });
});

describe("a brief sent again with its prepared answers", () => {
  const ANSWER = { question: "Why you?", answer: "I built it." };
  const BARE: Brief = { ...TIM_BRIEF, ifAsked: [] };
  const answered = (count: number): Brief => ({
    ...TIM_BRIEF,
    ifAsked: Array.from({ length: count }, (_, index) => ({ ...ANSWER, question: `Q${index}?` })),
  });
  const titleOf = (state: AppState) => render(state).texts[0]?.content;

  test.each([
    [4, [0, 1, 2, 3, 6]],
    [2, [0, 1, 2, 3, 5]],
    [1, [0, 1, 2, 3, 5]],
  ])("with %i answers, the wearer on pages 0 to 4 of 5 stays on the same page: %j", (count, to) => {
    const pages = [0, 1, 2, 3, 4].map(
      (page) =>
        receive(stateOn(briefOn(homeAt(1), page, BARE)), { type: "brief", brief: answered(count) })
          .state.screen,
    );
    expect(pages).toEqual(to.map((page) => briefOn(homeAt(1), page, answered(count))));
  });

  test("on the watch page the title goes from 5/5 to 7/7 and nothing else moves", () => {
    const before = stateOn(briefOn(homeAt(1), 4, BARE));
    const after = receive(before, { type: "brief", brief: answered(4) });
    expect(after).toEqual(unchanged(stateOn(briefOn(homeAt(1), 6, answered(4)))));
    expect([titleOf(before), titleOf(after.state)]).toEqual([
      "TIM COOK - APPLE 5/5",
      "TIM COOK - APPLE 7/7",
    ]);
    expect(render(after.state).texts.slice(1)).toEqual(render(before).texts.slice(1));
  });

  test("on the first page only the page count in the title changes", () => {
    const before = stateOn(briefOn(homeAt(1), 0, BARE));
    const after = receive(before, { type: "brief", brief: answered(3) }).state;
    expect([titleOf(before), titleOf(after)]).toEqual([
      "TIM COOK - APPLE 1/5",
      "TIM COOK - APPLE 1/7",
    ]);
    expect(render(after).texts.slice(1)).toEqual(render(before).texts.slice(1));
  });

  test.each([
    [{ kind: "cue" } as const, { kind: "cue" } as const],
    [{ kind: "brief", page: 1 } as const, { kind: "brief", page: 1 } as const],
    [{ kind: "brief", page: 4 } as const, { kind: "brief", page: 6 } as const],
  ])("during a conversation the brief view on %j stays there as %j", (view, to) => {
    const live = liveOn({ brief: BARE, view, returnTo: briefOn(homeAt(1), 4, BARE) });
    expect(receive(stateOn(live), { type: "brief", brief: answered(4) })).toEqual(
      unchanged(
        stateOn(
          liveOn({
            brief: answered(4),
            view: to,
            returnTo: briefOn(homeAt(1), 6, answered(4)),
          }),
        ),
      ),
    );
  });

  test("during a conversation the lens on the watch page does not move", () => {
    const before = stateOn(liveOn({ brief: BARE, view: { kind: "brief", page: 4 } }));
    const after = receive(before, { type: "brief", brief: answered(2) }).state;
    expect(render(after)).toEqual(render(before));
  });

  test("a brief under the screen on top, such as a preview, gets its answers too", () => {
    const preview = previewOf({ returnTo: briefOn(homeAt(1), 4, BARE) });
    expect(receive(stateOn(preview), { type: "brief", brief: answered(4) })).toEqual(
      unchanged(stateOn({ ...preview, returnTo: briefOn(homeAt(1), 6, answered(4)) })),
    );
  });

  test("while the wearer's next request is routed, the brief they spoke from is updated, and the next brief still opens", () => {
    const spoken = stateOn(thinking(briefOn(homeAt(1), 2, BARE), "Elena from TonX"));
    const updated = receive(spoken, { type: "brief", brief: answered(4) });
    expect(updated).toEqual(
      unchanged(stateOn(thinking(briefOn(homeAt(1), 2, answered(4)), "Elena from TonX"))),
    );
    expect(receive(updated.state, BRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(briefOn(briefOn(homeAt(1), 2, answered(4))))),
    );
  });

  test("a brief with a different id on a brief page is ignored as before", () => {
    const on = stateOn(briefOn(homeAt(1), 3, BARE));
    expect(receive(on, { type: "brief", brief: { ...answered(4), id: "brief-other" } })).toEqual(
      unchanged(on),
    );
  });

  test("a brief with a different id while researching opens on page 1 as before", () => {
    const from = briefOn(homeAt(1), 3, BARE);
    expect(receive(stateOn(researching(from, [PEOPLE_STARTED])), BRIEF_MESSAGE)).toEqual(
      unchanged(stateOn(briefOn(from))),
    );
  });
});

describe("brief gestures", () => {
  test.each([
    ["scroll_down turns to page 2", briefOn(homeAt(1), 0), "scroll_down", briefOn(homeAt(1), 1)],
    ["scroll_down turns to page 4", briefOn(homeAt(1), 2), "scroll_down", briefOn(homeAt(1), 3)],
    ["scroll_down clamps at page 5", briefOn(homeAt(1), 4), "scroll_down", briefOn(homeAt(1), 4)],
    ["scroll_up turns back", briefOn(homeAt(1), 3), "scroll_up", briefOn(homeAt(1), 2)],
    ["scroll_up clamps at page 1", briefOn(homeAt(1), 0), "scroll_up", briefOn(homeAt(1), 0)],
    ["double_tap returns", briefOn(timPage(1), 2), "double_tap", timPage(1)],
    [
      "double_tap returns to an older brief for someone else",
      briefOn(briefOn(homeAt(1), 1, TIM_BRIEF), 2),
      "double_tap",
      briefOn(homeAt(1), 1, TIM_BRIEF),
    ],
    [
      "double_tap from a brief asked for again from itself goes home",
      briefOn(briefOn(homeAt(1), 3), 0),
      "double_tap",
      homeAt(0),
    ],
    ["hold_end does nothing", briefOn(homeAt(1), 2), "hold_end", briefOn(homeAt(1), 2)],
    ["exit does nothing", briefOn(homeAt(1), 2), "exit", briefOn(homeAt(1), 2)],
  ] as const)("%s", (_, from, input, to) => {
    expect(press(stateOn(from), input)).toEqual(unchanged(stateOn(to)));
  });

  const ITEM = { question: "Why you?", answer: "I built it." };
  const withAnswers = (count: number) => ({
    ...FIXTURE_BRIEF,
    ifAsked: Array.from({ length: count }, () => ITEM),
  });

  test.each([
    [0, [0, 1, 2, 3, 4, 4, 4, 4]],
    [1, [0, 1, 2, 3, 4, 5, 5, 5]],
    [2, [0, 1, 2, 3, 4, 5, 5, 5]],
    [3, [0, 1, 2, 3, 4, 5, 6, 6]],
    [4, [0, 1, 2, 3, 4, 5, 6, 6]],
  ])(
    "with %i prepared answers scroll_down visits pages %j and stops at the last",
    (count, pages) => {
      let state = stateOn(briefOn(homeAt(1), 0, withAnswers(count)));
      const seen = [0];
      for (let step = 0; step < 7; step++) {
        state = press(state, "scroll_down").state;
        seen.push(state.screen.kind === "brief" ? state.screen.page : -1);
      }
      expect(seen).toEqual(pages);
    },
  );

  test("a brief view during a conversation pages through the prepared answers too", () => {
    const live = liveOn({ brief: withAnswers(4) });
    let state = stateOn(live);
    const seen: string[] = [];
    for (let step = 0; step < 8; step++) {
      state = press(state, "scroll_down").state;
      const { screen } = state;
      seen.push(
        screen.kind === "live" && screen.view.kind === "brief" ? `${screen.view.page}` : "cue",
      );
    }
    expect(seen).toEqual(["0", "1", "2", "3", "4", "5", "6", "6"]);
  });

  test("a brief with no hooks and no history has no recent page, so it has one page fewer", () => {
    const quiet: Brief = { ...FIXTURE_BRIEF, hooks: [], history: [] };
    const last = (brief: Brief) => {
      let state = stateOn(briefOn(homeAt(1), 0, brief));
      for (let step = 0; step < 8; step++) state = press(state, "scroll_down").state;
      return state.screen.kind === "brief" ? state.screen.page : -1;
    };
    expect([last(FIXTURE_BRIEF), last(quiet)]).toEqual([4, 3]);
    expect(last({ ...quiet, history: FIXTURE_BRIEF.history })).toBe(4);
    expect(last({ ...quiet, hooks: FIXTURE_BRIEF.hooks })).toBe(4);
  });

  test("hold_start starts listening from the current page", () => {
    expect(press(stateOn(briefOn(homeAt(1), 2)), "hold_start")).toEqual({
      state: stateOn(recording(briefOn(homeAt(1), 2))),
      effects: OPEN_MIC,
    });
  });

  test("a new brief asked for from a brief returns to the older one", () => {
    const listening = press(stateOn(briefOn(homeAt(1), 2)), "hold_start").state;
    const stopped = press(listening, "hold_end").state;
    const researched = receive(stopped, progressOf(PEOPLE_STARTED)).state;
    expect(researched).toEqual(stateOn(researching(briefOn(homeAt(1), 2), [PEOPLE_STARTED])));
    const briefed = receive(researched, { type: "brief", brief: TIM_BRIEF }).state;
    expect(briefed).toEqual(stateOn(briefOn(briefOn(homeAt(1), 2), 0, TIM_BRIEF)));
    expect(press(briefed, "double_tap")).toEqual(unchanged(stateOn(briefOn(homeAt(1), 2))));
  });

  test("a snapshot clamps the home screen behind a brief", () => {
    expect(
      receive(stateOn(briefOn(homeAt(2), 1)), { type: "snapshot", radar: NO_MEETING }),
    ).toEqual(unchanged(stateOn(briefOn(homeAt(1), 1), { radar: NO_MEETING })));
  });
});

const TIM_PAGE = briefOn(homeAt(1), 2, TIM_BRIEF);
const liveOn = (overrides: Partial<LiveScreen> = {}): LiveScreen => ({
  kind: "live",
  briefId: "brief-tim-cook",
  brief: TIM_BRIEF,
  phase: "listening",
  view: { kind: "cue" },
  cue: null,
  pendingCue: null,
  cueRequestedAtMs: null,
  heard: null,
  turn: null,
  lastThem: null,
  wearerSpoke: true,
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
  message: { type: "live_start", briefId: "brief-tim-cook", roleTagged: true },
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
const wrappingOn = (sinceMs = NOW_MS, returnTo: BaseScreen = TIM_PAGE): WrappingScreen => ({
  kind: "wrapping",
  sinceMs,
  returnTo,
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
      state: stateOn(liveOn({ phase: "starting", wearerSpoke: false, startedAtMs: NOW_MS + 40 }), {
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
          stateOn(liveOn({ phase, cue: shown(SAY_CUE, NOW_MS) }), { nowMs: NOW_MS + 9000 }),
          liveState("ended"),
        ),
      ).toEqual({
        state: stateOn(wrappingOn(NOW_MS + 9000), { nowMs: NOW_MS + 9000 }),
        effects: [MIC_OFF],
      });
    },
  );
});

const QUESTION = "So what are you building on the glasses?";
const ANSWER = "I built a coach that shows the next line to say.";
function liveScreen(state: AppState): LiveScreen {
  if (state.screen.kind !== "live") throw new Error(`on ${state.screen.kind}, not live`);
  return state.screen;
}
const awaitingTurn = (text: string, endedAtMs = NOW_MS) => ({ text, endedAtMs, awaiting: true });
const settledTurn = (text: string, endedAtMs = NOW_MS) => ({ text, endedAtMs, awaiting: false });

describe("heard", () => {
  test("an interim line of any speaker fills the bar and nothing else", () => {
    for (const speaker of ["unknown", "them", "me"] as const) {
      expect(receive(stateOn(liveOn()), heardOf("So what are", speaker, false))).toEqual(
        unchanged(stateOn(liveOn({ heard: { text: "So what are", atMs: NOW_MS } }))),
      );
    }
  });

  test("a final unknown line fills the bar and ends a turn that awaits its cue", () => {
    expect(receive(stateOn(liveOn()), heardOf(QUESTION, "unknown"))).toEqual(
      unchanged(
        stateOn(liveOn({ heard: { text: QUESTION, atMs: NOW_MS }, turn: awaitingTurn(QUESTION) })),
      ),
    );
  });

  test("their decided line keeps the turn awaiting, from when it ended, and leaves the bar", () => {
    const ended = stateOn(
      liveOn({ heard: { text: "And who pays", atMs: NOW_MS + 900 }, turn: awaitingTurn(QUESTION) }),
      { nowMs: NOW_MS + 900 },
    );
    expect(receive(ended, heardOf(QUESTION))).toEqual(
      unchanged(
        stateOn(
          liveOn({
            heard: { text: "And who pays", atMs: NOW_MS + 900 },
            turn: awaitingTurn(QUESTION),
            lastThem: QUESTION,
          }),
          { nowMs: NOW_MS + 900 },
        ),
      ),
    );
  });

  test("their line the lens never saw end starts a turn of its own", () => {
    expect(receive(stateOn(liveOn()), heardOf(QUESTION))).toEqual(
      unchanged(stateOn(liveOn({ turn: awaitingTurn(QUESTION), lastThem: QUESTION }))),
    );
  });

  test("the wearer's decided line ends the turn it decides, with no card", () => {
    const ended = stateOn(liveOn({ turn: awaitingTurn("It runs on a phone.") }), {
      nowMs: NOW_MS + 900,
    });
    const step = receive(ended, heardOf("It runs on a phone.", "me"));
    expect(step).toEqual(
      unchanged(
        stateOn(liveOn({ turn: settledTurn("It runs on a phone.") }), { nowMs: NOW_MS + 900 }),
      ),
    );
    expect(coachState(liveOn({ turn: settledTurn("It runs on a phone.") }), NOW_MS + 900)).toEqual({
      kind: "listening",
    });
  });

  test("the wearer's decided line for an older turn leaves the newer one awaiting", () => {
    const state = stateOn(liveOn({ turn: awaitingTurn(QUESTION) }));
    expect(receive(state, heardOf("It runs on a phone.", "me"))).toEqual(unchanged(state));
  });
});

const NO_CUE: ServerMessage = { type: "no_cue" };

describe("no_cue", () => {
  test("ends thinking for the turn at once and keeps the suggestion on the lens", () => {
    const awaiting = stateOn(
      liveOn({
        cue: shown(SAY_CUE, NOW_MS - 2000, { re: QUESTION }),
        turn: awaitingTurn("Take your time.", NOW_MS - 900),
        lastThem: "Take your time.",
      }),
    );
    expect(coachState(liveScreen(awaiting), NOW_MS)).toEqual({
      kind: "suggestion",
      cue: SAY_CUE,
      re: QUESTION,
      thinking: true,
    });
    const step = receive(awaiting, NO_CUE);
    expect(step).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(SAY_CUE, NOW_MS - 2000, { re: QUESTION }),
            turn: settledTurn("Take your time.", NOW_MS - 900),
            lastThem: "Take your time.",
          }),
        ),
      ),
    );
    expect(coachState(liveScreen(step.state), NOW_MS)).toEqual({
      kind: "suggestion",
      cue: SAY_CUE,
      re: QUESTION,
      thinking: false,
    });
  });

  test("with no suggestion the lens is back to listening", () => {
    const step = receive(stateOn(liveOn({ turn: awaitingTurn(QUESTION) })), NO_CUE);
    expect(step).toEqual(unchanged(stateOn(liveOn({ turn: settledTurn(QUESTION) }))));
    expect(coachState(liveScreen(step.state), NOW_MS)).toEqual({ kind: "listening" });
  });

  test("after a tap it clears the request and says No line for that", () => {
    const tapped = stateOn(
      liveOn({ cueRequestedAtMs: NOW_MS - 1500, turn: settledTurn(QUESTION, NOW_MS - 5000) }),
    );
    expect(receive(tapped, NO_CUE)).toEqual(
      unchanged(
        stateOn(liveOn({ turn: settledTurn(QUESTION, NOW_MS - 5000) }), {
          notice: "No line for that",
        }),
      ),
    );
  });

  test("the notice stays until the next input, which clears it", () => {
    const told = stateOn(liveOn(), { notice: "No line for that" });
    expect(tick(told, NOW_MS + 250)).toEqual(
      unchanged(stateOn(liveOn(), { nowMs: NOW_MS + 250, notice: "No line for that" })),
    );
    expect(press(told, "scroll_up")).toEqual(unchanged(stateOn(liveOn())));
  });

  test("with nothing pending it changes nothing", () => {
    const state = stateOn(liveOn({ cue: shown(SAY_CUE) }));
    expect(receive(state, NO_CUE)).toEqual(unchanged(state));
  });

  test("off the live screen it is ignored", () => {
    expect(receive(stateOn(TIM_PAGE), NO_CUE)).toEqual(unchanged(stateOn(TIM_PAGE)));
  });
});

// Ten content words: offer, ten, pilot, seat, weekly, retention, data, december, launch, plan.
const PILOT_CUE = {
  id: "cue-pilot",
  kind: "say",
  text: "Offer ten pilot seats, weekly retention data, and a December launch plan.",
} as const;
const EXTRAS = "pricing support hardware onboarding training analytics contracts";

describe("the wearer saying the cue", () => {
  const onLens = stateOn(liveOn({ cue: shown(PILOT_CUE, NOW_MS - 4000) }));
  const used = stateOn(liveOn({ cue: shown(PILOT_CUE, NOW_MS - 4000, { usedAtMs: NOW_MS }) }));

  test.each([
    [
      "9 of 15 content words, 60%, is the cue said",
      `Offer ten pilot seats, weekly retention data, December launch, ${EXTRAS.split(" ").slice(0, 6).join(" ")}`,
      used,
    ],
    [
      "10 of 17 content words, 59%, is not",
      `Offer ten pilot seats, weekly retention data, December launch plan, ${EXTRAS}`,
      onLens,
    ],
    ["four content words, all from the cue, is the cue said", "Offer ten pilot seats.", used],
    ["three content words, all from the cue, is too short to tell", "Offer ten pilots.", onLens],
  ] as const)("%s", (_, spoken, after) => {
    expect(receive(onLens, heardOf(spoken, "me"))).toEqual(unchanged(after));
  });

  test("their line or an unknown one with the cue's words is not the wearer saying it", () => {
    for (const speaker of ["them", "unknown"] as const) {
      const step = receive(onLens, heardOf("Offer ten pilot seats.", speaker));
      expect(liveScreen(step.state).cue?.usedAtMs).toBe(null);
    }
  });

  test("a cue already said keeps the time it was first said", () => {
    const later = stateOn(used.screen, { nowMs: NOW_MS + 1000 });
    expect(receive(later, heardOf("Offer ten pilot seats.", "me"))).toEqual(unchanged(later));
  });

  test.each([
    [
      "2999 ms keeps it",
      2999,
      liveOn({ cue: shown(PILOT_CUE, NOW_MS - 4000, { usedAtMs: NOW_MS }) }),
    ],
    ["3000 ms clears it", 3000, liveOn()],
  ])("a tick %s after it was said", (_, ageMs, screen) => {
    const state = stateOn(used.screen, { nowMs: NOW_MS + ageMs - 250 });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs })),
    );
  });
});

describe("cue", () => {
  test("a cue is stored with its arrival time and their newest line, and answers a pending request", () => {
    const state = stateOn(liveOn({ cueRequestedAtMs: NOW_MS - 2000, lastThem: QUESTION }), {
      nowMs: NOW_MS + 500,
    });
    expect(receive(state, { type: "cue", cue: ASK_CUE })).toEqual(
      unchanged(
        stateOn(
          liveOn({ cue: shown(ASK_CUE, NOW_MS + 500, { re: QUESTION }), lastThem: QUESTION }),
          {
            nowMs: NOW_MS + 500,
          },
        ),
      ),
    );
  });

  test("a cue settles the turn that awaited it", () => {
    const state = stateOn(liveOn({ turn: awaitingTurn(QUESTION), lastThem: QUESTION }));
    expect(receive(state, { type: "cue", cue: SAY_CUE })).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(SAY_CUE, NOW_MS, { re: QUESTION }),
            turn: settledTurn(QUESTION),
            lastThem: QUESTION,
          }),
        ),
      ),
    );
  });

  test("a cue replaces the cue on the lens, said or not", () => {
    for (const usedAtMs of [null, NOW_MS - 1000]) {
      const state = stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS - 9000, { usedAtMs }) }));
      expect(receive(state, { type: "cue", cue: ASK_CUE })).toEqual(
        unchanged(stateOn(liveOn({ cue: shown(ASK_CUE, NOW_MS) }))),
      );
    }
  });

  test("a cue that arrives on a brief page says so and keeps the page", () => {
    const state = stateOn(liveOn({ view: { kind: "brief", page: 2 } }));
    expect(receive(state, { type: "cue", cue: SAY_CUE })).toEqual(
      unchanged(
        stateOn(liveOn({ view: { kind: "brief", page: 2 }, cue: shown(SAY_CUE, NOW_MS) }), {
          notice: "New cue - scroll up",
        }),
      ),
    );
  });

  test("a new line from them marks the cue shown before it as earlier", () => {
    const state = stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS - 3000, { re: QUESTION }) }));
    expect(receive(state, heardOf("Why not build this into Copilot?"))).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(SAY_CUE, NOW_MS - 3000, { re: QUESTION, earlier: true }),
            turn: awaitingTurn("Why not build this into Copilot?"),
            lastThem: "Why not build this into Copilot?",
          }),
        ),
      ),
    );
  });

  test("their line the cue answers does not mark it earlier", () => {
    const state = stateOn(
      liveOn({ cue: shown(SAY_CUE, NOW_MS, { re: QUESTION }), turn: settledTurn(QUESTION) }),
    );
    expect(receive(state, heardOf(QUESTION))).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(SAY_CUE, NOW_MS, { re: QUESTION }),
            turn: settledTurn(QUESTION),
            lastThem: QUESTION,
          }),
        ),
      ),
    );
  });

  test("a cue arriving for a turn after a later turn started answers the earlier turn", () => {
    const LATER = "And who pays for it?";
    const asked = stateOn(
      liveOn({
        turn: { text: QUESTION, endedAtMs: NOW_MS - 3000, awaiting: true },
        lastThem: QUESTION,
      }),
    );
    const started = receive(asked, heardOf("And who", "unknown", false)).state;
    const cued = receive(started, { type: "cue", cue: ASK_CUE }).state;
    expect(cued).toEqual(
      stateOn(
        liveOn({
          cue: shown(ASK_CUE, NOW_MS, { re: QUESTION }),
          heard: { text: "And who", atMs: NOW_MS },
          turn: { text: QUESTION, endedAtMs: NOW_MS - 3000, awaiting: false },
          lastThem: QUESTION,
        }),
      ),
    );
    const at = (state: AppState, nowMs: number) => ({ ...state, nowMs });
    const ended = receive(at(cued, NOW_MS + 1000), heardOf(LATER, "unknown")).state;
    const theirs = receive(at(ended, NOW_MS + 1900), heardOf(LATER)).state;
    expect(theirs).toEqual(
      stateOn(
        liveOn({
          cue: shown(ASK_CUE, NOW_MS, { re: QUESTION, earlier: true }),
          heard: { text: LATER, atMs: NOW_MS + 1000 },
          turn: awaitingTurn(LATER, NOW_MS + 1000),
          lastThem: LATER,
        }),
        { nowMs: NOW_MS + 1900 },
      ),
    );
    expect(
      [NOW_MS + 6999, NOW_MS + 7000].map((nowMs) => coachState(liveScreen(theirs), nowMs)),
    ).toEqual([
      { kind: "suggestion_earlier", cue: ASK_CUE, re: QUESTION, thinking: true },
      { kind: "suggestion_earlier", cue: ASK_CUE, re: QUESTION, thinking: false },
    ]);
    expect(coachState(liveScreen(cued), NOW_MS).kind).toBe("suggestion");
  });

  test("an earlier cue still expires 25 seconds after it arrived", () => {
    const state = stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS, { earlier: true }) }), {
      nowMs: NOW_MS + 24_900,
    });
    expect(tick(state, NOW_MS + 25_001)).toEqual(
      unchanged(stateOn(liveOn(), { nowMs: NOW_MS + 25_001 })),
    );
  });

  test.each([
    ["24999 ms", 24_999, liveOn({ cue: shown(SAY_CUE, NOW_MS) })],
    ["25000 ms", 25_000, liveOn({ cue: shown(SAY_CUE, NOW_MS) })],
    ["25001 ms", 25_001, liveOn()],
  ])("a cue %s old after a tick", (_, ageMs, screen) => {
    const state = stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS) }), {
      nowMs: NOW_MS + ageMs - 250,
    });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs })),
    );
  });
});

describe("cue dwell", () => {
  const LATER = "And who pays for it?";
  const STEER_CUE = FIXTURE_CUES[2];
  const RISK_CUE = { ...ASK_CUE, id: "cue-risk", risk: true } as const;
  const SAY_ON_LENS = shown(SAY_CUE, NOW_MS, { re: QUESTION });
  // The say cue went up at NOW_MS, their next turn ended, and it awaits its cue.
  const reading = (nowMs: number, overrides: Partial<LiveScreen> = {}) =>
    stateOn(
      liveOn({
        cue: SAY_ON_LENS,
        turn: awaitingTurn(LATER, NOW_MS + 500),
        lastThem: LATER,
        ...overrides,
      }),
      { nowMs },
    );
  const waiting = (nowMs: number, overrides: Partial<LiveScreen> = {}) =>
    stateOn(
      liveOn({
        cue: SAY_ON_LENS,
        pendingCue: { cue: ASK_CUE, re: LATER },
        turn: settledTurn(LATER, NOW_MS + 500),
        lastThem: LATER,
        ...overrides,
      }),
      { nowMs },
    );

  test("a different cue 1499 ms after the one on the lens waits, and settles its turn", () => {
    const step = receive(reading(NOW_MS + 1499), { type: "cue", cue: ASK_CUE });
    expect(step).toEqual(unchanged(waiting(NOW_MS + 1499)));
    expect(coachState(liveScreen(step.state), NOW_MS + 1499)).toEqual({
      kind: "suggestion",
      cue: SAY_CUE,
      re: QUESTION,
      thinking: true,
    });
  });

  test("a different cue 1500 ms after the one on the lens replaces it at once", () => {
    expect(receive(reading(NOW_MS + 1500), { type: "cue", cue: ASK_CUE })).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(ASK_CUE, NOW_MS + 1500, { re: LATER }),
            turn: settledTurn(LATER, NOW_MS + 500),
            lastThem: LATER,
          }),
          { nowMs: NOW_MS + 1500 },
        ),
      ),
    );
  });

  test("a newer cue replaces the one already waiting, so only the freshest waits", () => {
    expect(receive(waiting(NOW_MS + 1200), { type: "cue", cue: STEER_CUE })).toEqual(
      unchanged(waiting(NOW_MS + 1200, { pendingCue: { cue: STEER_CUE, re: LATER } })),
    );
  });

  test.each([
    ["1499 ms keeps it waiting", 1499, waiting(NOW_MS + 1499)],
    [
      "1500 ms shows it, from then",
      1500,
      stateOn(
        liveOn({
          cue: shown(ASK_CUE, NOW_MS + 1500, { re: LATER }),
          turn: settledTurn(LATER, NOW_MS + 500),
          lastThem: LATER,
        }),
        { nowMs: NOW_MS + 1500 },
      ),
    ],
  ])("a tick %s after the cue on the lens went up", (_, ageMs, after) => {
    expect(tick(waiting(NOW_MS + ageMs - 250), NOW_MS + ageMs)).toEqual(unchanged(after));
  });

  test("a waiting cue they have spoken past is shown as earlier", () => {
    const passed = waiting(NOW_MS + 1300, { lastThem: "Is it live yet?" });
    expect(liveScreen(tick(passed, NOW_MS + 1500).state).cue).toEqual(
      shown(ASK_CUE, NOW_MS + 1500, { re: LATER, earlier: true }),
    );
  });

  test("a waiting cue shown while the brief is up says so", () => {
    const onBrief = waiting(NOW_MS + 1300, { view: { kind: "brief", page: 1 } });
    const step = tick(onBrief, NOW_MS + 1500);
    expect(step.state.notice).toBe("New cue - scroll up");
    expect(liveScreen(step.state).cue?.cue).toEqual(ASK_CUE);
  });

  test("a risk cue replaces the cue on the lens at once and drops the waiting one", () => {
    expect(receive(waiting(NOW_MS + 200), { type: "cue", cue: RISK_CUE })).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(RISK_CUE, NOW_MS + 200, { re: LATER }),
            turn: settledTurn(LATER, NOW_MS + 500),
            lastThem: LATER,
          }),
          { nowMs: NOW_MS + 200 },
        ),
      ),
    );
  });

  test("the cue the wearer tapped for replaces the cue on the lens at once", () => {
    const tapped = press(reading(NOW_MS + 200), "tap", NOW_MS + 300).state;
    expect(coachState(liveScreen(tapped), NOW_MS + 300).kind).toBe("analyzing");
    const step = receive({ ...tapped, nowMs: NOW_MS + 600 }, { type: "cue", cue: ASK_CUE });
    expect(step).toEqual(
      unchanged(
        stateOn(
          liveOn({
            cue: shown(ASK_CUE, NOW_MS + 600, { re: LATER }),
            turn: settledTurn(LATER, NOW_MS + 500),
            lastThem: LATER,
          }),
          { nowMs: NOW_MS + 600 },
        ),
      ),
    );
  });

  test("a cue the wearer already said is replaced at once", () => {
    const said = reading(NOW_MS + 600, { cue: shown(SAY_CUE, NOW_MS, { usedAtMs: NOW_MS + 400 }) });
    expect(liveScreen(receive(said, { type: "cue", cue: ASK_CUE }).state)).toMatchObject({
      cue: shown(ASK_CUE, NOW_MS + 600, { re: LATER }),
      pendingCue: null,
    });
  });

  test("the same cue again refreshes the one on the lens instead of waiting", () => {
    const again = receive(reading(NOW_MS + 600), { type: "cue", cue: SAY_CUE }).state;
    expect(liveScreen(again)).toMatchObject({
      cue: shown(SAY_CUE, NOW_MS + 600, { re: LATER }),
      pendingCue: null,
    });
  });

  test("the wearer starting to speak drops the waiting cue", () => {
    const spoke = receive(waiting(NOW_MS + 900), heardOf("It runs on my phone.", "me"));
    expect(spoke).toEqual(unchanged(waiting(NOW_MS + 900, { pendingCue: null })));
    expect(tick(spoke.state, NOW_MS + 1500).state.screen).toEqual(
      liveOn({ cue: SAY_ON_LENS, turn: settledTurn(LATER, NOW_MS + 500), lastThem: LATER }),
    );
  });

  test("only a finished turn of the wearer's own marks that the wearer has spoken", () => {
    const fresh = stateOn(liveOn({ wearerSpoke: false }));
    const spoke = (speaker: "me" | "them" | "unknown", final = true) =>
      liveScreen(receive(fresh, heardOf("Hi, I'm Om.", speaker, final)).state).wearerSpoke;
    expect(spoke("me")).toBe(true);
    expect(spoke("me", false)).toBe(false);
    expect(spoke("them")).toBe(false);
    expect(spoke("unknown")).toBe(false);
  });

  test("words still being spoken keep the waiting cue", () => {
    const partial = heardOf("It runs", "me", false);
    expect(liveScreen(receive(waiting(NOW_MS + 900), partial).state).pendingCue).toEqual({
      cue: ASK_CUE,
      re: LATER,
    });
  });

  test("their next line keeps the waiting cue", () => {
    const step = receive(waiting(NOW_MS + 900), heardOf("Is it live yet?"));
    expect(liveScreen(step.state).pendingCue).toEqual({ cue: ASK_CUE, re: LATER });
  });

  test("no_cue drops the waiting cue", () => {
    expect(receive(waiting(NOW_MS + 900), NO_CUE)).toEqual(
      unchanged(waiting(NOW_MS + 900, { pendingCue: null })),
    );
  });

  test("ending the conversation drops the waiting cue", () => {
    const armed = waiting(NOW_MS + 900, { endArmedAtMs: NOW_MS + 800 });
    const ended = press(armed, "double_tap", NOW_MS + 1000).state;
    expect(liveScreen(ended)).toMatchObject({ phase: "ending", pendingCue: null });
    expect(liveScreen(tick(ended, NOW_MS + 1500).state).cue).toEqual(SAY_ON_LENS);
  });
});

describe("live timeouts on a tick", () => {
  test.each([
    ["5999 ms still awaits", 5999, awaitingTurn(QUESTION)],
    ["6000 ms stops awaiting", 6000, settledTurn(QUESTION)],
  ])("a turn %s", (_, ageMs, turn) => {
    const state = stateOn(liveOn({ turn: awaitingTurn(QUESTION) }), {
      nowMs: NOW_MS + ageMs - 250,
    });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(liveOn({ turn }), { nowMs: NOW_MS + ageMs })),
    );
  });

  test.each([
    ["3999 ms keeps the bar", 3999, { text: ANSWER, atMs: NOW_MS }],
    ["4000 ms clears it", 4000, null],
  ])("nothing heard for %s", (_, ageMs, heard) => {
    const state = stateOn(liveOn({ heard: { text: ANSWER, atMs: NOW_MS } }), {
      nowMs: NOW_MS + ageMs - 250,
    });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(liveOn({ heard }), { nowMs: NOW_MS + ageMs })),
    );
  });

  test("a settled turn and an empty bar stay as they are", () => {
    const state = stateOn(liveOn({ turn: settledTurn(QUESTION) }), { nowMs: NOW_MS + 9750 });
    expect(tick(state, NOW_MS + 10_000)).toEqual(
      unchanged(stateOn(liveOn({ turn: settledTurn(QUESTION) }), { nowMs: NOW_MS + 10_000 })),
    );
  });
});

describe("asking for a cue", () => {
  test("tap in the cue view sends cue_request and records when", () => {
    expect(press(stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS) })), "tap", NOW_MS + 300)).toEqual({
      state: stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS), cueRequestedAtMs: NOW_MS + 300 }), {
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
  const cueView = liveOn({ cue: shown(SAY_CUE, NOW_MS) });
  const onPage = (page: number) => ({ ...cueView, view: { kind: "brief", page } as const });

  test.each([
    ["scroll_down from the cue view opens brief page 1", cueView, "scroll_down", onPage(0)],
    ["scroll_down turns to the next page", onPage(0), "scroll_down", onPage(1)],
    ["scroll_down clamps at the last page", onPage(4), "scroll_down", onPage(4)],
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
      const state = stateOn(liveOn({ phase: "ending", cue: shown(SAY_CUE, NOW_MS) }));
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
    ["transcript", { type: "transcript", text: "Tim Cook", final: true }],
  ])("%s is ignored", (_, message) => {
    for (const screen of [
      liveOn({ phase: "starting" }),
      liveOn({ cue: shown(SAY_CUE, NOW_MS) }),
      liveOn({ view: { kind: "brief", page: 1 } }),
      liveOn({ phase: "ending" }),
    ]) {
      expect(receive(stateOn(screen), message)).toEqual(unchanged(stateOn(screen)));
    }
  });

  test.each(["upstream_failed", "bad_message"] as const)(
    "error %s sets the notice and stays live",
    (code) => {
      const state = stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS) }));
      expect(receive(state, { type: "error", code, message: "Cue model down" })).toEqual(
        unchanged(stateOn(liveOn({ cue: shown(SAY_CUE, NOW_MS) }), { notice: "Cue model down" })),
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

  test("a snapshot clamps the home screen behind the brief the conversation returns to", () => {
    const screen = liveOn({ returnTo: briefOn(homeAt(2), 0, TIM_BRIEF) });
    expect(receive(stateOn(screen), { type: "snapshot", radar: NO_MEETING })).toEqual(
      unchanged(
        stateOn(liveOn({ returnTo: briefOn(homeAt(1), 0, TIM_BRIEF) }), { radar: NO_MEETING }),
      ),
    );
  });
});

describe("link status while live", () => {
  const cued = liveOn({ cue: shown(SAY_CUE, NOW_MS) });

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
      { type: "send", message: { type: "live_start", briefId: null, roleTagged: true } },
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
    ["home", homeAt(1)],
    ["a brief", TIM_PAGE],
    ["live while starting", liveOn({ phase: "starting" })],
    ["live while listening", liveOn()],
    ["another debrief", debriefOn({ page: 2 })],
    ["the preview", previewOf({ plan: DEBRIEF_PLAN, returnTo: debriefOn() })],
    ["a countdown", countdown()],
  ])("a debrief on %s is ignored", (_, screen) => {
    expect(receive(stateOn(screen), DEBRIEF_MESSAGE)).toEqual(unchanged(stateOn(screen)));
  });

  test.each([
    ["45000 ms keeps waiting", 45_000, wrappingOn(), null],
    ["45001 ms gives up and goes home", 45_001, homeAt(0), "No debrief"],
  ])("a tick after %s", (_, ageMs, screen, notice) => {
    const state = stateOn(wrappingOn(), { nowMs: NOW_MS + ageMs - 250 });
    expect(tick(state, NOW_MS + ageMs)).toEqual(
      unchanged(stateOn(screen, { nowMs: NOW_MS + ageMs, notice })),
    );
  });

  test("double_tap returns home", () => {
    expect(press(stateOn(wrappingOn()), "double_tap")).toEqual(unchanged(stateOn(homeAt(0))));
  });

  test.each(["tap", "scroll_up", "scroll_down", "hold_start", "hold_end", "exit"] as const)(
    "%s does nothing",
    (input) => {
      expect(press(stateOn(wrappingOn()), input)).toEqual(unchanged(stateOn(wrappingOn())));
    },
  );

  test("an error returns home with its message", () => {
    expect(
      receive(stateOn(wrappingOn()), {
        type: "error",
        code: "upstream_failed",
        message: "Debrief failed",
      }),
    ).toEqual(unchanged(stateOn(homeAt(0), { notice: "Debrief failed" })));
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
    ["scroll_down turns to page 4", debriefOn({ page: 2 }), "scroll_down", debriefOn({ page: 3 })],
    ["scroll_down clamps at page 4", debriefOn({ page: 3 }), "scroll_down", debriefOn({ page: 3 })],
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

  test("a second double_tap 3000 ms later discards the plan and returns home", () => {
    const armed = stateOn(debriefOn({ discardArmedAtMs: NOW_MS }), { notice: DISCARD_ARMED });
    expect(press(armed, "double_tap", NOW_MS + 3000)).toEqual({
      state: stateOn(homeAt(0), { nowMs: NOW_MS + 3000 }),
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
  const ALL_OK = DEBRIEF_PLAN.items.map((item) => ({ itemId: item.id, ok: true }));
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
            itemIds: ["conversation", "person", "lessons"],
          },
        },
      ],
    });
  });

  test("every item ok says Saved and goes home", () => {
    expect(receive(stateOn(debriefOn(), { notice: "Sending..." }), executed(ALL_OK))).toEqual(
      unchanged(stateOn(homeAt(0), { notice: "Saved 3/3" })),
    );
  });

  test("a failed item keeps the debrief and names the failure", () => {
    const results = [
      ...ALL_OK.slice(0, 2),
      { itemId: "lessons", ok: false, detail: "Notion down" },
    ];
    expect(receive(stateOn(debriefOn()), executed(results))).toEqual(
      unchanged(stateOn(debriefOn(), { notice: "Failed: Notion down" })),
    );
  });

  test("a result for another plan only sets the usual notice", () => {
    expect(receive(stateOn(debriefOn()), { ...executed(ALL_OK), planId: "plan-1" })).toEqual(
      unchanged(stateOn(debriefOn(), { notice: "Sent 3/3" })),
    );
  });
});

const DISCARD: Effect[] = [{ type: "send", message: { type: "discard", planId: "plan-1" } }];
const EXECUTE: Effect[] = [
  {
    type: "send",
    message: { type: "execute", planId: "plan-1", itemIds: ["conversation", "person"] },
  },
];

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
      previewOf({ cursor: 1, plan: CONVERSATION_OFF }),
    ],
    [
      "tap on an off item turns it on",
      previewOf({ cursor: 1, plan: CONVERSATION_OFF }),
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
    expect(press(stateOn(previewOf({ plan: CONVERSATION_OFF })), "tap", atMs)).toEqual(
      unchanged(stateOn(countdown(NOW_MS + 5123, CONVERSATION_OFF), { nowMs: atMs })),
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
      state: stateOn(timPage(0)),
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
    const state = stateOn(countdown(), { notice: "Sent 2/2" });
    const after = press(state, "hold_end", NOW_MS + 1000);
    expect(after).toEqual(unchanged({ ...state, nowMs: NOW_MS + 1000 }));
    expect(tick({ ...after.state, nowMs: ends - 250 }, ends).effects).toEqual(EXECUTE);
  });

  test("foreground_enter only reconnects, and the countdown still runs", () => {
    const state = stateOn(countdown(), { notice: "Sent 2/2" });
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
      state: stateOn(timPage(0), { nowMs: ends, notice: "Sending..." }),
      effects: EXECUTE,
    });
    expect(tick(fired.state, ends + 250)).toEqual(unchanged({ ...fired.state, nowMs: ends + 250 }));
  });

  test("a late tick sends only the enabled items", () => {
    const near = stateOn(countdown(ends, CONVERSATION_OFF), { nowMs: ends - 250 });
    expect(tick(near, ends + 900).effects).toEqual([
      { type: "send", message: { type: "execute", planId: "plan-1", itemIds: ["person"] } },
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
  const PLANS = [SAVE_PLAN, CONVERSATION_OFF, NOTHING_ON];
  const LINKS: readonly LinkStatus[] = ["online", "offline", "connecting"];
  // Enough of the relay's side that a run can start a conversation, end it, and get a plan.
  const MESSAGES: readonly ServerMessage[] = [
    liveState("listening"),
    liveState("ended"),
    heardOf("How many users?"),
    heardOf("How many", "unknown", false),
    heardOf("How many users?", "unknown"),
    heardOf("We have 1,200 weekly app users.", "unknown"),
    heardOf("We have 1,200 weekly app users.", "me"),
    { type: "cue", cue: SAY_CUE },
    { type: "cue", cue: { ...ASK_CUE, risk: true } },
    { type: "no_cue" },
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
    ...Array.from({ length: 4 }, () => "server" as const),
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
      home: 0,
      recent: 0,
      coached: 0,
      prepared: 0,
      coach: {
        listening: 0,
        analyzing: 0,
        suggestion: 0,
        suggestion_earlier: 0,
        used: 0,
        recover: 0,
      },
    };
    const starts = (plan: ActionPlan): Screen[] => [
      previewOf({ plan, cursor: next(3) }),
      plan === NOTHING_ON ? previewOf({ plan }) : countdown(NOW_MS + COUNTDOWN_MS, plan),
      TIM_PAGE,
      homeAt(next(5)),
      { kind: "recent", cursor: next(3) },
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
      let state = stateOn(pick(next, starts(pick(next, PLANS))), { radar: WITH_RECENT });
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
        if (step.state.screen.kind === "live") {
          counts.live++;
          counts.coach[coachState(step.state.screen, step.state.nowMs).kind]++;
        }
        if (before.screen.kind === "live" && step.state.screen.kind !== "live") counts.ended++;
        if (step.state.screen.kind === "debrief") counts.debriefs++;
        if (step.state.screen.kind === "home") counts.home++;
        if (step.state.screen.kind === "recent") counts.recent++;
        if (
          before.screen.kind === "home" &&
          step.state.screen.kind === "live" &&
          step.state.screen.briefId === null
        ) {
          counts.coached++;
        }
        if (
          before.screen.kind === "home" &&
          step.effects.some((e) => e.type === "send" && e.message.type === "utterance")
        ) {
          counts.prepared++;
        }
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
    expect(counts.home).toBeGreaterThan(10_000);
    expect(counts.recent).toBeGreaterThan(1000);
    expect(counts.coached).toBeGreaterThan(100);
    expect(counts.prepared).toBeGreaterThan(100);
    // Every coach state is reached while execute stays tied to the countdown.
    for (const seen of Object.values(counts.coach)) expect(seen).toBeGreaterThan(10);
  }, 15_000);
});

const link = (state: AppState, status: LinkStatus): Step => reduce(state, { type: "link", status });

describe("link status", () => {
  test.each<LinkStatus>(["fixture", "unpaired", "connecting", "online", "offline"])(
    "%s is stored and changes nothing else at home",
    (status) => {
      expect(link(stateOn(homeAt(1), { notice: "Sent 2/2" }), status)).toEqual(
        unchanged(stateOn(homeAt(1), { notice: "Sent 2/2", link: status })),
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
    expect(link(stateOn(recording(homeAt(1))), "offline")).toEqual(
      unchanged(stateOn(recording(homeAt(1)), { link: "offline" })),
    );
  });

  test("unpaired while recording returns to where listening started and closes the mic", () => {
    expect(link(stateOn(recording(timPage(1))), "unpaired")).toEqual({
      state: stateOn(timPage(1), { link: "unpaired" }),
      effects: [{ type: "mic", open: false }],
    });
  });

  test("unpaired while thinking returns to where listening started", () => {
    expect(link(stateOn(thinking(homeAt(1))), "unpaired")).toEqual(
      unchanged(stateOn(homeAt(1), { link: "unpaired" })),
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
    "%s does nothing at home",
    (input) => {
      const state = stateOn(homeAt(0), { link: "unpaired", notice: "Unknown device token" });
      expect(press(state, input)).toEqual(unchanged(state));
    },
  );

  test.each([
    ["home", homeAt(1)],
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
    ["home", homeAt(1), []],
    ["recording", recording(homeAt(1)), [{ type: "mic", open: true }]],
    ["thinking", thinking(homeAt(1)), []],
    ["the preview", previewOf(), []],
    ["a countdown", countdown(), []],
  ] as const)("from %s", (_, screen, before) => {
    expect(press(stateOn(screen), "foreground_enter")).toEqual({
      state: stateOn(screen),
      effects: [...before, { type: "reconnect" }],
    });
  });

  test("while unpaired it still asks the link to reconnect", () => {
    const state = stateOn(homeAt(0), { link: "unpaired" });
    expect(press(state, "foreground_enter")).toEqual({ state, effects: RECONNECT });
  });
});

describe("stale tick guard", () => {
  const ends = NOW_MS + COUNTDOWN_MS;

  test("a jump of exactly 1500 ms past the deadline still sends", () => {
    expect(tick(stateOn(countdown(), { nowMs: ends - 1000 }), ends + 500)).toEqual({
      state: stateOn(timPage(0), { nowMs: ends + 500, notice: "Sending..." }),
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
    ["home", false, homeAt(1)],
    ["listening while recording", true, recording(homeAt(1))],
    ["listening while thinking", false, thinking(homeAt(1))],
    ["preview", false, previewOf()],
    ["countdown", false, countdown()],
    ["live while starting", true, liveOn({ phase: "starting" })],
    ["live while listening", true, liveOn()],
    ["live on a brief page", true, liveOn({ view: { kind: "brief", page: 2 } })],
    ["live while ending", false, liveOn({ phase: "ending" })],
  ])("%s forwards audio: %s", (_, forwards, screen) => {
    expect(shouldForwardAudio(stateOn(screen))).toBe(forwards);
  });

  const PCM = new Uint8Array([10, 20, 30]);

  test.each<[string, Screen, SpeakerRole, number[] | null]>([
    ["a live frame the app says is the wearer's", liveOn(), "self", [1, 10, 20, 30]],
    ["a live frame from the other person", liveOn({ phase: "starting" }), "other", [2, 10, 20, 30]],
    [
      "a live frame of unknown role",
      liveOn({ view: { kind: "brief", page: 1 } }),
      "unknown",
      [0, 10, 20, 30],
    ],
    ["a spoken command's frame, which stays bare PCM", recording(homeAt(1)), "self", [10, 20, 30]],
    ["a frame after the conversation ended", liveOn({ phase: "ending" }), "other", null],
    ["a frame at home", homeAt(1), "self", null],
  ])("%s goes out as %j", (_, screen, role, bytes) => {
    const frame = outgoingFrame(stateOn(screen), PCM, role);
    expect(frame === null ? null : [...frame]).toEqual(bytes);
  });
});

describe("mic_failed", () => {
  const micFailed = (state: AppState): Step => reduce(state, { type: "mic_failed" });

  test("while recording it returns to the previous screen with the notice and no effects", () => {
    expect(micFailed(stateOn(recording(timPage(2), "Elena")))).toEqual({
      state: stateOn(timPage(2), { notice: "Mic unavailable" }),
      effects: [],
    });
  });

  test.each<[string, Screen]>([
    ["home", homeAt(1)],
    ["listening while thinking", thinking(homeAt(1))],
    ["preview", previewOf()],
    ["countdown", countdown()],
  ])("on %s it changes nothing", (_, screen) => {
    const state = stateOn(screen, { notice: "Sent 2/2" });
    expect(micFailed(state)).toEqual(unchanged(stateOn(screen, { notice: "Sent 2/2" })));
  });
});
