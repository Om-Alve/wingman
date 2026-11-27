import type { Dropped } from "../live/service";
import type { CueDraft, Who } from "../ports/cue";
import { isInTime, type Who as Person, STT_DELAY_MS } from "./conditions";

// Why the coach did not send a cue the model wrote: it repeated an earlier cue, it repeated
// the wearer's own words, the other person spoke again while it was written, or the turn it
// followed was not decided as theirs.
export const DROP_REASONS = ["repeat_cue", "repeat_said", "stale", "not_them"] as const;
export type DropReason = (typeof DROP_REASONS)[number];

export function dropReasonOf(dropped: Dropped): DropReason {
  if (dropped.reason === "repeat") return dropped.of.from === "cue" ? "repeat_cue" : "repeat_said";
  return dropped.reason;
}

// One cue request the coach made. The request is about the newest turn the coach had seen end
// that it could cue, so coachTurn is the turn that triggered any cue it produces, even when the
// coach holds that cue and sends it after a later turn.
export type CueAsk = {
  coachTurn: number | null;
  askedAtMs: number;
  answeredAtMs: number | null;
  // The model's reading of who spoke, null when the request failed.
  who: Who | null;
  draft: CueDraft | null;
  sent: boolean;
  dropped: DropReason | null;
};

// The coach's text for a turn: its non-empty final segments joined by spaces.
export function coachText(heard: readonly string[]): string {
  return heard
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "")
    .join(" ");
}

// The newest request whose answer is this cue and that no earlier cue or drop claimed. The text
// alone identifies it, as the coach sends the ask prompt as a line to say whatever kind the
// model gave it.
export function askOfCue(asks: readonly CueAsk[], cue: CueDraft): number | null {
  for (let index = asks.length - 1; index >= 0; index--) {
    const ask = asks[index];
    if (ask === undefined || ask.sent || ask.dropped !== null || ask.draft === null) continue;
    if (ask.draft.text === cue.text) return index;
  }
  return null;
}

// A heard message with a decided speaker carries the whole text of the turn it decides, which
// may be an earlier turn than the one being spoken.
export function turnOfHeard(texts: readonly string[], text: string): number | null {
  for (let index = texts.length - 1; index >= 0; index--) {
    if (texts[index] === text) return index;
  }
  return null;
}

export type TimedTurn = { speaker: Person; endedAtMs: number; replyDelayMs: number | null };

// Latency runs from the end of the turn that triggered the cue to the moment the cue reached the
// lens, plus recognition time. Only a cue for the other person's turn can be in time.
export function timeCue(
  turn: TimedTurn | undefined,
  receivedAtMs: number,
): { latencyMs: number | null; inTime: boolean } {
  if (turn === undefined) return { latencyMs: null, inTime: false };
  const latencyMs = Math.round(receivedAtMs - turn.endedAtMs + STT_DELAY_MS);
  return {
    latencyMs,
    inTime: turn.speaker === "counterpart" && isInTime(latencyMs, turn.replyDelayMs ?? 0),
  };
}
