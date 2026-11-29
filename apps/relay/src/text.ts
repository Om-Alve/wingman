const ELLIPSIS = "...";

const WRAPPING_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
];

function stripWrappingQuotes(text: string): string {
  if (text.length < 2) return text;
  const wrapped = WRAPPING_QUOTES.some(
    ([open, close]) => text.startsWith(open) && text.endsWith(close),
  );
  return wrapped ? text.slice(1, -1) : text;
}

// One line with single spaces, without quotes a model wrapped around it.
export function flat(text: string): string {
  return stripWrappingQuotes(text.trim().replace(/\s+/g, " ")).trim();
}

export function tidy(text: string, maxChars: number): string {
  const line = flat(text);
  if (line.length <= maxChars) return line;
  const limit = maxChars - ELLIPSIS.length;
  const lastSpace = line.lastIndexOf(" ", limit);
  return `${line.slice(0, lastSpace > 0 ? lastSpace : limit).trimEnd()}${ELLIPSIS}`;
}

export function tidyAll(lines: readonly string[], maxChars: number, limit: number): string[] {
  return lines
    .map((line) => tidy(line, maxChars))
    .filter((line) => line !== "")
    .slice(0, limit);
}

export const comparable = (line: string) => line.toLowerCase().replace(/[.!?\s]+$/, "");

export function sentences(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "");
}

export function firstWord(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}
