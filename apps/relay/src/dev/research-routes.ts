import { ResearchStepSchema } from "@backchannel/shared";
import type { Hono } from "hono";
import { z } from "zod";
import type { Services } from "../services";

const SourceStepSchema = ResearchStepSchema.exclude(["writing"]);

const ResearchScriptBodySchema = z.object({
  fail: z.array(SourceStepSchema).optional(),
  hang: z.array(SourceStepSchema).optional(),
  delayMs: z.number().int().min(0).optional(),
});

export function registerResearchDevRoutes(app: Hono, services: Services): void {
  const script = services.fakes.research;
  if (script === null) return;

  app.post("/dev/research/script", async (c) => {
    const body = ResearchScriptBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ ok: false, error: "bad_request" }, 400);
    script.set(body.data);
    return c.json({ ok: true, script: script.current() });
  });
}
