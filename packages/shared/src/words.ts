import { MEMORY_CUE_MAX_WORDS } from "./coach";

// The words two lines are compared on, shared by the relay, which decides that a turn was the
// wearer's or that a cue repeats, and the lens, which decides that the wearer said a cue.
const FILLER_WORDS = new Set([
  "a",
  "about",
  "again",
  "all",
  "also",
  "am",
  "an",
  "and",
  "any",
  "are",
  "as",
  "ask",
  "at",
  "be",
  "been",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "get",
  "got",
  "had",
  "has",
  "have",
  "he",
  "her",
  "here",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "let",
  "me",
  "my",
  "no",
  "not",
  "now",
  "of",
  "oh",
  "ok",
  "okay",
  "on",
  "or",
  "our",
  "she",
  "so",
  "some",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "too",
  "up",
  "us",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "yeah",
  "yes",
  "you",
  "your",
]);

// Light stemming, so that retries and retry, or managing and manage, count as one word.
function stem(word: string): string {
  let stemmed = word;
  if (stemmed.length > 4 && stemmed.endsWith("ies")) stemmed = `${stemmed.slice(0, -3)}y`;
  else if (stemmed.length > 5 && stemmed.endsWith("ing")) stemmed = stemmed.slice(0, -3);
  else if (stemmed.length > 4 && stemmed.endsWith("ed")) stemmed = stemmed.slice(0, -2);
  else if (stemmed.length > 3 && stemmed.endsWith("s") && !stemmed.endsWith("ss")) {
    stemmed = stemmed.slice(0, -1);
  }
  if (stemmed.length > 6 && stemmed.endsWith("ship")) stemmed = stemmed.slice(0, -4);
  return stemmed.length > 4 && stemmed.endsWith("e") ? stemmed.slice(0, -1) : stemmed;
}

export function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length > 1 && !FILLER_WORDS.has(word))
      .map(stem),
  );
}

// The share of the line's content words that the other line also has.
export function sharedWith(line: string, other: string): number {
  const words = contentWords(line);
  if (words.size === 0) return 0;
  const others = contentWords(other);
  return [...words].filter((word) => others.has(word)).length / words.size;
}

// The verbs a memory cue leads with, as in "Cite 40ms p95 proof". They tell the wearer what to
// do with the point and are not said aloud, so repeats and echoes are matched on the rest.
const CUE_VERBS = contentWords(
  "acknowledge admit answer bring cite compare concede flag highlight keep link make mention name note offer pivot probe push raise say share slow stress thank tie",
);

export function cueKeyWords(text: string): Set<string> {
  return new Set([...contentWords(text)].filter((word) => !CUE_VERBS.has(word)));
}

const ECHO_SHARE = 0.6;
// Fewer content words than this is a short turn, such as "Sure." or "Good one, let me think."
const SHORT_TURN_WORDS = 4;
const CUE_ECHO_KEY_WORDS = 3;

// A turn carries a memory cue when it has every one of the cue's key words. A cue needs three of
// them, since a cue that answers the other person often takes two of its words from them, and
// they may well say those again.
function carriesCue(words: ReadonlySet<string>, line: string): boolean {
  if (line.split(" ").length > MEMORY_CUE_MAX_WORDS) return false;
  const keys = cueKeyWords(line);
  return keys.size >= CUE_ECHO_KEY_WORDS && [...keys].every((word) => words.has(word));
}

// The wearer reading a line the lens showed, even through recognition errors, or saying a
// memory cue's point in their own sentence.
export function echoes(text: string, shown: readonly string[]): boolean {
  const words = contentWords(text);
  if (words.size < SHORT_TURN_WORDS) return false;
  return shown.some((line) => sharedWith(text, line) >= ECHO_SHARE || carriesCue(words, line));
}
