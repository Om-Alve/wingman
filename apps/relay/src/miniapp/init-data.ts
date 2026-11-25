import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export type TelegramUser = { id: number; firstName: string; lastName?: string; username?: string };

export type InitDataFailure = "malformed" | "bad_hash" | "expired" | "no_user";

export type InitDataResult =
  | { ok: true; user: TelegramUser }
  | { ok: false; reason: InitDataFailure };

export const DEFAULT_INIT_DATA_MAX_AGE_SECONDS = 24 * 60 * 60;

const HASH_PATTERN = /^[0-9a-f]{64}$/i;
const AUTH_DATE_PATTERN = /^\d{1,12}$/;

const InitDataUserSchema = z.object({
  id: z.number().int(),
  first_name: z.string(),
  last_name: z.string().optional(),
  username: z.string().optional(),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

type Field = readonly [key: string, value: string];

function dataCheckString(fields: readonly Field[]): string {
  return fields
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function initDataHash(fields: readonly Field[], botToken: string): Buffer {
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  return createHmac("sha256", secretKey).update(dataCheckString(fields)).digest();
}

function parseUser(raw: string | null): TelegramUser | null {
  if (raw === null) return null;
  const parsed = InitDataUserSchema.safeParse(parseJson(raw));
  if (!parsed.success) return null;
  const { id, first_name, last_name, username } = parsed.data;
  return {
    id,
    firstName: first_name,
    ...(last_name === undefined ? {} : { lastName: last_name }),
    ...(username === undefined ? {} : { username }),
  };
}

// Implements "Validating data received via the Mini App" from core.telegram.org/bots/webapps.
export function validateInitData(
  initData: string,
  botToken: string,
  now: Date,
  maxAgeSeconds: number = DEFAULT_INIT_DATA_MAX_AGE_SECONDS,
): InitDataResult {
  const params = new URLSearchParams(initData);
  const fields = [...params.entries()];
  const keys = new Set(fields.map(([key]) => key));
  const hash = params.get("hash");
  const authDate = params.get("auth_date");
  if (
    keys.size !== fields.length ||
    hash === null ||
    !HASH_PATTERN.test(hash) ||
    authDate === null ||
    !AUTH_DATE_PATTERN.test(authDate)
  ) {
    return { ok: false, reason: "malformed" };
  }

  const expected = initDataHash(fields, botToken);
  if (!timingSafeEqual(expected, Buffer.from(hash, "hex")))
    return { ok: false, reason: "bad_hash" };

  const ageSeconds = now.getTime() / 1000 - Number(authDate);
  if (ageSeconds > maxAgeSeconds) return { ok: false, reason: "expired" };

  const user = parseUser(params.get("user"));
  return user === null ? { ok: false, reason: "no_user" } : { ok: true, user };
}
