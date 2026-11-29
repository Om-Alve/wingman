import { existsSync } from "node:fs";
import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { type Config, parseConfig, RELAY_DIR, REPO_ROOT } from "../config";
import type { CallCounter, ClaudeJudgeClient, LunaClient } from "./models";

export const GYM_DIR = resolve(RELAY_DIR, "gym");
export const SCENARIOS_FILE = resolve(GYM_DIR, "scenarios.json");
export const RUNS_DIR = resolve(GYM_DIR, "runs");
export const HISTORY_FILE = resolve(GYM_DIR, "history.tsv");
export const FROZEN_FILE = resolve(GYM_DIR, "frozen-dev.json");
export const BRIEFS_FILE = resolve(GYM_DIR, "briefs-dev.json");
export const RECALL_FILE = resolve(GYM_DIR, "recall.json");

const GymEnvSchema = z.object({
  GYM_PEOPLE_MODEL: z
    .string()
    .regex(/^[A-Za-z0-9._-]+$/)
    .default("luna-hermes"),
  GYM_JUDGE_MODEL: z
    .string()
    .regex(/^claude-[a-z0-9.-]+$/)
    .default("claude-opus-5-5"),
});

export type GymEnv = {
  config: Config;
  peopleModel: string;
  judgeModel: string;
  luna(calls: CallCounter): LunaClient;
  judge(calls: CallCounter): ClaudeJudgeClient;
};

export class GymSetupError extends Error {}

export function loadGymEnv(): GymEnv {
  const envFile = resolve(REPO_ROOT, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const parsed = parseConfig(process.env);
  if (!parsed.ok) throw new GymSetupError(`config: ${parsed.problems.join("; ")}`);
  const { config } = parsed;
  const { openAiCompat, anthropic } = config;
  if (openAiCompat === null || anthropic === null) {
    throw new GymSetupError(
      "the gym needs OPENAI_COMPAT_BASE_URL, OPENAI_COMPAT_API_KEY, and ANTHROPIC_API_KEY in the repository root .env",
    );
  }
  const gym = GymEnvSchema.safeParse({
    GYM_PEOPLE_MODEL: process.env.GYM_PEOPLE_MODEL || undefined,
    GYM_JUDGE_MODEL: process.env.GYM_JUDGE_MODEL || undefined,
  });
  if (!gym.success) {
    throw new GymSetupError(
      `config: ${gym.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}`,
    );
  }
  const peopleModel = gym.data.GYM_PEOPLE_MODEL;
  const judgeModel = gym.data.GYM_JUDGE_MODEL;
  const client = new Anthropic({
    apiKey: anthropic.apiKey,
    maxRetries: 0,
    ...(anthropic.baseUrl === null ? {} : { baseURL: anthropic.baseUrl }),
  });
  return {
    config,
    peopleModel,
    judgeModel,
    luna: (calls) => ({
      baseUrl: openAiCompat.baseUrl,
      apiKey: openAiCompat.apiKey,
      model: peopleModel,
      calls,
    }),
    judge: (calls) => ({ client, model: judgeModel, calls }),
  };
}
