// Builds a real brief with prepared answers for each dev scenario into gym/briefs-dev.json.
import { loadScenarios } from "../src/gym/cli.ts";
import { briefsMain } from "../src/gym/fixtures.ts";

const silenced = console.log;
console.log = (...args) => {
  if (typeof args[0] === "string" && args[0].startsWith("[relay]")) return;
  silenced(...args);
};

await briefsMain(loadScenarios());
