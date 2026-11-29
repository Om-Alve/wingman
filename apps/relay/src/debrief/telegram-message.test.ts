import type { Debrief } from "@wingman/shared";
import { describe, expect, test } from "vitest";
import { TIM_BRIEF } from "../testing";
import { debriefMessage } from "./telegram-message";

const FULL: Debrief = {
  conversationId: "c_1",
  outcome: "progress",
  recap: "Tim liked the demo and wants a pilot plan.",
  wentWell: ["Opened with his launch post", "Kept the demo short"],
  improve: ["Ask about budget earlier"],
  commitments: [
    { owner: "me", text: "Send the pilot plan by Friday" },
    { owner: "them", text: "Intro to the platform lead" },
    { owner: "me", text: "Share the latency numbers" },
  ],
  nextStep: "Book a follow-up call",
  lessons: ["Lead with the demo"],
};

const EMPTY: Debrief = {
  ...FULL,
  outcome: "unclear",
  recap: "",
  wentWell: [],
  improve: [],
  commitments: [],
  nextStep: "",
};

describe("debriefMessage", () => {
  test.each([
    {
      name: "every section",
      input: { debrief: FULL, brief: TIM_BRIEF, goal: "Get a pilot", minutes: 12.4 },
      expected: [
        "Tim Cook: progress, 12 min",
        "Goal: Get a pilot",
        "",
        "Tim liked the demo and wants a pilot plan.",
        "",
        "Went well",
        "- Opened with his launch post",
        "- Kept the demo short",
        "",
        "Do differently",
        "- Ask about budget earlier",
        "",
        "Follow-ups",
        "- Next: Book a follow-up call",
        "- Send the pilot plan by Friday",
        "- Share the latency numbers",
        "",
        "They promised",
        "- Intro to the platform lead",
      ].join("\n"),
    },
    {
      name: "no brief and no goal",
      input: {
        debrief: { ...FULL, wentWell: [], improve: [], nextStep: "", commitments: [] },
        brief: null,
        goal: "",
        minutes: 3,
      },
      expected: "Conversation: progress, 3 min\n\nTim liked the demo and wants a pilot plan.",
    },
    {
      name: "only their commitments",
      input: {
        debrief: { ...EMPTY, commitments: [{ owner: "them" as const, text: "Send the deck" }] },
        brief: null,
        goal: "",
        minutes: 0.2,
      },
      expected: "Conversation: unclear, 1 min\n\nThey promised\n- Send the deck",
    },
    {
      name: "everything empty",
      input: { debrief: EMPTY, brief: null, goal: "  ", minutes: 5 },
      expected: "Conversation: unclear, 5 min",
    },
  ])("$name", ({ input, expected }) => {
    expect(debriefMessage(input)).toBe(expected);
  });
});
