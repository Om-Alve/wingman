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

function printIfAsked(brief) {
  const items = brief.ifAsked ?? [];
  console.log(`\nIf asked (${items.length})`);
  for (const { question, answer } of items) {
    console.log(line(`Q: ${question}`));
    console.log(line(`A: ${answer}`));
  }
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function liveServices() {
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
  return { db, services };
}

// One brief through the relay's own brief service. Total runs from the request to the brief;
// writing runs from the writing step to the brief.
async function timedBrief(services, { person, company, goal }, log) {
  const started = performance.now();
  const elapsed = () => String(Math.round(performance.now() - started)).padStart(6);
  let brief = null;
  let writingFrom = null;
  const emit = (message) => {
    if (message.type === "research_progress" && message.step === "writing") {
      writingFrom ??= performance.now();
    }
    if (message.type === "research_progress") {
      log(
        `${elapsed()} ms  ${message.step.padEnd(8)} ${message.status.padEnd(7)} ${message.detail}`,
      );
    } else if (message.type === "brief") {
      brief = message.brief;
    }
  };
  await services.briefs.run(
    UID,
    { kind: "BRIEF", person, company, goal },
    emit,
    new AbortController().signal,
  );
  const total = Math.round(performance.now() - started);
  const writing = writingFrom === null ? null : Math.round(performance.now() - writingFrom);
  if (brief === null) throw new Error("no brief arrived");
  return { brief, total, writing };
}

// Runs the relay's own brief service with whatever live adapters the .env enables.
async function liveBrief([person = "", company = "", goal = ""]) {
  if (person.trim() === "") {
    console.error(
      'brief eval: usage: eval:brief -- --live [--provider claude|openai] "<person>" "<company>" "<goal>"',
    );
    process.exit(2);
  }
  const { db, services } = liveServices();
  console.log(`${person}${company === "" ? "" : ` at ${company}`}, goal "${goal}"\n`);
  let result;
  try {
    result = await timedBrief(services, { person, company, goal }, console.log);
  } catch (error) {
    console.error(`brief eval: ${errorText(error)}`);
    process.exit(1);
  } finally {
    db.close();
  }
  const { brief, total, writing } = result;
  printBrief(brief);
  printIfAsked(brief);
  console.log("\nSources");
  for (const source of brief.sources) console.log(`  ${source.title}\n    ${source.url}`);
  console.log(`\nCoverage: ${brief.coverage}`);
  console.log(`Total: ${total} ms. Writing: ${writing ?? "?"} ms.`);
}

// The people the brief walks use, and public figures to make five, one of them with no goal.
const PANEL = [
  { person: "Satya Nadella", company: "Microsoft", goal: "pitch a developer tool for agents" },
  { person: "Tim Cook", company: "Apple", goal: "an internship" },
  { person: "Jensen Huang", company: "NVIDIA", goal: "a job on the inference team" },
  { person: "Andrej Karpathy", company: "Eureka Labs", goal: "feedback on smolGPT" },
  { person: "Patrick Collison", company: "Stripe", goal: "" },
];

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// Every panel person `runs` times, round by round. With `ab`, each person also gets a brief with
// no prepared answers in the same round, in alternating order, which is the brief as it was
// before them; the two arms then share the endpoint's speed at that moment.
async function panelBriefs(runs, ab) {
  const { db, services } = liveServices();
  const warnings = [];
  const warn = console.warn;
  console.warn = (...parts) => {
    warnings.push(parts.join(" "));
    warn(...parts);
  };
  // When each writing call finished, and how many items the model wrote before the brief
  // service checked them.
  const { llm } = services;
  const { writeBrief, prepareAnswers } = llm;
  let current = null;
  llm.writeBrief = async (input) => {
    const run = current;
    const draft = await writeBrief(input);
    run.briefAt = performance.now();
    return draft;
  };
  llm.prepareAnswers = async (input) => {
    const run = current;
    if (run.arm === "without") return [];
    const items = await prepareAnswers(input);
    run.answersAt = performance.now();
    run.written = items.length;
    return items;
  };
  const arms = ab ? ["without", "with"] : ["with"];
  const results = [];
  try {
    for (let round = 1; round <= runs; round++) {
      for (const who of PANEL) {
        for (const arm of round % 2 === 0 ? [...arms].reverse() : arms) {
          const run = { arm, who, round, briefAt: 0, answersAt: null, written: 0 };
          current = run;
          const before = warnings.length;
          const result = await timedBrief(services, who, () => {});
          const answers =
            arm === "without"
              ? "off"
              : run.answersAt === null
                ? "late"
                : `${Math.round(run.answersAt - run.briefAt)} ms after the brief`;
          Object.assign(run, result, { answers, warnings: warnings.slice(before) });
          results.push(run);
          console.log(
            `round ${round}  ${who.person.padEnd(17)} ${arm.padEnd(7)} total ${String(result.total).padStart(6)} ms  writing ${String(result.writing).padStart(6)} ms  answers ${answers}  ifAsked ${(result.brief.ifAsked ?? []).length} of ${run.written}${warnings.length > before ? "  WARNED" : ""}`,
          );
        }
      }
    }
  } finally {
    console.warn = warn;
    db.close();
  }
  const ms = (runsFor, key) => median(runsFor.map((run) => run[key]));
  for (const who of PANEL) {
    for (const arm of arms) {
      const runsFor = results.filter((run) => run.who === who && run.arm === arm);
      console.log(
        `\n=== ${who.person}, ${who.company}, goal "${who.goal}", ${arm} prepared answers: median total ${ms(runsFor, "total")} ms, median writing ${ms(runsFor, "writing")} ms`,
      );
      for (const run of runsFor) {
        console.log(
          `\n--- round ${run.round}: total ${run.total} ms, writing ${run.writing} ms, answers ${run.answers}`,
        );
        for (const warning of run.warnings) console.log(`  warning: ${warning}`);
        printBrief(run.brief);
        printIfAsked(run.brief);
      }
    }
  }
  for (const arm of arms) {
    const runsFor = results.filter((run) => run.arm === arm);
    const late = runsFor.filter((run) => run.answers === "late").length;
    console.log(
      `\nPanel, ${arm} prepared answers: ${runsFor.length} briefs, median total ${ms(runsFor, "total")} ms, median writing ${ms(runsFor, "writing")} ms, ${late} with answers too late`,
    );
  }
  console.log(`${warnings.length} warnings`);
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
  let ifAsked;
  try {
    [brief, ifAsked] = await Promise.all([llm.writeBrief(input), llm.prepareAnswers(input)]);
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    console.error(`brief eval: ${errorText(error)} after ${ms} ms`);
    process.exit(1);
  }
  const ms = Math.round(performance.now() - started);
  printBrief(brief);
  printIfAsked({ ifAsked });
  console.log(`\nWritten in ${ms} ms.`);
}

if (args[0] === "--live") {
  await liveBrief(args.slice(1));
} else if (args[0] === "--panel") {
  await panelBriefs(Number(args[1] ?? "3"), args.includes("--ab"));
  process.exit(0);
} else {
  await fixtureBrief();
}
