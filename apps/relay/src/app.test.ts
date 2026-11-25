import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "./app";
import { openDatabase } from "./db/database";
import { createServices, type Services } from "./services";
import { type FakeDeps, fakeDeps } from "./testing";

let deps: FakeDeps;
let services: Services;

function appWith(devRoutes: boolean) {
  return createApp({ services, startedAt: new Date("2026-11-25T10:00:00.000Z"), devRoutes });
}

function postJson(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

beforeEach(() => {
  deps = fakeDeps("2026-11-25T10:01:30.900Z", { codes: ["482913"], tokens: ["tok_demo"] });
  services = createServices(openDatabase(":memory:"), deps);
});

describe("relay app", () => {
  test("GET /health reports service, protocol, database, uptime, and adapters", async () => {
    const res = await appWith(false).request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      service: "backchannel-relay",
      protocol: 1,
      database: "ok",
      uptimeSeconds: 90,
      adapters: { calendar: "fake", llm: "fake" },
    });
  });

  test("CORS allows any origin", async () => {
    const res = await appWith(false).request("/health", {
      headers: { Origin: "https://miniapp.example" },
    });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("unknown routes return a JSON 404", async () => {
    const res = await appWith(false).request("/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("POST /dev/pairing-code is a 404 when dev routes are off", async () => {
    const res = await appWith(false).request("/dev/pairing-code", { method: "POST" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("dev pairing code, then POST /pair, yields a token for the demo user", async () => {
    const app = appWith(true);
    const issued = await app.request("/dev/pairing-code", { method: "POST" });
    expect(issued.status).toBe(200);
    expect(await issued.json()).toEqual({
      ok: true,
      code: "482913",
      expiresAtIso: "2026-11-25T10:11:30.900Z",
    });

    const paired = await app.request("/pair", postJson({ code: "482913" }));
    expect(paired.status).toBe(200);
    expect(await paired.json()).toEqual({ ok: true, deviceToken: "tok_demo" });
    expect(services.pairing.authenticate("tok_demo")).toEqual({ uid: "demo" });
    expect(services.contacts.search("demo", "Elena")[0]?.id).toBe("elena-volkova");

    const again = await app.request("/pair", postJson({ code: "482913" }));
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ ok: false, error: "already_used" });
  });

  test("POST /pair with an unknown code is a 400", async () => {
    const res = await appWith(false).request("/pair", postJson({ code: "000000" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "unknown_code" });
  });

  test.each([
    ["a missing code", JSON.stringify({})],
    ["a numeric code", JSON.stringify({ code: 482913 })],
    ["invalid JSON", "{nope"],
  ])("POST /pair rejects %s as bad_request", async (_label, body) => {
    const res = await appWith(false).request("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "bad_request" });
  });
});
