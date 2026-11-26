import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";
import {
  createFakeProfile,
  createFakeResearch,
  createFakeSocial,
  createResearchScript,
} from "../src/ports/research.ts";

const PERSON = { name: "Tim Cook", company: "Apple" };
const GOAL = "an internship";
const UID = "demo";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`brief eval: config: ${problem}`);
  process.exit(2);
}
const { anthropic } = parsed.config;
if (anthropic === null) {
  console.error(
    "brief eval: ANTHROPIC_API_KEY is not set. Add it to the repository root .env, then rerun.",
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

const script = createResearchScript();
const profile = createFakeProfile(script);
const research = createFakeResearch(script);
const social = createFakeSocial(script);
const today = new Date().toISOString().slice(0, 10);

const input = {
  person: PERSON.name,
  company: PERSON.company,
  goal: GOAL,
  today,
  profile: await profile.wearerProfile(UID),
  playbook: await profile.playbook(UID),
  record: null,
  personFinding: await research.person(PERSON),
  posts: await research.posts({ ...PERSON, sinceIso: `${today}T00:00:00.000Z` }),
  web: await research.web({ ...PERSON, goal: GOAL }),
  social: await social.recentPosts(PERSON),
};

function line(text) {
  return `  ${text}  (${text.length})`;
}

function page(title, lines) {
  console.log(`\n${title}`);
  for (const text of lines.length === 0 ? ["(empty)"] : lines) console.log(line(text));
}

console.log(
  `brief eval: ${anthropic.briefModel}, ${PERSON.name} at ${PERSON.company}, goal "${GOAL}"`,
);
const started = performance.now();
let brief;
try {
  brief = await llm.writeBrief(input);
} catch (error) {
  const ms = Math.round(performance.now() - started);
  console.error(
    `brief eval: ${error instanceof Error ? error.message : String(error)} after ${ms} ms`,
  );
  process.exit(1);
}
const ms = Math.round(performance.now() - started);

const { person } = brief;
page("Who", [
  `${person.name}${person.role === undefined ? "" : `, ${person.role}`}${person.company === "" ? "" : ` (${person.company})`}`,
  person.headline,
  ...brief.hooks.map((hook) => `${hook.text} [${hook.source}]`),
]);
page("Your angle", brief.angle);
page("Say this", [brief.opener, ...(brief.ask === "" ? [] : [brief.ask])]);
page("Watch out", [...brief.avoid, ...brief.lessons.map((lesson) => `Lesson: ${lesson}`)]);
if (brief.history.length > 0) page("History", brief.history);

console.log(`\nWritten in ${ms} ms.`);
