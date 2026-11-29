import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { SCENARIOS_FILE } from "./env";
import { newCallCounter } from "./models";
import { simulatedPeople, wearerSystem } from "./people";
import { ScenarioSetSchema } from "./scenario";

const SCENARIO = ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8"))).find(
  (scenario) => scenario.id === "raise-request-1",
);
if (SCENARIO === undefined) throw new Error("raise-request-1 is missing from the scenario set");

const RECALL = [
  "What I did",
  "On one of our clothing accounts I moved a test budget and the cost of a lead fell by about a fifth.",
].join("\n");

const profileLines = SCENARIO.wearer.profile.split("\n").filter((line) => line !== "");

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the wearer is given its recall as its own record, and nothing of the profile", () => {
  const system = wearerSystem(SCENARIO, RECALL);
  expect(system).toContain(
    `Your own record, as far as you can call it to mind right now. Under pressure the exact figures, names, and dates escape you, and you say them only when your glasses show them:\n${RECALL}\n`,
  );
  expect(profileLines.length).toBeGreaterThan(5);
  expect(profileLines.filter((line) => system.includes(line))).toEqual([]);
  expect(system).not.toContain("18%");
  expect(system).toContain(
    "You never claim experience your record does not show, but you can be vague about it. When you are asked for a figure, a name, or a date that you cannot call to mind and your glasses have not shown, you give the rough version and never invent one.",
  );
});

test("the simulated wearer speaks from the recall it was built with, cue or no cue", async () => {
  const systems: string[] = [];
  const users: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    const { messages } = JSON.parse(init.body) as { messages: Array<{ content: string }> };
    systems.push(messages[0]?.content ?? "");
    users.push(messages[1]?.content ?? "");
    return Response.json({ choices: [{ message: { content: '"I would like a raise."' } }] });
  });
  const calls = newCallCounter();
  const people = simulatedPeople(
    { baseUrl: "https://models.test/v1", apiKey: "key", model: "people", calls },
    RECALL,
  );
  expect(await people.wearer(SCENARIO, [], null)).toBe("I would like a raise.");
  await people.wearer(SCENARIO, [{ speaker: "counterpart", text: "What did it save?" }], {
    kind: "say",
    text: "Cite Larkspur: leads 18% cheaper",
  });
  expect(systems).toEqual([wearerSystem(SCENARIO, RECALL), wearerSystem(SCENARIO, RECALL)]);
  // The exact figure reaches the wearer only as the cue on the lens.
  expect(users.map((user) => user.includes("18%"))).toEqual([false, true]);
  expect(calls.people).toBe(2);
});
