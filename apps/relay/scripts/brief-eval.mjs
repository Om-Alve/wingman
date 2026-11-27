import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import Anthropic from "@anthropic-ai/sdk";
import { keepIfAsked } from "../src/briefs/draft.ts";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { openDatabase } from "../src/db/database.ts";
import { cryptoRandom } from "../src/pairing/pairing.ts";
import { createKeptAliveFetch } from "../src/ports/fetch.ts";
import { createDecisionGrounding, GROUNDING_THRESHOLD } from "../src/ports/grounding.ts";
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

// One brief through the relay's own brief service. Total runs from the request to the first
// brief message; writing runs from the writing step to it; answers runs from the request to the
// same brief sent again with its prepared answers, or is null when that never came.
async function timedBrief(services, { person, company, goal }, log) {
  const started = performance.now();
  const sinceStart = () => Math.round(performance.now() - started);
  let first = null;
  let brief = null;
  let total = null;
  let writing = null;
  let answers = null;
  let writingFrom = null;
  const emit = (message) => {
    if (message.type === "research_progress" && message.step === "writing") {
      writingFrom ??= performance.now();
    }
    if (message.type === "research_progress") {
      log(
        `${String(sinceStart()).padStart(6)} ms  ${message.step.padEnd(8)} ${message.status.padEnd(7)} ${message.detail}`,
      );
    } else if (message.type === "brief") {
      if (first === null) {
        first = message.brief;
        total = sinceStart();
        writing = writingFrom === null ? null : Math.round(performance.now() - writingFrom);
      } else {
        answers = sinceStart();
        log(`${String(answers).padStart(6)} ms  brief sent again with its prepared answers`);
      }
      brief = message.brief;
    }
  };
  await services.briefs.run(
    UID,
    { kind: "BRIEF", person, company, goal },
    emit,
    new AbortController().signal,
  );
  if (brief === null) throw new Error("no brief arrived");
  return { first, brief, total, writing, answers };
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
  const { brief, total, writing, answers } = result;
  printBrief(brief);
  printIfAsked(brief);
  console.log("\nSources");
  for (const source of brief.sources) console.log(`  ${source.title}\n    ${source.url}`);
  console.log(`\nCoverage: ${brief.coverage}`);
  console.log(
    `Brief: ${total} ms. Writing: ${writing ?? "?"} ms. Answers: ${answers === null ? "none" : `${answers} ms`}.`,
  );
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
// before them; the two arms then share the endpoint's speed at that moment. With `after`, a third
// arm asks for the answers only once the brief is written, so the two calls never overlap. With
// `out`, every item the model wrote that the lens could show is written there with what shipped,
// for labelling.
async function panelBriefs(runs, ab, after, out) {
  const { db, services } = liveServices();
  const warnings = [];
  const warn = console.warn;
  console.warn = (...parts) => {
    warnings.push(parts.join(" "));
    warn(...parts);
  };
  const { llm } = services;
  const { prepareAnswers, writeBrief } = llm;
  let current = null;
  llm.writeBrief = async (input) => {
    const run = current;
    const draft = await writeBrief(input);
    run.briefWritten();
    return draft;
  };
  llm.prepareAnswers = async (input) => {
    const run = current;
    if (run.arm === "without") return [];
    if (run.arm === "after") await run.written;
    const items = await prepareAnswers(input);
    run.raw = items;
    return items;
  };
  const arms = [...(ab ? ["without"] : []), "with", ...(after ? ["after"] : [])];
  const results = [];
  try {
    for (let round = 1; round <= runs; round++) {
      for (const who of PANEL) {
        for (const arm of round % 2 === 0 ? [...arms].reverse() : arms) {
          const run = { arm, who, round, raw: [] };
          run.written = new Promise((resolve) => {
            run.briefWritten = resolve;
          });
          current = run;
          const before = warnings.length;
          const result = await timedBrief(services, who, () => {});
          const shown = keepIfAsked(run.raw, result.first);
          Object.assign(run, result, { shown, warnings: warnings.slice(before) });
          results.push(run);
          console.log(
            `round ${round}  ${who.person.padEnd(17)} ${arm.padEnd(7)} brief ${String(result.total).padStart(6)} ms  writing ${String(result.writing).padStart(6)} ms  answers ${result.answers === null ? "  none" : `${String(result.answers).padStart(6)} ms`}  ifAsked ${(result.brief.ifAsked ?? []).length} of ${shown.length} of ${run.raw.length}${warnings.length > before ? "  WARNED" : ""}`,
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
        `\n=== ${who.person}, ${who.company}, goal "${who.goal}", ${arm} prepared answers: median brief ${ms(runsFor, "total")} ms, median writing ${ms(runsFor, "writing")} ms`,
      );
      for (const run of runsFor) {
        console.log(
          `\n--- round ${run.round}: brief ${run.total} ms, writing ${run.writing} ms, answers ${run.answers ?? "none"}`,
        );
        for (const warning of run.warnings) console.log(`  warning: ${warning}`);
        printBrief(run.brief);
        printIfAsked(run.brief);
        const dropped = run.shown.filter(
          (item) => !(run.brief.ifAsked ?? []).some((kept) => kept.question === item.question),
        );
        for (const item of dropped) console.log(line(`Dropped by the check: ${item.answer}`));
      }
    }
  }
  for (const arm of arms) {
    const runsFor = results.filter((run) => run.arm === arm);
    const answered = runsFor.filter((run) => run.answers !== null);
    console.log(
      `\nPanel, ${arm} prepared answers: ${runsFor.length} briefs, median brief ${ms(runsFor, "total")} ms, median writing ${ms(runsFor, "writing")} ms` +
        (arm !== "without"
          ? `, answers arrived for ${answered.length}, median ${answered.length === 0 ? "-" : ms(answered, "answers")} ms after the request`
          : ""),
    );
  }
  console.log(`${warnings.length} warnings`);
  if (out !== null) {
    const written = results
      .filter((run) => run.arm !== "without")
      .map(({ arm, who, round, shown, brief }) => ({
        arm,
        person: who.person,
        goal: who.goal,
        round,
        shown,
        shipped: brief.ifAsked,
      }));
    writeFileSync(out, `${JSON.stringify(written, null, 2)}\n`);
    console.log(`wrote ${out}`);
  }
}

const proportion = (count, of) =>
  `${count}/${of} (${of === 0 ? "-" : Math.round((100 * count) / of)}%)`;

// Scores the grounding check on a labelled set: [{ question, answer, supported, source, note }],
// by default src/briefs/grounding-set.json, labelled against the owner's Notion profile of Nov 27.
// Each answer is checked against the wearer's real profile, then each threshold is scored.
async function groundingEval(setPath) {
  const { decision, notion } = config;
  if (decision === null || notion === null) {
    console.error("brief eval: --grounding needs DECISION_* and the Notion profile in the .env.");
    process.exit(2);
  }
  const set = JSON.parse(readFileSync(setPath, "utf8"));
  const { db, services } = liveServices();
  const profile = await services.profile.wearerProfile(UID);
  db.close();
  const grounding = createDecisionGrounding({ ...decision, fetchImpl: createKeptAliveFetch() });
  grounding.warm();
  const scored = [];
  for (let start = 0; start < set.length; start += 4) {
    const batch = set.slice(start, start + 4);
    const started = performance.now();
    const supports = await Promise.all(batch.map((item) => grounding.support(profile, item)));
    const ms = Math.round(performance.now() - started);
    scored.push(...batch.map((item, index) => ({ ...item, support: supports[index], ms })));
  }
  for (const item of scored) {
    console.log(
      `${item.supported ? "supported  " : "UNSUPPORTED"} ${String(item.support?.toFixed(3) ?? "failed").padStart(6)}  ${item.source.padEnd(7)} ${item.answer}`,
    );
  }
  const failed = scored.filter((item) => item.support === null).length;
  const unsupported = scored.filter((item) => !item.supported);
  const supported = scored.filter((item) => item.supported);
  console.log(
    `\n${scored.length} answers, ${unsupported.length} unsupported, ${failed} checks failed, batch of 4 median ${median(scored.map((item) => item.ms))} ms`,
  );
  for (const threshold of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8]) {
    const dropped = (item) => item.support !== null && item.support < threshold;
    console.log(
      `threshold ${threshold.toFixed(2)}${threshold === GROUNDING_THRESHOLD ? " (the relay's)" : ""}: unsupported caught ${proportion(unsupported.filter(dropped).length, unsupported.length)}, supported dropped ${proportion(supported.filter(dropped).length, supported.length)}`,
    );
  }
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
  const outAt = args.indexOf("--out");
  await panelBriefs(
    Number(args[1] ?? "3"),
    args.includes("--ab"),
    args.includes("--after"),
    outAt < 0 ? null : args[outAt + 1],
  );
  process.exit(0);
} else if (args[0] === "--grounding") {
  await groundingEval(args[1] ?? "src/briefs/grounding-set.json");
  process.exit(0);
} else {
  await fixtureBrief();
}
