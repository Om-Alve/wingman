import { PROTOCOL_VERSION } from "@backchannel/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Database } from "./db/database";

export type AppDeps = { db: Database; startedAt: Date; now?: () => Date };

export function createApp({ db, startedAt, now = () => new Date() }: AppDeps): Hono {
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
    });
  });

  app.notFound((c) => c.json({ ok: false, error: "not_found" }, 404));

  return app;
}
