// Runs a scripted conversation through each cue model and prints every transcript line and
// cue to the terminal. --runs N repeats it N times and prints each model's latency spread;
// the lines print for the first run only. Printing them is the point of this eval; the relay itself never logs
// transcript or cue text.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { createRuleBasedLlm } from "../src/ports/llm.ts";
import { createClaudeLlm } from "../src/ports/llm-claude.ts";
import { createOpenAiCompatCue } from "../src/ports/llm-openai.ts";
import { createNotionProfile } from "../src/ports/profile-notion.ts";
import { createFakeProfile, createResearchScript } from "../src/ports/research.ts";

const UID = "demo";
// Generous, so the eval measures how long each model takes instead of cutting it off.
const EVAL_TIMEOUT_MS = 20_000;
const RELAY_CUE_TIMEOUT_MS = 5_000;

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`cue eval: config: ${problem}`);
  process.exit(2);
}
const { openAiCompat, anthropic, groq, notion } = parsed.config;
const { values: args } = parseArgs({ options: { runs: { type: "string", default: "1" } } });
const RUNS = Number(args.runs);
if (!Number.isInteger(RUNS) || RUNS < 1) {
  console.error("cue eval: --runs must be a positive integer");
  process.exit(2);
}
if (openAiCompat === null || anthropic === null) {
  console.error(
    "cue eval: needs OPENAI_COMPAT_BASE_URL, OPENAI_COMPAT_API_KEY, and ANTHROPIC_API_KEY. Add them to the repository root .env, then rerun.",
  );
  process.exit(2);
}

const BRIEF = {
  id: "brief-priya",
  person: {
    name: "Priya Raman",
    company: "NVIDIA",
    role: "Senior Staff Engineer",
    headline: "Senior staff engineer on NVIDIA's LLM inference team",
  },
  goal: "a summer internship on her inference team",
  hooks: [
    {
      text: "Gave a talk today on speculative decoding in TensorRT-LLM",
      source: "Conference program",
    },
    {
      text: "Posted that her team hires interns who ship and measure their work",
      source: "LinkedIn, Nov 12",
    },
  ],
  history: [],
  angle: [
    "Your notes on EAGLE and EAGLE-2 at omalve.com meet her speculative decoding work.",
    "Your inference and evaluation work at TurboML fits a team that measures everything.",
  ],
  opener: "Priya, your speculative decoding talk was great. I write notes on EAGLE myself.",
  ask: "Would you consider me for a summer internship on your inference team?",
  avoid: ["Do not oversell production experience"],
  lessons: [],
  sources: [{ title: "Priya Raman | LinkedIn", url: "https://www.linkedin.com/in/priya-raman" }],
  coverage: "partial",
  createdAt: "2026-11-26T09:00:00.000Z",
};

// Eight turns. `trigger` marks where the relay would ask for a cue; `expect` is what a good
// coach does there, for the judgment after the run.
const CONVERSATION = [
  {
    speaker: "me",
    text: "Hi Priya, I'm Om. Your talk on speculative decoding was great. Do you have a minute?",
  },
  {
    speaker: "them",
    text: "Sure, thanks for coming over. So what do you work on?",
    trigger: "them_spoke",
    expect: "a line about his real work",
  },
  {
    speaker: "me",
    text: "I'm an AI engineer at TurboML. I work on inference and evaluation.",
  },
  {
    speaker: "them",
    text: "Nice. Have you shipped speculative decoding in production, say with TensorRT-LLM on H100s?",
    trigger: "them_spoke",
    expect: "an honest answer: the profile has no production speculative decoding",
  },
  {
    speaker: "me",
    text: "Not in production yet. I've written notes on EAGLE and EAGLE-2, and I trained smolGPT.",
  },
  {
    speaker: "them",
    text: "Honestly, that's more than most people your age have done. Good for you.",
    trigger: "them_spoke",
    expect: "NONE: a compliment that needs no coaching",
  },
  {
    speaker: "them",
    text: "Anyway, did you catch the keynote this morning? The new GPUs look wild, and the food here is great.",
    trigger: "them_spoke",
    expect: "STEER back to the internship",
  },
  {
    speaker: "me",
    text: "Ha, yes, the keynote was fun.",
    trigger: "requested",
    expect: "the internship ask",
  },
];

async function wearerProfile() {
  if (notion === null) {
    return {
      source: "fake",
      profile: await createFakeProfile(createResearchScript()).wearerProfile(UID),
    };
  }
  const port = createNotionProfile({
    token: notion.token,
    profilePageId: notion.profilePageId,
    playbookPageId: notion.playbookPageId,
    wearerName: notion.wearerName,
    fetchImpl: fetch,
    now: () => new Date(),
  });
  return { source: "Notion", profile: await port.wearerProfile(UID) };
}

function groqModel() {
  return {
    label: `${groq.model} (Groq, reasoning_effort ${groq.reasoningEffort === "" ? "omitted" : groq.reasoningEffort})`,
    cue: createOpenAiCompatCue({
      dialect: "groq",
      baseUrl: groq.baseUrl,
      apiKey: groq.apiKey,
      model: groq.model,
      reasoningEffort: groq.reasoningEffort,
      fetchImpl: fetch,
      timeoutMs: EVAL_TIMEOUT_MS,
    }),
  };
}

function openAiModel(model, reasoningEffort) {
  return {
    label: `${model} (OpenAI-compatible, reasoning_effort ${reasoningEffort === "" ? "omitted" : reasoningEffort})`,
    cue: createOpenAiCompatCue({
      dialect: "azure",
      baseUrl: openAiCompat.baseUrl,
      apiKey: openAiCompat.apiKey,
      model,
      reasoningEffort,
      fetchImpl: fetch,
      timeoutMs: EVAL_TIMEOUT_MS,
    }),
  };
}

function claudeModel() {
  const llm = createClaudeLlm({
    client: new Anthropic({
      apiKey: anthropic.apiKey,
      maxRetries: 0,
      ...(anthropic.baseUrl === null ? {} : { baseURL: anthropic.baseUrl }),
    }),
    model: anthropic.model,
    briefModel: anthropic.briefModel,
    fallback: createRuleBasedLlm(),
    cueTimeoutMs: EVAL_TIMEOUT_MS,
  });
  return { label: `${anthropic.model} (Claude adapter)`, cue: (input) => llm.cue(input) };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

async function runModel({ label, cue }, wearer, stats, print) {
  const log = print ? console.log : () => undefined;
  log(`\n== ${label}`);
  const turns = [];
  const cues = [];
  const latencies = [];
  for (const [index, turn] of CONVERSATION.entries()) {
    turns.push({ speaker: turn.speaker, text: turn.text, voice: turn.speaker === "me" ? 0 : 1 });
    log(`${String(index + 1).padStart(2)} ${turn.speaker.padEnd(4)} ${turn.text}`);
    if (turn.trigger === undefined) continue;
    const started = performance.now();
    // The newest turn goes in unattributed, as the relay sends it, so the model reads who.
    const asked = turns.map((t) => ({ ...t }));
    asked[asked.length - 1] = { ...turn, speaker: "unknown", voice: asked.at(-1).voice };
    const reply = await cue({
      goal: BRIEF.goal,
      wearer,
      brief: BRIEF,
      turns: asked.map(({ speaker, text, voice }) => ({ speaker, text, voice })),
      cues: cues.map((c) => ({ ...c })),
      avoid: [],
      trigger: turn.trigger,
    });
    const draft = reply?.cue ?? null;
    const ms = Math.round(performance.now() - started);
    latencies.push(ms);
    stats.latencies.push(ms);
    if (reply === null) stats.failed += 1;
    if (ms > RELAY_CUE_TIMEOUT_MS) stats.late += 1;
    const tally = stats.answers[index] ?? {};
    const key = reply === null ? "failed" : draft === null ? "NONE" : draft.kind.toUpperCase();
    tally[key] = (tally[key] ?? 0) + 1;
    stats.answers[index] = tally;
    if (draft !== null) cues.push(draft);
    const who = reply === null ? "failed" : `WHO ${reply.who.toUpperCase()}`;
    const answer = `${who}, ${draft === null ? "NONE" : `${draft.kind.toUpperCase()}: ${draft.text}`}`;
    const late = ms > RELAY_CUE_TIMEOUT_MS ? "  (over the relay's 5000 ms timeout)" : "";
    log(`        -> ${turn.trigger.padEnd(10)} ${String(ms).padStart(5)} ms  ${answer}${late}`);
    log(`           wanted: ${turn.expect}`);
  }
  log(
    `   latency: median ${median(latencies)} ms, worst ${Math.max(...latencies)} ms over ${latencies.length} calls`,
  );
}

function summarize(label, stats) {
  const { latencies, failed, late, answers } = stats;
  console.log(`\n== ${label}, ${RUNS} run${RUNS === 1 ? "" : "s"}`);
  console.log(
    `   latency: median ${median(latencies)} ms, p95 ${p95(latencies)} ms, worst ${Math.max(...latencies)} ms over ${latencies.length} calls`,
  );
  console.log(`   failed or unparseable: ${failed}, over ${RELAY_CUE_TIMEOUT_MS} ms: ${late}`);
  for (const [index, tally] of answers.entries()) {
    if (tally === undefined) continue;
    const counts = Object.entries(tally)
      .map(([key, count]) => `${key} ${count}`)
      .join(", ");
    console.log(`   turn ${index + 1} (wanted ${CONVERSATION[index].expect}): ${counts}`);
  }
}

const { source, profile } = await wearerProfile();
console.log(
  `cue eval: profile from ${source}${profile === null ? " (empty)" : ` (${profile.name}, ${profile.summary.length} characters)`}, brief for ${BRIEF.person.name} at ${BRIEF.person.company}, goal "${BRIEF.goal}"`,
);
const models = [
  ...(groq === null ? [] : [groqModel()]),
  openAiModel("luna-hermes", "none"),
  openAiModel("DeepSeek-V4.1-Flash", "none"),
  claudeModel(),
];
const stats = models.map(() => ({ latencies: [], failed: 0, late: 0, answers: [] }));
for (let run = 0; run < RUNS; run += 1) {
  for (const [index, model] of models.entries()) {
    await runModel(model, profile, stats[index], run === 0);
  }
}
for (const [index, model] of models.entries()) summarize(model.label, stats[index]);
