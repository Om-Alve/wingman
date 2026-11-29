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

export function registerAccountRoutes(app: Hono, services: Services): void {
  const { pairing, profiles, meter } = services;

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
      usage: [
        {
          kind: "briefs",
          used: meter.used(uid, "briefs"),
          limit: meter.limits.wearer.briefs,
        },
        {
          kind: "live_minutes",
          used: Math.ceil(meter.used(uid, "live_seconds") / 60),
          limit: Math.floor(meter.limits.wearer.live_seconds / 60),
        },
      ],
      usageResetsAtIso: meter.resetsAt().toISOString(),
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
