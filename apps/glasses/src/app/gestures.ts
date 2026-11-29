import {
  type Brief,
  type ContactDossier,
  enabledItemIds,
  type StagedBrief,
  togglePlanItem,
} from "@wingman/shared";
import type { InputType } from "../input/input";
import {
  type AppState,
  type BaseScreen,
  type BriefScreen,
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
  homeItemAt,
  homeItemKey,
  homeItems,
  type ListeningScreen,
  type LiveScreen,
  type PreviewScreen,
  prepareUtterance,
  previewRows,
  type RecentScreen,
  type ResearchingScreen,
  type Screen,
  type WrappingScreen,
} from "./state";
import {
  backHome,
  backToPreview,
  CLOSE_MIC,
  END_ARMED_NOTICE,
  goTo,
  leaveLive,
  OPEN_MIC,
  PAUSED_NOTICE,
  paused,
  type Step,
  stay,
  withNotice,
} from "./step";

type Gesture<S extends Screen> = (state: AppState, screen: S) => Step;
type Gestures<S extends Screen> = Partial<Record<InputType, Gesture<S>>>;

const exitPlugin = (state: AppState): Step => stay(state, [{ type: "exit" }]);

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

// Rest sits just above the first waiting item, so one scroll range covers both.
const moveHomeCursor =
  (delta: number): Gesture<HomeScreen> =>
  (state, screen) => {
    const keys = homeItems(state).map(homeItemKey);
    const at = screen.cursor === null ? -1 : keys.indexOf(screen.cursor);
    return goTo(state, { ...screen, cursor: keys[Math.min(at + delta, keys.length - 1)] ?? null });
  };

const moveRecentCursor =
  (delta: number): Gesture<RecentScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, state.radar.recent.length),
    });

// Back on the line the wearer came in by, or at rest if the talks are gone.
const leaveRecent: Gesture<RecentScreen> = (state) => {
  const item = homeItems(state).find(({ kind }) => kind === "recent");
  return goTo(state, { kind: "home", cursor: item === undefined ? null : homeItemKey(item) });
};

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
    ? backHome(state)
    : goTo(state, returnTo);
};

// At rest a tap starts a conversation with no brief. On a waiting item it opens that item.
const tapHome: Gesture<HomeScreen> = (state, screen) => {
  const item = homeItemAt(state, screen.cursor);
  switch (item?.kind) {
    case undefined:
      return startLive(state, null, screen);
    case "staged":
      return openStaged(state, screen, item.staged);
    case "brief":
      return prepareFor(state, screen, item.person);
    case "debrief":
      return goTo(state, { kind: "debrief", ...item.unsaved, page: 0 });
    case "recent":
      return goTo(state, { kind: "recent", cursor: 0 });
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

// A debrief's plan stays on the relay while its debrief can still be saved, so cancelling its
// preview only goes back.
const discardPlan: Gesture<PreviewScreen> = (state, screen) => {
  const { returnTo, plan } = screen;
  return returnTo.kind === "debrief" && returnTo.plan.id === plan.id
    ? goTo(state, returnTo)
    : goTo(state, returnTo, [{ type: "send", message: { type: "discard", planId: plan.id } }]);
};

const cancelCountdown: Gesture<CountdownScreen> = (state, screen) =>
  backToPreview(state, screen, "Cancelled");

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

const armedWithin = (armedAtMs: number | null, nowMs: number): boolean =>
  armedAtMs !== null && nowMs - armedAtMs <= END_CONFIRM_MS;

const endLive: Gesture<LiveScreen> = (state, screen) =>
  armedWithin(screen.endArmedAtMs, state.nowMs)
    ? goTo(state, { ...screen, phase: "ending", endArmedAtMs: null, pendingCue: null }, [
        { type: "mic", open: false },
        { type: "send", message: { type: "live_stop" } },
      ])
    : goTo(withNotice(state, END_ARMED_NOTICE), { ...screen, endArmedAtMs: state.nowMs });

// The WebView drops the mic while suspended, so coming back must reopen it.
const reopenMic = (state: AppState): Step => stay(state, [{ type: "mic", open: true }]);
const closeMic = (state: AppState): Step => stay(state, [{ type: "mic", open: false }]);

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

// Going back keeps the debrief: home lists it until it is saved, and comes back at rest, so the
// next tap starts a conversation and does not reopen what the wearer just left. Home keeps one,
// so an older one it replaces can no longer be saved, and the relay is told to drop that one.
const leaveDebrief: Gesture<DebriefScreen> = (state, { debrief, plan }) => {
  const replaced = state.unsaved?.plan.id;
  return backHome(
    { ...state, unsaved: { debrief, plan } },
    replaced === undefined || replaced === plan.id
      ? []
      : [{ type: "send", message: { type: "discard", planId: replaced } }],
  );
};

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
  live: Gestures<LiveScreen>;
  ending: Gestures<LiveScreen>;
  wrapping: Gestures<WrappingScreen>;
  debrief: Gestures<DebriefScreen>;
} = {
  home: {
    scroll_up: moveHomeCursor(-1),
    scroll_down: moveHomeCursor(1),
    tap: tapHome,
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
  // Cues come on their own, so a tap asks for nothing.
  live: {
    scroll_up: scrollLive(-1),
    scroll_down: scrollLive(1),
    double_tap: endLive,
    foreground_enter: reopenMic,
    exit: closeMic,
  },
  // A relay that never confirms the end must not trap the wearer.
  ending: {
    double_tap: (state, screen) => leaveLive(state, screen.returnTo),
  },
  wrapping: {
    double_tap: (state) => backHome(state),
  },
  debrief: {
    scroll_up: turnDebriefPage(-1),
    scroll_down: turnDebriefPage(1),
    tap: previewDebrief,
    double_tap: leaveDebrief,
  },
};

const liveGestures = (screen: LiveScreen): Gestures<LiveScreen> =>
  screen.phase === "ending" ? GESTURES.ending : GESTURES.live;

// Any input but a double tap disarms a pending end, even one the screen otherwise ignores.
function runLive(state: AppState, screen: LiveScreen, input: InputType): Step {
  const gesture = liveGestures(screen)[input];
  if (input === "double_tap" || screen.endArmedAtMs === null) return run(gesture, state, screen);
  const disarmed = { ...screen, endArmedAtMs: null };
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
      return runLive(state, screen, input);
    case "wrapping":
      return run(GESTURES.wrapping[input], state, screen);
    case "debrief":
      return run(GESTURES.debrief[input], state, screen);
  }
}

export function onInput(state: AppState, input: InputType, atMs: number): Step {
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
