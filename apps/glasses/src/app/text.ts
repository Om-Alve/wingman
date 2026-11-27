// Simulator 0.9.5, full-width box: mixed-case text wraps after 66 characters and upper case
// after 56, so a line is budgeted for upper case.
export const LINE_CHARS = 56;
// Simulator 0.9.5: lines are 27 px apart, so the 192 px body box holds 7 lines without scrolling.
export const BODY_LINES = 7;

const ELLIPSIS = "...";

// The firmware font drops glyphs it lacks, and model output contains them. Accented letters
// lose their accent instead of vanishing, so a name stays readable.
const LENS_ASCII: ReadonlyArray<readonly [RegExp, string]> = [
  [/[\u2018\u2019\u201a\u201b\u2032]/g, "'"],
  [/[\u201c\u201d\u201e\u201f\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, "-"],
  [/\u2026/g, ELLIPSIS],
  [/\s/g, " "],
  [/[^\x20-\x7e]/g, ""],
];

export function lensAscii(text: string): string {
  return LENS_ASCII.reduce(
    (out, [pattern, replacement]) => out.replace(pattern, replacement),
    text.normalize("NFD"),
  );
}

// Cuts after the last whole word that fits beside the ellipsis, so a word is never cut in half.
// Only a single word longer than the line is cut inside it.
function withEllipsis(text: string, max: number): string {
  const room = max - ELLIPSIS.length;
  const flat = text.trimEnd();
  const space = flat.length <= room ? flat.length : flat.lastIndexOf(" ", room);
  const kept = space > 0 ? flat.slice(0, space).replace(/[\s,;:-]+$/, "") : "";
  return `${kept === "" ? flat.slice(0, room) : kept}${ELLIPSIS}`;
}

export function fitLine(text: string, max = LINE_CHARS): string {
  return text.length <= max ? text : withEllipsis(text, max);
}

// Keeps the end of the text from its first whole word that fits after the ellipsis, so the
// newest words stay in view. Only a last word longer than the line is cut inside it.
export function fitTail(text: string, max = LINE_CHARS): string {
  const flat = lensAscii(text).trim().replace(/ +/g, " ");
  if (flat.length <= max) return flat;
  const start = flat.length - (max - ELLIPSIS.length);
  const boundary = flat[start - 1] === " " ? start : flat.indexOf(" ", start) + 1;
  return `${ELLIPSIS}${flat.slice(boundary > 0 ? boundary : start)}`;
}

function chunks(word: string, width: number): string[] {
  const parts: string[] = [];
  for (let start = 0; start < word.length; start += width) {
    parts.push(word.slice(start, start + width));
  }
  return parts;
}

// Wrapping measures the text the lens will draw, so it reduces it to ASCII first.
export function wrap(text: string, width = LINE_CHARS): string[] {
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

export function fitLines(lines: readonly string[], maxLines: number, width = LINE_CHARS): string[] {
  if (lines.length <= maxLines) return [...lines];
  const kept = lines.slice(0, Math.max(0, maxLines));
  const last = kept.length - 1;
  if (last >= 0) kept[last] = withEllipsis(`${kept[last]} `, width);
  return kept;
}

export function fitBody(lines: readonly string[]): string {
  return fitLines(
    lines.map((line) => fitLine(line)),
    BODY_LINES,
  ).join("\n");
}
