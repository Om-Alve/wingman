import { describe, expect, test } from "vitest";
import { fitBody, fitLine, wrapWords } from "./text";

describe("fitLine", () => {
  test("keeps a line that fits", () => {
    expect(fitLine("Speak", 5)).toBe("Speak");
  });

  test("truncates a long line with an ellipsis inside the budget", () => {
    expect(fitLine("Pending intros", 10)).toBe("Pending...");
  });
});

describe("wrapWords", () => {
  test("breaks at spaces and truncates a word longer than a line", () => {
    expect(wrapWords("Intro Elena to Alex about distributions", 12)).toEqual([
      "Intro Elena",
      "to Alex",
      "about",
      "distribut...",
    ]);
  });

  test("returns no lines for blank text", () => {
    expect(wrapWords("   ")).toEqual([]);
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
