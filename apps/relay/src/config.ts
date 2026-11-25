import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export type Config = { port: number; databasePath: string };

export type ConfigResult = { ok: true; config: Config } | { ok: false; problems: string[] };

export const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const IN_MEMORY = ":memory:";

const EnvSchema = z.object({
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
});

export function parseConfig(env: Record<string, string | undefined>): ConfigResult {
  const parsed = EnvSchema.safeParse({ PORT: env.PORT, DATABASE_PATH: env.DATABASE_PATH });
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`),
    };
  }
  return {
    ok: true,
    config: { port: parsed.data.PORT, databasePath: parsed.data.DATABASE_PATH },
  };
}
