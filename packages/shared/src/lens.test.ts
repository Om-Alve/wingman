import { describe, expect, test } from "vitest";
import {
  fitsSlot,
  LENS_LINE_CHARS,
  lensAscii,
  lensCentred,
  lensWidth,
  lensWrap,
  wholeLine,
} from "./lens";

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

describe("lensCentred", () => {
  test("a line's width is the sum of what its characters take, which differs by character", () => {
    expect(lensWidth("")).toBe(0);
    expect(lensWidth("Wingman")).toBe(81);
    expect(lensWidth("WWWW")).toBeGreaterThan(2 * lensWidth("iiii"));
  });

  test("spaces in front put the line's middle within half a space of the box's middle", () => {
    for (const line of [
      "Wingman",
      "Hold speak  Tap live  2xTap exit",
      "i",
      "Offline. Reconnecting...",
    ]) {
      const centred = lensCentred(line, 576);
      expect(centred.trimStart()).toBe(line);
      const middle = lensWidth(centred) - lensWidth(line) / 2;
      expect(Math.abs(middle - 288)).toBeLessThanOrEqual(lensWidth(" ") / 2);
    }
  });

  test("a line as wide as the box or wider is left as it is, so centring never wraps it", () => {
    const full = "W".repeat(36);
    expect(lensWidth(full)).toBe(576);
    expect(lensCentred(full, 576)).toBe(full);
    expect(lensCentred(`${full}W`, 576)).toBe(`${full}W`);
    const nearly = `${"W".repeat(35)}a`;
    expect(lensWidth(nearly)).toBe(571);
    expect(lensWidth(lensCentred(nearly, 576))).toBe(576);
  });
});

describe("fitsSlot", () => {
  const two = "word ".repeat(22).trim();

  test("a slot holds its lines of the lens width", () => {
    expect(lensWrap(two)).toHaveLength(2);
    expect(fitsSlot(two, { mark: "", lines: 2 })).toBe(true);
    expect(fitsSlot(two, { mark: "", lines: 1 })).toBe(false);
    expect(fitsSlot("", { mark: "", lines: 0 })).toBe(true);
  });

  test("every line of the text is indented past the mark, so a mark leaves less room", () => {
    expect(fitsSlot(two, { mark: "- ", lines: 2 })).toBe(true);
    expect(fitsSlot(two, { mark: "Before: ", lines: 2 })).toBe(false);
    expect(lensWrap(two, LENS_LINE_CHARS - "Before: ".length)).toHaveLength(3);
  });
});

describe("wholeLine", () => {
  const within = (max: number) => (line: string) => line.length <= max;

  test("a line that fits is kept whole", () => {
    expect(wholeLine("  Runs ecosystem at TonX, the TON accelerator.  ", within(60))).toBe(
      "Runs ecosystem at TonX, the TON accelerator.",
    );
  });

  test("a line that does not fit is cut back to its last sentence that fits, which keeps its mark", () => {
    const line = "Hi Tim. Could I apply? I built StudyLoop, an app with 1,200 weekly users.";
    expect(wholeLine(line, within(40))).toBe("Hi Tim. Could I apply?");
    expect(wholeLine(line, within(21))).toBe("Hi Tim.");
    expect(wholeLine('She said "ship it." Then, much later, they shipped.', within(25))).toBe(
      'She said "ship it."',
    );
  });

  test("with no sentence that fits it is cut back to its last clause that fits, without the comma or semicolon", () => {
    const line = "You built StudyLoop; it has 1,200 weekly users, the traction he asks for";
    expect(wholeLine(line, within(60))).toBe("You built StudyLoop; it has 1,200 weekly users");
    expect(wholeLine(line, within(40))).toBe("You built StudyLoop");
  });

  test.each([
    ["a hyphen", "Leads security operations - a team of forty people in Dublin"],
    ["an en dash", "Leads security operations \u2013 a team of forty people in Dublin"],
    ["an em dash", "Leads security operations\u2014a team of forty people in Dublin"],
    ["a bar", "Leads security operations | Board member at three companies"],
    ["a bullet", "Leads security operations \u2022 Board member at three companies"],
  ])("%s set off from the words ends a clause", (_, line) => {
    expect(wholeLine(line, within(40))).toBe("Leads security operations");
  });

  test("a sentence that fits is kept before a longer clause that also fits", () => {
    expect(wholeLine("Hi Tim. I build agent tools, and I would like to intern.", within(30))).toBe(
      "Hi Tim.",
    );
  });

  test("a number, a hyphenated word, and a colon end nothing", () => {
    const fits = within(30);
    expect(wholeLine("Has 1,111 interns and 3.5 times the agent traffic of 2025", fits)).toBe("");
    expect(wholeLine("Hires AI-fluent early-career talent across every single team", fits)).toBe(
      "",
    );
    expect(wholeLine("On TBPN: betting on young talent and the Cloudflare OS plan", fits)).toBe("");
  });

  test("a line with no sentence or clause that fits is empty", () => {
    expect(wholeLine("word ".repeat(20), within(30))).toBe("");
    expect(wholeLine("A very long opening clause that runs on, then stops.", within(20))).toBe("");
  });

  test("it never adds an ellipsis, and never cuts back to one the writer left", () => {
    const fits = within(30);
    expect(wholeLine("Well... that is a long story about a very long quarter", fits)).toBe("");
    expect(wholeLine("Wait\u2026 that is a long story about a very long quarter", fits)).toBe("");
    for (const line of [
      "One sentence here. Another sentence follows it, with a clause; and one more - then the end.",
      "You write notes on speculative decoding, LLM inference work that fits an AI engineer",
      "word ".repeat(30),
    ]) {
      for (let max = 0; max <= line.length; max++) {
        const kept = wholeLine(line, within(max));
        expect(kept.length).toBeLessThanOrEqual(max);
        expect(line.trim().startsWith(kept)).toBe(true);
        expect(kept).not.toMatch(/(\.\.\.|[\s,;\u2026-])$/);
      }
    }
  });
});
