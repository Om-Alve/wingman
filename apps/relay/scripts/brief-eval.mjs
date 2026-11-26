import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { openDatabase } from "../src/db/database.ts";
import { cryptoRandom } from "../src/pairing/pairing.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";
import {
  createFakeProfile,
  createFakeResearch,
  createFakeSocial,
  createResearchScript,
} from "../src/ports/research.ts";
import { createServices } from "../src/services.ts";

const PERSON = { name: "Tim Cook", company: "Apple" };
const GOAL = "an internship";
const UID = "demo";

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const argv = process.argv.slice(2).filter((arg) => arg !== "--");
// --provider claude|openai picks the brief writer for this run, as LLM_BRIEF_PROVIDER would.
const providerAt = argv.indexOf("--provider");
const args =
  providerAt < 0
    ? argv
    : argv.filter((_, index) => index !== providerAt && index !== providerAt + 1);
if (providerAt >= 0) process.env.LLM_BRIEF_PROVIDER = argv[providerAt + 1] ?? "";

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`brief eval: config: ${problem}`);
  process.exit(2);
}
const { config } = parsed;
const { anthropic } = config;
if (anthropic === null) {
  console.error(
    "brief eval: ANTHROPIC_API_KEY is not set. Add it to the repository root .env, then rerun.",
  );
  process.exit(2);
}

function line(text) {
  return `  ${text}  (${text.length})`;
}

function page(title, lines) {
  console.log(`\n${title}`);
  for (const text of lines.length === 0 ? ["(empty)"] : lines) console.log(line(text));
}

function printBrief(brief) {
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
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// Runs the relay's own brief service with whatever live adapters the .env enables.
async function liveBrief([person = "", company = "", goal = ""]) {
  if (person.trim() === "") {
    console.error(
      'brief eval: usage: eval:brief -- --live [--provider claude|openai] "<person>" "<company>" "<goal>"',
    );
    process.exit(2);
  }
  const db = openDatabase(":memory:");
  const services = createServices(
    db,
    { now: () => new Date(), newId: randomUUID, ...cryptoRandom },
    { ...config, telegram: null, deepgram: null },
  );
  const { profile, research, social, llm } = services.adapterModes;
  console.log(
    `brief eval (live): profile ${profile}, research ${research}, social ${social}, llm ${llm}, brief writer ${services.briefModel}`,
  );
  console.log(`${person}${company === "" ? "" : ` at ${company}`}, goal "${goal}"\n`);

  const started = performance.now();
  const elapsed = () => String(Math.round(performance.now() - started)).padStart(6);
  let brief = null;
  let writingFrom = null;
  const emit = (message) => {
    if (message.type === "research_progress" && message.step === "writing") {
      writingFrom ??= performance.now();
    }
    if (message.type === "research_progress") {
      console.log(
        `${elapsed()} ms  ${message.step.padEnd(8)} ${message.status.padEnd(7)} ${message.detail}`,
      );
    } else if (message.type === "brief") {
      brief = message.brief;
    }
  };
  try {
    await services.briefs.run(
      UID,
      { kind: "BRIEF", person, company, goal },
      emit,
      new AbortController().signal,
    );
  } catch (error) {
    console.error(`brief eval: ${errorText(error)} after ${elapsed().trim()} ms`);
    process.exit(1);
  } finally {
    db.close();
  }
  const total = Math.round(performance.now() - started);
  const writing = writingFrom === null ? null : Math.round(performance.now() - writingFrom);
  if (brief === null) {
    console.error("brief eval: no brief arrived");
    process.exit(1);
  }
  printBrief(brief);
  console.log("\nSources");
  for (const source of brief.sources) console.log(`  ${source.title}\n    ${source.url}`);
  console.log(`\nCoverage: ${brief.coverage}`);
  console.log(`Total: ${total} ms. Writing: ${writing ?? "?"} ms.`);
}

function fellBack() {
  throw new Error("fell back to the rules");
}

async function fixtureBrief() {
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

  console.log(
    `brief eval: ${anthropic.briefModel}, ${PERSON.name} at ${PERSON.company}, goal "${GOAL}"`,
  );
  const started = performance.now();
  let brief;
  try {
    brief = await llm.writeBrief(input);
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    console.error(`brief eval: ${errorText(error)} after ${ms} ms`);
    process.exit(1);
  }
  const ms = Math.round(performance.now() - started);
  printBrief(brief);
  console.log(`\nWritten in ${ms} ms.`);
}

if (args[0] === "--live") {
  await liveBrief(args.slice(1));
} else {
  await fixtureBrief();
}
