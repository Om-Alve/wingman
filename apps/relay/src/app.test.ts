import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "./app";
import { openDatabase } from "./db/database";

let app: ReturnType<typeof createApp>;

beforeEach(() => {
  app = createApp({
    db: openDatabase(":memory:"),
    startedAt: new Date("2026-11-25T10:00:00.000Z"),
    now: () => new Date("2026-11-25T10:01:30.900Z"),
  });
});

describe("relay app", () => {
  test("GET /health reports service, protocol, database, and uptime", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: "backchannel-relay",
      protocol: 1,
      database: "ok",
      uptimeSeconds: 90,
    });
  });

  test("CORS allows any origin", async () => {
    const res = await app.request("/health", { headers: { Origin: "https://miniapp.example" } });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("unknown routes return a JSON 404", async () => {
    const res = await app.request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});
