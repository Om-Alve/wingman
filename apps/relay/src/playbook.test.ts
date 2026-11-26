import { describe, expect, test } from "vitest";
import {
  formatPlaybookLine,
  lessonText,
  parsePlaybookLine,
  playbookLesson,
  shortDate,
} from "./playbook";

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

describe("playbookLesson", () => {
  const NOW = new Date("2026-11-26T09:00:00.000Z");

  test.each([
    [
      "Nov 26 (Tim Cook): Name the decider.",
      { text: "Name the decider. (Tim Cook)", atIso: "2026-11-26T00:00:00.000Z" },
    ],
    [
      "Dec 3 (Ada): Bring numbers.",
      { text: "Bring numbers. (Ada)", atIso: "2025-12-03T00:00:00.000Z" },
    ],
    ["Nov 26 (): Ask early.", { text: "Ask early.", atIso: "2026-11-26T00:00:00.000Z" }],
    ["  Lead with something you built. ", { text: "Lead with something you built.", atIso: null }],
  ])("%j", (line, lesson) => {
    expect(playbookLesson(line, NOW)).toEqual(lesson);
  });
});

describe("formatting a written line", () => {
  test("takes the local day written in a zoned time, not the UTC day", () => {
    expect(shortDate("2026-11-27T01:30:00+04:00")).toBe("Nov 27");
    expect(formatPlaybookLine("2026-11-26", "Tim Cook", "Ask early.")).toBe(
      "Nov 26 (Tim Cook): Ask early.",
    );
    expect(parsePlaybookLine(formatPlaybookLine("2026-01-05", "Ada", "Go."))).toEqual({
      month: 1,
      day: 5,
      about: "Ada",
      lesson: "Go.",
    });
  });
});
