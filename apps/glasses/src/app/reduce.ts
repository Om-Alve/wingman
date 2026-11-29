import {
  type ActionPlan,
  type Brief,
  type ClientMessage,
  type ContactDossier,
  type Debrief,
  type ErrorCode,
  echoes,
  enabledItemIds,
  type RadarSnapshot,
  type ServerMessage,
  STAGE_TEXT_MAX,
  type StagedBrief,
  togglePlanItem,
} from "@backchannel/shared";
import type { InputType } from "../input/input";
import { cueStale, dwelling, hearing, requestPending, turnAwaiting } from "./coach";
import { addStaging, loseInFlight, onStageMessage } from "./staging";
import {
  type AppState,
  type BaseScreen,
  type BriefScreen,
  baseOf,
  briefPages,
  COUNTDOWN_MS,
  type CountdownScreen,
  canSend,
  clampCursor,
  type DebriefScreen,
  debriefPages,
  END_CONFIRM_MS,
  HOLD_TO_SEND_MS,
  type HomeScreen,
  homeMenu,
  type LinkStatus,
  type ListeningScreen,
  type LiveScreen,
  micOpen,
  type PendingCue,
  type PreviewScreen,
  prepareUtterance,
  previewRows,
  type RecentScreen,
  type ResearchEntry,
  type ResearchingScreen,
  type Screen,
  type ShownCue,
  STALE_TICK_MS,
  samePage,
  WRAPPING_TIMEOUT_MS,
  type WrappingScreen,
  withStep,
} from "./state";

export type AppEvent =
  | { type: "input"; input: InputType; atMs: number }
  | { type: "server"; message: ServerMessage }
  | { type: "tick"; nowMs: number }
  | { type: "link"; status: LinkStatus }
  | { type: "mic_failed" }
  // A sentence typed on the phone. The phone picks the stageId.
  | { type: "stage"; stageId: string; text: string };

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "mic"; open: boolean }
  | { type: "exit" }
  | { type: "reconnect" }
  // Play the built-in sample conversation instead of a relay, so an unpaired wearer can try it.
  | { type: "sample" };

export type Step = { state: AppState; effects: Effect[] };

type Gesture<S extends Screen> = (state: AppState, screen: S) => Step;
type Gestures<S extends Screen> = Partial<Record<InputType, Gesture<S>>>;

const stay = (state: AppState, effects: Effect[] = []): Step => ({ state, effects });

const goTo = (state: AppState, screen: Screen, effects: Effect[] = []): Step => ({
  state: { ...state, screen },
  effects,
});

const withNotice = (state: AppState, notice: string): AppState => ({ ...state, notice });

const exitPlugin = (state: AppState): Step => stay(state, [{ type: "exit" }]);

const OPEN_MIC: Effect[] = [
  { type: "mic", open: true },
  { type: "send", message: { type: "audio_start" } },
];
const CLOSE_MIC: Effect[] = [
  { type: "mic", open: false },
  { type: "send", message: { type: "audio_stop" } },
];

function startListening(state: AppState, from: BaseScreen): Step {
  return goTo(state, { kind: "listening", phase: "recording", transcript: "", returnTo: from }, [
    ...OPEN_MIC,
  ]);
}

// The wearer's own words would only name the person again, so the item speaks for them.
function prepareFor(state: AppState, screen: HomeScreen, person: ContactDossier): Step {
  if (!canSend(state.link)) return stay(withNotice(state, "Offline"));
  const text = prepareUtterance(person);
  return goTo(state, { kind: "listening", phase: "thinking", transcript: text, returnTo: screen }, [
    { type: "send", message: { type: "utterance", text } },
  ]);
}

// Opening a brief the relay already wrote is one round trip, so it waits where a spoken one does.
function openStaged(state: AppState, screen: HomeScreen, staged: StagedBrief): Step {
  if (!canSend(state.link)) return stay(withNotice(state, "Offline"));
  return goTo(
    state,
    {
      kind: "listening",
      phase: "thinking",
      transcript: `Opening ${staged.name}`,
      returnTo: screen,
    },
    [{ type: "send", message: { type: "open_brief", briefId: staged.briefId } }],
  );
}

const backHome = (state: AppState, cursor: number, effects: Effect[] = []): Step =>
  goTo(state, { kind: "home", cursor }, effects);

const moveHomeCursor =
  (delta: number): Gesture<HomeScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, homeMenu(state.radar).length),
    });

const moveRecentCursor =
  (delta: number): Gesture<RecentScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, state.radar.recent.length),
    });

// Back on the Recent talks item, or on the first item if a snapshot emptied the list.
const leaveRecent: Gesture<RecentScreen> = (state) =>
  backHome(
    state,
    Math.max(
      0,
      homeMenu(state.radar).findIndex((item) => item.kind === "recent"),
    ),
  );

const turnBriefPage =
  (delta: number): Gesture<BriefScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      page: clampCursor(screen.page + delta, briefPages(screen.brief).length),
    });

// A brief asked for again from its own pages would otherwise go back to its older copy.
const leaveBrief: Gesture<BriefScreen> = (state, screen) => {
  const { returnTo } = screen;
  return returnTo.kind === "brief" && returnTo.brief.id === screen.brief.id
    ? backHome(state, 0)
    : goTo(state, returnTo);
};

const activateHomeItem: Gesture<HomeScreen> = (state, screen) => {
  const item = homeMenu(state.radar)[screen.cursor];
  switch (item?.kind) {
    case "brief":
      return prepareFor(state, screen, item.person);
    case "staged":
      return openStaged(state, screen, item.staged);
    case "speak":
      return startListening(state, screen);
    case "coach":
      return startLive(state, null, screen);
    case "recent":
      return goTo(state, { kind: "recent", cursor: 0 });
    case undefined:
      return stay(state);
  }
};

const stopRecording: Gesture<ListeningScreen> = (state, screen) =>
  goTo(state, { ...screen, phase: "thinking" }, [...CLOSE_MIC]);

// A cancelled recording must not be transcribed, so the relay is told to drop it.
const cancelListening: Gesture<ListeningScreen> = (state, screen) =>
  goTo(state, screen.returnTo, [
    { type: "mic", open: false },
    { type: "send", message: { type: "audio_cancel" } },
  ]);

const movePreviewCursor =
  (delta: number): Gesture<PreviewScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, previewRows(screen.plan).length),
    });

function sendRefusal(state: AppState, screen: PreviewScreen): string | null {
  if (!canSend(state.link)) return "Offline";
  if (enabledItemIds(screen.plan).length === 0) return "Nothing selected";
  return null;
}

const startCountdown: Gesture<PreviewScreen> = (state, screen) => {
  const refusal = sendRefusal(state, screen);
  return refusal !== null
    ? goTo(withNotice(state, refusal), { ...screen, holdStartedAtMs: null })
    : goTo(state, {
        kind: "countdown",
        plan: screen.plan,
        endsAtMs: state.nowMs + COUNTDOWN_MS,
        returnTo: screen.returnTo,
      });
};

const activatePreviewRow: Gesture<PreviewScreen> = (state, screen) => {
  const row = previewRows(screen.plan)[screen.cursor];
  switch (row?.kind) {
    case "send":
      return startCountdown(state, screen);
    case "item":
      return goTo(state, { ...screen, plan: togglePlanItem(screen.plan, row.item.id) });
    case undefined:
      return stay(state);
  }
};

const startHold: Gesture<PreviewScreen> = (state, screen) =>
  goTo(state, { ...screen, holdStartedAtMs: state.nowMs });

const finishHold: Gesture<PreviewScreen> = (state, screen) =>
  screen.holdStartedAtMs !== null && state.nowMs - screen.holdStartedAtMs >= HOLD_TO_SEND_MS
    ? startCountdown(state, screen)
    : goTo(withNotice(state, "Hold 2s to send"), { ...screen, holdStartedAtMs: null });

// A debrief's plan stays on the relay while its debrief is open, so cancelling its preview only
// goes back. The debrief's own double tap discards it.
const discardPlan: Gesture<PreviewScreen> = (state, screen) => {
  const { returnTo, plan } = screen;
  return returnTo.kind === "debrief" && returnTo.plan.id === plan.id
    ? goTo(state, returnTo)
    : goTo(state, returnTo, [{ type: "send", message: { type: "discard", planId: plan.id } }]);
};

const backToPreview = (state: AppState, screen: CountdownScreen, notice: string): Step =>
  goTo(withNotice(state, notice), {
    kind: "preview",
    plan: screen.plan,
    cursor: 0,
    holdStartedAtMs: null,
    returnTo: screen.returnTo,
  });

const cancelCountdown: Gesture<CountdownScreen> = (state, screen) =>
  backToPreview(state, screen, "Cancelled");

const PAUSED_NOTICE = "Cancelled (app was paused)";

// Same rule as Send: a conversation the relay never hears about would get no cues.
function startLive(state: AppState, brief: Brief | null, from: BaseScreen): Step {
  if (!canSend(state.link)) return stay(withNotice(state, "Offline"));
  const briefId = brief?.id ?? null;
  return goTo(
    state,
    {
      kind: "live",
      briefId,
      brief,
      phase: "starting",
      view: { kind: "cue" },
      cue: null,
      pendingCue: null,
      cueRequestedAtMs: null,
      heard: null,
      turn: null,
      lastThem: null,
      wearerSpoke: false,
      startedAtMs: state.nowMs,
      endArmedAtMs: null,
      returnTo: from,
    },
    [
      { type: "mic", open: true },
      { type: "send", message: { type: "live_start", briefId, roleTagged: true } },
    ],
  );
}

const requestCue: Gesture<LiveScreen> = (state, screen) => {
  if (screen.cueRequestedAtMs !== null) return stay(state);
  if (!canSend(state.link)) return stay(withNotice(state, "Offline"));
  return goTo(state, { ...screen, cueRequestedAtMs: state.nowMs }, [
    { type: "send", message: { type: "cue_request" } },
  ]);
};

// The cue view sits just above brief page 0, so one scroll range covers both.
const scrollLive =
  (delta: number): Gesture<LiveScreen> =>
  (state, screen) => {
    if (screen.brief === null) return stay(state);
    const at = screen.view.kind === "cue" ? -1 : screen.view.page;
    const next = Math.max(-1, Math.min(at + delta, briefPages(screen.brief).length - 1));
    return goTo(state, {
      ...screen,
      view: next < 0 ? { kind: "cue" } : { kind: "brief", page: next },
    });
  };

const END_ARMED_NOTICE = "2xTap again to end";

const armedWithin = (armedAtMs: number | null, nowMs: number): boolean =>
  armedAtMs !== null && nowMs - armedAtMs <= END_CONFIRM_MS;

const endLive: Gesture<LiveScreen> = (state, screen) =>
  armedWithin(screen.endArmedAtMs, state.nowMs)
    ? goTo(state, { ...screen, phase: "ending", endArmedAtMs: null, pendingCue: null }, [
        { type: "mic", open: false },
        { type: "send", message: { type: "live_stop" } },
      ])
    : goTo(withNotice(state, END_ARMED_NOTICE), { ...screen, endArmedAtMs: state.nowMs });

// Every way out of a conversation closes the mic. Closing twice is harmless, and the end can
// come from the relay at any phase.
const leaveLive = (state: AppState, next: Screen): Step =>
  goTo(state, next, [{ type: "mic", open: false }]);

// The WebView drops the mic while suspended, so coming back must reopen it.
const reopenMic = (state: AppState): Step => stay(state, [{ type: "mic", open: true }]);
const closeMic = (state: AppState): Step => stay(state, [{ type: "mic", open: false }]);

const LIVE_COMMON: Gestures<LiveScreen> = {
  scroll_up: scrollLive(-1),
  scroll_down: scrollLive(1),
  double_tap: endLive,
  foreground_enter: reopenMic,
  exit: closeMic,
};

const DISCARD_ARMED_NOTICE = "2xTap again to discard";

const turnDebriefPage =
  (delta: number): Gesture<DebriefScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      page: clampCursor(screen.page + delta, debriefPages(screen.debrief).length),
    });

const previewDebrief: Gesture<DebriefScreen> = (state, screen) =>
  goTo(state, {
    kind: "preview",
    plan: screen.plan,
    cursor: 0,
    holdStartedAtMs: null,
    returnTo: screen,
  });

const discardDebrief: Gesture<DebriefScreen> = (state, screen) =>
  armedWithin(screen.discardArmedAtMs, state.nowMs)
    ? backHome(state, 0, [{ type: "send", message: { type: "discard", planId: screen.plan.id } }])
    : goTo(withNotice(state, DISCARD_ARMED_NOTICE), {
        ...screen,
        discardArmedAtMs: state.nowMs,
      });

const PREVIEW: Gestures<PreviewScreen> = {
  scroll_up: movePreviewCursor(-1),
  scroll_down: movePreviewCursor(1),
  tap: activatePreviewRow,
  hold_start: startHold,
  double_tap: discardPlan,
};

const GESTURES: {
  home: Gestures<HomeScreen>;
  recent: Gestures<RecentScreen>;
  brief: Gestures<BriefScreen>;
  recording: Gestures<ListeningScreen>;
  thinking: Gestures<ListeningScreen>;
  researching: Gestures<ResearchingScreen>;
  preview: Gestures<PreviewScreen>;
  holding: Gestures<PreviewScreen>;
  countdown: Gestures<CountdownScreen>;
  live_cue: Gestures<LiveScreen>;
  live_brief: Gestures<LiveScreen>;
  ending: Gestures<LiveScreen>;
  wrapping: Gestures<WrappingScreen>;
  debrief: Gestures<DebriefScreen>;
} = {
  home: {
    scroll_up: moveHomeCursor(-1),
    scroll_down: moveHomeCursor(1),
    tap: activateHomeItem,
    hold_start: startListening,
    double_tap: exitPlugin,
  },
  recent: {
    scroll_up: moveRecentCursor(-1),
    scroll_down: moveRecentCursor(1),
    double_tap: leaveRecent,
  },
  brief: {
    scroll_up: turnBriefPage(-1),
    scroll_down: turnBriefPage(1),
    tap: (state, screen) => startLive(state, screen.brief, screen),
    hold_start: startListening,
    double_tap: leaveBrief,
  },
  recording: {
    tap: stopRecording,
    hold_end: stopRecording,
    double_tap: cancelListening,
    foreground_enter: reopenMic,
    exit: closeMic,
  },
  thinking: {
    double_tap: (state, screen) => goTo(state, screen.returnTo),
  },
  researching: {
    double_tap: (state, screen) => goTo({ ...state, dismissedResearch: true }, screen.returnTo),
  },
  preview: PREVIEW,
  holding: { ...PREVIEW, hold_end: finishHold },
  // A release is not a new input: it ends the press that started the countdown or cancelled it.
  countdown: {
    tap: cancelCountdown,
    double_tap: cancelCountdown,
    scroll_up: cancelCountdown,
    scroll_down: cancelCountdown,
    hold_start: cancelCountdown,
    foreground_exit: cancelCountdown,
    exit: cancelCountdown,
  },
  live_cue: { ...LIVE_COMMON, tap: requestCue },
  live_brief: LIVE_COMMON,
  // A relay that never confirms the end must not trap the wearer.
  ending: {
    double_tap: (state, screen) => leaveLive(state, screen.returnTo),
  },
  wrapping: {
    double_tap: (state) => backHome(state, 0),
  },
  debrief: {
    scroll_up: turnDebriefPage(-1),
    scroll_down: turnDebriefPage(1),
    tap: previewDebrief,
    double_tap: discardDebrief,
  },
};

function liveGestures(screen: LiveScreen): Gestures<LiveScreen> {
  if (screen.phase === "ending") return GESTURES.ending;
  return screen.view.kind === "cue" ? GESTURES.live_cue : GESTURES.live_brief;
}

// Any input but a double tap disarms a pending confirmation, even one the screen otherwise
// ignores. `disarmed` is null when nothing is armed.
function runConfirmable<S extends LiveScreen | DebriefScreen>(
  gesture: Gesture<S> | undefined,
  state: AppState,
  screen: S,
  input: InputType,
  disarmed: S | null,
): Step {
  if (input === "double_tap" || disarmed === null) return run(gesture, state, screen);
  return run(gesture, { ...state, notice: null, screen: disarmed }, disarmed);
}

// Without a pairing a tap starts the sample and a double tap exits. Lifecycle events still reach
// the screen.
const UNPAIRED: Gestures<Screen> = {
  tap: (state) => stay(state, [{ type: "sample" }]),
  double_tap: exitPlugin,
};
const LIFECYCLE: ReadonlySet<InputType> = new Set(["foreground_enter", "foreground_exit", "exit"]);

// An input the screen does not handle leaves everything, including the notice, as it was.
function run<S extends Screen>(gesture: Gesture<S> | undefined, state: AppState, screen: S): Step {
  return gesture === undefined ? stay(state) : gesture({ ...state, notice: null }, screen);
}

function onGesture(state: AppState, input: InputType): Step {
  const { screen } = state;
  if (state.link === "unpaired" && !LIFECYCLE.has(input)) {
    return run(UNPAIRED[input], state, screen);
  }
  switch (screen.kind) {
    case "home":
      return run(GESTURES.home[input], state, screen);
    case "recent":
      return run(GESTURES.recent[input], state, screen);
    case "brief":
      return run(GESTURES.brief[input], state, screen);
    case "listening":
      return run(GESTURES[screen.phase][input], state, screen);
    case "researching":
      return run(GESTURES.researching[input], state, screen);
    case "preview":
      return run(
        GESTURES[screen.holdStartedAtMs === null ? "preview" : "holding"][input],
        state,
        screen,
      );
    case "countdown":
      return run(GESTURES.countdown[input], state, screen);
    case "live":
      return runConfirmable(
        liveGestures(screen)[input],
        state,
        screen,
        input,
        screen.endArmedAtMs === null ? null : { ...screen, endArmedAtMs: null },
      );
    case "wrapping":
      return run(GESTURES.wrapping[input], state, screen);
    case "debrief":
      return runConfirmable(
        GESTURES.debrief[input],
        state,
        screen,
        input,
        screen.discardArmedAtMs === null ? null : { ...screen, discardArmedAtMs: null },
      );
  }
}

// A suspended WebView stops its timers without always sending foreground_exit. A countdown
// whose clock jumps was not watched by the wearer, so it is cancelled instead of sent.
const paused = (state: AppState, nowMs: number): boolean => nowMs - state.nowMs > STALE_TICK_MS;

function onInput(state: AppState, input: InputType, atMs: number): Step {
  const at = { ...state, nowMs: atMs };
  const step =
    at.screen.kind === "countdown" && paused(state, atMs)
      ? backToPreview(at, at.screen, PAUSED_NOTICE)
      : onGesture(at, input);
  // The WebView loses its socket while suspended, so coming back must reconnect it.
  return input === "foreground_enter"
    ? { ...step, effects: [...step.effects, { type: "reconnect" }] }
    : step;
}

// The only place an execute message is built: a countdown that ran out without input.
function tickCountdown(state: AppState, ticked: AppState, screen: CountdownScreen): Step {
  if (paused(state, ticked.nowMs)) return backToPreview(ticked, screen, PAUSED_NOTICE);
  if (ticked.nowMs < screen.endsAtMs) return stay(ticked);
  return goTo(withNotice(ticked, "Sending..."), screen.returnTo, [
    {
      type: "send",
      message: { type: "execute", planId: screen.plan.id, itemIds: enabledItemIds(screen.plan) },
    },
  ]);
}

const olderThan = (atMs: number | null, nowMs: number, limitMs: number): boolean =>
  atMs !== null && nowMs - atMs > limitMs;

const NEW_CUE_NOTICE = "New line - scroll up";
// A tap that gets nothing, whether the relay says so or never answers.
const NO_LINE_NOTICE = "No line for that";

// A cue goes on the lens when it is shown, not when it arrived. One that waited answers an older
// line if they have spoken since.
const shownNow = ({ cue, re }: PendingCue, nowMs: number, lastThem: string | null): ShownCue => ({
  cue,
  atMs: nowMs,
  earlier: re !== lastThem,
  re,
});

// Clears what the clock has ended, so the state matches what coachState derives from it, and
// shows a waiting cue once the one before it has been on the lens long enough to read.
function tickLive(state: AppState, screen: LiveScreen): Step {
  const { nowMs } = state;
  const { cue, turn, heard, pendingCue } = screen;
  const cleared = cue !== null && cueStale(cue, nowMs);
  const promoted = pendingCue !== null && (cue === null || !dwelling(cue, nowMs));
  const unanswered =
    screen.cueRequestedAtMs !== null && !requestPending(screen.cueRequestedAtMs, nowMs);
  const expired = olderThan(screen.endArmedAtMs, nowMs, END_CONFIRM_MS);
  const settled = turn?.awaiting === true && !turnAwaiting(turn, nowMs);
  const quiet = heard !== null && hearing(heard, nowMs) === null;
  if (!cleared && !promoted && !unanswered && !expired && !settled && !quiet) return stay(state);
  const notice = unanswered
    ? NO_LINE_NOTICE
    : promoted && screen.view.kind === "brief"
      ? NEW_CUE_NOTICE
      : expired && state.notice === END_ARMED_NOTICE
        ? null
        : state.notice;
  return goTo(
    { ...state, notice },
    {
      ...screen,
      ...(cleared ? { cue: null } : {}),
      ...(promoted ? { cue: shownNow(pendingCue, nowMs, screen.lastThem), pendingCue: null } : {}),
      ...(unanswered ? { cueRequestedAtMs: null } : {}),
      ...(expired ? { endArmedAtMs: null } : {}),
      ...(settled ? { turn: { ...turn, awaiting: false } } : {}),
      ...(quiet ? { heard: null } : {}),
    },
  );
}

function tickDebrief(state: AppState, screen: DebriefScreen): Step {
  if (!olderThan(screen.discardArmedAtMs, state.nowMs, END_CONFIRM_MS)) return stay(state);
  const notice = state.notice === DISCARD_ARMED_NOTICE ? null : state.notice;
  return goTo({ ...state, notice }, { ...screen, discardArmedAtMs: null });
}

const tickWrapping = (state: AppState, screen: WrappingScreen): Step =>
  olderThan(screen.sinceMs, state.nowMs, WRAPPING_TIMEOUT_MS)
    ? backHome(withNotice(state, "No debrief"), 0)
    : stay(state);

function onTick(state: AppState, nowMs: number): Step {
  const ticked = { ...state, nowMs };
  const { screen } = ticked;
  switch (screen.kind) {
    case "countdown":
      return tickCountdown(state, ticked, screen);
    case "live":
      return tickLive(ticked, screen);
    case "debrief":
      return tickDebrief(ticked, screen);
    case "wrapping":
      return tickWrapping(ticked, screen);
    case "home":
    case "recent":
    case "brief":
    case "listening":
    case "researching":
    case "preview":
      return stay(ticked);
  }
}

const clampHome = (screen: HomeScreen, radar: RadarSnapshot): HomeScreen => ({
  ...screen,
  cursor: clampCursor(screen.cursor, homeMenu(radar).length),
});

function clampBase(screen: BaseScreen, radar: RadarSnapshot): BaseScreen {
  switch (screen.kind) {
    case "home":
      return clampHome(screen, radar);
    case "recent":
      return { ...screen, cursor: clampCursor(screen.cursor, radar.recent.length) };
    case "debrief":
      return screen;
    case "brief":
      return { ...screen, returnTo: clampBase(screen.returnTo, radar) };
  }
}

function clampScreen(screen: Screen, radar: RadarSnapshot): Screen {
  switch (screen.kind) {
    case "home":
    case "recent":
    case "brief":
    case "debrief":
      return clampBase(screen, radar);
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "live":
    case "wrapping":
      return { ...screen, returnTo: clampBase(screen.returnTo, radar) };
  }
}

function withRadar(state: AppState, radar: RadarSnapshot): AppState {
  return { ...state, radar, screen: clampScreen(state.screen, radar) };
}

type ExecuteResult = Extract<ServerMessage, { type: "executed" }>["results"][number];

function resultNotice(results: ExecuteResult[]): string {
  const failed = results.find((result) => !result.ok);
  return failed === undefined
    ? `Sent ${results.length}/${results.length}`
    : `Failed: ${failed.detail ?? failed.itemId}`;
}

// Leaving a screen whose mic is open must close it.
function leaveTo(state: AppState, next: Screen): Step {
  return goTo(state, next, micOpen(state.screen) ? [{ type: "mic", open: false }] : []);
}

function onResearchProgress(state: AppState, entry: ResearchEntry): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay(state);
  switch (screen.kind) {
    case "researching":
      return goTo(state, { ...screen, steps: withStep(screen.steps, entry) });
    case "listening":
    case "home":
    case "recent":
    case "brief":
      return leaveTo(state, { kind: "researching", steps: [entry], returnTo: baseOf(screen) });
    case "preview":
    case "countdown":
    case "live":
    case "wrapping":
    case "debrief":
      return stay(state);
  }
}

function holdsBrief(screen: BaseScreen, briefId: string): boolean {
  return (
    screen.kind === "brief" && (screen.brief.id === briefId || holdsBrief(screen.returnTo, briefId))
  );
}

// The relay sends a brief again, with the same id, once its prepared answers are written.
function refreshBase(screen: BaseScreen, brief: Brief): BaseScreen {
  if (screen.kind !== "brief") return screen;
  const returnTo = refreshBase(screen.returnTo, brief);
  return screen.brief.id === brief.id
    ? { ...screen, brief, page: samePage(screen.brief, screen.page, brief), returnTo }
    : { ...screen, returnTo };
}

function refreshLive(screen: LiveScreen, brief: Brief): LiveScreen {
  const returnTo = refreshBase(screen.returnTo, brief);
  if (screen.brief === null || screen.brief.id !== brief.id) return { ...screen, returnTo };
  const { view } = screen;
  return {
    ...screen,
    brief,
    view:
      view.kind === "brief"
        ? { kind: "brief", page: samePage(screen.brief, view.page, brief) }
        : view,
    returnTo,
  };
}

function refreshScreen(screen: Screen, brief: Brief): Screen {
  switch (screen.kind) {
    case "home":
    case "recent":
    case "brief":
    case "debrief":
      return refreshBase(screen, brief);
    case "live":
      return refreshLive(screen, brief);
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
    case "wrapping":
      return { ...screen, returnTo: refreshBase(screen.returnTo, brief) };
  }
}

// Only a wearer still waiting for an answer gets a new brief, so one that lands after a cancel
// does not take over the lens. Until research starts, the brief the wearer spoke from may still
// get its prepared answers, and those update it where it is instead.
function onBrief(state: AppState, brief: Brief): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay({ ...state, dismissedResearch: false });
  const waiting =
    screen.kind === "researching" ||
    (screen.kind === "listening" &&
      screen.phase === "thinking" &&
      !holdsBrief(screen.returnTo, brief.id));
  return waiting
    ? goTo(state, { kind: "brief", brief, page: 0, returnTo: baseOf(screen) })
    : goTo(state, refreshScreen(screen, brief));
}

type LiveMessage = Extract<ServerMessage, { type: "live_state" | "heard" | "cue" | "no_cue" }>;
type HeardMessage = Extract<ServerMessage, { type: "heard" }>;

// The relay sends every word as unknown while it is spoken and when its turn ends, and names
// the speaker of the finished turn only afterwards. So the bar follows the unknown words and
// interim ones, and a decided line, which can land while a newer turn is being spoken, leaves it.
function onHeard(screen: LiveScreen, message: HeardMessage, nowMs: number): LiveScreen {
  const { speaker, text, final } = message;
  if (!final) return { ...screen, heard: { text, atMs: nowMs } };
  switch (speaker) {
    case "unknown":
      return {
        ...screen,
        heard: { text, atMs: nowMs },
        turn: { text, endedAtMs: nowMs, awaiting: true },
      };
    // Their turn still awaits its cue. A cue shown before it now answers an older line.
    case "them": {
      const { cue, turn } = screen;
      return {
        ...screen,
        turn: turn?.text === text ? turn : { text, endedAtMs: nowMs, awaiting: true },
        lastThem: text,
        cue: cue === null || cue.re === text ? cue : { ...cue, earlier: true },
      };
    }
    // The wearer has moved on, so a cue still waiting for its turn on the lens is dropped, and a
    // cue they just said is done with and leaves the lens.
    case "me": {
      const { cue, turn } = screen;
      const said = cue !== null && echoes(text, [cue.cue.text]);
      return {
        ...screen,
        turn: turn?.text === text ? { ...turn, awaiting: false } : turn,
        cue: said ? null : cue,
        pendingCue: null,
        wearerSpoke: true,
      };
    }
  }
}

// A session the relay refuses or has lost cannot continue, so it ends without a live_stop.
const ENDS_LIVE: ReadonlySet<ErrorCode> = new Set(["unauthorized", "not_found"]);

function onLiveMessage(state: AppState, message: LiveMessage): Step {
  const { screen } = state;
  if (screen.kind !== "live") return stay(state);
  switch (message.type) {
    case "live_state":
      if (message.state === "ended") {
        return leaveLive(state, {
          kind: "wrapping",
          sinceMs: state.nowMs,
          returnTo: screen.returnTo,
        });
      }
      return screen.phase === "starting"
        ? goTo(state, { ...screen, phase: "listening" })
        : stay(state);
    case "heard":
      return goTo(state, onHeard(screen, message, state.nowMs));
    // A cue answers the pending request and the turn that awaited it. A different cue the wearer
    // did not ask for waits while the one on the lens is still being read, unless it is a
    // recovery.
    case "cue": {
      const { turn, cue } = screen;
      const incoming: PendingCue = { cue: message.cue, re: screen.lastThem };
      const answered: LiveScreen = {
        ...screen,
        cueRequestedAtMs: null,
        turn: turn === null ? null : { ...turn, awaiting: false },
      };
      const waits =
        screen.cueRequestedAtMs === null &&
        message.cue.risk !== true &&
        cue !== null &&
        cue.cue.id !== message.cue.id &&
        dwelling(cue, state.nowMs);
      if (waits) return goTo(state, { ...answered, pendingCue: incoming });
      const cued: LiveScreen = {
        ...answered,
        cue: shownNow(incoming, state.nowMs, screen.lastThem),
        pendingCue: null,
      };
      return screen.view.kind === "brief"
        ? goTo(withNotice(state, NEW_CUE_NOTICE), cued)
        : goTo(state, cued);
    }
    // Nothing is coming for the turn or the tap, so the lens stops analyzing at once and keeps
    // any suggestion it shows. A cue still waiting answers an older line, so it is dropped.
    case "no_cue": {
      const { turn } = screen;
      const ended: LiveScreen = {
        ...screen,
        pendingCue: null,
        cueRequestedAtMs: null,
        turn: turn === null ? null : { ...turn, awaiting: false },
      };
      return screen.cueRequestedAtMs === null
        ? goTo(state, ended)
        : goTo(withNotice(state, NO_LINE_NOTICE), ended);
    }
  }
}

function onError(state: AppState, code: ErrorCode, notice: string): Step {
  const noticed = { ...withNotice(state, notice), dismissedResearch: false };
  const { screen } = state;
  switch (screen.kind) {
    case "listening":
    case "researching":
      return leaveTo(noticed, screen.returnTo);
    case "live":
      return ENDS_LIVE.has(code) ? leaveLive(noticed, screen.returnTo) : stay(noticed);
    // The relay could not write the debrief, so there is nothing left to wait for.
    case "wrapping":
      return backHome(noticed, 0);
    case "home":
    case "recent":
    case "brief":
    case "preview":
    case "countdown":
    case "debrief":
      return stay(noticed);
  }
}

// Only a wearer waiting for this conversation's debrief gets it.
function onDebrief(state: AppState, debrief: Debrief, plan: ActionPlan): Step {
  const { screen } = state;
  const next: DebriefScreen = { kind: "debrief", debrief, plan, page: 0, discardArmedAtMs: null };
  if (screen.kind === "wrapping") return goTo(state, next);
  if (screen.kind === "live" && screen.phase === "ending") return leaveLive(state, next);
  return stay(state);
}

// A saved debrief is done with, so the wearer lands back home.
function onExecuted(state: AppState, planId: string, results: ExecuteResult[]): Step {
  const { screen } = state;
  const saved =
    screen.kind === "debrief" && screen.plan.id === planId && results.every((result) => result.ok);
  return saved
    ? backHome(withNotice(state, `Saved ${results.length}/${results.length}`), 0)
    : stay(withNotice(state, resultNotice(results)));
}

const HOLDING: ReadonlySet<Screen["kind"]> = new Set(["countdown", "live", "wrapping", "debrief"]);

function onServer(state: AppState, message: ServerMessage): Step {
  // A running countdown is only ended by the wearer or by running out, and a conversation and
  // its debrief only by their own messages.
  const _holding = HOLDING.has(state.screen.kind);
  switch (message.type) {
    case "snapshot":
      return stay(withRadar(state, message.radar));
    case "transcript":
      return state.screen.kind === "listening"
        ? goTo(state, { ...state.screen, transcript: message.text })
        : stay(state);
    case "error":
      return onError(state, message.code, message.message);
    case "executed":
      return onExecuted(state, message.planId, message.results);
    case "research_progress":
      return onResearchProgress(state, {
        step: message.step,
        status: message.status,
        detail: message.detail,
      });
    case "brief":
      return onBrief(state, message.brief);
    case "live_state":
    case "heard":
    case "cue":
    case "no_cue":
      return onLiveMessage(state, message);
    case "debrief":
      return onDebrief(state, message.debrief, message.plan);
    case "stage_progress":
    case "brief_staged":
    case "stage_failed":
      return stay({ ...state, staging: onStageMessage(state.staging, message) });
  }
}

// A conversation outlives a dropped link. Starting it again with the same brief lets the
// relay resume it.
function resumeLive(state: AppState, link: LinkStatus): Effect[] {
  const { screen } = state;
  return link === "online" && state.link !== "online" && screen.kind === "live" && micOpen(screen)
    ? [{ type: "send", message: { type: "live_start", briefId: screen.briefId, roleTagged: true } }]
    : [];
}

// Nothing may be sent once the link is gone, so a running countdown ends here, and a
// listening screen that can never get an answer closes.
function onLink(state: AppState, link: LinkStatus): Step {
  if (link !== "offline" && link !== "unpaired") {
    return stay({ ...state, link }, resumeLive(state, link));
  }
  // A run on a dropped connection never sends the rest of its messages.
  const linked = {
    ...state,
    link,
    dismissedResearch: false,
    staging: loseInFlight(state.staging),
  };
  const { screen } = linked;
  if (screen.kind === "countdown") return backToPreview(linked, screen, "Cancelled");
  if (link === "unpaired" && screen.kind === "listening") return leaveTo(linked, screen.returnTo);
  if (link === "unpaired" && screen.kind === "live") return leaveLive(linked, screen.returnTo);
  return stay(linked);
}

// The mic never opened, so there is nothing to close. A failure that lands after the wearer
// already stopped is left to the relay's answer to audio_stop. A conversation keeps its screen,
// so the wearer can still read the brief and end it.
function onMicFailed(state: AppState): Step {
  const { screen } = state;
  if (screen.kind === "live" && micOpen(screen)) return stay(withNotice(state, "Mic unavailable"));
  return screen.kind === "listening" && screen.phase === "recording"
    ? goTo(withNotice(state, "Mic unavailable"), screen.returnTo)
    : stay(state);
}

// Staging never changes the lens. Offline, the sentence is listed as failed so the phone says why.
function onStage(state: AppState, stageId: string, typed: string): Step {
  const text = typed.trim().slice(0, STAGE_TEXT_MAX);
  if (text === "") return stay(state);
  if (!canSend(state.link)) {
    const status = { kind: "failed", message: "Relay offline" } as const;
    return stay({ ...state, staging: addStaging(state.staging, { stageId, text, status }) });
  }
  return stay(
    { ...state, staging: addStaging(state.staging, { stageId, text, status: { kind: "sent" } }) },
    [{ type: "send", message: { type: "stage_brief", stageId, text } }],
  );
}

export function reduce(state: AppState, event: AppEvent): Step {
  switch (event.type) {
    case "input":
      return onInput(state, event.input, event.atMs);
    case "server":
      return onServer(state, event.message);
    case "tick":
      return onTick(state, event.nowMs);
    case "link":
      return onLink(state, event.status);
    case "mic_failed":
      return onMicFailed(state);
    case "stage":
      return onStage(state, event.stageId, event.text);
  }
}
