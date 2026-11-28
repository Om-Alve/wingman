import type { Cue } from "@backchannel/shared";
import {
  ANALYZING_TIMEOUT_MS,
  CUE_MIN_DWELL_MS,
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
// `thinking`: a newer turn is being analyzed, or a newer cue waits, behind the card on the lens.
export type Coach =
  | { kind: "listening" }
  | { kind: "analyzing"; about: string | null }
  | { kind: "suggestion"; cue: Cue; re: string | null; thinking: boolean }
  | { kind: "suggestion_earlier"; cue: Cue; re: string | null; thinking: boolean }
  | { kind: "used"; cue: Cue }
  | { kind: "recover"; cue: Cue; re: string | null; thinking: boolean };

export const requestPending = (requestedAtMs: number | null, nowMs: number): boolean =>
  requestedAtMs !== null && nowMs - requestedAtMs <= CUE_REQUEST_TIMEOUT_MS;

export const turnAwaiting = (turn: EndedTurn | null, nowMs: number): boolean =>
  turn?.awaiting === true && nowMs - turn.endedAtMs < ANALYZING_TIMEOUT_MS;

export const cueStale = (cue: ShownCue, nowMs: number): boolean => nowMs - cue.atMs > CUE_STALE_MS;

export const usedOver = (cue: ShownCue, nowMs: number): boolean =>
  cue.usedAtMs !== null && nowMs - cue.usedAtMs >= USED_SHOW_MS;

// An unsaid cue that has not yet been on the lens long enough to read.
export const dwelling = (cue: ShownCue, nowMs: number): boolean =>
  cue.usedAtMs === null && nowMs - cue.atMs < CUE_MIN_DWELL_MS;

export const hearing = (heard: HeardTail | null, nowMs: number): string | null =>
  heard !== null && nowMs - heard.atMs < HEARING_CLEAR_MS ? heard.text : null;

const LISTENING: Coach = { kind: "listening" };

// A pending tap comes first because the wearer just asked. A cue still to be said stays on the
// lens while the next turn is analyzed, so the wearer's eyes can stay on the other person. A used
// cue that has been shown long enough counts as cleared, like a stale one, even before a tick
// clears it.
export function coachState(screen: LiveScreen, nowMs: number): Coach {
  const { cue, turn } = screen;
  if (requestPending(screen.cueRequestedAtMs, nowMs)) {
    return { kind: "analyzing", about: turn?.text ?? null };
  }
  if (cue !== null && cue.usedAtMs === null && !cueStale(cue, nowMs)) {
    const thinking = turnAwaiting(turn, nowMs) || screen.pendingCue !== null;
    if (cue.cue.risk === true) return { kind: "recover", cue: cue.cue, re: cue.re, thinking };
    const kind = cue.earlier ? "suggestion_earlier" : "suggestion";
    return { kind, cue: cue.cue, re: cue.re, thinking };
  }
  if (turn !== null && turnAwaiting(turn, nowMs)) return { kind: "analyzing", about: turn.text };
  if (cue === null || cueStale(cue, nowMs) || usedOver(cue, nowMs)) return LISTENING;
  return { kind: "used", cue: cue.cue };
}
