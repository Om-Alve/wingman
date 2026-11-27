import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MINIAPP_PATHS } from "@backchannel/shared";
import { z } from "zod";
import { isTimeZone, processTimeZone } from "./time-zone";

export type TelegramConfig = { botToken: string; botUsername: string };

export type DeepgramConfig = { apiKey: string; model: string };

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

export type LiveConfig = {
  resumeGraceMs: number;
  maxMinutes: number;
  cueDebounceMs: number;
  cueMinGapMs: number;
};

export type DecisionConfig = { baseUrl: string; apiKey: string; model: string };

export type OpenAiCompatConfig = {
  baseUrl: string;
  apiKey: string;
  cueModel: string;
  reasoningEffort: string;
};

// Which model writes briefs. Claude is the default; openai uses the OpenAI-compatible endpoint.
export type BriefWriterConfig =
  | { provider: "claude" }
  | { provider: "openai"; model: string; reasoningEffort: string };

export type Config = {
  port: number;
  databasePath: string;
  devRoutes: boolean;
  telegram: TelegramConfig | null;
  deepgram: DeepgramConfig | null;
  anthropic: AnthropicConfig | null;
  openAiCompat: OpenAiCompatConfig | null;
  decision: DecisionConfig | null;
  exa: ExaConfig | null;
  notion: NotionConfig | null;
  x: XConfig | null;
  publicUrl: string | null;
  miniappDist: string;
  timeZone: string;
  deckUrl: string | null;
  researchTimeoutMs: number;
  live: LiveConfig;
  // The fake calendar invents a meeting with Alex Chen. Meaningless with a real calendar.
  demoMeeting: boolean;
  briefWriter: BriefWriterConfig;
};

export function miniappUrl(publicUrl: string): string {
  return `${publicUrl}${MINIAPP_PATHS.app}`;
}

export type ConfigResult = { ok: true; config: Config } | { ok: false; problems: string[] };

export const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const REPO_ROOT = resolve(RELAY_DIR, "../..");

const IN_MEMORY = ":memory:";

const PublicUrlSchema = z.string().transform((raw, ctx) => {
  const url = URL.parse(raw);
  if (url === null) {
    ctx.addIssue({ code: "custom", message: "must be an absolute https:// URL" });
    return z.NEVER;
  }
  if (url.protocol !== "https:") {
    ctx.addIssue({
      code: "custom",
      message: "must start with https://, because Telegram opens Mini Apps only over HTTPS",
    });
    return z.NEVER;
  }
  if (url.search !== "" || url.hash !== "" || raw.includes("?") || raw.includes("#")) {
    ctx.addIssue({ code: "custom", message: "must not have a query or fragment" });
    return z.NEVER;
  }
  return url.href.replace(/\/$/, "");
});

// Measured on Nov 26: GPT-6 Luna with reasoning off wrote grounded cues in about 2 seconds.
export const DEFAULT_CUE_MODEL = "luna-hermes";

export const DEFAULT_BRIEF_OPENAI_MODEL = "luna-hermes";

// The fastest current Claude model on the public API.
export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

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
      .default("./data/backchannel.db")
      .transform((path) => (path === IN_MEMORY ? path : resolve(RELAY_DIR, path))),
    DEV_ROUTES: z
      .enum(["1", "0", "true", "false"], { error: "must be 1, 0, true, or false" })
      .default("false")
      .transform((flag) => flag === "1" || flag === "true"),
    TELEGRAM_BOT_TOKEN: z
      .string()
      .regex(/^\d+:[A-Za-z0-9_-]{35,}$/, {
        error: "must look like <digits>:<35 or more letters, digits, _ or ->",
      })
      .optional(),
    TELEGRAM_BOT_USERNAME: z
      .string()
      .regex(/^[A-Za-z0-9_]{5,32}$/, {
        error: "must be the bot username without @, 5 to 32 letters, digits, or _",
      })
      .optional(),
    DEEPGRAM_API_KEY: z
      .string()
      .regex(/^\S+$/, { error: "must not contain whitespace" })
      .optional(),
    DEEPGRAM_MODEL: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.-]*$/, {
        error: "must be a Deepgram model name such as nova-3",
      })
      .default("nova-3"),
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
    WEARER_NAME: z
      .string()
      .trim()
      .min(1)
      .max(80, { error: "must be at most 80 characters" })
      .optional(),
    PUBLIC_URL: PublicUrlSchema.optional(),
    MINIAPP_DIST: z
      .string()
      .min(1)
      .default("apps/miniapp/dist")
      .transform((path) => resolve(REPO_ROOT, path)),
    DEFAULT_TIME_ZONE: z
      .string()
      .refine(isTimeZone, { error: "must be an IANA time zone such as Asia/Dubai" })
      .default(processTimeZone),
    DECK_URL: z.url({ protocol: /^https$/, error: "must be an absolute https URL" }).optional(),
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
    DEMO_MEETING: z
      .enum(["1", "0", "true", "false"], { error: "must be 1, 0, true, or false" })
      .default("false")
      .transform((flag) => flag === "1" || flag === "true"),
    LLM_BRIEF_PROVIDER: z
      .enum(["claude", "openai"], { error: "must be claude or openai" })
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
    const token = env.TELEGRAM_BOT_TOKEN !== undefined;
    const username = env.TELEGRAM_BOT_USERNAME !== undefined;
    if (token && !username) {
      ctx.addIssue({
        code: "custom",
        path: ["TELEGRAM_BOT_USERNAME"],
        message: "is required when TELEGRAM_BOT_TOKEN is set",
      });
    }
    if (username && !token) {
      ctx.addIssue({
        code: "custom",
        path: ["TELEGRAM_BOT_TOKEN"],
        message: "is required when TELEGRAM_BOT_USERNAME is set",
      });
    }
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
    if (env.NOTION_TEST_PREFIX !== undefined && !env.DEV_ROUTES) {
      ctx.addIssue({
        code: "custom",
        path: ["NOTION_TEST_PREFIX"],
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
    TELEGRAM_BOT_TOKEN: unlessBlank(env.TELEGRAM_BOT_TOKEN),
    TELEGRAM_BOT_USERNAME: unlessBlank(env.TELEGRAM_BOT_USERNAME),
    DEEPGRAM_API_KEY: unlessBlank(env.DEEPGRAM_API_KEY),
    DEEPGRAM_MODEL: unlessBlank(env.DEEPGRAM_MODEL),
    ANTHROPIC_API_KEY: unlessBlank(env.ANTHROPIC_API_KEY),
    ANTHROPIC_MODEL: unlessBlank(env.ANTHROPIC_MODEL),
    ANTHROPIC_BRIEF_MODEL: unlessBlank(env.ANTHROPIC_BRIEF_MODEL),
    ANTHROPIC_BASE_URL: unlessBlank(env.ANTHROPIC_BASE_URL),
    OPENAI_COMPAT_BASE_URL: unlessBlank(env.OPENAI_COMPAT_BASE_URL),
    OPENAI_COMPAT_API_KEY: unlessBlank(env.OPENAI_COMPAT_API_KEY),
    LLM_CUE_MODEL: unlessBlank(env.LLM_CUE_MODEL),
    // An empty effort is meaningful: it leaves the parameter out of the request.
    LLM_CUE_REASONING_EFFORT: env.LLM_CUE_REASONING_EFFORT,
    DECISION_BASE_URL: unlessBlank(env.DECISION_BASE_URL),
    DECISION_API_KEY: unlessBlank(env.DECISION_API_KEY),
    DECISION_MODEL: unlessBlank(env.DECISION_MODEL),
    EXA_API_KEY: unlessBlank(env.EXA_API_KEY),
    NOTION_TOKEN: unlessBlank(env.NOTION_TOKEN),
    ...Object.fromEntries(NOTION_IDS.map((name) => [name, unlessBlank(env[name])])),
    WEARER_NAME: unlessBlank(env.WEARER_NAME),
    NOTION_TEST_PREFIX: unlessBlank(env.NOTION_TEST_PREFIX),
    X_BEARER_TOKEN: unlessBlank(env.X_BEARER_TOKEN),
    PUBLIC_URL: unlessBlank(env.PUBLIC_URL),
    MINIAPP_DIST: unlessBlank(env.MINIAPP_DIST),
    DEFAULT_TIME_ZONE: unlessBlank(env.DEFAULT_TIME_ZONE),
    DECK_URL: unlessBlank(env.DECK_URL),
    RESEARCH_TIMEOUT_MS: unlessBlank(env.RESEARCH_TIMEOUT_MS),
    LIVE_RESUME_GRACE_MS: unlessBlank(env.LIVE_RESUME_GRACE_MS),
    LIVE_MAX_MINUTES: unlessBlank(env.LIVE_MAX_MINUTES),
    CUE_DEBOUNCE_MS: unlessBlank(env.CUE_DEBOUNCE_MS),
    CUE_MIN_GAP_MS: unlessBlank(env.CUE_MIN_GAP_MS),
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
    TELEGRAM_BOT_TOKEN: botToken,
    TELEGRAM_BOT_USERNAME: botUsername,
    DEEPGRAM_API_KEY: deepgramKey,
    DEEPGRAM_MODEL: deepgramModel,
    ANTHROPIC_API_KEY: anthropicKey,
    ANTHROPIC_MODEL: anthropicModel,
    ANTHROPIC_BRIEF_MODEL: briefModel = anthropicModel,
    ANTHROPIC_BASE_URL: anthropicBaseUrl,
    OPENAI_COMPAT_BASE_URL: compatBaseUrl,
    OPENAI_COMPAT_API_KEY: compatKey,
    DECISION_BASE_URL: decisionBaseUrl,
    DECISION_API_KEY: decisionKey,
    DECISION_MODEL: decisionModel,
    EXA_API_KEY: exaKey,
    NOTION_TOKEN: notionToken,
    NOTION_PROFILE_PAGE_ID: profilePageId,
    X_BEARER_TOKEN: xToken,
  } = parsed.data;
  return {
    ok: true,
    config: {
      port: parsed.data.PORT,
      databasePath: parsed.data.DATABASE_PATH,
      devRoutes: parsed.data.DEV_ROUTES,
      telegram:
        botToken === undefined || botUsername === undefined ? null : { botToken, botUsername },
      deepgram: deepgramKey === undefined ? null : { apiKey: deepgramKey, model: deepgramModel },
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
      publicUrl: parsed.data.PUBLIC_URL ?? null,
      miniappDist: parsed.data.MINIAPP_DIST,
      timeZone: parsed.data.DEFAULT_TIME_ZONE,
      deckUrl: parsed.data.DECK_URL ?? null,
      researchTimeoutMs: parsed.data.RESEARCH_TIMEOUT_MS,
      live: {
        resumeGraceMs: parsed.data.LIVE_RESUME_GRACE_MS,
        maxMinutes: parsed.data.LIVE_MAX_MINUTES,
        cueDebounceMs: parsed.data.CUE_DEBOUNCE_MS,
        cueMinGapMs: parsed.data.CUE_MIN_GAP_MS,
      },
      demoMeeting: parsed.data.DEMO_MEETING,
      briefWriter:
        parsed.data.LLM_BRIEF_PROVIDER === "claude"
          ? { provider: "claude" }
          : {
              provider: "openai",
              model: parsed.data.LLM_BRIEF_MODEL,
              reasoningEffort: parsed.data.LLM_BRIEF_REASONING_EFFORT,
            },
    },
  };
}
