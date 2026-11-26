const STOP_WORDS = new Set(
  (
    "a about after again all also am an and any are as at be because been before being but by can " +
    "could did do does doing for from had has have having he her here hers him his how i if in " +
    "into is it its just me more most my no not now of off on once only or other our ours out over " +
    "own same she should so some such than that the their theirs them then there these they this " +
    "those through to too under until up very was we were what when where which while who whom why " +
    "will with would you your yours yourself im ive youre thats dont its lets let get got really " +
    "yeah yes okay ok well so oh um uh like"
  ).split(" "),
);

export function normalisedWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/'(?:d|ll|re|ve|m|s)\b/g, "")
    .replace(/'/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word !== "");
}

export function contentWordSet(text: string): Set<string> {
  return new Set(normalisedWords(text).filter((word) => !STOP_WORDS.has(word)));
}

export function isContentWord(word: string): boolean {
  const [normal] = normalisedWords(word);
  return normal !== undefined && !STOP_WORDS.has(normal);
}

// The share of the first text's content words that also appear in the second.
export function overlapShare(text: string, earlier: string): number {
  const words = contentWordSet(text);
  if (words.size === 0) return 0;
  const before = contentWordSet(earlier);
  return [...words].filter((word) => before.has(word)).length / words.size;
}

export function jaccard(a: string, b: string): number {
  const left = contentWordSet(a);
  const right = contentWordSet(b);
  const union = new Set([...left, ...right]);
  if (union.size === 0) return 0;
  return [...left].filter((word) => right.has(word)).length / union.size;
}

export function splitSentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

const ASCII_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\s*[\u2014\u2015]\s*/g, " - "],
  [/[\u2018\u2019\u201a\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033]/g, '"'],
  [/[\u2010-\u2013\u2212]/g, "-"],
  [/\u2026/g, "..."],
  [/[\u00a0\u2009\u202f]/g, " "],
];

// Plain ASCII, keeping line breaks, so a profile keeps its lines.
export function toAscii(text: string): string {
  let ascii = text;
  for (const [pattern, replacement] of ASCII_REPLACEMENTS)
    ascii = ascii.replace(pattern, replacement);
  return ascii
    .replace(/\r\n?/g, "\n")
    .replace(/[^\x20-\x7e\n]/g, "")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trimEnd())
    .join("\n")
    .trim();
}
