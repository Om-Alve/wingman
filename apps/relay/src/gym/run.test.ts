import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import type { TurnDecision } from "../ports/decider";
import { planOf } from "./coach";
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

const decision = (
  speaker: "me" | "them",
  speakerProbability: number,
  needsLine: number,
  kind: TurnDecision["kind"] = "question",
  askMade = 0.9,
): TurnDecision => ({ speaker, speakerProbability, kind, needsLine, turnedAgainst: 0, askMade });

test("the plan is read back from the decider's answer and the side the coach announced", () => {
  expect(planOf("unknown", "me", decision("me", 0.95, 0.1), true)).toBe("wearer");
  expect(planOf("unknown", "them", decision("them", 0.95, 0.8), true)).toBe("line");
  expect(planOf("unknown", "them", decision("them", 0.95, 0.1), true)).toBe("quiet");
  expect(planOf("unknown", "them", decision("them", 0.95, 0.1, "closing", 0.1), true)).toBe("ask");
  expect(planOf("unknown", "them", decision("them", 0.95, 0.1, "closing", 0.1), false)).toBe(
    "quiet",
  );
  expect(planOf("them", "them", decision("me", 0.95, 0.1, "closing", 0.1), true)).toBe("ask");
  expect(planOf("unknown", "unknown", decision("them", 0.7, 0.3), true)).toBe("quiet_unsure");
  expect(planOf("unknown", "me", decision("them", 0.7, 0.3), true)).toBe("quiet_unsure");
  expect(planOf("unknown", "unknown", decision("them", 0.7, 0.6), true)).toBe("fallback");
  // A trusted voice that disagrees with a sure decider.
  expect(planOf("unknown", "them", decision("me", 0.95, 0.1), true)).toBe("quiet_unsure");
  expect(planOf("unknown", "me", decision("them", 0.95, 0.1), true)).toBe("quiet_unsure");
  expect(planOf("unknown", "unknown", decision("them", 0.95, 0.6), true)).toBe("fallback");
  expect(planOf("me", "me", null, true)).toBe("wearer");
  expect(planOf("unknown", "unknown", null, true)).toBe("fallback");
});
