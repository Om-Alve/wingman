// Simulator 0.9.5, full-width box: mixed-case text wraps after 66 characters and upper case
// after 56, so a line is budgeted for upper case.
export const LINE_CHARS = 56;
// Simulator 0.9.5: lines are 27 px apart, so the 192 px body box holds 7 lines without scrolling.
export const BODY_LINES = 7;

const ELLIPSIS = "...";

function withEllipsis(text: string, max: number): string {
  return `${text.slice(0, max - ELLIPSIS.length).trimEnd()}${ELLIPSIS}`;
}

export function fitLine(text: string, max = LINE_CHARS): string {
  return text.length <= max ? text : withEllipsis(text, max);
}

export function wrapWords(text: string, max = LINE_CHARS): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter((part) => part.length > 0)) {
    const joined = line.length === 0 ? word : `${line} ${word}`;
    if (joined.length <= max) {
      line = joined;
      continue;
    }
    if (line.length > 0) lines.push(line);
    line = fitLine(word, max);
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

export function fitBody(lines: readonly string[]): string {
  const fitted = lines.map((line) => fitLine(line));
  if (fitted.length <= BODY_LINES) return fitted.join("\n");
  const kept = fitted.slice(0, BODY_LINES);
  const last = kept.length - 1;
  kept[last] = withEllipsis(`${kept[last]} `, LINE_CHARS);
  return kept.join("\n");
}
