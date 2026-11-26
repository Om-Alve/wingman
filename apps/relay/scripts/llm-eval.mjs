import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { FIXTURE_CONTACTS } from "@backchannel/shared";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";

const PASS_THRESHOLD = 16;
const ELENA = "Elena Volkova";
const ALEX = "Alex Chen";

const ROWS = [
  ["Elena from TonX", "LOOKUP", [ELENA]],
  ["Who is Alex Chen?", "LOOKUP", [ALEX]],
  ["Check @alexchen", "LOOKUP", [ALEX]],
  ["the Sequoia partner", "LOOKUP", [ALEX]],
  ["look up the TonX ecosystem lead", "LOOKUP", [ELENA]],
  ["Alina from tonics", "LOOKUP", [ELENA]],
  ["Alex Chan", "LOOKUP", [ALEX]],
  ["Intro Elena to Alex about Even G2 distribution", "WARM_INTRO", [ELENA, ALEX]],
  ["Introduce Alex to Elena", "WARM_INTRO", [ALEX, ELENA]],
  ["intro Helena to Alex Chan about G2", "WARM_INTRO", [ELENA, ALEX]],
  ["connect Elena Volkoff with Alex Chin re the Dubai trip", "WARM_INTRO", [ELENA, ALEX]],
  ["Follow up with Alex, send him the deck and book a call next week", "FOLLOW_UP", [ALEX]],
  ["Send Elena the G2 one-pager tomorrow", "FOLLOW_UP", [ELENA]],
  ["uh what time does the keynote start", "UNKNOWN", []],
  ["testing testing one two three", "UNKNOWN", []],
  ["Tim Cook from Apple, I want an internship", "BRIEF", ["Tim Cook", "Apple"]],
  ["Tim Cook, I'd like to pitch our seed round", "BRIEF", ["Tim Cook", ""]],
  ["Alina from tonics, I want a Demo Day slot", "BRIEF", [ELENA, "TonX"]],
  ["Alex Chan at Sequoia, help me pitch our seed round", "BRIEF", [ALEX, "Sequoia"]],
  ["Tim Cook from Apple", "LOOKUP", ["Tim Cook from Apple"]],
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
    draftOptIn: fellBack,
    draftIntro: fellBack,
    planFollowUp: fellBack,
    writeBrief: fellBack,
  },
});

const knownPeople = FIXTURE_CONTACTS.map(({ name, company }) => ({ name, company }));

function peopleOf(intent) {
  switch (intent.kind) {
    case "BRIEF":
      return [intent.person, intent.company];
    case "LOOKUP":
      return [intent.query];
    case "WARM_INTRO":
      return [intent.personA, intent.personB];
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
for (const [transcript, expectedKind, expectedPeople] of ROWS) {
  const result = await timed(() => llm.routeIntent({ transcript, knownPeople }));
  latencies.push(result.ms);
  const actualKind = result.error === undefined ? result.value.kind : "FALLBACK";
  const actualPeople = result.error === undefined ? peopleOf(result.value) : [];
  const goal = result.value?.kind === "BRIEF" ? result.value.goal : null;
  const ok =
    actualKind === expectedKind && list(actualPeople) === list(expectedPeople) && goal !== "";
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

const [elena, alex] = ["elena-volkova", "alex-chen"].map((id) =>
  FIXTURE_CONTACTS.find((contact) => contact.id === id),
);
const draftInput = { personA: elena, personB: alex, context: "Even G2 distribution" };
const drafts = [
  ["draftOptIn", 140, () => llm.draftOptIn(draftInput)],
  ["draftIntro", 400, () => llm.draftIntro(draftInput)],
];
console.log("");
for (const [method, maxChars, run] of drafts) {
  const result = await timed(run);
  const ok = result.error === undefined && result.value.length <= maxChars;
  const text = result.error ?? `${JSON.stringify(result.value)} (${result.value.length} chars)`;
  console.log(`${ok ? "PASS" : "FAIL"}  ${String(result.ms).padStart(5)} ms  ${method}: ${text}`);
}

console.log(
  `\n${passed}/${ROWS.length} routing rows passed. ` +
    `Median ${median(latencies)} ms, p95 ${p95(latencies)} ms, worst ${Math.max(...latencies)} ms.`,
);
process.exit(passed >= PASS_THRESHOLD ? 0 : 1);
