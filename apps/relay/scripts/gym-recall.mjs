// Rewrites every scenario's wearer profile as the wearer recalls it under pressure, without its
// exact figures, names, and dates, into gym/recall.json for the closed loop.
import { loadScenarios } from "../src/gym/cli.ts";
import { recallMain } from "../src/gym/fixtures.ts";

await recallMain(loadScenarios());
