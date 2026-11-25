import { MINIAPP_AUTH_SCHEMES, normalizeHandle } from "@backchannel/shared";
import { validateInitData } from "./init-data";

export type MiniappCaller = { uid: string; name: string; telegramHandle?: string };

export type MiniappAuthConfig = { botToken: string | null; devRoutes: boolean };

export type ResolvedCaller =
  | { kind: "telegram"; caller: MiniappCaller; telegramUserId: number }
  | { kind: "dev"; caller: MiniappCaller }
  | { kind: "rejected" };

const AUTHORIZATION_PATTERN = /^(\S+) +(\S.*)$/;
const DEV_NAME_MAX = 80;
const REJECTED: ResolvedCaller = { kind: "rejected" };

export function devSlug(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function telegramCaller(initData: string, botToken: string, now: Date): ResolvedCaller {
  const validated = validateInitData(initData, botToken, now);
  if (!validated.ok) return REJECTED;
  const { id, firstName, lastName, username } = validated.user;
  const name = lastName === undefined ? firstName : `${firstName} ${lastName}`;
  return {
    kind: "telegram",
    telegramUserId: id,
    caller: {
      uid: `tg:${id}`,
      name,
      ...(username === undefined ? {} : { telegramHandle: normalizeHandle(username) }),
    },
  };
}

function devCaller(rawName: string): ResolvedCaller {
  const name = rawName.trim();
  const slug = devSlug(name);
  if (slug === "" || name.length > DEV_NAME_MAX) return REJECTED;
  return { kind: "dev", caller: { uid: `dev:${slug}`, name } };
}

export function resolveCaller(
  authorization: string | undefined,
  { botToken, devRoutes }: MiniappAuthConfig,
  now: Date,
): ResolvedCaller {
  const match = AUTHORIZATION_PATTERN.exec(authorization ?? "");
  if (match === null) return REJECTED;
  const [, scheme = "", credentials = ""] = match;
  switch (scheme.toLowerCase()) {
    case MINIAPP_AUTH_SCHEMES.telegram:
      return botToken === null ? REJECTED : telegramCaller(credentials, botToken, now);
    case MINIAPP_AUTH_SCHEMES.dev:
      return devRoutes ? devCaller(credentials) : REJECTED;
    default:
      return REJECTED;
  }
}
