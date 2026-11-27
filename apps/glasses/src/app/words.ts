// A copy of the relay's apps/relay/src/live/words.ts, so the lens decides that the wearer said a
// cue by the same rule the relay uses to decide that a turn was the wearer's.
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

function contentWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((word) => word.length > 1 && !FILLER_WORDS.has(word))
      .map(stem),
  );
}

export const SAID_SHARE = 0.6;
// Fewer content words than this is a short turn, such as "Sure." or "Good one, let me think."
export const SAID_MIN_WORDS = 4;

// The wearer reading the cue aloud, even through recognition errors: most of what they said is
// in the cue.
export function saidCue(spoken: string, cue: string): boolean {
  const words = contentWords(spoken);
  if (words.size < SAID_MIN_WORDS) return false;
  const cueWords = contentWords(cue);
  return [...words].filter((word) => cueWords.has(word)).length / words.size >= SAID_SHARE;
}
