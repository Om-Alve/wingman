import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";

const PASS_THRESHOLD = 14;
const ELENA = "Elena Volkova";
const ALEX = "Alex Chen";

// The last column says whether a BRIEF must carry a goal or must carry none.
const ROWS = [
  ["Elena from TonX", "BRIEF", [ELENA, "TonX"], "none"],
  ["Who is Alex Chen?", "BRIEF", [ALEX, "Sequoia"], "none"],
  ["the Sequoia partner", "BRIEF", [ALEX, "Sequoia"], "none"],
  ["look up the TonX ecosystem lead", "BRIEF", [ELENA, "TonX"], "none"],
  ["Alina from tonics", "BRIEF", [ELENA, "TonX"], "none"],
  ["Alex Chan", "BRIEF", [ALEX, "Sequoia"], "none"],
  ["Tim Cook from Apple", "BRIEF", ["Tim Cook", "Apple"], "none"],
  ["Satya Nadella", "BRIEF", ["Satya Nadella", ""], "none"],
  ["Follow up with Alex, send him the deck and book a call next week", "FOLLOW_UP", [ALEX]],
  ["Send Elena the G2 one-pager tomorrow", "FOLLOW_UP", [ELENA]],
  ["Tell Alex thanks for the advice", "FOLLOW_UP", [ALEX]],
  ["uh what time does the keynote start", "UNKNOWN", []],
  ["testing testing one two three", "UNKNOWN", []],
  ["Tim Cook from Apple, I want an internship", "BRIEF", ["Tim Cook", "Apple"], "goal"],
  ["Tim Cook, I'd like to pitch our seed round", "BRIEF", ["Tim Cook", ""], "goal"],
  ["Alina from tonics, I want a Demo Day slot", "BRIEF", [ELENA, "TonX"], "goal"],
  ["Alex Chan at Sequoia, help me pitch our seed round", "BRIEF", [ALEX, "Sequoia"], "goal"],
];

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`llm eval: config: ${problem}`);
  process.exit(2);
}
const { anthropic } = parsed.config;
if (anthropic === null) {
  console.error(
    "llm eval: ANTHROPIC_API_KEY is not set. Add it to the repository root .env, then rerun.",
  );
  process.exit(2);
}

function fellBack() {
  throw new Error("fell back to the rules");
}

const llm = createClaudeLlm({
  client: new Anthropic({
    apiKey: anthropic.apiKey,
    maxRetries: 0,
    ...(anthropic.baseUrl === null ? {} : { baseURL: anthropic.baseUrl }),
  }),
  model: anthropic.model,
  briefModel: anthropic.briefModel,
  fallback: {
    routeIntent: fellBack,
    planFollowUp: fellBack,
    writeBrief: fellBack,
  },
});

const knownPeople = FIXTURE_CONTACTS.map(({ name, company }) => ({ name, company }));

function peopleOf(intent) {
  switch (intent.kind) {
    case "BRIEF":
      return [intent.person, intent.company];
    case "FOLLOW_UP":
      return [intent.person];
    case "UNKNOWN":
      return [];
  }
}

async function timed(run) {
  const started = performance.now();
  try {
    return { value: await run(), ms: Math.round(performance.now() - started) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { error: reason, ms: Math.round(performance.now() - started) };
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1];
}

const list = (people) => (people.length === 0 ? "-" : people.join(" + "));

console.log(`llm eval: ${anthropic.model}, ${ROWS.length} utterances\n`);
const latencies = [];
let passed = 0;
for (const [transcript, expectedKind, expectedPeople, expectedGoal] of ROWS) {
  const result = await timed(() => llm.routeIntent({ transcript, knownPeople }));
  latencies.push(result.ms);
  const actualKind = result.error === undefined ? result.value.kind : "FALLBACK";
  const actualPeople = result.error === undefined ? peopleOf(result.value) : [];
  const goal = result.value?.kind === "BRIEF" ? result.value.goal : null;
  const goalOk =
    expectedGoal === undefined || (expectedGoal === "goal" ? goal !== "" : goal === "");
  const ok = actualKind === expectedKind && list(actualPeople) === list(expectedPeople) && goalOk;
  if (ok) passed++;
  console.log(
    [
      ok ? "PASS" : "FAIL",
      `${String(result.ms).padStart(5)} ms`,
      JSON.stringify(transcript).padEnd(70),
      `expected ${expectedKind.padEnd(10)} ${list(expectedPeople).padEnd(28)}`,
      `actual ${actualKind.padEnd(10)} ${list(actualPeople)}`,
      ...(goal === null ? [] : [`goal ${JSON.stringify(goal)}`]),
    ].join("  "),
  );
}

console.log(
  `\n${passed}/${ROWS.length} routing rows passed. ` +
    `Median ${median(latencies)} ms, p95 ${p95(latencies)} ms, worst ${Math.max(...latencies)} ms.`,
);
process.exit(passed >= PASS_THRESHOLD ? 0 : 1);
