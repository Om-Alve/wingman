import { describe, expect, test } from "vitest";
import { lensAscii } from "./lens";

describe("lensAscii", () => {
  test.each([
    ["curly double quotes", "\u201cHi\u201d", '"Hi"'],
    ["curly single quotes and an apostrophe", "\u2018we\u2019re\u2019", "'we're'"],
    ["low quotes", "\u201eja\u201c \u201aja\u2018", "\"ja\" 'ja'"],
    ["an em dash", "users \u2014 not downloads", "users - not downloads"],
    ["an en dash", "9\u201310", "9-10"],
    ["a minus sign", "\u22125%", "-5%"],
    ["an ellipsis character", "wait\u2026", "wait..."],
    ["a non-breaking space", "1,200\u00a0users", "1,200 users"],
    ["a narrow non-breaking space", "10\u202fam", "10 am"],
    ["a newline and a tab", "one\ntwo\tthree", "one two three"],
    ["an em dash with no spaces", "did\u2014I'd", "did - I'd"],
    ["an accented letter", "Jos\u00e9 P\u00e9rez", "Jose Perez"],
    ["an emoji", "Ship it \u{1F680}!", "Ship it !"],
    ["a CJK character", "Tim \u5e93\u514b", "Tim "],
    ["plain ASCII", 'Ask: "What do you need?" (2-3 min)', 'Ask: "What do you need?" (2-3 min)'],
  ])("%s", (_, text, ascii) => {
    expect(lensAscii(text)).toBe(ascii);
  });
});
