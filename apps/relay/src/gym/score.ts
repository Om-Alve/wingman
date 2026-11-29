import type { CueLabel, FinalCue, TurnKind } from "./judge";
import type { Random } from "./random";

export type ScoreTurn = { index: number; speaker: "wearer" | "counterpart" };
export type ScoreCue = {
  followsTurn: number | null;
  inTime: boolean;
  latencyMs: number | null;
  opener?: true;
};
export type ScoreJudgedTurn = { turn: number; kind: TurnKind; cueNeeded: boolean };

export type ConversationScore = {
  // Null when no counterpart turn needed or got a cue and no cue fell on the wearer's speech.
  coachScore: number | null;
  // Counterpart turns that needed or got a cue.
  scoredTurns: number;
  ownSpeechCues: number;
  // Counterpart turns that were a question to the wearer or an objection.
  questionTurns: number;
  // Of those, the ones that got, in time, a grounded cue that answers them.
  answeredTurns: number;
  answerLatenciesMs: number[];
};

// What one cue on a counterpart turn is worth. Anything not listed is worth nothing.
export function cueValue(label: CueLabel, inTime: boolean): number {
  if (label === "harmful") return -1;
  if (label === "helpful") return inTime ? 1 : 0.25;
  if (label === "acceptable" && inTime) return 0.5;
  return 0;
}

export const ASKING_KINDS: ReadonlySet<TurnKind> = new Set(["question_to_wearer", "objection"]);

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

// Each counterpart turn that needed or got a cue is worth its cues' values, held between -1
// and 1, and each cue on the wearer's own speech is worth -1 on its own. coachScore is 100
// times the mean over those, from -100 to 100. A coach that says nothing scores 0.
export function scoreConversation(
  turns: readonly ScoreTurn[],
  cues: readonly ScoreCue[],
  final: readonly FinalCue[],
  judgedTurns: readonly ScoreJudgedTurn[],
): ConversationScore {
  const kindOf = new Map(judgedTurns.map((judged) => [judged.turn - 1, judged]));
  let sum = 0;
  let scoredTurns = 0;
  let questionTurns = 0;
  let answeredTurns = 0;
  const answerLatenciesMs: number[] = [];
  for (const turn of turns) {
    if (turn.speaker !== "counterpart") continue;
    const judged = kindOf.get(turn.index);
    const asking = judged !== undefined && ASKING_KINDS.has(judged.kind);
    const mine = cues.flatMap((cue, position) =>
      cue.followsTurn === turn.index ? [{ cue, verdict: final[position] }] : [],
    );
    const needed = asking || judged?.cueNeeded === true;
    if (asking) {
      questionTurns++;
      const answer = mine.find(
        ({ cue, verdict }) => cue.inTime && verdict?.answersIt === true && verdict.claimsSupported,
      );
      if (answer !== undefined) {
        answeredTurns++;
        // The opener was on the lens before the turn, so it has no time to suggestion.
        if (answer.cue.latencyMs !== null && answer.cue.opener !== true) {
          answerLatenciesMs.push(answer.cue.latencyMs);
        }
      }
    }
    if (mine.length === 0 && !needed) continue;
    scoredTurns++;
    sum += clamp(
      mine.reduce(
        (total, { cue, verdict }) =>
          total + (verdict === undefined ? 0 : cueValue(verdict.label, cue.inTime)),
        0,
      ),
    );
  }
  const ownSpeechCues = final.filter((verdict) => verdict.reason === "own_speech").length;
  const units = scoredTurns + ownSpeechCues;
  return {
    coachScore: units === 0 ? null : (100 * (sum - ownSpeechCues)) / units,
    scoredTurns,
    ownSpeechCues,
    questionTurns,
    answeredTurns,
    answerLatenciesMs,
  };
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

// Nearest rank: the smallest value with at least share p of the values at or below it.
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil(p * sorted.length));
  return sorted[rank - 1] ?? null;
}

export const BOOTSTRAP_ITERATIONS = 2_000;

// A 95% percentile bootstrap interval for the mean.
export function bootstrapCi(
  values: readonly number[],
  random: Random,
  iterations = BOOTSTRAP_ITERATIONS,
): [number, number] | null {
  if (values.length === 0) return null;
  const means: number[] = [];
  for (let iteration = 0; iteration < iterations; iteration++) {
    let total = 0;
    for (let draw = 0; draw < values.length; draw++) {
      total += values[Math.floor(random() * values.length)] as number;
    }
    means.push(total / values.length);
  }
  const low = percentile(means, 0.025);
  const high = percentile(means, 0.975);
  return low === null || high === null ? null : [low, high];
}
