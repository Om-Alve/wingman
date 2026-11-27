import { STEER_GRACE_MS } from "./conditions";
import type { FinalCue, Judgment } from "./judge";
import type { ConversationRecord, CueRecord, TurnRecord } from "./run";
import { ASKING_KINDS, cueValue } from "./score";
import { DROP_REASONS } from "./tracking";

// Why a turn of the other person that needed a cue got none in time, from what the coach did.
export const MISS_REASONS = [
  "planned_quiet",
  "taken_for_wearer",
  "nothing",
  "call_failed",
  ...DROP_REASONS,
  "late",
  "no_request",
  "other",
] as const;
export type MissReason = (typeof MISS_REASONS)[number];

export const MISS_TITLES: Record<MissReason, string> = {
  planned_quiet: "decider planned quiet",
  taken_for_wearer: "taken for the wearer's turn",
  nothing: "cue model returned nothing",
  call_failed: "cue call failed",
  repeat_cue: "dropped as a repeat of an earlier cue",
  repeat_said: "dropped as a repeat of the wearer's words",
  stale: "dropped as stale",
  not_them: "dropped as not theirs",
  late: "arrived late",
  no_request: "no request made",
  other: "other",
};

// loss is what the turn lost against a helpful cue in time, in the score's units per turn: 1
// with no cue, 0.75 for a helpful cue that came late, 2 for a harmful one.
export type Miss = { turn: number; reason: MissReason; detail: string; loss: number };

export type MissInput = Pick<ConversationRecord, "turns" | "cues" | "asks" | "decisions"> & {
  judgment: Pick<Judgment, "counterpartTurns"> | null;
  final: readonly FinalCue[] | null;
};

type Ask = MissInput["asks"][number];

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function lastOf<T>(items: readonly T[], test: (item: T) => boolean): T | undefined {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index] as T;
    if (test(item)) return item;
  }
  return undefined;
}

function askReason(ask: Ask): { reason: MissReason; detail: string } {
  if (ask.answeredAtMs === null) return { reason: "other", detail: "still running at the end" };
  if (ask.who === null) return { reason: "call_failed", detail: "" };
  if (ask.draft === null) return { reason: "nothing", detail: "" };
  if (ask.dropped !== null) return { reason: ask.dropped, detail: "" };
  return { reason: "other", detail: ask.sent ? "sent, not shown" : "held, never sent" };
}

// The reason closest to the lens wins: a cue that came late, then a turn the coach gave to the
// wearer, then the last cue request about the turn, then the decider's quiet plan.
function reasonOf(
  row: MissInput,
  turn: TurnRecord,
  late: readonly CueRecord[],
): { reason: MissReason; detail: string } {
  const [first] = late;
  if (first !== undefined) {
    const allowed = (turn.replyDelayMs ?? 0) + STEER_GRACE_MS;
    return {
      reason: "late",
      detail: first.latencyMs === null ? "" : `by ${seconds(first.latencyMs - allowed)}`,
    };
  }
  const decided = lastOf(row.decisions, (record) => record.turn === turn.index);
  if (turn.decidedSpeaker === "me") {
    const sure = decided?.plan === "wearer" ? decided.decision?.speakerProbability : undefined;
    return {
      reason: "taken_for_wearer",
      detail: sure === undefined ? "by the coach" : `by the decider at ${sure.toFixed(2)}`,
    };
  }
  const ask = lastOf(row.asks, (candidate) => candidate.followsTurn === turn.index);
  if (ask !== undefined) return askReason(ask);
  if (decided?.plan === "quiet" && decided.decision !== null) {
    return { reason: "planned_quiet", detail: `need ${decided.decision.needsLine.toFixed(2)}` };
  }
  return {
    reason: "no_request",
    detail: decided === undefined ? "" : `decider plan ${decided.plan ?? "none"}`,
  };
}

// Turns of the other person that needed a cue, as the score counts them (the judge's need, or a
// question or objection), and got none in time.
export function missesOf(row: MissInput): Miss[] {
  const { judgment, final } = row;
  if (judgment === null || final === null) return [];
  const judged = new Map(judgment.counterpartTurns.map((turn) => [turn.turn - 1, turn]));
  return row.turns.flatMap((turn) => {
    if (turn.speaker !== "counterpart") return [];
    const verdict = judged.get(turn.index);
    if (verdict === undefined || !(verdict.cueNeeded || ASKING_KINDS.has(verdict.kind))) return [];
    const mine = row.cues.flatMap((cue, index) =>
      cue.followsTurn === turn.index ? [{ cue, label: final[index]?.label }] : [],
    );
    if (mine.some(({ cue }) => cue.inTime)) return [];
    const value = mine.reduce(
      (total, { cue, label }) => total + (label === undefined ? 0 : cueValue(label, cue.inTime)),
      0,
    );
    const { reason, detail } = reasonOf(
      row,
      turn,
      mine.map(({ cue }) => cue),
    );
    return [{ turn: turn.index, reason, detail, loss: 1 - Math.max(-1, Math.min(1, value)) }];
  });
}
