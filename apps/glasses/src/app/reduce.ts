import type {
  ClientMessage,
  IntroSummary,
  RadarSnapshot,
  ServerMessage,
} from "@backchannel/shared";
import type { InputType } from "../input/input";
import {
  type AppState,
  type BaseScreen,
  clampCursor,
  type DossierScreen,
  dossierPageCount,
  type IntrosScreen,
  type ListeningScreen,
  type RadarScreen,
  radarMenu,
  type Screen,
} from "./state";

export type AppEvent =
  | { type: "input"; input: InputType }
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

const GESTURES: {
  radar: Gestures<RadarScreen>;
  intros: Gestures<IntrosScreen>;
  dossier: Gestures<DossierScreen>;
  recording: Gestures<ListeningScreen>;
  thinking: Gestures<ListeningScreen>;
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
};

function run<S extends Screen>(gesture: Gesture<S> | undefined, state: AppState, screen: S): Step {
  return gesture === undefined ? stay(state) : gesture(state, screen);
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
  }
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

function withRadar(state: AppState, radar: RadarSnapshot): AppState {
  const { screen } = state;
  return {
    ...state,
    radar,
    screen:
      screen.kind === "listening"
        ? { ...screen, returnTo: clampBase(screen.returnTo, radar) }
        : clampBase(screen, radar),
  };
}

function applyIntroUpdate(radar: RadarSnapshot, intro: IntroSummary): RadarSnapshot {
  if (!radar.pendingIntros.some((pending) => pending.id === intro.id)) return radar;
  const stillPending = intro.status === "PENDING_OPT_IN";
  return {
    ...radar,
    pendingIntros: stillPending
      ? radar.pendingIntros.map((pending) => (pending.id === intro.id ? intro : pending))
      : radar.pendingIntros.filter((pending) => pending.id !== intro.id),
    connectedToday: radar.connectedToday + (intro.status === "CONNECTED" ? 1 : 0),
  };
}

// Leaving the listening screen while the mic is open must close it.
function leaveTo(state: AppState, next: Screen): Step {
  const { screen } = state;
  const recording = screen.kind === "listening" && screen.phase === "recording";
  return goTo(state, next, recording ? [{ type: "mic", open: false }] : []);
}

function onServer(state: AppState, message: ServerMessage): Step {
  switch (message.type) {
    case "snapshot":
      return stay(withRadar(state, message.radar));
    case "transcript":
      return state.screen.kind === "listening"
        ? goTo(state, { ...state.screen, transcript: message.text })
        : stay(state);
    case "dossier":
      return leaveTo(state, { kind: "dossier", dossier: message.dossier, page: 0 });
    case "error": {
      const noticed = { ...state, notice: message.message };
      return state.screen.kind === "listening"
        ? leaveTo(noticed, state.screen.returnTo)
        : stay(noticed);
    }
    case "intro_update":
      return stay(withRadar(state, applyIntroUpdate(state.radar, message.intro)));
    case "plan":
    case "executed":
      return stay(state);
  }
}

export function reduce(state: AppState, event: AppEvent): Step {
  switch (event.type) {
    case "input":
      return onInput({ ...state, notice: null }, event.input);
    case "server":
      return onServer(state, event.message);
    case "tick":
      return stay({ ...state, nowMs: event.nowMs });
  }
}
