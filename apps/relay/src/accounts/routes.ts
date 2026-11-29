import { timingSafeEqual } from "node:crypto";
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

const sameSecret = (given: string, expected: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};

const callbackPage = (title: string, text: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Wingman</title>
    <style>
      body { margin: 0; padding: 48px 24px; background: #0b0f0c; color: #cfe8d4;
        font: 16px/1.5 system-ui, sans-serif; }
      h1 { color: #5cff8a; font-size: 22px; }
    </style>
  </head>
  <body>
    <h1>${title}</h1>
    <p>${text}</p>
  </body>
</html>`;

const AGAIN = "Go back to Wingman in the Even app and tap Connect Notion again.";

const CALLBACK_PAGES = {
  connected: callbackPage(
    "Notion is connected",
    "Wingman made a page named Wingman in your Notion, with About me, Playbook, Conversations, and People inside. You can close this page and go back to the Even app.",
  ),
  declined: callbackPage("Notion was not connected", `Nothing was shared. ${AGAIN}`),
  stale_link: callbackPage("This link has expired", AGAIN),
  failed: callbackPage("Could not finish connecting Notion", `Nothing was changed. ${AGAIN}`),
} as const;

const CALLBACK_STATUS = { connected: 200, stale_link: 400, failed: 502 } as const;

export function registerAccountRoutes(app: Hono, services: Services): void {
  const { pairing, profiles, meter, notion, telegramAccounts } = services;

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
      notion: notion?.status(uid) ?? { state: "unavailable" },
      telegram: telegramAccounts?.status(uid) ?? { state: "unavailable" },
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
    // The Notion profile is read under the wearer's name, which may just have changed.
    notion?.forget(uid);
    return c.json({ ok: true, account: accountOf(uid) });
  });

  app.post(ACCOUNT_ROUTES.notionConnect, (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    if (notion === null) return failed(c, "notion_unavailable", 400);
    return c.json({ ok: true, url: notion.connectUrl(uid) });
  });

  app.delete(ACCOUNT_ROUTES.notion, async (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    if (notion === null) return failed(c, "notion_unavailable", 400);
    await notion.disconnect(uid);
    return c.json({ ok: true, account: accountOf(uid) });
  });

  // Notion sends the wearer's browser here, not the plugin, so the answer is a page to read.
  app.get(ACCOUNT_ROUTES.notionCallback, async (c) => {
    const state = c.req.query("state");
    const code = c.req.query("code");
    if (notion === null || state === undefined) return c.html(CALLBACK_PAGES.stale_link, 400);
    if (code === undefined) return c.html(CALLBACK_PAGES.declined, 400);
    const result = await notion.finish(state, code);
    return c.html(CALLBACK_PAGES[result], CALLBACK_STATUS[result]);
  });

  app.post(ACCOUNT_ROUTES.telegramConnect, async (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    if (telegramAccounts === null) return failed(c, "telegram_unavailable", 400);
    return c.json({ ok: true, url: await telegramAccounts.connectUrl(uid) });
  });

  app.delete(ACCOUNT_ROUTES.telegram, (c) => {
    const uid = wearer(c);
    if (uid === null) return failed(c, "unauthorized", 401);
    if (telegramAccounts === null) return failed(c, "telegram_unavailable", 400);
    telegramAccounts.disconnect(uid);
    return c.json({ ok: true, account: accountOf(uid) });
  });

  // Telegram calls this, not a wearer, and proves it with the secret given when the webhook was set.
  app.post(ACCOUNT_ROUTES.telegramWebhook, async (c) => {
    const secret = c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "";
    if (telegramAccounts === null || !sameSecret(secret, telegramAccounts.webhookSecret)) {
      return failed(c, "unauthorized", 401);
    }
    await telegramAccounts.receive(await c.req.json().catch(() => null));
    return c.json({ ok: true });
  });
}
