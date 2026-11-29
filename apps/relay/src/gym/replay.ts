import type { Brief } from "@backchannel/shared";
import { z } from "zod";
import { sentences as splitSentences } from "../text";
import { startCoach } from "./coach";
import { NOISE_LEVELS, SPEAKER_CONDITIONS } from "./conditions";
import { type JudgedCue, TURN_KINDS } from "./judge";
import { seeded } from "./random";
import type { StoredJudgment } from "./report";
import {
  type ConversationRecord,
  type Degrade,
  deadlineOf,
  FINAL_SETTLE_MS,
  type RunDeps,
  restatement,
  shownCue,
  sleep,
  wearerOf,
} from "./run";
import type { Scenario } from "./scenario";

const Who = z.enum(["wearer", "counterpart"]);

// One final segment as the recogniser gave it, at the time it arrived, from the start of the
// conversation.
const FrozenSegmentSchema = z.object({ text: z.string(), atMs: z.number().int() });

// What the score needs of a turn of the other person that does not depend on the coach, judged
// once on the frozen conversation with no cues in it.
const NeedSchema = z.object({ kind: z.enum(TURN_KINDS), cueNeeded: z.boolean() });

const FrozenTurnSchema = z.object({
  speaker: Who,
  text: z.string(),
  segments: z.array(FrozenSegmentSchema).min(1),
  voiceId: z.number().int(),
  startedAtMs: z.number().int(),
  endedAtMs: z.number().int(),
  // Turns of the other person: how long the wearer waited before replying.
  replyDelayMs: z.number().int().nullable(),
  need: NeedSchema.nullable(),
});

const FrozenConversationSchema = z.object({
  scenarioId: z.string(),
  speakerCondition: z.enum(SPEAKER_CONDITIONS),
  noiseLevel: z.enum(NOISE_LEVELS),
  endReason: z.enum(["counterpart_ended", "max_turns", "wall_time"]),
  turns: z.array(FrozenTurnSchema).min(1),
});

export const FrozenSetSchema = z.object({
  // The run the conversations came from, and the policy of the wearer in it.
  source: z.object({ run: z.string(), commit: z.string(), policy: z.literal("ignores") }),
  judgeModel: z.string(),
  conversations: z.array(FrozenConversationSchema),
});

export type FrozenTurn = z.infer<typeof FrozenTurnSchema>;
export type FrozenConversation = z.infer<typeof FrozenConversationSchema>;
export type FrozenSet = z.infer<typeof FrozenSetSchema>;
export type Need = z.infer<typeof NeedSchema>;

// A conversation as a finished run stored it, read from its conversations.jsonl.
export const SourceRowSchema = z.looseObject({
  scenarioId: z.string(),
  policy: z.string(),
  speakerCondition: z.enum(SPEAKER_CONDITIONS),
  noiseLevel: z.enum(NOISE_LEVELS),
  endReason: z.enum(["counterpart_ended", "max_turns", "wall_time"]),
  turns: z.array(
    z.looseObject({
      index: z.number().int(),
      speaker: Who,
      text: z.string(),
      heard: z.array(z.string()).min(1),
      voiceId: z.number().int(),
      startedAtMs: z.number().int(),
      endedAtMs: z.number().int(),
      replyDelayMs: z.number().int().nullable(),
    }),
  ),
});
export type SourceRow = z.infer<typeof SourceRowSchema>;

const wordsOf = (text: string) =>
  Math.max(1, text.split(/\s+/).filter((word) => word !== "").length);

// The gym speaks each sentence at a fixed pace and feeds it when spoken, so a segment arrived
// after the words of the sentences up to it. A sentence recognition lost entirely was not fed,
// and its words are then spread over the segments that were.
function segmentsOf(turn: SourceRow["turns"][number]): FrozenTurn["segments"] {
  const sentences = splitSentences(turn.text);
  const spoken = sentences.length === turn.heard.length ? sentences : turn.heard;
  const words = spoken.map(wordsOf);
  const total = words.reduce((sum, count) => sum + count, 0);
  const duration = turn.endedAtMs - turn.startedAtMs;
  let said = 0;
  return turn.heard.map((text, position) => {
    said += words[position] ?? 1;
    const last = position === turn.heard.length - 1;
    return {
      text,
      atMs: last ? turn.endedAtMs : turn.startedAtMs + Math.round((duration * said) / total),
    };
  });
}

// Every turn with its words, segments, voice id, and times, and the wearer's reply delay after
// each turn of theirs. Nothing about the cues of the old run is kept.
export function freezeRow(row: SourceRow): FrozenConversation {
  if (row.turns.length === 0) throw new Error(`${row.scenarioId} has no turns`);
  return {
    scenarioId: row.scenarioId,
    speakerCondition: row.speakerCondition,
    noiseLevel: row.noiseLevel,
    endReason: row.endReason,
    turns: row.turns.map((turn) => ({
      speaker: turn.speaker,
      text: turn.text,
      segments: segmentsOf(turn),
      voiceId: turn.voiceId,
      startedAtMs: turn.startedAtMs,
      endedAtMs: turn.endedAtMs,
      replyDelayMs: turn.speaker === "counterpart" ? turn.replyDelayMs : null,
      need: null,
    })),
  };
}

// The judge numbers turns from 1.
export function withNeeds(
  conversation: FrozenConversation,
  needs: ReadonlyArray<{ turn: number } & Need>,
): FrozenConversation {
  const byIndex = new Map(
    needs.map(({ turn, kind, cueNeeded }) => [turn - 1, { kind, cueNeeded }]),
  );
  const turns = conversation.turns.map((turn, index) => {
    if (turn.speaker === "wearer") return { ...turn, need: null };
    const need = byIndex.get(index);
    if (need === undefined) throw new Error(`${conversation.scenarioId} T${index + 1} has no need`);
    return { ...turn, need };
  });
  return { ...conversation, turns };
}

// The needs as the score reads a judgment's counterpart turns.
export function needsOf(
  conversation: FrozenConversation,
): Array<{ turn: number; kind: Need["kind"]; cueNeeded: boolean }> {
  return conversation.turns.flatMap((turn, index) =>
    turn.need === null ? [] : [{ turn: index + 1, ...turn.need }],
  );
}

// A replay's judgment: the judge's labels of its cues and the frozen needs of the turns.
export function replayJudgment(
  conversation: FrozenConversation,
  cues: readonly JudgedCue[],
): StoredJudgment {
  return {
    cues: [...cues],
    counterpartTurns: needsOf(conversation),
    goalAttainment: null,
    goalQuote: "",
    goalReason: "",
  };
}

// The fixed third of the conversations whose turns are split: the scenario ids that draw the
// lowest numbers from a generator seeded by the id. The hash alone ranks similar ids together,
// which picked whole use cases.
export function splitIds(ids: readonly string[]): Set<string> {
  const draw = new Map(ids.map((id) => [id, seeded(`split:${id}`)()]));
  const ranked = [...ids].sort((a, b) => (draw.get(a) ?? 0) - (draw.get(b) ?? 0));
  return new Set(ranked.slice(0, Math.round(ids.length / 3)));
}

// Long enough for a recogniser to end the first piece as a turn of its own.
export const SPLIT_PAUSE_MS = 1_000;

export type PlannedSegment = { text: string; atMs: number; pieceEnd: boolean; last: boolean };

export type PlannedTurn = {
  index: number;
  speaker: FrozenTurn["speaker"];
  text: string;
  voiceId: number;
  replyDelayMs: number | null;
  startedAtMs: number;
  segments: PlannedSegment[];
};

// The frozen turns at their recorded times. Split, a turn with two or more segments that
// recognition kept reaches the coach as two turns, the first ending after half of them, and a
// pause before the second moves everything after it later by the same amount, so the wearer
// still replies after the frozen delay counted from the last piece.
export function replayPlan(conversation: FrozenConversation, split: boolean): PlannedTurn[] {
  let shift = 0;
  return conversation.turns.map((turn, index) => {
    const kept = turn.segments.flatMap((segment, position) =>
      segment.text.trim() === "" ? [] : [position],
    );
    const cut = split && kept.length >= 2 ? kept[Math.ceil(kept.length / 2) - 1] : undefined;
    const startedAtMs = turn.startedAtMs + shift;
    const segments = turn.segments.map((segment, position) => {
      const atMs = segment.atMs + shift;
      if (position === cut) shift += SPLIT_PAUSE_MS;
      const last = position === turn.segments.length - 1;
      return { text: segment.text, atMs, pieceEnd: last || position === cut, last };
    });
    return {
      index,
      speaker: turn.speaker,
      text: turn.text,
      voiceId: turn.voiceId,
      replyDelayMs: turn.replyDelayMs,
      startedAtMs,
      segments,
    };
  });
}

export type ReplayDeps = Pick<RunDeps, "makeCue" | "makeDecider" | "live" | "calls" | "nowMs">;

// Plays a frozen conversation to the real live coach at its recorded times. The wearer says
// the frozen words whatever the lens shows.
export async function runReplay(
  deps: ReplayDeps,
  scenario: Scenario,
  conversation: FrozenConversation,
  brief: Brief,
  degrade: Degrade,
  split: boolean,
): Promise<ConversationRecord> {
  const started = deps.nowMs();
  const now = () => deps.nowMs() - started;
  const coach = await startCoach({
    deps,
    scenarioId: scenario.id,
    brief,
    wearer: wearerOf(scenario),
    degrade,
    restatement: restatement(scenario),
    now,
  });
  const { turns, cues } = coach;

  async function play() {
    for (const planned of replayPlan(conversation, split)) {
      await sleep(planned.startedAtMs - now());
      const { index, speaker, text, voiceId, replyDelayMs } = planned;
      const turn = coach.open({ index, speaker, text, voiceId, replyDelayMs });
      const asked = turns.at(-2);
      if (turn.speaker === "wearer" && asked !== undefined) {
        const since = turns.at(-3)?.endedAtMs ?? 0;
        const firstWords = !turns.slice(0, -1).some((earlier) => earlier.speaker === "wearer");
        const shown =
          shownCue(cues, since, deadlineOf(asked)) ??
          (firstWords ? coach.opener(asked, deadlineOf(asked)) : null);
        turn.shownCueId = shown?.id ?? null;
      }
      for (const segment of planned.segments) {
        await sleep(segment.atMs - now());
        coach.hear(turn, segment.text, segment.pieceEnd, segment.last);
      }
    }
    const last = turns.at(-1);
    if (last === undefined) return;
    const end =
      conversation.endReason === "counterpart_ended" && last.speaker === "counterpart"
        ? deadlineOf(last)
        : last.endedAtMs + FINAL_SETTLE_MS;
    await sleep(end - now());
  }

  await play().catch((error: unknown) => {
    coach.finish();
    throw error;
  });
  const record = coach.finish();
  return {
    scenarioId: scenario.id,
    mode: "replay",
    policy: "frozen",
    split,
    degrade,
    speakerCondition: conversation.speakerCondition,
    noiseLevel: conversation.noiseLevel,
    ...record,
    endReason: conversation.endReason,
    wallMs: Math.round(now()),
  };
}
