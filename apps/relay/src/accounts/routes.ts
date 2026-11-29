import {
  ACCOUNT_ROUTES,
  type Account,
  type AccountError,
  ProfileUpdateSchema,
  SignupRequestSchema,
} from "@wingman/shared";
import type { Context, Hono } from "hono";
import type { Services } from "../services";

const BEARER = /^Bearer (.+)$/;

const DAY_MS = 24 * 60 * 60_000;

// A day of usage runs from midnight UTC, so this is the next one.
export function nextUtcMidnight(now: Date): Date {
  return new Date((Math.floor(now.getTime() / DAY_MS) + 1) * DAY_MS);
}

export function registerAccountRoutes(app: Hono, services: Services): void {
  const { pairing, profiles, now } = services;

  const failed = (c: Context, error: AccountError, status: 400 | 401) =>
    c.json({ ok: false, error }, status);

  // The device token that pairs the glasses is also what the phone page signs its requests with.
  const wearer = (c: Context): string | null => {
    const token = BEARER.exec(c.req.header("Authorization") ?? "")?.[1];
    return token === undefined ? null : (pairing.authenticate(token)?.uid ?? null);
  };

  const accountOf = (uid: string): Account => {
    const typed = profiles.get(uid);
    return {
      name: typed?.name ?? "",
      profile: typed?.profile ?? "",
      notion: { state: "unavailable" },
      usage: [],
      usageResetsAtIso: nextUtcMidnight(now()).toISOString(),
    };
  };

  app.post(ACCOUNT_ROUTES.signup, async (c) => {
    const body = SignupRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return failed(c, "bad_request", 400);
    const { deviceToken } = pairing.signUp(body.data.name);
    return c.json({ ok: true, deviceToken });
  });

  app.get(ACCOUNT_ROUTES.me, (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    return c.json({ ok: true, account: accountOf(uid) });
  });

  app.put(ACCOUNT_ROUTES.profile, async (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    const body = ProfileUpdateSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return failed(c, "bad_request", 400);
    profiles.save(uid, body.data);
    return c.json({ ok: true, account: accountOf(uid) });
  });
}
