import {
  type ClientMessage,
  enabledItemIds,
  type IntroSummary,
  type RadarSnapshot,
  type ServerMessage,
  togglePlanItem,
} from "@backchannel/shared";
import type { InputType } from "../input/input";
import {
  type AppState,
  type BaseScreen,
  baseOf,
  COUNTDOWN_MS,
  type CountdownScreen,
  clampCursor,
  type DossierScreen,
  dossierPageCount,
  firstName,
  HOLD_TO_SEND_MS,
  type IntrosScreen,
  type ListeningScreen,
  type PreviewScreen,
  previewRows,
  type RadarScreen,
  radarMenu,
  type Screen,
} from "./state";

export type AppEvent =
  | { type: "input"; input: InputType; atMs: number }
  | { type: "server"; message: ServerMessage }
  | { type: "tick"; nowMs: number };

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "mic"; open: boolean }
  | { type: "exit" };

export type Step = { state: AppState; effects: Effect[] };

type Gesture<S extends Screen> = (state: AppState, screen: S) => Step;
type Gestures<S extends Screen> = Partial<Record<InputType, Gesture<S>>>;

const stay = (state: AppState, effects: Effect[] = []): Step => ({ state, effects });

const goTo = (state: AppState, screen: Screen, effects: Effect[] = []): Step => ({
  state: { ...state, screen },
  effects,
});

const withNotice = (state: AppState, notice: string): AppState => ({ ...state, notice });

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

const activateRadarItem: Gesture<RadarScreen> = (state, screen) => {
  const item = radarMenu(state.radar)[screen.cursor];
  switch (item?.kind) {
    case "open":
      return goTo(state, { kind: "dossier", dossier: item.dossier, page: 0 });
    case "speak":
      return startListening(state, screen);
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

const startCountdown: Gesture<PreviewScreen> = (state, screen) =>
  enabledItemIds(screen.plan).length === 0
    ? goTo(withNotice(state, "Nothing selected"), { ...screen, holdStartedAtMs: null })
    : goTo(state, {
        kind: "countdown",
        plan: screen.plan,
        endsAtMs: state.nowMs + COUNTDOWN_MS,
        returnTo: screen.returnTo,
      });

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

const cancelCountdown: Gesture<CountdownScreen> = (state, screen) =>
  goTo(withNotice(state, "Cancelled"), {
    kind: "preview",
    plan: screen.plan,
    cursor: 0,
    holdStartedAtMs: null,
    returnTo: screen.returnTo,
  });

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
  recording: Gestures<ListeningScreen>;
  thinking: Gestures<ListeningScreen>;
  preview: Gestures<PreviewScreen>;
  holding: Gestures<PreviewScreen>;
  countdown: Gestures<CountdownScreen>;
} = {
  radar: {
    scroll_up: moveRadarCursor(-1),
    scroll_down: moveRadarCursor(1),
    tap: activateRadarItem,
    hold_start: startListening,
    double_tap: (state) => stay(state, [{ type: "exit" }]),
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
};

// An input the screen does not handle leaves everything, including the notice, as it was.
function run<S extends Screen>(gesture: Gesture<S> | undefined, state: AppState, screen: S): Step {
  return gesture === undefined ? stay(state) : gesture({ ...state, notice: null }, screen);
}

function onInput(state: AppState, input: InputType): Step {
  const { screen } = state;
  switch (screen.kind) {
    case "radar":
      return run(GESTURES.radar[input], state, screen);
    case "intros":
      return run(GESTURES.intros[input], state, screen);
    case "dossier":
      return run(GESTURES.dossier[input], state, screen);
    case "listening":
      return run(GESTURES[screen.phase][input], state, screen);
    case "preview":
      return run(
        GESTURES[screen.holdStartedAtMs === null ? "preview" : "holding"][input],
        state,
        screen,
      );
    case "countdown":
      return run(GESTURES.countdown[input], state, screen);
  }
}

// The only place an execute message is built: a countdown that ran out without input.
function onTick(state: AppState, nowMs: number): Step {
  const ticked = { ...state, nowMs };
  const { screen } = ticked;
  if (screen.kind !== "countdown" || nowMs < screen.endsAtMs) return stay(ticked);
  return goTo(withNotice(ticked, "Sending..."), screen.returnTo, [
    {
      type: "send",
      message: { type: "execute", planId: screen.plan.id, itemIds: enabledItemIds(screen.plan) },
    },
  ]);
}

function clampBase(screen: BaseScreen, radar: RadarSnapshot): BaseScreen {
  switch (screen.kind) {
    case "radar":
      return { ...screen, cursor: clampCursor(screen.cursor, radarMenu(radar).length) };
    case "intros":
      return { ...screen, cursor: clampCursor(screen.cursor, radar.pendingIntros.length) };
    case "dossier":
      return screen;
  }
}

function clampScreen(screen: Screen, radar: RadarSnapshot): Screen {
  switch (screen.kind) {
    case "radar":
    case "intros":
    case "dossier":
      return clampBase(screen, radar);
    case "listening":
    case "preview":
    case "countdown":
      return { ...screen, returnTo: clampBase(screen.returnTo, radar) };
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
      const noticed = withNotice(state, message.message);
      return state.screen.kind === "listening"
        ? leaveTo(noticed, state.screen.returnTo)
        : stay(noticed);
    }
    case "intro_update":
      return onIntroUpdate(state, message.intro);
    case "executed":
      return stay(withNotice(state, resultNotice(message.results)));
  }
}

export function reduce(state: AppState, event: AppEvent): Step {
  switch (event.type) {
    case "input":
      return onInput({ ...state, nowMs: event.atMs }, event.input);
    case "server":
      return onServer(state, event.message);
    case "tick":
      return onTick(state, event.nowMs);
  }
}
