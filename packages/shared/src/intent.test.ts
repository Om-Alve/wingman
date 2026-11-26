import { expect, test } from "vitest";
import { IntentSchema } from "./index";

test("BRIEF trims fields and allows an empty company and goal", () => {
  expect(
    IntentSchema.parse({ kind: "BRIEF", person: " Tim Cook ", company: "", goal: " " }),
  ).toEqual({ kind: "BRIEF", person: "Tim Cook", company: "", goal: "" });
});

test("BRIEF keeps a named company and goal", () => {
  const intent = { kind: "BRIEF", person: "Tim Cook", company: "Apple", goal: "an internship" };
  expect(IntentSchema.parse(intent)).toEqual(intent);
});

test("BRIEF rejects an empty person or a missing goal", () => {
  expect(
    IntentSchema.safeParse({ kind: "BRIEF", person: "  ", company: "Apple", goal: "x" }).success,
  ).toBe(false);
  expect(IntentSchema.safeParse({ kind: "BRIEF", person: "Tim Cook", company: "" }).success).toBe(
    false,
  );
});

test("only BRIEF, FOLLOW_UP, and UNKNOWN are intents", () => {
  expect(IntentSchema.options.map((option) => option.shape.kind.value)).toEqual([
    "BRIEF",
    "FOLLOW_UP",
    "UNKNOWN",
  ]);
});
