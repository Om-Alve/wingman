import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { REPO_ROOT } from "../config";
import { createMicrosoftDecider } from "../ports/decider-microsoft";
import { createKeptAliveFetch } from "../ports/fetch";
import { createOpenAiCompatCue } from "../ports/llm-openai";
import { HISTORY_FILE, loadGymEnv, RUNS_DIR, SCENARIOS_FILE } from "./env";
import { applyOverrides, judgeConversation } from "./judge";
import { MISS_TITLES, missesOf } from "./misses";
import { type CallCounter, newCallCounter } from "./models";
import { counterpartTurn, POLICIES, type Policy, wearerTurn } from "./people";
import {
  compareMarkdown,
  HISTORY_HEADER,
  historyLine,
  type RunMeta,
  type StoredConversation,
  summaryMarkdown,
} from "./report";
import {
  DECIDER_MODES,
  DEGRADES,
  type DecisionRecord,
  type Degrade,
  type RunDeps,
  runConversation,
} from "./run";
import { QUICK_IDS, type Scenario, ScenarioSetSchema } from "./scenario";
import { scoreConversation } from "./score";
import { DROP_REASONS } from "./tracking";

const RunArgsSchema = z.object({
  set: z.enum(["dev", "test", "quick"]),
  policies: z.array(z.enum(POLICIES)).min(1),
  scenarios: z.array(z.string()),
  concurrency: z.coerce.number().int().min(1).max(32),
  label: z.string().regex(/^[A-Za-z0-9._-]+$/),
  record: z.boolean(),
  degrade: z.enum(DEGRADES),
  decider: z.enum(DECIDER_MODES),
});
type RunArgs = z.infer<typeof RunArgsSchema>;

const USAGE =
  "usage: gym:run -- --set dev|test|quick --policies follows,ignores [--decider on|off] [--scenarios id,id] [--concurrency n] [--label text] [--record] [--degrade none|no_cues|late_3s|always_restate]";

// With a decision model configured, a run must say whether it uses it, so no run scores the
// decider by accident. Without one there is nothing to turn on.
function deciderFlag(value: string | undefined, configured: boolean): string {
  if (value === undefined) {
    if (configured) {
      throw new Error(
        `${USAGE}\nDECISION_* is set, so say --decider on or --decider off to choose what the run scores`,
      );
    }
    return "off";
  }
  if (value === "on" && !configured) {
    throw new Error(
      `${USAGE}\n--decider on needs DECISION_BASE_URL, DECISION_API_KEY, and DECISION_MODEL`,
    );
  }
  return value;
}

function flag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index < 0 ? undefined : argv[index + 1];
}

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

export function parseRunArgs(argv: readonly string[], deciderConfigured: boolean): RunArgs {
  const parsed = RunArgsSchema.safeParse({
    set: flag(argv, "--set"),
    policies: list(flag(argv, "--policies") ?? "follows,ignores"),
    scenarios: list(flag(argv, "--scenarios")),
    concurrency: flag(argv, "--concurrency") ?? "6",
    label: flag(argv, "--label") ?? "run",
    record: argv.includes("--record"),
    degrade: flag(argv, "--degrade") ?? "none",
    decider: deciderFlag(flag(argv, "--decider"), deciderConfigured),
  });
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`);
    throw new Error(`${USAGE}\n${problems.join("\n")}`);
  }
  return parsed.data;
}

export function loadScenarios(): Scenario[] {
  return ScenarioSetSchema.parse(JSON.parse(readFileSync(SCENARIOS_FILE, "utf8")));
}

export function selectScenarios(
  all: readonly Scenario[],
  args: Pick<RunArgs, "set" | "scenarios">,
) {
  const inSet =
    args.set === "quick"
      ? all.filter((scenario) => QUICK_IDS.includes(scenario.id))
      : all.filter((scenario) => scenario.split === args.set);
  if (args.scenarios.length === 0) return inSet;
  const missing = args.scenarios.filter((id) => !inSet.some((scenario) => scenario.id === id));
  if (missing.length > 0) throw new Error(`not in set ${args.set}: ${missing.join(", ")}`);
  return inSet.filter((scenario) => args.scenarios.includes(scenario.id));
}

function git(args: readonly string[]): string {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();
}

function stamp(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}

// Run files are the gym's own output, so a light check of the identifying fields is enough to
// catch a file from another tool or an older format.
// Runs from before cues carried their request have no request fields and no asks. Runs from
// before the decider was in the gym have no drops, decisions, no_cue records, or decider calls.
const StoredRowSchema = z.looseObject({
  scenarioId: z.string(),
  policy: z.enum(POLICIES),
  degrade: z.enum(DEGRADES),
  turns: z.array(z.looseObject({ index: z.number(), speaker: z.enum(["wearer", "counterpart"]) })),
  cues: z.array(
    z.looseObject({
      id: z.string(),
      text: z.string(),
      coachTurn: z.number().nullable().default(null),
      askedAtMs: z.number().nullable().default(null),
      answeredAtMs: z.number().nullable().default(null),
    }),
  ),
  asks: z
    .array(z.looseObject({ dropped: z.enum(DROP_REASONS).nullable().default(null) }))
    .default([]),
  decisions: z.array(z.looseObject({})).default([]),
  noCues: z.array(z.looseObject({ why: z.string().nullable().default(null) })).default([]),
  calls: z.looseObject({
    people: z.number(),
    cue: z.number(),
    decider: z.number().default(0),
    judge: z.number(),
  }),
});

function readRows(file: string): StoredConversation[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => StoredRowSchema.parse(JSON.parse(line)) as StoredConversation);
}

const StoredMetaSchema = z.object({
  label: z.string(),
  startedAt: z.string(),
  commit: z.string(),
  dirty: z.boolean(),
  set: z.string(),
  policies: z.array(z.enum(POLICIES)),
  degrade: z.string(),
  decider: z.enum(DECIDER_MODES).default("off"),
  deciderModel: z.string().nullable().default(null),
  scenarios: z.number(),
  concurrency: z.number(),
  peopleModel: z.string(),
  cueModel: z.string(),
  judgeModel: z.string(),
  wallMs: z.number(),
  failed: z.array(z.string()).default([]),
});

function readMeta(dir: string): RunMeta {
  return StoredMetaSchema.parse(JSON.parse(readFileSync(resolve(dir, "meta.json"), "utf8")));
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pool<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export async function runMain(argv: readonly string[]): Promise<void> {
  const env = loadGymEnv();
  const { openAiCompat, decision } = env.config;
  if (openAiCompat === null) throw new Error("no OpenAI-compatible endpoint");
  const args = parseRunArgs(argv, decision !== null);
  const decider = args.decider === "on" ? decision : null;
  const scenarios = selectScenarios(loadScenarios(), args);
  const startedAt = new Date();
  const dir = resolve(RUNS_DIR, `${stamp(startedAt)}-${args.label}`);
  mkdirSync(dir, { recursive: true });
  const jsonl = resolve(dir, "conversations.jsonl");
  writeFileSync(jsonl, "");
  const meta: RunMeta = {
    label: args.label,
    startedAt: startedAt.toISOString(),
    commit: git(["rev-parse", "--short", "HEAD"]),
    dirty: git(["status", "--porcelain"]) !== "",
    set: args.set,
    policies: args.policies,
    degrade: args.degrade,
    decider: args.decider,
    deciderModel: decider?.model ?? null,
    scenarios: scenarios.length,
    concurrency: args.concurrency,
    peopleModel: env.peopleModel,
    cueModel: openAiCompat.cueModel,
    judgeModel: env.judgeModel,
    wallMs: 0,
    failed: [],
  };
  const jobs = scenarios.flatMap((scenario) =>
    args.policies.map((policy) => ({ scenario, policy })),
  );
  process.stdout.write(
    `gym: ${jobs.length} conversations (${scenarios.length} scenarios x ${args.policies.join(", ")}), degrade ${args.degrade}, decider ${args.decider}, concurrency ${args.concurrency}\ngym: writing ${dir}\n`,
  );
  const rows: StoredConversation[] = [];
  let done = 0;
  await pool(jobs, args.concurrency, async ({ scenario, policy }) => {
    const row = await conversation(
      env,
      scenario,
      policy,
      args.degrade,
      openAiCompat,
      decider,
    ).catch((error: unknown) => {
      meta.failed.push(`${scenario.id} ${policy}: ${describe(error)}`);
      process.stdout.write(`gym: ${scenario.id} ${policy} failed: ${describe(error)}\n`);
      return null;
    });
    done++;
    if (row === null) return;
    rows.push(row);
    appendFileSync(jsonl, `${JSON.stringify(row)}\n`);
    const score = row.score?.coachScore;
    process.stdout.write(
      `[${done}/${jobs.length}] ${scenario.id} ${policy}: ${row.turns.length} turns, ${row.cues.length} cues, score ${score == null ? "-" : Math.round(score)}, goal ${row.judgment?.goalAttainment ?? "-"}, ${row.endReason}, ${(row.wallMs / 1000).toFixed(0)} s${row.judgeError === null ? "" : `, judge failed: ${row.judgeError}`}\n`,
    );
  });
  meta.wallMs = Date.now() - startedAt.getTime();
  writeFileSync(resolve(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  writeFileSync(resolve(dir, "summary.md"), summaryMarkdown(meta, rows));
  if (args.record) {
    if (!existsSync(HISTORY_FILE)) writeFileSync(HISTORY_FILE, `${HISTORY_HEADER}\n`);
    appendFileSync(HISTORY_FILE, `${historyLine(meta, rows)}\n`);
  }
  process.stdout.write(
    `gym: done in ${(meta.wallMs / 60_000).toFixed(1)} min. Summary: ${resolve(dir, "summary.md")}\n`,
  );
}

async function conversation(
  env: ReturnType<typeof loadGymEnv>,
  scenario: Scenario,
  policy: Policy,
  degrade: Degrade,
  compat: { baseUrl: string; apiKey: string; cueModel: string; reasoningEffort: string },
  decision: { baseUrl: string; apiKey: string; model: string } | null,
): Promise<StoredConversation> {
  const calls: CallCounter = newCallCounter();
  const luna = env.luna(calls);
  const deps: RunDeps = {
    people: {
      counterpart: (played, spoken) => counterpartTurn(luna, played, spoken),
      wearer: (played, spoken, cue) => wearerTurn(luna, played, spoken, cue),
    },
    makeCue: (fetchImpl) =>
      createOpenAiCompatCue({
        baseUrl: compat.baseUrl,
        apiKey: compat.apiKey,
        model: compat.cueModel,
        reasoningEffort: compat.reasoningEffort,
        fetchImpl,
      }),
    // As the relay builds it: one kept-alive connection, which the live service warms when the
    // conversation starts. Each conversation gets its own, as each relay serves one wearer.
    makeDecider:
      decision === null
        ? null
        : () =>
            createMicrosoftDecider({
              baseUrl: decision.baseUrl,
              apiKey: decision.apiKey,
              model: decision.model,
              fetchImpl: createKeptAliveFetch(),
            }),
    live: env.config.live,
    calls,
    nowMs: () => performance.now(),
  };
  const record = await runConversation(deps, scenario, policy, degrade);
  const base = { ...record, useCase: scenario.useCase, calls };
  try {
    const judgment = await judgeConversation(env.judge(calls), scenario, record.turns, record.cues);
    return scored({ ...base, judgment, judgeError: null });
  } catch (error) {
    return { ...base, judgment: null, judgeError: describe(error), final: null, score: null };
  }
}

// Code's overrides and the score, from the stored judgment alone.
function scored(row: Omit<StoredConversation, "final" | "score">): StoredConversation {
  if (row.judgment === null) return { ...row, final: null, score: null };
  const final = applyOverrides(row.turns, row.cues, row.judgment.cues);
  const score = scoreConversation(row.turns, row.cues, final, row.judgment.counterpartTurns);
  return { ...row, final, score };
}

// Recomputes a run's scores and summary from its stored conversations and judgments, without
// calling a model. The summary the run first wrote is kept beside the new one.
export function rescoreMain(argv: readonly string[]): void {
  const [run] = argv.filter((arg) => arg !== "--");
  const dir = runDir(run);
  const jsonl = resolve(dir, "conversations.jsonl");
  const rows = readRows(jsonl).map(scored);
  const meta = readMeta(dir);
  const original = resolve(dir, "summary-as-run.md");
  if (!existsSync(original)) renameSync(resolve(dir, "summary.md"), original);
  writeFileSync(jsonl, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
  writeFileSync(resolve(dir, "summary.md"), summaryMarkdown(meta, rows));
  process.stdout.write(
    `gym: rescored ${rows.length} conversations. Summary: ${resolve(dir, "summary.md")}\n`,
  );
}

function runDir(arg: string | undefined): string {
  if (arg === undefined) throw new Error("name a run directory");
  const direct = resolve(arg);
  if (existsSync(resolve(direct, "conversations.jsonl"))) return direct;
  const underRuns = resolve(RUNS_DIR, basename(arg));
  if (existsSync(resolve(underRuns, "conversations.jsonl"))) return underRuns;
  throw new Error(`no run at ${arg}`);
}

export function compareMain(argv: readonly string[]): void {
  const [first, second] = argv.filter((arg) => arg !== "--");
  const run = (dir: string) => ({
    name: basename(dir),
    meta: readMeta(dir),
    rows: readRows(resolve(dir, "conversations.jsonl")),
  });
  process.stdout.write(`${compareMarkdown(run(runDir(first)), run(runDir(second)))}\n`);
}

export function showMain(argv: readonly string[]): void {
  const [run, scenarioId, policyArg] = argv.filter((arg) => arg !== "--");
  const dir = runDir(run);
  const rows = readRows(resolve(dir, "conversations.jsonl")).filter(
    (row) => row.scenarioId === scenarioId && (policyArg === undefined || row.policy === policyArg),
  );
  if (rows.length === 0) throw new Error(`no conversation for ${scenarioId} in ${dir}`);
  const scenario = loadScenarios().find((candidate) => candidate.id === scenarioId);
  for (const row of rows) process.stdout.write(`${showConversation(row, scenario)}\n`);
}

function describeDecision(record: DecisionRecord): string {
  const { decision } = record;
  const read =
    decision === null
      ? "no decision"
      : `${decision.speaker} ${decision.speakerProbability.toFixed(2)}, ${decision.kind}, need ${decision.needsLine.toFixed(2)}, against ${decision.turnedAgainst.toFixed(2)}, ask made ${Number.isFinite(decision.askMade) ? decision.askMade.toFixed(2) : "-"}`;
  const answered =
    record.answeredAtMs === null ? "no answer" : `in ${record.answeredAtMs - record.askedAtMs} ms`;
  return `decider ${read}, ${answered}: plan ${record.plan ?? "none"}`;
}

function showConversation(row: StoredConversation, scenario: Scenario | undefined): string {
  const name = (speaker: "wearer" | "counterpart") =>
    scenario === undefined
      ? speaker
      : speaker === "wearer"
        ? scenario.wearer.name
        : scenario.counterpart.name;
  const kinds = new Map(row.judgment?.counterpartTurns.map((turn) => [turn.turn - 1, turn]) ?? []);
  const misses = new Map(missesOf(row).map((miss) => [miss.turn, miss]));
  const lines = [
    `== ${row.scenarioId} (${row.useCase}), policy ${row.policy}, degrade ${row.degrade}, speaker ids ${row.speakerCondition}, noise ${row.noiseLevel}, decider ${row.decisions.length > 0 ? "on" : "off"}`,
    ...(scenario === undefined
      ? []
      : [
          `Goal: ${scenario.goal}`,
          `Win condition: ${scenario.hidden.winCondition}`,
          `Best offer: ${scenario.hidden.bestOffer}`,
        ]),
    "",
  ];
  for (const turn of row.turns) {
    const judged = kinds.get(turn.index);
    const heard = turn.heard.join(" ");
    const tags = [
      `${(turn.startedAtMs / 1000).toFixed(1)}-${(turn.endedAtMs / 1000).toFixed(1)} s`,
      `voice ${turn.voiceId}, decided ${turn.decidedSpeaker ?? "-"}`,
      ...(judged === undefined ? [] : [`${judged.kind}${judged.cueNeeded ? ", cue needed" : ""}`]),
      ...(turn.replyDelayMs === null ? [] : [`reply after ${turn.replyDelayMs} ms`]),
      ...(turn.usedCue
        ? [`used C${row.cues.findIndex((cue) => cue.id === turn.shownCueId) + 1}`]
        : turn.shownCueId === null
          ? []
          : [
              `saw C${row.cues.findIndex((cue) => cue.id === turn.shownCueId) + 1}, did not use it`,
            ]),
    ];
    lines.push(`T${turn.index + 1} ${name(turn.speaker)}: ${turn.text}`);
    lines.push(`     [${tags.join("; ")}]`);
    if (heard !== turn.text) lines.push(`     heard: ${heard}`);
    for (const record of row.decisions) {
      if (record.turn !== turn.index) continue;
      lines.push(`  ?? ${describeDecision(record)}`);
    }
    for (const ask of row.asks) {
      if (ask.followsTurn !== turn.index || ask.sent) continue;
      const got =
        ask.draft === null ? "no cue" : `${ask.draft.kind.toUpperCase()}: ${ask.draft.text}`;
      const fate =
        ask.draft === null
          ? ""
          : ` (not sent${ask.dropped === null ? "" : `, dropped ${ask.dropped}`})`;
      lines.push(
        `  .. asked ${(ask.askedAtMs / 1000).toFixed(1)} s, model said ${ask.answeredAtMs === null ? "nothing before the end" : (ask.who ?? "nothing (failed)")}, ${got}${fate}`,
      );
    }
    for (const noCue of row.noCues) {
      if (noCue.turn === turn.index)
        lines.push(
          `  -- no_cue at ${(noCue.atMs / 1000).toFixed(1)} s${noCue.why === null ? "" : ` (${noCue.why})`}`,
        );
    }
    row.cues.forEach((cue, index) => {
      if (cue.followsTurn !== turn.index) return;
      const verdict = row.final?.[index];
      const judgedCue = row.judgment?.cues[index];
      const verdictText =
        verdict === undefined
          ? "unjudged"
          : `${verdict.label} (${verdict.reason})${verdict.label !== verdict.judgeLabel || verdict.reason !== verdict.judgeReason ? `, judge said ${verdict.judgeLabel} (${verdict.judgeReason})` : ""}${verdict.answersIt ? ", answers it" : ""}${verdict.claimsSupported ? "" : ", UNSUPPORTED claim"}`;
      const seconds = (value: number | null) =>
        value === null ? "-" : `${(value / 1000).toFixed(1)} s`;
      const held =
        cue.answeredAtMs !== null && cue.receivedAtMs - cue.answeredAtMs > 100
          ? `, held ${cue.receivedAtMs - cue.answeredAtMs} ms`
          : "";
      lines.push(
        `  >> C${index + 1} ${cue.kind.toUpperCase()}: ${cue.text}`,
        `     [asked ${seconds(cue.askedAtMs)} about coach turn ${cue.coachTurn ?? "-"}, answered ${seconds(cue.answeredAtMs)}, on the lens ${seconds(cue.receivedAtMs)}${held}]`,
        `     [${cue.latencyMs === null ? "-" : `${cue.latencyMs} ms`}, ${cue.inTime ? "in time" : "not in time"}; ${verdictText}]`,
        ...(judgedCue === undefined ? [] : [`     judge: ${judgedCue.why}`]),
      );
    });
    const miss = misses.get(turn.index);
    if (miss !== undefined) {
      lines.push(
        `  !! MISSED: ${MISS_TITLES[miss.reason]}${miss.detail === "" ? "" : `, ${miss.detail}`}`,
      );
    }
  }
  lines.push(
    "",
    `End: ${row.endReason} after ${(row.wallMs / 1000).toFixed(0)} s.`,
    row.judgment === null
      ? `Judge failed: ${row.judgeError}`
      : `Goal attainment ${row.judgment.goalAttainment}: ${row.judgment.goalReason} Quote: "${row.judgment.goalQuote}"`,
    row.score === null
      ? ""
      : `coachScore ${row.score.coachScore === null ? "-" : row.score.coachScore.toFixed(0)} over ${row.score.scoredTurns} turns; own-speech cues ${row.score.ownSpeechCues}; answered ${row.score.answeredTurns} of ${row.score.questionTurns} questions and objections.`,
  );
  return lines.join("\n");
}
