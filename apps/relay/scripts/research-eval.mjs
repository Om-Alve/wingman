import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createExaResearch } from "../src/ports/research-exa.ts";

const DEFAULT_PEOPLE = [
  "Satya Nadella, Microsoft, pitch a developer tool for agents",
  "Tim Cook, Apple, get an internship",
  "Om Alve, TurboML, talk about speculative decoding",
];
const POSTS_WINDOW_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`research eval: config: ${problem}`);
  process.exit(2);
}
const { exa } = parsed.config;
if (exa === null) {
  console.error(
    "research eval: EXA_API_KEY is not set. Add it to the repository root .env, then rerun.",
  );
  process.exit(2);
}

let lastCall = { returned: 0 };
let spentDollars = 0;
let calls = 0;

async function countingFetch(url, init) {
  const response = await fetch(url, init);
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  lastCall = { returned: Array.isArray(body?.results) ? body.results.length : 0 };
  calls += 1;
  if (typeof body?.costDollars?.total === "number") spentDollars += body.costDollars.total;
  return response;
}

const research = createExaResearch({
  apiKey: exa.apiKey,
  fetchImpl: countingFetch,
  now: () => new Date(),
});

function parsePerson(arg) {
  const [name = "", company = "", ...goal] = arg.split(",").map((part) => part.trim());
  return { name, company, goal: goal.join(", ") };
}

function preview(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= 100 ? flat : `${flat.slice(0, 100)}...`;
}

async function timed(method, run) {
  const started = performance.now();
  try {
    const found = await run();
    const ms = Math.round(performance.now() - started);
    const survivors = found === null ? [] : Array.isArray(found) ? found : [found.finding];
    console.log(
      `  ${method}: ${ms} ms, Exa returned ${lastCall.returned}, kept ${survivors.length}`,
    );
    if (found !== null && !Array.isArray(found)) console.log(`    headline: ${found.headline}`);
    for (const finding of survivors) {
      console.log(`    [${finding.label}] ${finding.url}`);
      console.log(`      ${preview(finding.text)}`);
    }
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    console.log(
      `  ${method}: failed after ${ms} ms: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const people = (args.length > 0 ? args : DEFAULT_PEOPLE).map(parsePerson);
const sinceIso = new Date(Date.now() - POSTS_WINDOW_DAYS * DAY_MS).toISOString();

for (const { name, company, goal } of people) {
  console.log(
    `\n${name}${company === "" ? "" : `, ${company}`}${goal === "" ? "" : ` (goal: ${goal})`}`,
  );
  await timed("person", () => research.person({ name, company }));
  await timed("posts", () => research.posts({ name, company, sinceIso }));
  await timed("web", () => research.web({ name, company, goal }));
}

console.log(`\n${calls} Exa calls, $${spentDollars.toFixed(3)} as reported by Exa.`);
