// The files the gym reads, each built once from real model calls and committed: the frozen
// conversations with their need labels and the real briefs with prepared answers, which replay
// reads, and the wearer's recall of its own record, which the closed loop reads.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { createKeptAliveFetch } from "../ports/fetch";
import { createDecisionGrounding } from "../ports/grounding";
import { createRuleBasedLlm } from "../ports/llm";
import { createClaudeLlm } from "../ports/llm-claude";
import { createOpenAiCompatBrief } from "../ports/llm-openai";
import { type BriefWriters, buildBrief, type CachedBrief, type CachedBriefs } from "./briefs";
import { BRIEFS_FILE, FROZEN_FILE, loadGymEnv, RECALL_FILE } from "./env";
import { type Judgment, judgeConversation } from "./judge";
import { claudeTool, newCallCounter } from "./models";
import { buildRecall, type CachedRecalls, type RecallWriter } from "./recall";
import {
  type FrozenConversation,
  type FrozenSet,
  freezeRow,
  type SourceRow,
  SourceRowSchema,
  withNeeds,
} from "./replay";
import type { TurnRecord } from "./run";
import type { Scenario } from "./scenario";

export type JudgeNeeds = (
  scenario: Scenario,
  turns: readonly TurnRecord[],
) => Promise<Judgment["counterpartTurns"]>;

// The frozen turns as the judge reads a conversation.
export function turnRecordsOf(conversation: FrozenConversation): TurnRecord[] {
  return conversation.turns.map((turn, index) => ({
    index,
    speaker: turn.speaker,
    text: turn.text,
    heard: turn.segments.map((segment) => segment.text),
    voiceId: turn.voiceId,
    startedAtMs: turn.startedAtMs,
    endedAtMs: turn.endedAtMs,
    decidedSpeaker: null,
    replyDelayMs: turn.replyDelayMs,
    shownCueId: null,
    usedCue: false,
  }));
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    out.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  }
  return out;
}

const RunMetaSchema = z.looseObject({ commit: z.string() });

// The conversations of a finished run in which the wearer ignored the coach, one per dev
// scenario, each judged once with no cues for what every turn of theirs needed.
export async function freeze(
  runDir: string,
  scenarios: readonly Scenario[],
  judgeNeeds: JudgeNeeds,
  judgeModel: string,
): Promise<FrozenSet> {
  const rows: SourceRow[] = readFileSync(resolve(runDir, "conversations.jsonl"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => SourceRowSchema.parse(JSON.parse(line)));
  const meta = RunMetaSchema.parse(JSON.parse(readFileSync(resolve(runDir, "meta.json"), "utf8")));
  const dev = new Map(
    scenarios
      .filter((scenario) => scenario.split === "dev")
      .map((scenario) => [scenario.id, scenario]),
  );
  const ignored = rows
    .filter((row) => row.policy === "ignores" && dev.has(row.scenarioId))
    .sort((a, b) => a.scenarioId.localeCompare(b.scenarioId))
    .map(freezeRow);
  const conversations = await inBatches(ignored, 8, async (conversation) => {
    const scenario = dev.get(conversation.scenarioId);
    if (scenario === undefined) throw new Error(`no scenario ${conversation.scenarioId}`);
    return withNeeds(conversation, await judgeNeeds(scenario, turnRecordsOf(conversation)));
  });
  return {
    source: { run: basename(runDir), commit: meta.commit, policy: "ignores" },
    judgeModel,
    conversations,
  };
}

export async function freezeMain(argv: readonly string[], scenarios: Scenario[]): Promise<void> {
  const [run] = argv.filter((arg) => arg !== "--");
  if (run === undefined) throw new Error("usage: gym:freeze -- <run directory>");
  const env = loadGymEnv();
  const calls = newCallCounter();
  const set = await freeze(
    resolve(run),
    scenarios,
    async (scenario, turns) =>
      (await judgeConversation(env.judge(calls), scenario, turns, [])).counterpartTurns,
    env.judgeModel,
  );
  writeFileSync(FROZEN_FILE, `${JSON.stringify(set, null, 2)}\n`);
  process.stdout.write(
    `gym: froze ${set.conversations.length} conversations from ${set.source.run} with ${calls.judge} judge calls into ${FROZEN_FILE}\n`,
  );
}

export async function briefsMain(scenarios: Scenario[]): Promise<void> {
  const env = loadGymEnv();
  const { anthropic, openAiCompat, decision, briefWriter } = env.config;
  if (anthropic === null) throw new Error("gym:briefs needs ANTHROPIC_API_KEY, as the relay does");
  const client = new Anthropic({
    apiKey: anthropic.apiKey,
    maxRetries: 0,
    ...(anthropic.baseUrl === null ? {} : { baseURL: anthropic.baseUrl }),
  });
  const rules = createRuleBasedLlm();
  const claude = createClaudeLlm({
    client,
    model: anthropic.model,
    briefModel: anthropic.briefModel,
    fallback: rules,
  });
  const writers: BriefWriters = {
    prepareAnswers: claude.prepareAnswers,
    writeBrief:
      briefWriter.provider === "openai" && openAiCompat !== null
        ? createOpenAiCompatBrief({
            dialect: "azure",
            baseUrl: openAiCompat.baseUrl,
            apiKey: openAiCompat.apiKey,
            model: briefWriter.model,
            reasoningEffort: briefWriter.reasoningEffort,
            fetchImpl: fetch,
            fallback: rules,
          })
        : claude.writeBrief,
  };
  const grounding =
    decision === null
      ? null
      : createDecisionGrounding({
          baseUrl: decision.baseUrl,
          apiKey: decision.apiKey,
          model: decision.model,
          fetchImpl: createKeptAliveFetch(),
        });
  const dev = scenarios.filter((scenario) => scenario.split === "dev");
  const briefs: CachedBrief[] = await inBatches(dev, 6, async (scenario) => {
    const built = await buildBrief(scenario, writers, grounding);
    process.stdout.write(
      `${scenario.id}: answers written ${built.answers.written}, fit ${built.answers.fit}, supported ${built.answers.supported}, attempts ${built.attempts}\n`,
    );
    return built;
  });
  const cached: CachedBriefs = {
    builtAt: new Date().toISOString(),
    briefModel:
      briefWriter.provider === "openai" && openAiCompat !== null
        ? briefWriter.model
        : anthropic.briefModel,
    answersModel: anthropic.briefModel,
    groundingModel: decision?.model ?? null,
    briefs,
  };
  writeFileSync(BRIEFS_FILE, `${JSON.stringify(cached, null, 2)}\n`);
  process.stdout.write(`gym: wrote ${briefs.length} briefs into ${BRIEFS_FILE}\n`);
}

const RECALL_TOOL_NAME = "record_recall";

const RECALL_TOOL: Anthropic.Tool = {
  name: RECALL_TOOL_NAME,
  description: "Record the rewritten profile.",
  input_schema: {
    type: "object",
    properties: {
      recall: { type: "string", description: "The whole rewrite, with its headings." },
    },
    required: ["recall"],
  },
};

const RecallAnswerSchema = z.object({ recall: z.string() });

// Every scenario, dev and test: the closed loop plays both.
export async function recallMain(scenarios: Scenario[]): Promise<void> {
  const env = loadGymEnv();
  const calls = newCallCounter();
  const judge = env.judge(calls);
  // An answer that is not a recall comes back empty, which buildRecall writes again.
  const write: RecallWriter = async (system, user) => {
    const value = await claudeTool(judge, {
      system: `${system}\nAlways answer by calling the ${RECALL_TOOL_NAME} tool exactly once. Never answer in plain text.`,
      user,
      tool: RECALL_TOOL,
      maxTokens: 8_000,
      timeoutMs: 120_000,
    });
    const parsed = RecallAnswerSchema.safeParse(value);
    return parsed.success ? parsed.data.recall : "";
  };
  const recalls = await inBatches(scenarios, 6, async (scenario) => {
    const built = await buildRecall(scenario, write);
    process.stdout.write(
      `${scenario.id}: attempts ${built.attempts}, ${built.recall.length} characters\n`,
    );
    return built;
  });
  const cached: CachedRecalls = {
    builtAt: new Date().toISOString(),
    model: env.judgeModel,
    recalls,
  };
  writeFileSync(RECALL_FILE, `${JSON.stringify(cached, null, 2)}\n`);
  process.stdout.write(
    `gym: wrote ${recalls.length} recalls with ${calls.judge} judge calls into ${RECALL_FILE}\n`,
  );
}
