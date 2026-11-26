import type { Hono } from "hono";
import type { Services } from "../services";

export function registerNotionDevRoutes(app: Hono, services: Services): void {
  const cleanup = services.notionCleanup;
  if (cleanup === null) return;

  app.post("/dev/notion/cleanup", async (c) => {
    try {
      const removed = await cleanup();
      services.profile.invalidatePlaybook();
      return c.json({ ok: true, removed });
    } catch (cause) {
      return c.json(
        { ok: false, error: cause instanceof Error ? cause.message : "Notion: request failed" },
        502,
      );
    }
  });
}
