import { describe, expect, test } from "vitest";
import { lessonText, parsePlaybookLine } from "./playbook";

describe("playbook lines", () => {
  test("a line the debrief wrote splits into its date, subject, and lesson", () => {
    expect(parsePlaybookLine("Nov 26 (Satya Nadella): Lead with the demo.")).toEqual({
      month: 11,
      day: 26,
      about: "Satya Nadella",
      lesson: "Lead with the demo.",
    });
    expect(lessonText(" Nov 26 (Satya Nadella): Lead with the demo. ")).toBe("Lead with the demo.");
  });

  test.each([
    "Lead with something you built.",
    "Nov 26: Lead with the demo.",
    "Foo 26 (Satya): Lead.",
    "Nov 32 (Satya): Lead.",
  ])("%s is a hand-written line", (line) => {
    expect(parsePlaybookLine(line)).toBeNull();
    expect(lessonText(line)).toBe(line);
  });
});
