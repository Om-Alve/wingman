// The G2 lens font has glyphs for printable ASCII only and drops every other character, and model
// output contains them. Accented letters lose their accent instead of vanishing, so a name stays
// readable. This file imports nothing, so the simulator scripts can load it with plain node.
const LENS_ASCII: ReadonlyArray<readonly [RegExp, string]> = [
  [/\s*[\u2014\u2015]\s*/g, " - "],
  [/[\u2018\u2019\u201a\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, "-"],
  [/\u2026/g, "..."],
  [/\s/g, " "],
  [/[^\x20-\x7e]/g, ""],
];

export function lensAscii(text: string): string {
  return LENS_ASCII.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text.normalize("NFD"),
  );
}

// Simulator 0.9.5, full-width box: mixed-case text wraps after 66 characters and upper case
// after 56, so a line is budgeted for upper case.
export const LENS_LINE_CHARS = 56;
// Simulator 0.9.5: lines are 27 px apart, so the 192 px body box holds 7 lines without scrolling.
export const LENS_BODY_LINES = 7;

function chunks(word: string, width: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < word.length; start += width) {
    parts.push(word.slice(start, start + width));
  }
  return parts;
}

// Wrapping measures the text the lens will draw, so it reduces it to ASCII first.
export function lensWrap(text: string, width = LENS_LINE_CHARS): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of lensAscii(text)
    .split(/\s+/)
    .filter((part) => part.length > 0)) {
    const joined = line.length === 0 ? word : `${line} ${word}`;
    if (joined.length <= width) {
      line = joined;
      continue;
    }
    if (line.length > 0) lines.push(line);
    const parts = chunks(word, width);
    lines.push(...parts.slice(0, -1));
    line = parts.at(-1) ?? "";
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

// Simulator 0.9.5: how many px each printable ASCII character moves the pen, from the space on.
// The font is proportional. apps/glasses/scripts/measure-font.mjs measures and prints this table.
const LENS_ADVANCES = [
  5, 4, 6, 14, 12, 14, 15, 4, 6, 6, 8, 10, 5, 10, 5, 5, 12, 7, 11, 12, 12, 12, 12, 12, 12, 12, 4, 5,
  10, 10, 10, 12, 17, 13, 12, 11, 12, 10, 10, 12, 12, 5, 8, 12, 9, 16, 12, 12, 12, 12, 12, 11, 10,
  12, 13, 16, 13, 13, 12, 7, 5, 7, 10, 9, 0, 11, 11, 10, 11, 10, 7, 11, 11, 5, 5, 9, 4, 16, 11, 10,
  11, 11, 7, 10, 6, 11, 11, 15, 11, 11, 9, 8, 4, 8, 16,
];
const advance = (char: string): number => LENS_ADVANCES[char.charCodeAt(0) - 0x20] ?? 0;

export function lensWidth(text: string): number {
  return [...text].reduce((total, char) => total + advance(char), 0);
}

// The lens cannot align text, so a line is centred by the spaces put in front of it, to within
// half a space.
export function lensCentred(line: string, width: number): string {
  const spaces = Math.round((width - lensWidth(line)) / 2 / advance(" "));
  return `${" ".repeat(Math.max(0, spaces))}${line}`;
}

// Where a line sits on the lens: the mark the lens draws in front of it, which its later lines
// are indented past, and the lines it may take.
export type LensSlot = { mark: string; lines: number };

export function fitsSlot(text: string, { mark, lines }: LensSlot): boolean {
  return lensWrap(text, LENS_LINE_CHARS - mark.length).length <= lines;
}

// A full stop, question mark, or exclamation mark before a space, with any quote or bracket
// closed after it. A full stop after another belongs to an ellipsis, which ends nothing.
const SENTENCE_END = /(?<!\.)[.!?]["')\]]*(?=\s)/g;
// A comma or semicolon before a space, a dash, bar, or bullet set off by spaces, or an em dash.
// Not a colon: what stands before one only introduces what follows, so it is not a whole line.
const CLAUSE_END = /[,;](?=\s)|\s[-|\u2013\u00b7\u2022](?=\s)|\s*\u2014/g;

// A line a reader gets whole or not at all, never with an ellipsis. One that does not fit is cut
// back to its last sentence that fits, or else to its last clause that fits, without the mark
// that ended the clause. With neither it is empty.
export function wholeLine(text: string, fits: (line: string) => boolean): string {
  const line = text.trim();
  if (fits(line)) return line;
  const cutsAt = (boundary: RegExp, keep: boolean) =>
    [...line.matchAll(boundary)]
      .map((match) => line.slice(0, match.index + (keep ? match[0].length : 0)))
      .reverse();
  return [...cutsAt(SENTENCE_END, true), ...cutsAt(CLAUSE_END, false)].find(fits) ?? "";
}
