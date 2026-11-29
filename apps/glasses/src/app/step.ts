import type { ClientMessage } from "@wingman/shared";
import {
  type AppState,
  type CountdownScreen,
  HOME_AT_REST,
  micOpen,
  type PendingCue,
  type Screen,
  type ShownCue,
  STALE_TICK_MS,
} from "./state";

export type Effect =
  | { type: "send"; message: ClientMessage }
  | { type: "mic"; open: boolean }
  | { type: "exit" }
  | { type: "reconnect" }
  // Play the built-in sample conversation instead of a relay, so an unpaired wearer can try it.
  | { type: "sample" };

export type Step = { state: AppState; effects: Effect[] };

export const stay = (state: AppState, effects: Effect[] = []): Step => ({ state, effects });

export const goTo = (state: AppState, screen: Screen, effects: Effect[] = []): Step => ({
  state: { ...state, screen },
  effects,
});

export const withNotice = (state: AppState, notice: string): AppState => ({ ...state, notice });

export const OPEN_MIC: Effect[] = [
  { type: "mic", open: true },
  { type: "send", message: { type: "audio_start" } },
];
export const CLOSE_MIC: Effect[] = [
  { type: "mic", open: false },
  { type: "send", message: { type: "audio_stop" } },
];

export const backHome = (state: AppState, effects: Effect[] = []): Step =>
  goTo(state, HOME_AT_REST, effects);

export const backToPreview = (state: AppState, screen: CountdownScreen, notice: string): Step =>
  goTo(withNotice(state, notice), {
    kind: "preview",
    plan: screen.plan,
    cursor: 0,
    holdStartedAtMs: null,
    returnTo: screen.returnTo,
  });

export const PAUSED_NOTICE = "Cancelled (app was paused)";

export const END_ARMED_NOTICE = "2xTap again to end";

// Every way out of a conversation closes the mic. Closing twice is harmless, and the end can
// come from the relay at any phase.
export const leaveLive = (state: AppState, next: Screen): Step =>
  goTo(state, next, [{ type: "mic", open: false }]);

// A suspended WebView stops its timers without always sending foreground_exit. A countdown
// whose clock jumps was not watched by the wearer, so it is cancelled instead of sent.
export const paused = (state: AppState, nowMs: number): boolean =>
  nowMs - state.nowMs > STALE_TICK_MS;

export const olderThan = (atMs: number | null, nowMs: number, limitMs: number): boolean =>
  atMs !== null && nowMs - atMs > limitMs;

export const NEW_CUE_NOTICE = "New line - scroll up";

// A cue goes on the lens when it is shown, not when it arrived. One that waited answers an older
// line if they have spoken since.
export const shownNow = (
  { cue, re }: PendingCue,
  nowMs: number,
  lastThem: string | null,
): ShownCue => ({
  cue,
  atMs: nowMs,
  earlier: re !== lastThem,
  re,
});

// Leaving a screen whose mic is open must close it.
export function leaveTo(state: AppState, next: Screen): Step {
  return goTo(state, next, micOpen(state.screen) ? [{ type: "mic", open: false }] : []);
}
