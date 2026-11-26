import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { GYM_DIR, loadGymEnv, SCENARIOS_FILE } from "./env";
import { chat, type LunaClient, newCallCounter } from "./models";
import { seeded, shuffled } from "./random";
import {
  type GeneratedScenario,
  GeneratedScenarioSchema,
  PROFILE_WORDS,
  SCENARIOS_PER_USE_CASE,
  type Scenario,
  ScenarioSetSchema,
  scenarioId,
  splitOf,
  USE_CASE_DESCRIPTIONS,
  USE_CASES,
  type UseCase,
  UseCaseSchema,
} from "./scenario";
import { jaccard, toAscii } from "./words";

export const HAND_WRITTEN_FILE = resolve(GYM_DIR, "hand-written.json");

const MAX_RETRIES = 3;
// Goal plus win condition sharing this much vocabulary with a sibling reads as the same scenario.
export const NEAR_DUPLICATE_JACCARD = 0.35;
const GENERATE_TIMEOUT_MS = 300_000;
const GENERATE_MAX_TOKENS = 32_000;

// Only shapes and counts go to the model; the zod schema checks the rest after the answer.
function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const strip = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(strip);
    if (typeof node !== "object" || node === null) return node;
    const entries = Object.entries(node)
      .filter(([key]) => key !== "pattern" && key !== "$schema" && key !== "minLength")
      .map(([key, value]) => [key, strip(value)]);
    const out = Object.fromEntries(entries);
    if (out.type === "object") out.additionalProperties = false;
    return out;
  };
  return strip(z.toJSONSchema(schema, { io: "input", unrepresentable: "any" })) as Record<
    string,
    unknown
  >;
}

function batchSchema(count: number): Record<string, unknown> {
  return jsonSchemaOf(
    z.object({ scenarios: z.array(GeneratedScenarioSchema).min(count).max(count) }),
  );
}

const SYSTEM = [
  "You write test scenarios for a coaching product used in short face-to-face conversations.",
  "In each scenario a wearer, who gets coaching through smart glasses, talks to a counterpart.",
  "A simulated counterpart will later play the counterpart from your hidden card, so the card must be specific enough to act on.",
  "Every person's name is invented and must not be a real public figure. Companies, universities, and products are invented too, but the text presents them as real: never call anything fictional or invented.",
  "Write plain ASCII only: straight quotes, a plain hyphen for any dash, no emojis.",
  "Answer with JSON that matches the schema.",
].join(" ");

const FIELD_RULES = [
  "Field rules:",
  "- title: a few words.",
  '- setting: one line, place and length, such as "conference hallway, two minutes" or "her office doorway, four minutes". Always face to face, two to five minutes long.',
  `- wearer.profile: ${PROFILE_WORDS.min} to ${PROFILE_WORDS.max} words, written like the wearer's own profile page in Notion: who they are, skills, projects with concrete numbers, experience, short lines under plain headings such as "Who I am", "Skills", "Projects", "Experience". Include two or three facts that matter for this goal and several that do not (hobbies, unrelated side projects, old jobs). Include at least one obvious gap relative to what the counterpart will want, such as no shipped mobile app, no people management, no revenue yet, or no publications; show the gap by its absence or plainly, never label it a gap.`,
  "- goal: one clause, what the wearer wants from this conversation, in the wearer's words.",
  "- counterpart.company: the organisation the counterpart works for today, as their LinkedIn profile would show it. When the wearer is recruiting them, this is their current employer, never the wearer's company.",
  "- counterpart.headline: one line, as on a LinkedIn profile.",
  '- counterpart.findings: three to five things public web research returns about the counterpart. label is the source, such as "LinkedIn profile" (always the first), "LinkedIn, Oct 14", "Interview, Sep 3", "Company blog, Nov 2", "Podcast, Aug 20", "X, Nov 9". Dates are in 2026, before Nov 26. text is one to three sentences as the page states it.',
  "- hidden.mood: the counterpart's mood today and why, one line.",
  "- hidden.caresAbout: two or three things this person actually cares about in this conversation.",
  "- hidden.objections: two or three objections, in the order they would come up, each as the counterpart would put it.",
  "- hidden.winCondition: what the wearer must actually do or say for this person to agree. Concrete and checkable from a transcript.",
  "- hidden.dealBreakers: one or two things the wearer could say or do that end the conversation badly.",
  "- hidden.bestOffer: what a good conversation realistically gets, which may be less than the goal.",
  "- hidden.opensWith: counterpart or wearer, whoever would speak first in this setting.",
  "The hidden card must fit the public findings without being deducible from them in full.",
].join("\n");

export type Avoid = { names: readonly string[]; companies: readonly string[] };

const MOVES = [
  "naming a specific number, price, date, or term out loud",
  "answering a hard question with one concrete example from the wearer's own record",
  "admitting a gap plainly and saying how it would be covered",
  "asking a question that uncovers what the counterpart really needs, then answering to that need",
  "proposing one small next step with an owner and a date",
  "staying calm through an emotional reaction or a complaint before asking for anything",
  "offering a trade or a concession in return for what the wearer wants",
  "keeping it short and making the ask before the counterpart has to leave",
  "getting past a brush-off by giving a specific reason this person in particular should care",
  "listening and reflecting back what the counterpart said before making the case",
];

function avoidLines(avoid: Avoid): string[] {
  return [
    ...(avoid.names.length === 0
      ? []
      : [
          `Do not use any of these first names, which other scenarios use: ${avoid.names.join(", ")}.`,
        ]),
    ...(avoid.companies.length === 0
      ? []
      : [`Do not reuse these company names: ${avoid.companies.join(", ")}.`]),
  ];
}

function batchPrompt(useCase: UseCase, count: number, avoid: Avoid): string {
  return [
    `Use case: ${USE_CASE_DESCRIPTIONS[useCase]}.`,
    `Write ${count} scenarios for this use case. They must differ from each other in:`,
    "- the industry (no two in the same industry; two of the six in technology or software companies, the rest spread across other industries),",
    "- the counterpart's seniority (from early-career to very senior),",
    "- the counterpart's mood (such as warm, rushed, skeptical, irritated, distracted, guarded, curious, tired, amused, anxious),",
    "- what the win condition is (what the wearer must actually do or say).",
    "Spread the win conditions across different kinds of move, using each kind at most once:",
    ...MOVES.map((move) => `  - ${move}`),
    "Also vary the setting, who opens, the wearer's background, age, and seniority, the country, and how hard the goal is. At least one should be hard to win and at least one should be fairly easy.",
    "Make each one a believable conversation that someone actually has, not a template with the nouns changed. List them in no particular order.",
    ...avoidLines(avoid),
    "",
    FIELD_RULES,
  ].join("\n");
}

function onePrompt(
  useCase: UseCase,
  siblings: readonly GeneratedScenario[],
  note: string,
  avoid: Avoid,
): string {
  return [
    `Use case: ${USE_CASE_DESCRIPTIONS[useCase]}.`,
    "Write one scenario for this use case. It must differ from each of these existing scenarios in industry, the counterpart's seniority, the counterpart's mood, and what the win condition is:",
    ...siblings.map(
      (sibling) =>
        `- ${sibling.title}: ${sibling.counterpart.role} at ${sibling.counterpart.company}; mood ${sibling.hidden.mood}; goal ${sibling.goal}; win ${sibling.hidden.winCondition}`,
    ),
    ...(note === "" ? [] : ["", `Also: ${note}`]),
    ...avoidLines(avoid),
    "Make it a believable conversation that someone actually has.",
    "",
    FIELD_RULES,
    'Answer with {"scenarios": [one scenario]}.',
  ].join("\n");
}

function asciiDeep(value: unknown): unknown {
  if (typeof value === "string") return toAscii(value);
  if (Array.isArray(value)) return value.map(asciiDeep);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, asciiDeep(item)]));
  }
  return value;
}

const BREAKS_THE_FOURTH_WALL = /\b(?:fictional|fictitious|invented|made-up)\b/i;

type Candidate = { ok: true; scenario: GeneratedScenario } | { ok: false; problem: string };

function readCandidates(raw: string): Candidate[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [{ ok: false, problem: "answer is not JSON" }];
  }
  const list = z.object({ scenarios: z.array(z.unknown()) }).safeParse(json);
  if (!list.success) return [{ ok: false, problem: "answer has no scenarios list" }];
  return list.data.scenarios.map((item) => {
    const ascii = asciiDeep(item);
    if (BREAKS_THE_FOURTH_WALL.test(JSON.stringify(ascii))) {
      return { ok: false, problem: "calls something fictional or invented" };
    }
    const parsed = GeneratedScenarioSchema.safeParse(ascii);
    return parsed.success
      ? { ok: true, scenario: parsed.data }
      : {
          ok: false,
          problem: parsed.error.issues
            .map((issue) => `${issue.path.join(".")} ${issue.message}`)
            .join("; "),
        };
  });
}

const signature = (scenario: GeneratedScenario) =>
  `${scenario.goal} ${scenario.hidden.winCondition}`;

export function nearDuplicate(
  scenario: GeneratedScenario,
  others: readonly GeneratedScenario[],
): boolean {
  return others.some(
    (other) => jaccard(signature(scenario), signature(other)) >= NEAR_DUPLICATE_JACCARD,
  );
}

async function ask(luna: LunaClient, prompt: string, count: number): Promise<Candidate[]> {
  const raw = await chat(luna, {
    kind: "generate",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: prompt },
    ],
    jsonSchema: { name: "scenarios", schema: batchSchema(count) },
    maxTokens: GENERATE_MAX_TOKENS,
    reasoningEffort: "low",
    timeoutMs: GENERATE_TIMEOUT_MS,
  });
  return readCandidates(raw);
}

function log(line: string): void {
  process.stdout.write(`${line}\n`);
}

// One scenario that is valid and unlike its siblings, retried up to MAX_RETRIES times.
async function one(
  luna: LunaClient,
  useCase: UseCase,
  siblings: readonly GeneratedScenario[],
  note: string,
  avoid: Avoid,
): Promise<GeneratedScenario> {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const [candidate] = await ask(luna, onePrompt(useCase, siblings, note, avoid), 1);
    if (candidate?.ok && !nearDuplicate(candidate.scenario, siblings)) return candidate.scenario;
    log(
      `  ${useCase}: retry ${attempt} failed: ${candidate === undefined ? "no scenario" : candidate.ok ? "near-duplicate" : candidate.problem}`,
    );
  }
  throw new Error(`${useCase}: no valid scenario after ${MAX_RETRIES} retries`);
}

async function useCaseSet(
  luna: LunaClient,
  useCase: UseCase,
  avoid: Avoid,
): Promise<GeneratedScenario[]> {
  const candidates = await ask(luna, batchPrompt(useCase, SCENARIOS_PER_USE_CASE, avoid), 6);
  const kept: GeneratedScenario[] = [];
  for (const candidate of candidates.slice(0, SCENARIOS_PER_USE_CASE)) {
    if (!candidate.ok) {
      log(`  ${useCase}: rejected: ${candidate.problem}`);
      continue;
    }
    if (nearDuplicate(candidate.scenario, kept)) {
      log(`  ${useCase}: rejected a near-duplicate: ${candidate.scenario.title}`);
      continue;
    }
    kept.push(candidate.scenario);
  }
  while (kept.length < SCENARIOS_PER_USE_CASE) {
    kept.push(await one(luna, useCase, kept, "", avoid));
  }
  log(`${useCase}: ${kept.length} scenarios`);
  return kept;
}

// Models list scenarios in the order the prompt names moods and seniority, so the order is
// shuffled before ids are given; otherwise the split and the quick set would follow it.
function withIds(useCase: UseCase, scenarios: readonly GeneratedScenario[]): Scenario[] {
  return shuffled(scenarios, seeded(`order:${useCase}`)).map((scenario, index) => {
    const id = scenarioId(useCase, index + 1);
    return { id, useCase, split: splitOf(id), ...scenario };
  });
}

function firstName(name: string): string {
  return name.replace(/^(?:Dr\.?|Professor|Prof\.?)\s+/i, "").split(/\s+/)[0] ?? name;
}

export function avoidOf(scenarios: readonly GeneratedScenario[]): Avoid {
  return {
    names: [
      ...new Set(
        scenarios.flatMap((scenario) => [
          firstName(scenario.wearer.name),
          firstName(scenario.counterpart.name),
        ]),
      ),
    ],
    companies: [...new Set(scenarios.map((scenario) => scenario.counterpart.company))],
  };
}

function readSet(file: string): Scenario[] {
  return ScenarioSetSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

const ArgsSchema = z.object({
  useCases: z.array(UseCaseSchema),
  redo: z.array(z.string()),
  note: z.string(),
});

function parseArgs(argv: readonly string[]): z.infer<typeof ArgsSchema> {
  const value = (flag: string) => {
    const index = argv.indexOf(flag);
    return index < 0 ? undefined : argv[index + 1];
  };
  const list = (flag: string) =>
    (value(flag) ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
  return ArgsSchema.parse({
    useCases: list("--use-cases"),
    redo: list("--redo"),
    note: value("--note") ?? "",
  });
}

// With no flags, writes the whole set. --use-cases regenerates whole use cases in an existing
// set; --redo regenerates single scenarios, keeping their ids, with --note saying what to fix.
export async function generateMain(argv: readonly string[]): Promise<void> {
  const args = parseArgs(argv);
  const env = loadGymEnv();
  const calls = newCallCounter();
  const luna = env.luna(calls);
  const started = Date.now();
  const hand = readSet(HAND_WRITTEN_FILE);
  const handIds = new Set(hand.map((scenario) => scenario.id));
  const existing =
    (args.useCases.length === 0 && args.redo.length === 0) || !existsSync(SCENARIOS_FILE)
      ? []
      : readSet(SCENARIOS_FILE).filter((scenario) => !handIds.has(scenario.id));
  let set: Scenario[];
  if (args.redo.length > 0) {
    set = [...existing];
    for (const id of args.redo) {
      const index = set.findIndex((scenario) => scenario.id === id);
      const target = set[index];
      if (target === undefined) throw new Error(`no scenario ${id}`);
      const siblings = set.filter(
        (scenario) => scenario.useCase === target.useCase && scenario.id !== id,
      );
      const others = [...hand, ...set.filter((scenario) => scenario.id !== id)];
      const fresh = await one(luna, target.useCase, siblings, args.note, avoidOf(others));
      set[index] = { id, useCase: target.useCase, split: target.split, ...fresh };
      log(`${id}: regenerated`);
    }
  } else {
    const useCases = args.useCases.length === 0 ? [...USE_CASES] : args.useCases;
    const replaced = new Set<UseCase>(useCases);
    // One use case at a time, so each one can avoid the names and companies already used.
    let kept = existing.filter((scenario) => !replaced.has(scenario.useCase));
    for (const useCase of useCases) {
      const fresh = await useCaseSet(luna, useCase, avoidOf([...hand, ...kept]));
      kept = [...kept, ...withIds(useCase, fresh)];
    }
    set = USE_CASES.flatMap((useCase) => kept.filter((scenario) => scenario.useCase === useCase));
  }
  const all = ScenarioSetSchema.parse([...set, ...hand]);
  writeFileSync(SCENARIOS_FILE, `${JSON.stringify(all, null, 2)}\n`);
  log(
    `wrote ${all.length} scenarios to ${SCENARIOS_FILE} in ${Math.round((Date.now() - started) / 1000)} s with ${calls.generate} model calls`,
  );
}
