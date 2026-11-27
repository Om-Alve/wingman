// Freezes the conversations of a finished run, where the simulated wearer ignored the coach,
// into gym/frozen-dev.json for replay, with the judge's need labels.
import { loadScenarios } from "../src/gym/cli.ts";
import { freezeMain } from "../src/gym/fixtures.ts";

await freezeMain(process.argv.slice(2), loadScenarios());
