import { MINIAPP_PATHS, PROTOCOL_VERSION } from "@backchannel/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { TelegramConfig } from "./config";
import { registerFollowUpDevRoutes } from "./dev/follow-up-routes";
import { registerResearchDevRoutes } from "./dev/research-routes";
import { seedDemo } from "./dev/seed";
import { createMiniappApi } from "./miniapp/api";
import { miniappStaticHandler } from "./miniapp/static";
import type { Services } from "./services";

export type AppDeps = {
  services: Services;
  startedAt: Date;
  devRoutes: boolean;
  telegram: TelegramConfig | null;
  miniappDist: string;
};

const MINIAPP_ROOT = MINIAPP_PATHS.app.replace(/\/$/, "");

const DEMO_USER = { uid: "demo", name: "Demo Wearer" } as const;

const PairBodySchema = z.object({ code: z.string() });

const OptInAnswerBodySchema = z.object({ introId: z.string(), accepted: z.boolean() });

const SttScriptBodySchema = z.object({ transcripts: z.array(z.string()) });

const DebriefLessonsBodySchema = z.object({ lessons: z.array(z.string().trim().min(1)).max(2) });

const LiveScriptBodySchema = z.object({
  segments: z.array(
    z.object({
      afterFrames: z.number().int().min(0),
      speaker: z.number().int().min(0).nullable(),
      text: z.string(),
      final: z.boolean(),
      turnEnd: z.boolean(),
    }),
  ),
});

export function createApp({
  services,
  startedAt,
  devRoutes,
  telegram,
  miniappDist,
}: AppDeps): Hono {
  const { db, now, pairing } = services;
  const app = new Hono();

  app.use("*", cors());

  app.get("/health", (c) => {
    db.prepare("SELECT 1").get();
    return c.json({
      ok: true,
      service: "backchannel-relay",
      protocol: PROTOCOL_VERSION,
      database: "ok",
      uptimeSeconds: Math.floor((now().getTime() - startedAt.getTime()) / 1000),
      adapters: services.adapterModes,
    });
  });

  app.post("/pair", async (c) => {
    const body = PairBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
    const result = pairing.redeem(body.data.code);
    if (!result.ok) return c.json({ ok: false, error: result.reason }, 400);
    return c.json({ ok: true, deviceToken: result.deviceToken });
  });

  if (devRoutes) {
    app.post("/dev/pairing-code", (c) => {
      pairing.ensureUser(DEMO_USER.uid, DEMO_USER.name);
      seedDemo(services, DEMO_USER.uid);
      const { code, expiresAtIso } = pairing.issueCode(DEMO_USER.uid);
      return c.json({ ok: true, code, expiresAtIso });
    });
  }

  const fakeTelegram = services.adapterModes.telegram === "fake" ? services.fakes.telegram : null;
  if (devRoutes && fakeTelegram !== null) {
    app.get("/dev/telegram/outbox", (c) => c.json({ ok: true, outbox: fakeTelegram.outbox }));

    app.post("/dev/telegram/answer", async (c) => {
      const body = OptInAnswerBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
      const { reply } = await fakeTelegram.answer(body.data.introId, body.data.accepted);
      return c.json({ ok: true, reply });
    });

    const fakeCrm = services.fakes.crm;
    if (fakeCrm !== null) {
      app.get("/dev/crm/rows", (c) => c.json({ ok: true, rows: fakeCrm.rows }));
    }
  }

  const fakeStt = services.adapterModes.stt === "fake" ? services.fakes.stt : null;
  if (devRoutes && fakeStt !== null) {
    app.post("/dev/stt/script", async (c) => {
      const body = SttScriptBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
      fakeStt.script(body.data.transcripts);
      return c.json({ ok: true });
    });

    app.post("/dev/stt/live-script", async (c) => {
      const body = LiveScriptBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
      fakeStt.scriptLive(body.data.segments);
      return c.json({ ok: true });
    });

    app.get("/dev/stt/last", (c) => {
      const last = fakeStt.lastFinished();
      if (last === null) return c.json({ ok: false, error: "not_found" }, 404);
      return c.json({ ok: true, frames: last.frames, bytes: last.bytes });
    });
  }

  const coachCrm = services.fakes.crm;
  if (devRoutes && coachCrm !== null) {
    app.get("/dev/crm/coach", (c) =>
      c.json({
        ok: true,
        conversations: coachCrm.conversations,
        people: coachCrm.people,
        lessons: coachCrm.lessons,
      }),
    );
  }

  const debriefScript = services.fakes.debrief;
  if (devRoutes && debriefScript !== null) {
    app.post("/dev/debrief/lessons", async (c) => {
      const body = DebriefLessonsBodySchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
      debriefScript.lessons = body.data.lessons;
      return c.json({ ok: true });
    });
  }

  if (devRoutes) registerFollowUpDevRoutes(app, services);
  if (devRoutes) registerResearchDevRoutes(app, services);

  app.route(
    "/",
    createMiniappApi({
      services,
      auth: { botToken: telegram?.botToken ?? null, devRoutes },
      botUsername: telegram?.botUsername ?? null,
    }),
  );

  app.get(MINIAPP_ROOT, (c) => {
    const query = new URL(c.req.url).search;
    return c.redirect(`${MINIAPP_PATHS.app}${query}`);
  });
  app.get(`${MINIAPP_PATHS.app}*`, miniappStaticHandler(miniappDist));

  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));

  return app;
}
