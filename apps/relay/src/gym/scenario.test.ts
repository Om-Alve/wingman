import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SCENARIOS_FILE } from "./env";
import { QUICK_IDS, ScenarioSetSchema, splitOf, USE_CASES } from "./scenario";

const scenarios = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));

test("the set holds 72 generated scenarios and the owner's session, with unique ids", () => {
  expect(scenarios).toHaveLength(73);
  expect(new Set(scenarios.map((scenario) => scenario.id)).size).toBe(73);
  expect(scenarios.filter((scenario) => scenario.id === "owner-session-1")).toEqual([
    expect.objectContaining({ useCase: "internship_ask", split: "dev" }),
  ]);
});

test("every use case has four dev and two test scenarios besides the owner's session", () => {
  const generated = scenarios.filter((scenario) => scenario.id !== "owner-session-1");
  const counts = Object.fromEntries(
    USE_CASES.map((useCase) => {
      const mine = generated.filter((scenario) => scenario.useCase === useCase);
      return [
        useCase,
        [
          mine.filter((scenario) => scenario.split === "dev").length,
          mine.filter((scenario) => scenario.split === "test").length,
        ],
      ];
    }),
  );
  expect(counts).toEqual(Object.fromEntries(USE_CASES.map((useCase) => [useCase, [4, 2]])));
  expect(scenarios.filter((scenario) => scenario.split === "dev")).toHaveLength(49);
  expect(scenarios.filter((scenario) => scenario.split === "test")).toHaveLength(24);
});

test("the split follows the fixed rule on the id", () => {
  expect(scenarios.filter((scenario) => scenario.split !== splitOf(scenario.id))).toEqual([]);
  expect(splitOf("seed-pitch-3")).toBe("test");
  expect(splitOf("seed-pitch-6")).toBe("test");
  expect(splitOf("seed-pitch-4")).toBe("dev");
  expect(splitOf("owner-session-1")).toBe("dev");
});

test("the quick set is the first two dev scenarios of each of the twelve use cases", () => {
  expect(QUICK_IDS).toHaveLength(24);
  const quick = scenarios.filter((scenario) => QUICK_IDS.includes(scenario.id));
  expect(quick.map((scenario) => scenario.useCase)).toEqual(
    USE_CASES.flatMap((useCase) => [useCase, useCase]),
  );
  expect(quick.every((scenario) => scenario.split === "dev")).toBe(true);
});
