import { PROTOCOL_VERSION } from "@backchannel/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { Config } from "./config";
import { registerFollowUpDevRoutes } from "./dev/follow-up-routes";
import { registerNotionDevRoutes } from "./dev/notion-routes";
import { registerResearchDevRoutes } from "./dev/research-routes";
import { seedDemo } from "./dev/seed";
import { bearerMatches, OWNER_CODE_PATH, type OwnerCode } from "./pairing/owner-code";
import type { Services } from "./services";

export type AppDeps = {
  services: Services;
  startedAt: Date;
  devRoutes: boolean;
  owner: Config["owner"];
  pairingSecret: string | null;
};

const PairBodySchema = z.object({ code: z.string() });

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

export function createApp({ services, startedAt, devRoutes, owner, pairingSecret }: AppDeps): Hono {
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

  const ownerCode = (): OwnerCode => {
    pairing.ensureUser(owner.uid, owner.name);
    const { code, expiresAtIso } = pairing.issueCode(owner.uid);
    return { ok: true, code, expiresAtIso, pairedDevices: pairing.deviceSummary(owner.uid).count };
  };

  if (pairingSecret !== null) {
    app.post(OWNER_CODE_PATH, (c) =>
      bearerMatches(c.req.header("Authorization"), pairingSecret)
        ? c.json(ownerCode())
        : c.json({ ok: false, error: "unauthorized" }, 401),
    );
  }

  if (devRoutes) {
    app.post("/dev/pairing-code", (c) => {
      const { code, expiresAtIso } = ownerCode();
      seedDemo(services, owner.uid);
      return c.json({ ok: true, code, expiresAtIso });
    });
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
  if (devRoutes) registerNotionDevRoutes(app, services);

  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));

  return app;
}
