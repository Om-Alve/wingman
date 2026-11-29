import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { NotionOAuthConfig } from "./notion/oauth";
import { SEAL_KEY_BYTES } from "./notion/seal";
import { isTimeZone, processTimeZone } from "./time-zone";
import { DEFAULT_USAGE_LIMITS, type UsageLimits } from "./usage/meter";

// liveModel, when set, streams conversations; model still transcribes commands.
export type DeepgramConfig = { apiKey: string; model: string; liveModel?: string };

export type SonioxConfig = { apiKey: string; model: string };

// Which recogniser transcribes. Unset is Deepgram when it has a key; deepgram-flux is
// Deepgram with Flux streaming conversations.
export const STT_PROVIDERS = ["deepgram", "deepgram-flux", "soniox"] as const;

export type SttProvider = (typeof STT_PROVIDERS)[number];

export const DEFAULT_FLUX_MODEL = "flux-general-en";

export const DEFAULT_SONIOX_MODEL = "stt-rt-v6";

export type AnthropicConfig = {
  apiKey: string;
  model: string;
  briefModel: string;
  baseUrl: string | null;
};

export type ExaConfig = { apiKey: string };

export type XConfig = { bearerToken: string };

export type NotionConfig = {
  token: string;
  profilePageId: string;
  playbookPageId: string | null;
  parentPageId: string | null;
  conversationsDbId: string | null;
  conversationsDataSourceId: string | null;
  peopleDbId: string | null;
  peopleDataSourceId: string | null;
  wearerName: string | null;
  // Dev runs only: put in front of every title and name the live writes create, so a test
  // run's pages and playbook lines can be found and removed.
  testPrefix: string | null;
};

// Changes to the live coach that COACH_EXPERIMENTS can switch, so the gym can score each alone
// and together. Both are on by default; an empty list turns them off.
export const EXPERIMENTS = ["speculate", "avoid"] as const;

export type Experiment = (typeof EXPERIMENTS)[number];

const isExperiment = (name: string): name is Experiment =>
  (EXPERIMENTS as readonly string[]).includes(name);

// experiments is absent when none is on.
export type LiveConfig = {
  resumeGraceMs: number;
  maxMinutes: number;
  cueDebounceMs: number;
  cueMinGapMs: number;
  experiments?: ReadonlySet<Experiment>;
  // Starts deciding, matching, and writing a line for the other person's turn before the
  // recogniser ends it, and uses that work if the turn ends with the same words. Absent is off.
  preEndpoint?: boolean;
};

export type DecisionConfig = { baseUrl: string; apiKey: string; model: string };

export type OpenAiCompatConfig = {
  baseUrl: string;
  apiKey: string;
  cueModel: string;
  reasoningEffort: string;
};

export type GroqConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: string;
};

// Which model writes briefs. Claude is the default; openai uses the OpenAI-compatible endpoint,
// and groq the Groq model.
export type BriefWriterConfig =
  | { provider: "claude" }
  | { provider: "openai"; model: string; reasoningEffort: string }
  | { provider: "groq" };

// Which endpoint writes cues. Claude without a key falls to the rules.
export const CUE_PROVIDERS = ["openai", "groq", "claude"] as const;

export type CueProvider = (typeof CUE_PROVIDERS)[number];

export type Config = {
  port: number;
  databasePath: string;
  devRoutes: boolean;
  // A file that gets everything heard, decided, and shown, words included, while a bug is being
  // found. Null on every relay that is not being debugged.
  traceFile: string | null;
  // A speaker verification model in ONNX form, which lets the relay tell the wearer's voice from
  // anyone else's. Null leaves who spoke to the Even app's tags and the words.
  voiceprintModel: string | null;
  // The dev wearer, whom the dev routes pair glasses to and whose records .env names.
  // WEARER_NAME names them. Every other wearer signs up.
  owner: { uid: string; name: string };
  deepgram: DeepgramConfig | null;
  soniox: SonioxConfig | null;
  sttProvider: SttProvider | null;
  anthropic: AnthropicConfig | null;
  openAiCompat: OpenAiCompatConfig | null;
  groq: GroqConfig | null;
  // Unset keeps the order cues have always taken: the compatible endpoint, then Claude.
  cueProvider: CueProvider | null;
  decision: DecisionConfig | null;
  exa: ExaConfig | null;
  notion: NotionConfig | null;
  x: XConfig | null;
  timeZone: string;
  researchTimeoutMs: number;
  live: LiveConfig;
  // The fake calendar invents a meeting with Alex Chen. Meaningless with a real calendar.
  demoMeeting: boolean;
  briefWriter: BriefWriterConfig;
  usage: UsageLimits;
  // Lets each wearer sign in to their own Notion. secretsKey encrypts what their sign-in gives.
  notionOAuth: (NotionOAuthConfig & { secretsKey: Buffer }) | null;
};

export type ConfigResult = { ok: true; config: Config } | { ok: false; problems: string[] };

export const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const REPO_ROOT = resolve(RELAY_DIR, "../..");

const IN_MEMORY = ":memory:";

// The uid every dev pairing has always used, kept so an existing database keeps its talks.
export const OWNER_UID = "demo";
export const DEFAULT_OWNER_NAME = "Demo Wearer";

// Measured on Nov 26: GPT-6 Luna with reasoning off wrote grounded cues in about 2 seconds.
export const DEFAULT_CUE_MODEL = "luna-hermes";

export const DEFAULT_BRIEF_OPENAI_MODEL = "luna-hermes";

export const DEFAULT_GROQ_MODEL = "qwen/qwen3.8-27b";

export const DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1";

// The values Groq accepted on Nov 27, read from its 400 for an unknown one. "" leaves the
// parameter out. qwen/qwen3.8-27b did not reason then either; none pins that down.
const GROQ_REASONING_EFFORTS = [
  "",
  "none",
  "default",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

// The fastest current Claude model on the public API.
export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

// Zero is a real limit: it turns that use off.
const dailyLimit = z.coerce
  .number({ error: "must be an integer" })
  .int({ error: "must be an integer" })
  .min(0, { error: "must be zero or more" });

const ClaudeModelSchema = z.string().regex(/^claude-[a-z0-9.-]+$/, {
  error: `must be a Claude model id such as ${DEFAULT_ANTHROPIC_MODEL}`,
});

// Notion shows ids with or without hyphens. Requests use the hyphenated form.
const NotionIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/, {
    error: "must be a Notion id, 32 hex digits with or without hyphens",
  })
  .transform((id) => {
    const hex = id.replaceAll("-", "").toLowerCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  });

const DeepgramModelSchema = z.string().regex(/^[a-z0-9][a-z0-9.-]*$/, {
  error: "must be a Deepgram model name such as nova-3",
});

const NOTION_IDS = [
  "NOTION_PROFILE_PAGE_ID",
  "NOTION_PLAYBOOK_PAGE_ID",
  "NOTION_PARENT_PAGE_ID",
  "NOTION_CONVERSATIONS_DB_ID",
  "NOTION_CONVERSATIONS_DATA_SOURCE_ID",
  "NOTION_PEOPLE_DB_ID",
  "NOTION_PEOPLE_DATA_SOURCE_ID",
] as const;

const EnvSchema = z
  .object({
    PORT: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(1, { error: "must be from 1 to 65535" })
      .max(65535, { error: "must be from 1 to 65535" })
      .default(8787),
    DATABASE_PATH: z
      .string()
      .min(1)
      .default("./data/wingman.db")
      .transform((path) => (path === IN_MEMORY ? path : resolve(RELAY_DIR, path))),
    DEV_ROUTES: z
      .enum(["1", "0", "true", "false"], { error: "must be 1, 0, true, or false" })
      .default("false")
      .transform((flag) => flag === "1" || flag === "true"),
    DEEPGRAM_API_KEY: z
      .string()
      .regex(/^\S+$/, { error: "must not contain whitespace" })
      .optional(),
    DEEPGRAM_MODEL: DeepgramModelSchema.default("nova-3"),
    DEEPGRAM_LIVE_MODEL: DeepgramModelSchema.optional(),
    SONIOX_API_KEY: z.string().regex(/^\S+$/, { error: "must not contain whitespace" }).optional(),
    SONIOX_MODEL: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]*$/, {
        error: `must be a Soniox model name such as ${DEFAULT_SONIOX_MODEL}`,
      })
      .default(DEFAULT_SONIOX_MODEL),
    STT_PROVIDER: z
      .enum(STT_PROVIDERS, { error: "must be deepgram, deepgram-flux, or soniox" })
      .optional(),
    ANTHROPIC_API_KEY: z
      .string()
      .regex(/^\S+$/, { error: "must not contain whitespace" })
      .optional(),
    ANTHROPIC_MODEL: ClaudeModelSchema.default(DEFAULT_ANTHROPIC_MODEL),
    ANTHROPIC_BRIEF_MODEL: ClaudeModelSchema.optional(),
    ANTHROPIC_BASE_URL: z
      .url({ protocol: /^https$/, error: "must be an absolute https URL" })
      .optional(),
    OPENAI_COMPAT_BASE_URL: z
      .url({ protocol: /^https$/, error: "must be an absolute https URL" })
      .optional(),
    OPENAI_COMPAT_API_KEY: z
      .string()
      .regex(/^\S+$/, { error: "must not contain whitespace" })
      .optional(),
    LLM_CUE_MODEL: z
      .string()
      .regex(/^[A-Za-z0-9._-]+$/, {
        error: "must be a deployment or model name such as luna-hermes",
      })
      .default(DEFAULT_CUE_MODEL),
    LLM_CUE_REASONING_EFFORT: z
      .string()
      .regex(/^[a-z]*$/, { error: "must be a reasoning effort such as none or low, or empty" })
      .default("none"),
    LLM_CUE_PROVIDER: z
      .enum(CUE_PROVIDERS, { error: "must be openai, groq, or claude" })
      .optional(),
    GROQ_BASE_URL: z
      .url({ protocol: /^https$/, error: "must be an absolute https URL" })
      .default(DEFAULT_GROQ_BASE_URL),
    GROQ_API_KEY: z.string().regex(/^\S+$/, { error: "must not contain whitespace" }).optional(),
    GROQ_MODEL: z
      .string()
      .regex(/^[A-Za-z0-9._/-]+$/, {
        error: `must be a Groq model id such as ${DEFAULT_GROQ_MODEL}`,
      })
      .default(DEFAULT_GROQ_MODEL),
    GROQ_REASONING_EFFORT: z
      .enum(GROQ_REASONING_EFFORTS, {
        error: `must be one of ${GROQ_REASONING_EFFORTS.filter((effort) => effort !== "").join(", ")}, or empty`,
      })
      .default("none"),
    DECISION_BASE_URL: z
      .url({ protocol: /^https$/, error: "must be an absolute https URL" })
      .optional(),
    DECISION_API_KEY: z
      .string()
      .regex(/^\S+$/, { error: "must not contain whitespace" })
      .optional(),
    DECISION_MODEL: z
      .string()
      .regex(/^[A-Za-z0-9._-]+$/, { error: "must be a deployment name such as Decision-1.1" })
      .optional(),
    EXA_API_KEY: z.string().regex(/^\S+$/, { error: "must not contain whitespace" }).optional(),
    NOTION_TOKEN: z.string().regex(/^\S+$/, { error: "must not contain whitespace" }).optional(),
    NOTION_PROFILE_PAGE_ID: NotionIdSchema.optional(),
    NOTION_PLAYBOOK_PAGE_ID: NotionIdSchema.optional(),
    NOTION_PARENT_PAGE_ID: NotionIdSchema.optional(),
    NOTION_CONVERSATIONS_DB_ID: NotionIdSchema.optional(),
    NOTION_CONVERSATIONS_DATA_SOURCE_ID: NotionIdSchema.optional(),
    NOTION_PEOPLE_DB_ID: NotionIdSchema.optional(),
    NOTION_PEOPLE_DATA_SOURCE_ID: NotionIdSchema.optional(),
    X_BEARER_TOKEN: z.string().regex(/^\S+$/, { error: "must not contain whitespace" }).optional(),
    NOTION_TEST_PREFIX: z
      .string()
      .regex(/^\S/, { error: "must start with a visible character, such as [test] " })
      .max(40, { error: "must be at most 40 characters" })
      .optional(),
    TRACE_FILE: z
      .string()
      .transform((path) => resolve(RELAY_DIR, path))
      .optional(),
    VOICE_MODEL_PATH: z
      .string()
      .transform((path) => resolve(RELAY_DIR, path))
      .optional(),
    WEARER_NAME: z
      .string()
      .trim()
      .min(1)
      .max(80, { error: "must be at most 80 characters" })
      .optional(),
    DEFAULT_TIME_ZONE: z
      .string()
      .refine(isTimeZone, { error: "must be an IANA time zone such as Asia/Dubai" })
      .default(processTimeZone),
    RESEARCH_TIMEOUT_MS: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(1, { error: "must be a positive number of milliseconds" })
      .default(8_000),
    LIVE_RESUME_GRACE_MS: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be zero or a positive number of milliseconds" })
      .default(120_000),
    LIVE_MAX_MINUTES: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(1, { error: "must be a positive number of minutes" })
      .default(30),
    DAILY_BRIEFS: dailyLimit.default(DEFAULT_USAGE_LIMITS.wearer.briefs),
    DAILY_LIVE_MINUTES: dailyLimit.default(DEFAULT_USAGE_LIMITS.wearer.live_seconds / 60),
    DAILY_UTTERANCES: dailyLimit.default(DEFAULT_USAGE_LIMITS.wearer.utterances),
    DAILY_TOTAL_BRIEFS: dailyLimit.optional(),
    DAILY_TOTAL_LIVE_MINUTES: dailyLimit.optional(),
    PUBLIC_URL: z
      .url({ protocol: /^https?$/, error: "must be an http or https URL" })
      .transform((url) => new URL(url).origin)
      .optional(),
    NOTION_OAUTH_CLIENT_ID: z.string().optional(),
    NOTION_OAUTH_CLIENT_SECRET: z.string().optional(),
    SECRETS_KEY: z
      .string()
      .transform((key) => Buffer.from(key, "base64"))
      .refine((key) => key.byteLength === SEAL_KEY_BYTES, {
        error: `must be ${SEAL_KEY_BYTES} bytes in base64, as openssl rand -base64 ${SEAL_KEY_BYTES} prints`,
      })
      .optional(),
    CUE_DEBOUNCE_MS: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be zero or a positive number of milliseconds" })
      .default(250),
    CUE_MIN_GAP_MS: z.coerce
      .number({ error: "must be an integer" })
      .int({ error: "must be an integer" })
      .min(0, { error: "must be zero or a positive number of milliseconds" })
      .default(4_000),
    COACH_EXPERIMENTS: z
      .string()
      .default("speculate,avoid")
      .transform((list, ctx) => {
        const names = list
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name !== "");
        const unknown = names.filter((name) => !isExperiment(name));
        if (unknown.length === 0) return new Set(names.filter(isExperiment));
        ctx.addIssue({
          code: "custom",
          message: `must name only ${EXPERIMENTS.join(", ")}, separated by commas; unknown: ${unknown.join(", ")}`,
        });
        return z.NEVER;
      }),
    LIVE_PRE_ENDPOINT: z
      .enum(["1", "0", "true", "false"], { error: "must be 1, 0, true, or false" })
      .default("false")
      .transform((flag) => flag === "1" || flag === "true"),
    DEMO_MEETING: z
      .enum(["1", "0", "true", "false"], { error: "must be 1, 0, true, or false" })
      .default("false")
      .transform((flag) => flag === "1" || flag === "true"),
    LLM_BRIEF_PROVIDER: z
      .enum(["claude", "openai", "groq"], { error: "must be claude, openai, or groq" })
      .default("claude"),
    LLM_BRIEF_MODEL: z
      .string()
      .regex(/^[A-Za-z0-9._-]+$/, {
        error: "must be a deployment or model name such as luna-hermes",
      })
      .default(DEFAULT_BRIEF_OPENAI_MODEL),
    LLM_BRIEF_REASONING_EFFORT: z
      .string()
      .regex(/^[a-z]*$/, { error: "must be a reasoning effort such as none or low, or empty" })
      .default("low"),
  })
  .superRefine((env, ctx) => {
    const compatUrl = env.OPENAI_COMPAT_BASE_URL !== undefined;
    const compatKey = env.OPENAI_COMPAT_API_KEY !== undefined;
    if (compatUrl && !compatKey) {
      ctx.addIssue({
        code: "custom",
        path: ["OPENAI_COMPAT_API_KEY"],
        message: "is required when OPENAI_COMPAT_BASE_URL is set",
      });
    }
    if (compatKey && !compatUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["OPENAI_COMPAT_BASE_URL"],
        message: "is required when OPENAI_COMPAT_API_KEY is set",
      });
    }
    const decision = {
      DECISION_BASE_URL: env.DECISION_BASE_URL,
      DECISION_API_KEY: env.DECISION_API_KEY,
      DECISION_MODEL: env.DECISION_MODEL,
    };
    const decisionSet = Object.entries(decision).filter(([, value]) => value !== undefined);
    if (decisionSet.length > 0) {
      for (const [name, value] of Object.entries(decision)) {
        if (value !== undefined) continue;
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: `is required when ${decisionSet.map(([set]) => set).join(" and ")} ${decisionSet.length === 1 ? "is" : "are"} set`,
        });
      }
    }
    const signIn = {
      NOTION_OAUTH_CLIENT_ID: env.NOTION_OAUTH_CLIENT_ID,
      NOTION_OAUTH_CLIENT_SECRET: env.NOTION_OAUTH_CLIENT_SECRET,
      SECRETS_KEY: env.SECRETS_KEY,
    };
    // PUBLIC_URL alone turns nothing on, so it may be set without the rest.
    if (Object.values(signIn).some((value) => value !== undefined)) {
      for (const [name, value] of Object.entries({ ...signIn, PUBLIC_URL: env.PUBLIC_URL })) {
        if (value !== undefined) continue;
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "is required for wearers to sign in to Notion",
        });
      }
    }
    const notionToken = env.NOTION_TOKEN !== undefined;
    const profilePage = env.NOTION_PROFILE_PAGE_ID !== undefined;
    if (notionToken && !profilePage) {
      ctx.addIssue({
        code: "custom",
        path: ["NOTION_PROFILE_PAGE_ID"],
        message: "is required when NOTION_TOKEN is set",
      });
    }
    if (profilePage && !notionToken) {
      ctx.addIssue({
        code: "custom",
        path: ["NOTION_TOKEN"],
        message: "is required when NOTION_PROFILE_PAGE_ID is set",
      });
    }
    if (env.LLM_BRIEF_PROVIDER === "openai" && !compatUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["LLM_BRIEF_PROVIDER"],
        message: "openai needs OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_API_KEY",
      });
    }
    if (env.LLM_CUE_PROVIDER === "openai" && !compatUrl) {
      ctx.addIssue({
        code: "custom",
        path: ["LLM_CUE_PROVIDER"],
        message: "openai needs OPENAI_COMPAT_BASE_URL and OPENAI_COMPAT_API_KEY",
      });
    }
    for (const name of ["LLM_CUE_PROVIDER", "LLM_BRIEF_PROVIDER"] as const) {
      if (env[name] === "groq" && env.GROQ_API_KEY === undefined) {
        ctx.addIssue({ code: "custom", path: [name], message: "groq needs GROQ_API_KEY" });
      }
    }
    const sttKey = env.STT_PROVIDER === "soniox" ? "SONIOX_API_KEY" : "DEEPGRAM_API_KEY";
    if (env.STT_PROVIDER !== undefined && env[sttKey] === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["STT_PROVIDER"],
        message: `${env.STT_PROVIDER} needs ${sttKey}`,
      });
    }
    const liveModel = env.DEEPGRAM_LIVE_MODEL;
    if (
      env.STT_PROVIDER === "deepgram-flux" &&
      liveModel !== undefined &&
      !liveModel.startsWith("flux-")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["DEEPGRAM_LIVE_MODEL"],
        message: `must be a Flux model such as ${DEFAULT_FLUX_MODEL} when STT_PROVIDER is deepgram-flux`,
      });
    }
    if (env.NOTION_TEST_PREFIX !== undefined && !env.DEV_ROUTES) {
      ctx.addIssue({
        code: "custom",
        path: ["NOTION_TEST_PREFIX"],
        message: "is only allowed when DEV_ROUTES is on",
      });
    }
    if (env.TRACE_FILE !== undefined && !env.DEV_ROUTES) {
      ctx.addIssue({
        code: "custom",
        path: ["TRACE_FILE"],
        message: "is only allowed when DEV_ROUTES is on",
      });
    }
  });

function unlessBlank(value: string | undefined): string | undefined {
  return value === "" ? undefined : value;
}

export function parseConfig(env: Record<string, string | undefined>): ConfigResult {
  const parsed = EnvSchema.safeParse({
    PORT: env.PORT,
    DATABASE_PATH: env.DATABASE_PATH,
    DEV_ROUTES: env.DEV_ROUTES,
    DEEPGRAM_API_KEY: unlessBlank(env.DEEPGRAM_API_KEY),
    DEEPGRAM_MODEL: unlessBlank(env.DEEPGRAM_MODEL),
    DEEPGRAM_LIVE_MODEL: unlessBlank(env.DEEPGRAM_LIVE_MODEL),
    SONIOX_API_KEY: unlessBlank(env.SONIOX_API_KEY),
    SONIOX_MODEL: unlessBlank(env.SONIOX_MODEL),
    STT_PROVIDER: unlessBlank(env.STT_PROVIDER),
    ANTHROPIC_API_KEY: unlessBlank(env.ANTHROPIC_API_KEY),
    ANTHROPIC_MODEL: unlessBlank(env.ANTHROPIC_MODEL),
    ANTHROPIC_BRIEF_MODEL: unlessBlank(env.ANTHROPIC_BRIEF_MODEL),
    ANTHROPIC_BASE_URL: unlessBlank(env.ANTHROPIC_BASE_URL),
    OPENAI_COMPAT_BASE_URL: unlessBlank(env.OPENAI_COMPAT_BASE_URL),
    OPENAI_COMPAT_API_KEY: unlessBlank(env.OPENAI_COMPAT_API_KEY),
    LLM_CUE_MODEL: unlessBlank(env.LLM_CUE_MODEL),
    // An empty effort is meaningful: it leaves the parameter out of the request.
    LLM_CUE_REASONING_EFFORT: env.LLM_CUE_REASONING_EFFORT,
    LLM_CUE_PROVIDER: unlessBlank(env.LLM_CUE_PROVIDER),
    GROQ_BASE_URL: unlessBlank(env.GROQ_BASE_URL),
    GROQ_API_KEY: unlessBlank(env.GROQ_API_KEY),
    GROQ_MODEL: unlessBlank(env.GROQ_MODEL),
    // An empty effort is meaningful: it leaves the parameter out of the request.
    GROQ_REASONING_EFFORT: env.GROQ_REASONING_EFFORT,
    DECISION_BASE_URL: unlessBlank(env.DECISION_BASE_URL),
    DECISION_API_KEY: unlessBlank(env.DECISION_API_KEY),
    DECISION_MODEL: unlessBlank(env.DECISION_MODEL),
    EXA_API_KEY: unlessBlank(env.EXA_API_KEY),
    NOTION_TOKEN: unlessBlank(env.NOTION_TOKEN),
    ...Object.fromEntries(NOTION_IDS.map((name) => [name, unlessBlank(env[name])])),
    WEARER_NAME: unlessBlank(env.WEARER_NAME),
    NOTION_TEST_PREFIX: unlessBlank(env.NOTION_TEST_PREFIX),
    TRACE_FILE: unlessBlank(env.TRACE_FILE),
    VOICE_MODEL_PATH: unlessBlank(env.VOICE_MODEL_PATH),
    X_BEARER_TOKEN: unlessBlank(env.X_BEARER_TOKEN),
    DEFAULT_TIME_ZONE: unlessBlank(env.DEFAULT_TIME_ZONE),
    RESEARCH_TIMEOUT_MS: unlessBlank(env.RESEARCH_TIMEOUT_MS),
    LIVE_RESUME_GRACE_MS: unlessBlank(env.LIVE_RESUME_GRACE_MS),
    LIVE_MAX_MINUTES: unlessBlank(env.LIVE_MAX_MINUTES),
    DAILY_BRIEFS: unlessBlank(env.DAILY_BRIEFS),
    DAILY_LIVE_MINUTES: unlessBlank(env.DAILY_LIVE_MINUTES),
    DAILY_UTTERANCES: unlessBlank(env.DAILY_UTTERANCES),
    DAILY_TOTAL_BRIEFS: unlessBlank(env.DAILY_TOTAL_BRIEFS),
    DAILY_TOTAL_LIVE_MINUTES: unlessBlank(env.DAILY_TOTAL_LIVE_MINUTES),
    PUBLIC_URL: unlessBlank(env.PUBLIC_URL),
    NOTION_OAUTH_CLIENT_ID: unlessBlank(env.NOTION_OAUTH_CLIENT_ID),
    NOTION_OAUTH_CLIENT_SECRET: unlessBlank(env.NOTION_OAUTH_CLIENT_SECRET),
    SECRETS_KEY: unlessBlank(env.SECRETS_KEY),
    CUE_DEBOUNCE_MS: unlessBlank(env.CUE_DEBOUNCE_MS),
    CUE_MIN_GAP_MS: unlessBlank(env.CUE_MIN_GAP_MS),
    // An empty list is meaningful: it turns off the default experiments.
    COACH_EXPERIMENTS: env.COACH_EXPERIMENTS,
    LIVE_PRE_ENDPOINT: unlessBlank(env.LIVE_PRE_ENDPOINT),
    DEMO_MEETING: unlessBlank(env.DEMO_MEETING),
    LLM_BRIEF_PROVIDER: unlessBlank(env.LLM_BRIEF_PROVIDER),
    LLM_BRIEF_MODEL: unlessBlank(env.LLM_BRIEF_MODEL),
    // An empty effort is meaningful: it leaves the parameter out of the request.
    LLM_BRIEF_REASONING_EFFORT: env.LLM_BRIEF_REASONING_EFFORT,
  });
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`),
    };
  }
  const {
    DEEPGRAM_API_KEY: deepgramKey,
    DEEPGRAM_MODEL: deepgramModel,
    STT_PROVIDER: sttProvider,
    SONIOX_API_KEY: sonioxKey,
    ANTHROPIC_API_KEY: anthropicKey,
    ANTHROPIC_MODEL: anthropicModel,
    ANTHROPIC_BRIEF_MODEL: briefModel = anthropicModel,
    ANTHROPIC_BASE_URL: anthropicBaseUrl,
    OPENAI_COMPAT_BASE_URL: compatBaseUrl,
    OPENAI_COMPAT_API_KEY: compatKey,
    GROQ_API_KEY: groqKey,
    DECISION_BASE_URL: decisionBaseUrl,
    DECISION_API_KEY: decisionKey,
    DECISION_MODEL: decisionModel,
    EXA_API_KEY: exaKey,
    NOTION_TOKEN: notionToken,
    NOTION_PROFILE_PAGE_ID: profilePageId,
    X_BEARER_TOKEN: xToken,
    COACH_EXPERIMENTS: experiments,
    DAILY_TOTAL_BRIEFS: totalBriefs,
    DAILY_TOTAL_LIVE_MINUTES: totalLiveMinutes,
    PUBLIC_URL: publicUrl,
    NOTION_OAUTH_CLIENT_ID: notionClientId,
    NOTION_OAUTH_CLIENT_SECRET: notionClientSecret,
    SECRETS_KEY: secretsKey,
  } = parsed.data;
  const liveModel =
    parsed.data.DEEPGRAM_LIVE_MODEL ??
    (sttProvider === "deepgram-flux" ? DEFAULT_FLUX_MODEL : undefined);
  return {
    ok: true,
    config: {
      port: parsed.data.PORT,
      databasePath: parsed.data.DATABASE_PATH,
      devRoutes: parsed.data.DEV_ROUTES,
      traceFile: parsed.data.TRACE_FILE ?? null,
      voiceprintModel: parsed.data.VOICE_MODEL_PATH ?? null,
      owner: { uid: OWNER_UID, name: parsed.data.WEARER_NAME ?? DEFAULT_OWNER_NAME },
      deepgram:
        deepgramKey === undefined
          ? null
          : {
              apiKey: deepgramKey,
              model: deepgramModel,
              ...(liveModel === undefined ? {} : { liveModel }),
            },
      soniox:
        sonioxKey === undefined ? null : { apiKey: sonioxKey, model: parsed.data.SONIOX_MODEL },
      sttProvider: sttProvider ?? null,
      anthropic:
        anthropicKey === undefined
          ? null
          : {
              apiKey: anthropicKey,
              model: anthropicModel,
              briefModel,
              baseUrl: anthropicBaseUrl ?? null,
            },
      openAiCompat:
        compatBaseUrl === undefined || compatKey === undefined
          ? null
          : {
              baseUrl: compatBaseUrl,
              apiKey: compatKey,
              cueModel: parsed.data.LLM_CUE_MODEL,
              reasoningEffort: parsed.data.LLM_CUE_REASONING_EFFORT,
            },
      groq:
        groqKey === undefined
          ? null
          : {
              baseUrl: parsed.data.GROQ_BASE_URL,
              apiKey: groqKey,
              model: parsed.data.GROQ_MODEL,
              reasoningEffort: parsed.data.GROQ_REASONING_EFFORT,
            },
      cueProvider: parsed.data.LLM_CUE_PROVIDER ?? null,
      decision:
        decisionBaseUrl === undefined || decisionKey === undefined || decisionModel === undefined
          ? null
          : { baseUrl: decisionBaseUrl, apiKey: decisionKey, model: decisionModel },
      exa: exaKey === undefined ? null : { apiKey: exaKey },
      notion:
        notionToken === undefined || profilePageId === undefined
          ? null
          : {
              token: notionToken,
              profilePageId,
              playbookPageId: parsed.data.NOTION_PLAYBOOK_PAGE_ID ?? null,
              parentPageId: parsed.data.NOTION_PARENT_PAGE_ID ?? null,
              conversationsDbId: parsed.data.NOTION_CONVERSATIONS_DB_ID ?? null,
              conversationsDataSourceId: parsed.data.NOTION_CONVERSATIONS_DATA_SOURCE_ID ?? null,
              peopleDbId: parsed.data.NOTION_PEOPLE_DB_ID ?? null,
              peopleDataSourceId: parsed.data.NOTION_PEOPLE_DATA_SOURCE_ID ?? null,
              wearerName: parsed.data.WEARER_NAME ?? null,
              testPrefix: parsed.data.NOTION_TEST_PREFIX ?? null,
            },
      x: xToken === undefined ? null : { bearerToken: xToken },
      timeZone: parsed.data.DEFAULT_TIME_ZONE,
      researchTimeoutMs: parsed.data.RESEARCH_TIMEOUT_MS,
      live: {
        resumeGraceMs: parsed.data.LIVE_RESUME_GRACE_MS,
        maxMinutes: parsed.data.LIVE_MAX_MINUTES,
        cueDebounceMs: parsed.data.CUE_DEBOUNCE_MS,
        cueMinGapMs: parsed.data.CUE_MIN_GAP_MS,
        ...(experiments === undefined || experiments.size === 0 ? {} : { experiments }),
        preEndpoint: parsed.data.LIVE_PRE_ENDPOINT,
      },
      demoMeeting: parsed.data.DEMO_MEETING,
      briefWriter:
        parsed.data.LLM_BRIEF_PROVIDER === "openai"
          ? {
              provider: "openai",
              model: parsed.data.LLM_BRIEF_MODEL,
              reasoningEffort: parsed.data.LLM_BRIEF_REASONING_EFFORT,
            }
          : { provider: parsed.data.LLM_BRIEF_PROVIDER },
      usage: {
        wearer: {
          briefs: parsed.data.DAILY_BRIEFS,
          live_seconds: parsed.data.DAILY_LIVE_MINUTES * 60,
          utterances: parsed.data.DAILY_UTTERANCES,
        },
        total: {
          ...(totalBriefs === undefined ? {} : { briefs: totalBriefs }),
          ...(totalLiveMinutes === undefined ? {} : { live_seconds: totalLiveMinutes * 60 }),
        },
      },
      notionOAuth:
        notionClientId === undefined ||
        notionClientSecret === undefined ||
        publicUrl === undefined ||
        secretsKey === undefined
          ? null
          : { clientId: notionClientId, clientSecret: notionClientSecret, publicUrl, secretsKey },
    },
  };
}
