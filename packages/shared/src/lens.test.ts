import { describe, expect, test } from "vitest";
import { LENS_LINE_CHARS, lensAscii, lensWrap } from "./lens";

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

test("lensWrap measures the ASCII text the lens draws", () => {
  expect(lensWrap("ab\u2026 cd", 5)).toEqual(["ab...", "cd"]);
});

describe("lensWrap", () => {
  test("breaks at spaces", () => {
    expect(lensWrap("Greet Elena to Alex about distributions", 12)).toEqual([
      "Greet Elena",
      "to Alex",
      "about",
      "distribution",
      "s",
    ]);
  });

  test("hard-breaks a word longer than the width and keeps filling after it", () => {
    expect(lensWrap("see abcdefghijklmnop now", 6)).toEqual([
      "see",
      "abcdef",
      "ghijkl",
      "mnop",
      "now",
    ]);
  });

  test("keeps a line of exactly the width on one line", () => {
    expect(lensWrap("abcde fghij", 11)).toEqual(["abcde fghij"]);
    expect(lensWrap("abcde fghij", 10)).toEqual(["abcde", "fghij"]);
    expect(lensWrap("abcdefghij", 10)).toEqual(["abcdefghij"]);
  });

  test("collapses runs of spaces, tabs, and newlines", () => {
    expect(lensWrap("  one   two\t\tthree\n four  ", 9)).toEqual(["one two", "three", "four"]);
  });

  test("returns no lines for empty or blank text", () => {
    expect(lensWrap("")).toEqual([]);
    expect(lensWrap("   ")).toEqual([]);
  });

  test("defaults to the lens line budget", () => {
    const line = "word ".repeat(20).trim();
    expect(lensWrap(line).map((part) => part.length)).toEqual([54, 44]);
    expect(Math.max(...lensWrap("x".repeat(130)).map((part) => part.length))).toBe(LENS_LINE_CHARS);
  });

  test.each([
    ["", 0],
    ["Fair question. What would you need to see from me first?", 1],
    ["I have weekly users, not retention yet. Which number would you want to see?", 2],
    [
      "I would rather show you than tell you. My interpretability notes cover speculative decoding methods.",
      3,
    ],
    ["x".repeat(57), 2],
  ])("%j needs %i lines of 56", (text, lines) => {
    expect(lensWrap(text)).toHaveLength(lines);
  });
});
