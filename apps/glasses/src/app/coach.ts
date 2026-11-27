import type { Cue } from "@backchannel/shared";
import {
  ANALYZING_TIMEOUT_MS,
  CUE_REQUEST_TIMEOUT_MS,
  CUE_STALE_MS,
  type EndedTurn,
  HEARING_CLEAR_MS,
  type HeardTail,
  type LiveScreen,
  type ShownCue,
  USED_SHOW_MS,
} from "./state";

// What the coach is doing right now, as the wearer should read it at a glance. `about` is the
// turn being thought about, if one has ended. `re` is the other person's line a cue answers.
export type Coach =
  | { kind: "listening" }
  | { kind: "analyzing"; about: string | null }
  | { kind: "suggestion"; cue: Cue; re: string | null }
  | { kind: "suggestion_earlier"; cue: Cue; re: string | null }
  | { kind: "used"; cue: Cue }
  | { kind: "recover"; cue: Cue; re: string | null };

export const requestPending = (requestedAtMs: number | null, nowMs: number): boolean =>
  requestedAtMs !== null && nowMs - requestedAtMs <= CUE_REQUEST_TIMEOUT_MS;

export const turnAwaiting = (turn: EndedTurn | null, nowMs: number): boolean =>
  turn?.awaiting === true && nowMs - turn.endedAtMs < ANALYZING_TIMEOUT_MS;

export const cueStale = (cue: ShownCue, nowMs: number): boolean => nowMs - cue.atMs > CUE_STALE_MS;

export const usedOver = (cue: ShownCue, nowMs: number): boolean =>
  cue.usedAtMs !== null && nowMs - cue.usedAtMs >= USED_SHOW_MS;

export const hearing = (heard: HeardTail | null, nowMs: number): string | null =>
  heard !== null && nowMs - heard.atMs < HEARING_CLEAR_MS ? heard.text : null;

const LISTENING: Coach = { kind: "listening" };

// A pending tap comes first because the wearer just asked. A used cue that has been shown long
// enough counts as cleared, like a stale one, even before a tick clears it.
export function coachState(screen: LiveScreen, nowMs: number): Coach {
  const { cue, turn } = screen;
  if (requestPending(screen.cueRequestedAtMs, nowMs)) {
    return { kind: "analyzing", about: turn?.text ?? null };
  }
  if (turn !== null && turnAwaiting(turn, nowMs)) return { kind: "analyzing", about: turn.text };
  if (cue === null || cueStale(cue, nowMs)) return LISTENING;
  if (cue.usedAtMs !== null)
    return usedOver(cue, nowMs) ? LISTENING : { kind: "used", cue: cue.cue };
  if (cue.cue.risk === true) return { kind: "recover", cue: cue.cue, re: cue.re };
  return { kind: cue.earlier ? "suggestion_earlier" : "suggestion", cue: cue.cue, re: cue.re };
}
