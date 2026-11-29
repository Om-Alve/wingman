import { LENS_BODY_LINES, LENS_LINE_CHARS, lensAscii } from "@backchannel/shared";

const ELLIPSIS = "...";

// Cuts after the last whole word that fits beside the ellipsis, so a word is never cut in half.
// Only a single word longer than the line is cut inside it.
function withEllipsis(text: string, max: number): string {
  const room = max - ELLIPSIS.length;
  const flat = text.trimEnd();
  const space = flat.length <= room ? flat.length : flat.lastIndexOf(" ", room);
  const kept = space > 0 ? flat.slice(0, space).replace(/[\s,;:-]+$/, "") : "";
  return `${kept === "" ? flat.slice(0, room) : kept}${ELLIPSIS}`;
}

export function fitLine(text: string, max = LENS_LINE_CHARS): string {
  return text.length <= max ? text : withEllipsis(text, max);
}

// Keeps the end of the text from its first whole word that fits after the ellipsis, so the
// newest words stay in view. Only a last word longer than the line is cut inside it.
export function fitTail(text: string, max = LENS_LINE_CHARS): string {
  const flat = lensAscii(text).trim().replace(/ +/g, " ");
  if (flat.length <= max) return flat;
  const start = flat.length - (max - ELLIPSIS.length);
  const boundary = flat[start - 1] === " " ? start : flat.indexOf(" ", start) + 1;
  return `${ELLIPSIS}${flat.slice(boundary > 0 ? boundary : start)}`;
}

export function fitLines(
  lines: readonly string[],
  maxLines: number,
  width = LENS_LINE_CHARS,
): string[] {
  if (lines.length <= maxLines) return [...lines];
  const kept = lines.slice(0, Math.max(0, maxLines));
  const last = kept.length - 1;
  if (last >= 0) kept[last] = withEllipsis(`${kept[last]} `, width);
  return kept;
}

export function fitBody(lines: readonly string[]): string {
  return fitLines(
    lines.map((line) => fitLine(line)),
    LENS_BODY_LINES,
  ).join("\n");
}
