import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { SCENARIOS_FILE } from "./env";
import {
  buildRecall,
  numbersIn,
  RECALL_SYSTEM,
  recallFor,
  recallMessage,
  recallProblem,
} from "./recall";
import { type Scenario, ScenarioSetSchema } from "./scenario";

const SCENARIOS = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));

function scenarioWith(profile: string): Scenario {
  const [scenario] = SCENARIOS;
  if (scenario === undefined) throw new Error("the scenario set is empty");
  return { ...scenario, id: "raise-request-9", wearer: { ...scenario.wearer, profile } };
}

const PROFILE = [
  "Projects",
  "For the Larkspur account I cut cost per lead 18% over 6 weeks in 2025.",
  "The 1,280 leads cost 4.5 euros each, and our B2B list grew.",
].join("\n");

const VAGUE = [
  "Projects",
  "For one of our clothing accounts I cut cost per lead by about a fifth over a few weeks last year.",
  "The thousand or so leads cost a few euros each, and our B2B list grew.",
].join("\n");

// Hands out the given rewrites in order and keeps what it was asked.
function writer(rewrites: string[]) {
  const asked: Array<{ system: string; user: string }> = [];
  return {
    asked,
    write: async (system: string, user: string) => {
      asked.push({ system, user });
      return rewrites.shift() ?? "";
    },
  };
}

test("a number is a run of digits with points or commas inside it, and a digit in a word is not one", () => {
  expect(numbersIn(PROFILE)).toEqual(["18", "6", "2025", "1,280", "4.5"]);
  expect(
    numbersIn("It ended in 2025. Then 3, 4 and 12,000-square-meter halls, 5Ks, the 1980s."),
  ).toEqual(["2025", "3", "4", "12,000", "5", "1980"]);
  expect(numbersIn("B2B on v1.2 and Q3")).toEqual([]);
});

test("a rewrite that repeats a number of the profile is rejected, whatever is written around it", () => {
  expect(recallProblem(PROFILE, VAGUE)).toBeNull();
  const kept = (text: string) => recallProblem(PROFILE, `${VAGUE}\n${text}`);
  expect(kept("It fell 18 percent.")).toBe("repeated these numbers from the profile: 18");
  expect(kept("Around 1,280 leads in 2025, then 1,280 more.")).toBe(
    "repeated these numbers from the profile: 1,280, 2025",
  );
  expect(kept("Each cost 4.5.")).toBe("repeated these numbers from the profile: 4.5");
  expect(kept("It took 6wks.")).toBe("repeated these numbers from the profile: 6");
});

test("a profile number inside a longer, different number is no repeat, and neither is one spelled in words", () => {
  const kept = (text: string) => recallProblem(PROFILE, `${VAGUE}\n${text}`);
  // 18 and 6 are in 2018, 1,186, 618, and 6.2; 4.5 and 2025 are in 14.5 and 12025.
  expect(kept("About 1,186 leads since 2018, at 618 or 6.2 or 14.5 of 12025.")).toBeNull();
  // 1 and 280 are not the profile's 1,280, and 4 and 5 are not its 4.5.
  expect(kept("Between 4 and 5 euros, 1 in 280.")).toBeNull();
  expect(kept("It fell eighteen percent over six weeks.")).toBeNull();
});

test("a rewrite that is empty or under half the profile's length is rejected", () => {
  expect(recallProblem(PROFILE, "")).toBe("was empty");
  const half = Math.ceil(PROFILE.length / 2);
  expect(recallProblem(PROFILE, "a".repeat(half - 1))).toBe(
    "was shorter than half the profile, so it left out what the profile holds",
  );
  expect(recallProblem(PROFILE, "a".repeat(half))).toBeNull();
});

test("the builder asks for the profile rewritten, and writes again when a rewrite repeats a number", async () => {
  const scenario = scenarioWith(PROFILE);
  const { asked, write } = writer([`${VAGUE}\nIt fell 18% in 2025.`, `  ${VAGUE}\n`]);
  expect(await buildRecall(scenario, write)).toEqual({
    scenarioId: "raise-request-9",
    recall: VAGUE,
    attempts: 2,
  });
  expect(asked.map((ask) => ask.system)).toEqual([RECALL_SYSTEM, RECALL_SYSTEM]);
  expect(asked[0]?.user).toBe(recallMessage(scenario, null));
  expect(asked[0]?.user.split("\n").slice(0, 2)).toEqual([
    `The person: ${scenario.wearer.name}.`,
    `They are talking to: ${scenario.counterpart.name}, ${scenario.counterpart.role} at ${scenario.counterpart.company}.`,
  ]);
  expect(asked[0]?.user.endsWith(`Their profile:\n${PROFILE}`)).toBe(true);
  expect(asked[1]?.user).toBe(
    `${asked[0]?.user}\n\nYour last rewrite repeated these numbers from the profile: 18, 2025. Write it again.`,
  );
});

test("the builder keeps a first rewrite that passes and asks once", async () => {
  const { asked, write } = writer([VAGUE, VAGUE]);
  expect((await buildRecall(scenarioWith(PROFILE), write)).attempts).toBe(1);
  expect(asked).toHaveLength(1);
});

test("the builder gives up after three rewrites and names the scenario", async () => {
  const { asked, write } = writer(["", "Projects", `${VAGUE} 18`, VAGUE]);
  await expect(buildRecall(scenarioWith(PROFILE), write)).rejects.toThrow(
    "no recall for raise-request-9 after 3 attempts: the last rewrite repeated these numbers from the profile: 18",
  );
  expect(asked).toHaveLength(3);
  expect(asked[1]?.user.endsWith("Your last rewrite was empty. Write it again.")).toBe(true);
});

test("the wearer gets its scenario's recall, and a scenario with none stops with the command to run", () => {
  const scenario = scenarioWith(PROFILE);
  expect(recallFor(scenario, new Map([["raise-request-9", VAGUE]]))).toBe(VAGUE);
  expect(() => recallFor(scenario, new Map([["raise-request-1", VAGUE]]))).toThrow(
    "no recall for raise-request-9; run gym:recall",
  );
});
