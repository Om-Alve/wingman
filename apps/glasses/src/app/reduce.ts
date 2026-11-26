import {
  type Brief,
  type ClientMessage,
  enabledItemIds,
  type IntroSummary,
  type RadarSnapshot,
  type ServerMessage,
  togglePlanItem,
} from "@backchannel/shared";
import type { InputType } from "../input/input";
import type { ScanResult } from "../scan/scan";
import {
  type AppState,
  type BaseScreen,
  BRIEF_PAGES,
  type BriefScreen,
  baseOf,
  COUNTDOWN_MS,
  type CountdownScreen,
  canSend,
  clampCursor,
  type DossierScreen,
  dossierPageCount,
  firstName,
  HOLD_TO_SEND_MS,
  type IntrosScreen,
  type LinkStatus,
  type ListeningScreen,
  type PreviewScreen,
  previewRows,
  type RadarScreen,
  type ResearchEntry,
  type ResearchingScreen,
  radarMenu,
  type ScanningScreen,
  type Screen,
  STALE_TICK_MS,
} from "./state";

export type AppEvent =
  | { type: "input"; input: InputType; atMs: number }
  | { type: "server"; message: ServerMessage }
  | { type: "tick"; nowMs: number }
  | { type: "link"; status: LinkStatus }
  | { type: "mic_failed" }
  // The dev page's image picker asks for a scan without a tap on the Scan badge item.
  | { type: "scan_start" }
  | { type: "scan_result"; result: ScanResult };

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "mic"; open: boolean }
  | { type: "exit" }
  | { type: "reconnect" }
  | { type: "scan" };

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

// Same rule as Send: the lookup that a scan leads to needs a live link.
const startScan: Gesture<RadarScreen> = (state, screen) =>
  canSend(state.link)
    ? goTo(state, { kind: "scanning", returnTo: screen }, [{ type: "scan" }])
    : stay(withNotice(state, "Offline"));

const backToRadar = (state: AppState, cursor: number): Step =>
  goTo(state, { kind: "radar", cursor });

const moveRadarCursor =
  (delta: number): Gesture<RadarScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, radarMenu(state.radar).length),
    });

const moveIntrosCursor =
  (delta: number): Gesture<IntrosScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      cursor: clampCursor(screen.cursor + delta, state.radar.pendingIntros.length),
    });

const turnPage =
  (delta: number): Gesture<DossierScreen> =>
  (state, screen) =>
    goTo(state, {
      ...screen,
      page: clampCursor(screen.page + delta, dossierPageCount(screen.dossier)),
    });

const turnBriefPage =
  (delta: number): Gesture<BriefScreen> =>
  (state, screen) =>
    goTo(state, { ...screen, page: clampCursor(screen.page + delta, BRIEF_PAGES) });

// A brief asked for again from its own pages would otherwise go back to its older copy.
const leaveBrief: Gesture<BriefScreen> = (state, screen) => {
  const { returnTo } = screen;
  return returnTo.kind === "brief" && returnTo.brief.id === screen.brief.id
    ? backToRadar(state, 0)
    : goTo(state, returnTo);
};

const activateRadarItem: Gesture<RadarScreen> = (state, screen) => {
  const item = radarMenu(state.radar)[screen.cursor];
  switch (item?.kind) {
    case "open":
      return goTo(state, { kind: "dossier", dossier: item.dossier, page: 0 });
    case "speak":
      return startListening(state, screen);
    case "scan":
      return startScan(state, screen);
    case "intros":
      return goTo(state, { kind: "intros", cursor: 0 });
    case undefined:
      return stay(state);
  }
};

const stopRecording: Gesture<ListeningScreen> = (state, screen) =>
  goTo(state, { ...screen, phase: "thinking" }, [...CLOSE_MIC]);

const cancelListening: Gesture<ListeningScreen> = (state, screen) =>
  goTo(state, screen.returnTo, [...CLOSE_MIC]);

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

const discardPlan: Gesture<PreviewScreen> = (state, screen) =>
  goTo(state, screen.returnTo, [
    { type: "send", message: { type: "discard", planId: screen.plan.id } },
  ]);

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

const PREVIEW: Gestures<PreviewScreen> = {
  scroll_up: movePreviewCursor(-1),
  scroll_down: movePreviewCursor(1),
  tap: activatePreviewRow,
  hold_start: startHold,
  double_tap: discardPlan,
};

const GESTURES: {
  radar: Gestures<RadarScreen>;
  intros: Gestures<IntrosScreen>;
  dossier: Gestures<DossierScreen>;
  brief: Gestures<BriefScreen>;
  recording: Gestures<ListeningScreen>;
  thinking: Gestures<ListeningScreen>;
  researching: Gestures<ResearchingScreen>;
  preview: Gestures<PreviewScreen>;
  holding: Gestures<PreviewScreen>;
  countdown: Gestures<CountdownScreen>;
  scanning: Gestures<ScanningScreen>;
} = {
  radar: {
    scroll_up: moveRadarCursor(-1),
    scroll_down: moveRadarCursor(1),
    tap: activateRadarItem,
    hold_start: startListening,
    double_tap: exitPlugin,
  },
  intros: {
    scroll_up: moveIntrosCursor(-1),
    scroll_down: moveIntrosCursor(1),
    double_tap: (state) =>
      backToRadar(
        state,
        radarMenu(state.radar).findIndex((item) => item.kind === "intros"),
      ),
  },
  dossier: {
    scroll_up: turnPage(-1),
    scroll_down: turnPage(1),
    tap: startListening,
    hold_start: startListening,
    double_tap: (state) => backToRadar(state, 0),
  },
  brief: {
    scroll_up: turnBriefPage(-1),
    scroll_down: turnBriefPage(1),
    tap: startListening,
    hold_start: startListening,
    double_tap: leaveBrief,
  },
  recording: {
    tap: stopRecording,
    hold_end: stopRecording,
    double_tap: cancelListening,
    // The WebView drops the mic while suspended, so coming back must reopen it.
    foreground_enter: (state) => stay(state, [{ type: "mic", open: true }]),
    exit: (state) => stay(state, [{ type: "mic", open: false }]),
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
  scanning: {
    double_tap: (state, screen) => goTo(state, screen.returnTo),
  },
};

// Without a pairing only the exit gesture works. Lifecycle events still reach the screen.
const UNPAIRED: Gestures<Screen> = { double_tap: exitPlugin };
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
    case "radar":
      return run(GESTURES.radar[input], state, screen);
    case "intros":
      return run(GESTURES.intros[input], state, screen);
    case "dossier":
      return run(GESTURES.dossier[input], state, screen);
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
    case "scanning":
      return run(GESTURES.scanning[input], state, screen);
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
function onTick(state: AppState, nowMs: number): Step {
  const ticked = { ...state, nowMs };
  const { screen } = ticked;
  if (screen.kind !== "countdown") return stay(ticked);
  if (paused(state, nowMs)) return backToPreview(ticked, screen, PAUSED_NOTICE);
  if (nowMs < screen.endsAtMs) return stay(ticked);
  return goTo(withNotice(ticked, "Sending..."), screen.returnTo, [
    {
      type: "send",
      message: { type: "execute", planId: screen.plan.id, itemIds: enabledItemIds(screen.plan) },
    },
  ]);
}

const clampRadar = (screen: RadarScreen, radar: RadarSnapshot): RadarScreen => ({
  ...screen,
  cursor: clampCursor(screen.cursor, radarMenu(radar).length),
});

function clampBase(screen: BaseScreen, radar: RadarSnapshot): BaseScreen {
  switch (screen.kind) {
    case "radar":
      return clampRadar(screen, radar);
    case "intros":
      return { ...screen, cursor: clampCursor(screen.cursor, radar.pendingIntros.length) };
    case "dossier":
      return screen;
    case "brief":
      return { ...screen, returnTo: clampBase(screen.returnTo, radar) };
  }
}

function clampScreen(screen: Screen, radar: RadarSnapshot): Screen {
  switch (screen.kind) {
    case "radar":
    case "intros":
    case "dossier":
    case "brief":
      return clampBase(screen, radar);
    case "listening":
    case "researching":
    case "preview":
    case "countdown":
      return { ...screen, returnTo: clampBase(screen.returnTo, radar) };
    case "scanning":
      return { ...screen, returnTo: clampRadar(screen.returnTo, radar) };
  }
}

function withRadar(state: AppState, radar: RadarSnapshot): AppState {
  return { ...state, radar, screen: clampScreen(state.screen, radar) };
}

const introPair = (intro: IntroSummary) =>
  `${firstName(intro.personAName)} <-> ${firstName(intro.personBName)}`;

function onIntroUpdate(state: AppState, intro: IntroSummary): Step {
  if (state.resolvedIntroIds.includes(intro.id)) return stay(state);
  const { radar } = state;
  const others = radar.pendingIntros.filter((pending) => pending.id !== intro.id);
  const known = others.length !== radar.pendingIntros.length;
  const resolve = (notice: string, connected: number): Step =>
    stay(
      withRadar(
        { ...state, notice, resolvedIntroIds: [...state.resolvedIntroIds, intro.id] },
        { ...radar, pendingIntros: others, connectedToday: radar.connectedToday + connected },
      ),
    );
  switch (intro.status) {
    case "PENDING_OPT_IN":
      return stay(
        withRadar(state, {
          ...radar,
          pendingIntros: known
            ? radar.pendingIntros.map((pending) => (pending.id === intro.id ? intro : pending))
            : [intro, ...radar.pendingIntros],
        }),
      );
    case "CONNECTED":
      return resolve(`Intro live: ${introPair(intro)}`, 1);
    case "DECLINED":
      return resolve(`Intro declined: ${introPair(intro)}`, 0);
    case "DRAFT":
      return stay(withRadar(state, { ...radar, pendingIntros: others }));
  }
}

type ExecuteResult = Extract<ServerMessage, { type: "executed" }>["results"][number];

function resultNotice(results: ExecuteResult[]): string {
  const failed = results.find((result) => !result.ok);
  return failed === undefined
    ? `Sent ${results.length}/${results.length}`
    : `Failed: ${failed.detail ?? failed.itemId}`;
}

// Leaving the listening screen while the mic is open must close it.
function leaveTo(state: AppState, next: Screen): Step {
  const { screen } = state;
  const recording = screen.kind === "listening" && screen.phase === "recording";
  return goTo(state, next, recording ? [{ type: "mic", open: false }] : []);
}

function withStep(steps: readonly ResearchEntry[], entry: ResearchEntry): ResearchEntry[] {
  return steps.some((seen) => seen.step === entry.step)
    ? steps.map((seen) => (seen.step === entry.step ? entry : seen))
    : [...steps, entry];
}

function onResearchProgress(state: AppState, entry: ResearchEntry): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay(state);
  switch (screen.kind) {
    case "researching":
      return goTo(state, { ...screen, steps: withStep(screen.steps, entry) });
    case "listening":
    case "radar":
    case "intros":
    case "dossier":
    case "brief":
      return leaveTo(state, { kind: "researching", steps: [entry], returnTo: baseOf(screen) });
    case "preview":
    case "countdown":
    case "scanning":
      return stay(state);
  }
}

// Only a wearer still waiting for an answer gets the brief, so one that lands after a cancel
// does not take over the lens.
function onBrief(state: AppState, brief: Brief): Step {
  const { screen } = state;
  if (state.dismissedResearch) return stay({ ...state, dismissedResearch: false });
  const waiting =
    screen.kind === "researching" || (screen.kind === "listening" && screen.phase === "thinking");
  return waiting
    ? goTo(state, { kind: "brief", brief, page: 0, returnTo: baseOf(screen) })
    : stay(state);
}

function onServer(state: AppState, message: ServerMessage): Step {
  // A running countdown is only ended by the wearer or by running out.
  const counting = state.screen.kind === "countdown";
  switch (message.type) {
    case "snapshot":
      return stay(withRadar(state, message.radar));
    case "transcript":
      return state.screen.kind === "listening"
        ? goTo(state, { ...state.screen, transcript: message.text })
        : stay(state);
    case "dossier":
      return counting
        ? stay(state)
        : leaveTo(state, { kind: "dossier", dossier: message.dossier, page: 0 });
    case "plan":
      return counting
        ? stay(state)
        : leaveTo(state, {
            kind: "preview",
            plan: message.plan,
            cursor: 0,
            holdStartedAtMs: null,
            returnTo: baseOf(state.screen),
          });
    case "error": {
      const noticed = { ...withNotice(state, message.message), dismissedResearch: false };
      const { screen } = state;
      return screen.kind === "listening" || screen.kind === "researching"
        ? leaveTo(noticed, screen.returnTo)
        : stay(noticed);
    }
    case "intro_update":
      return onIntroUpdate(state, message.intro);
    case "executed":
      return stay(withNotice(state, resultNotice(message.results)));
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
    case "debrief":
      return stay(state);
  }
}

// Nothing may be sent once the link is gone, so a running countdown ends here, and a
// listening screen that can never get an answer closes.
function onLink(state: AppState, link: LinkStatus): Step {
  if (link !== "offline" && link !== "unpaired") return stay({ ...state, link });
  // A run on a dropped connection never sends the rest of its messages.
  const linked = { ...state, link, dismissedResearch: false };
  const { screen } = linked;
  if (screen.kind === "countdown") return backToPreview(linked, screen, "Cancelled");
  if (link === "unpaired" && screen.kind === "listening") return leaveTo(linked, screen.returnTo);
  return stay(linked);
}

// The mic never opened, so there is nothing to close. A failure that lands after the wearer
// already stopped is left to the relay's answer to audio_stop.
function onMicFailed(state: AppState): Step {
  const { screen } = state;
  return screen.kind === "listening" && screen.phase === "recording"
    ? goTo(withNotice(state, "Mic unavailable"), screen.returnTo)
    : stay(state);
}

// A result that lands after the wearer left the scanning screen is dropped. A handle is
// looked up on the listening screen, so the relay's answer moves the lens as it does after voice.
function onScanResult(state: AppState, result: ScanResult): Step {
  const { screen } = state;
  if (screen.kind !== "scanning") return stay(state);
  switch (result.kind) {
    case "handle": {
      if (!canSend(state.link)) return goTo(withNotice(state, "Offline"), screen.returnTo);
      const query = `@${result.handle}`;
      return goTo(
        state,
        { kind: "listening", phase: "thinking", transcript: query, returnTo: screen.returnTo },
        [{ type: "send", message: { type: "lookup", query } }],
      );
    }
    case "no_code":
      return goTo(withNotice(state, "No Telegram QR found"), screen.returnTo);
    case "cancelled":
      return goTo(state, screen.returnTo);
    case "failed":
      return goTo(withNotice(state, "Camera unavailable"), screen.returnTo);
  }
}

function onScanStart(state: AppState): Step {
  const { screen } = state;
  return screen.kind === "radar" ? startScan({ ...state, notice: null }, screen) : stay(state);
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
    case "scan_start":
      return onScanStart(state);
    case "scan_result":
      return onScanResult(state, event.result);
  }
}
