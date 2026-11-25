import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export type TelegramConfig = { botToken: string; botUsername: string };

export type DeepgramConfig = { apiKey: string; model: string };

export type AnthropicConfig = { apiKey: string; model: string };

export type Config = {
  port: number;
  databasePath: string;
  devRoutes: boolean;
  telegram: TelegramConfig | null;
  deepgram: DeepgramConfig | null;
  anthropic: AnthropicConfig | null;
};

export type ConfigResult = { ok: true; config: Config } | { ok: false; problems: string[] };

export const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const IN_MEMORY = ":memory:";

// The fastest current Claude model. It accepts the forced tool choice that intent routing sends.
export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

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
    ANTHROPIC_MODEL: z
      .string()
      .regex(/^claude-[a-z0-9.-]+$/, {
        error: `must be a Claude model id such as ${DEFAULT_ANTHROPIC_MODEL}`,
      })
      .default(DEFAULT_ANTHROPIC_MODEL),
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
        anthropicKey === undefined ? null : { apiKey: anthropicKey, model: anthropicModel },
    },
  };
}
