import type { CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput } from "../ports/decider";

// Work on the other person's turn starts before the recogniser ends it, once the words heard so
// far could be the whole turn, and is used only if the turn ends with the same words. Nothing it
// makes reaches the lens before the turn ends.

// Fewer words than this is too little of a turn to decide on.
export const PRE_ENDPOINT_MIN_WORDS = 4;
// Words that do not end a sentence must hold this long, with no newer result, before work starts
// on them. Words that end one start it at once: smart_format punctuates where the speaker paused.
export const PRE_ENDPOINT_HOLD_MS = 400;
// Work starts on one turn at most this many times, so a long turn costs at most this many extra
// decider calls.
export const PRE_ENDPOINT_RUNS_MAX = 2;

const SENTENCE_END = /[.?!]["')\]]?$/;

// The words of a line as two results of one turn are compared: lower case, without punctuation,
// which smart_format may place differently once the turn is final. The recogniser is asked to
// leave out filler words, so a final result does not gain or lose an "um".
export function spokenWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .split(/\s+/)
    .filter((word) => word !== "")
    .join(" ");
}

export function wordCount(text: string): number {
  return spokenWords(text)
    .split(" ")
    .filter((word) => word !== "").length;
}

export function endsSentence(text: string): boolean {
  return SENTENCE_END.test(text.trim());
}

const spokenTurns = <Turn extends { text: string }>(turns: readonly Turn[]): Turn[] =>
  turns.map((turn) => ({ ...turn, text: spokenWords(turn.text) }));

// What the decider and the matcher were asked about a turn, so the same key when it ends means
// their answers still hold.
export function askedKey(decide: DeciderInput, match: MatchInput): string {
  return JSON.stringify({
    decide: { ...decide, turns: spokenTurns(decide.turns), latest: spokenWords(decide.latest) },
    match: { ...match, turns: spokenTurns(match.turns), latest: spokenWords(match.latest) },
  });
}

// What the cue model was asked, so a line written early is used only by a request that would ask
// the same.
export function writtenKey(input: CueInput): string {
  return JSON.stringify({ ...input, turns: spokenTurns(input.turns) });
}
