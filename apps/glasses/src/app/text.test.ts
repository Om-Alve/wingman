import { describe, expect, test } from "vitest";
import { fitBody, fitLine, fitLines, fitTail, LINE_CHARS, lensAscii, wrap } from "./text";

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
    ["an accented letter", "Jos\u00e9 P\u00e9rez", "Jose Perez"],
    ["an emoji", "Ship it \u{1F680}!", "Ship it !"],
    ["a CJK character", "Tim \u5e93\u514b", "Tim "],
    ["plain ASCII", 'Ask: "What do you need?" (2-3 min)', 'Ask: "What do you need?" (2-3 min)'],
  ])("%s", (_, text, ascii) => {
    expect(lensAscii(text)).toBe(ascii);
  });

  test("wrap measures the ASCII text", () => {
    expect(wrap("ab\u2026 cd", 5)).toEqual(["ab...", "cd"]);
  });
});

describe("fitLine", () => {
  test("keeps a line that fits", () => {
    expect(fitLine("Speak", 5)).toBe("Speak");
  });

  test("truncates a long line with an ellipsis inside the budget", () => {
    expect(fitLine("Recent talks", 10)).toBe("Recent...");
  });
});

describe("fitTail", () => {
  test.each([
    ["text that fits is kept whole", "So what are you", 20, "So what are you"],
    ["exactly the width is kept whole", "abcde fghij", 11, "abcde fghij"],
    ["a cut starts at the next whole word", "one two three four", 14, "...three four"],
    ["a cut that lands on a word start keeps that word", "one two three four", 13, "...three four"],
    ["a last word longer than the line is cut inside it", "a abcdefghijklmnop", 10, "...jklmnop"],
    [
      "spaces collapse and curly quotes become ASCII",
      "  they said “yes”   ",
      20,
      'they said "yes"',
    ],
  ])("%s", (_, text, max, tail) => {
    expect(fitTail(text, max)).toBe(tail);
    expect(fitTail(text, max).length).toBeLessThanOrEqual(max);
  });
});

describe("wrap", () => {
  test("breaks at spaces", () => {
    expect(wrap("Greet Elena to Alex about distributions", 12)).toEqual([
      "Greet Elena",
      "to Alex",
      "about",
      "distribution",
      "s",
    ]);
  });

  test("hard-breaks a word longer than the width and keeps filling after it", () => {
    expect(wrap("see abcdefghijklmnop now", 6)).toEqual(["see", "abcdef", "ghijkl", "mnop", "now"]);
  });

  test("keeps a line of exactly the width on one line", () => {
    expect(wrap("abcde fghij", 11)).toEqual(["abcde fghij"]);
    expect(wrap("abcde fghij", 10)).toEqual(["abcde", "fghij"]);
    expect(wrap("abcdefghij", 10)).toEqual(["abcdefghij"]);
  });

  test("collapses runs of spaces, tabs, and newlines", () => {
    expect(wrap("  one   two\t\tthree\n four  ", 9)).toEqual(["one two", "three", "four"]);
  });

  test("returns no lines for empty or blank text", () => {
    expect(wrap("")).toEqual([]);
    expect(wrap("   ")).toEqual([]);
  });

  test("defaults to the lens line budget", () => {
    const line = "word ".repeat(20).trim();
    expect(wrap(line).map((part) => part.length)).toEqual([54, 44]);
    expect(Math.max(...wrap("x".repeat(130)).map((part) => part.length))).toBe(LINE_CHARS);
  });
});

describe("fitLines", () => {
  test("returns lines that fit unchanged", () => {
    expect(fitLines(["one", "two"], 2)).toEqual(["one", "two"]);
    expect(fitLines([], 3)).toEqual([]);
  });

  test("cuts to the budget and marks the last kept line", () => {
    expect(fitLines(["one", "two", "three"], 2)).toEqual(["one", "two..."]);
  });

  test("keeps a full-width last line within the width", () => {
    expect(fitLines(["abcdefghij", "klm"], 1, 10)).toEqual(["abcdefg..."]);
  });

  test("cuts a full last line on a word boundary, never inside a word like failur...", () => {
    const recap = wrap(
      "Satya doubted a sample, and urged leading with failure data from outside teams.",
    );
    expect(recap).toEqual([
      "Satya doubted a sample, and urged leading with failure",
      "data from outside teams.",
    ]);
    expect(fitLines(recap, 1)).toEqual(["Satya doubted a sample, and urged leading with..."]);
    expect(fitLines(["Keep it short, leading with failure data", "now"], 1, 30)).toEqual([
      "Keep it short, leading with...",
    ]);
  });

  test("cuts a single word longer than the line inside it, because nothing else fits", () => {
    expect(fitLines(["abcdefghijklmnop", "more"], 1, 10)).toEqual(["abcdefg..."]);
  });

  test("a zero budget keeps nothing", () => {
    expect(fitLines(["one"], 0)).toEqual([]);
  });
});

describe("fitBody", () => {
  test("joins lines that fit the budget", () => {
    expect(fitBody(["one", "", "two"])).toBe("one\n\ntwo");
  });

  test("cuts at the line budget and marks the last kept line", () => {
    const lines = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`);
    expect(fitBody(lines)).toBe(
      ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7..."].join("\n"),
    );
  });
});
