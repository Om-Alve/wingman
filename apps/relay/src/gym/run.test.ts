import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SCENARIOS_FILE } from "./env";
import { goalFor } from "./run";
import { ScenarioSetSchema } from "./scenario";

const scenarios = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));

test("the coach gets the goal from the wearer's side, as the product would", () => {
  const goals = [
    "founder-recruiting-4",
    "partnership-ask-2",
    "unhappy-renewal-2",
    "owner-session-1",
  ].map((id) => {
    const scenario = scenarios.find((candidate) => candidate.id === id);
    return scenario === undefined ? null : goalFor(scenario);
  });
  expect(goals).toEqual([
    "get Elias to consider joining us as our first senior infrastructure engineer",
    "get Kellan's team to approve a 12-store, eight-week pilot starting in February",
    "secure Alderwick Routes' renewal for one year at the current annual price",
    "a summer 2027 internship on his team",
  ]);
  expect(scenarios.filter((scenario) => /^(?:you|your)\b/i.test(goalFor(scenario)))).toEqual([]);
});
