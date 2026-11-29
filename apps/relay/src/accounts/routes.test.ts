import { ACCOUNT_LIMITS, AccountReplySchema, SignupReplySchema } from "@wingman/shared";
import type { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import { createApp } from "../app";
import { OWNER_UID } from "../config";
import { openDatabase } from "../db/database";
import { createServices, type Services } from "../services";
import { type FakeDeps, fakeDeps, OFFLINE_CONFIG } from "../testing";

let deps: FakeDeps;
let services: Services;
let app: Hono;

beforeEach(() => {
  deps = fakeDeps("2026-11-29T10:01:30.000Z", {
    ids: ["u_ada", "u_bo"],
    tokens: ["tok_ada", "tok_bo"],
  });
  services = createServices(openDatabase(":memory:"), deps, OFFLINE_CONFIG);
  app = createApp({
    services,
    startedAt: deps.now(),
    devRoutes: false,
    owner: { uid: OWNER_UID, name: "Dev" },
  });
});

const json = (method: string, body: unknown, token?: string): RequestInit => ({
  method,
  headers: {
    "Content-Type": "application/json",
    ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
  },
  body: JSON.stringify(body),
});

const as = (token: string): RequestInit => ({ headers: { Authorization: `Bearer ${token}` } });

async function signUp(name: string): Promise<string> {
  const reply = SignupReplySchema.parse(
    await (await app.request("/signup", json("POST", { name }))).json(),
  );
  if (!reply.ok) throw new Error(reply.error);
  return reply.deviceToken;
}

async function account(response: Response) {
  const reply = AccountReplySchema.parse(await response.json());
  if (!reply.ok) throw new Error(reply.error);
  return reply.account;
}

describe("accounts", () => {
  test("signing up needs only a name and returns the token the glasses connect with", async () => {
    expect(await signUp("  Ada Lovelace ")).toBe("tok_ada");
    expect(services.pairing.authenticate("tok_ada")).toEqual({ uid: "u_ada" });
    expect(await account(await app.request("/me", as("tok_ada")))).toEqual({
      name: "Ada Lovelace",
      profile: "",
      notion: { state: "unavailable" },
      telegram: { state: "unavailable" },
      usage: [
        { kind: "briefs", used: 0, limit: 20 },
        { kind: "live_minutes", used: 0, limit: 120 },
      ],
      usageResetsAtIso: "2026-11-30T00:00:00.000Z",
    });
  });

  test("a sign-up without a name, or with one too long, is refused", async () => {
    for (const name of ["", "   ", "x".repeat(ACCOUNT_LIMITS.nameChars + 1)]) {
      const res = await app.request("/signup", json("POST", { name }));
      expect([res.status, await res.json()]).toEqual([400, { ok: false, error: "bad_request" }]);
    }
  });

  test("every account route refuses a missing or unknown token", async () => {
    const requests: Array<[string, RequestInit]> = [
      ["/me", {}],
      ["/me", as("tok_nobody")],
      ["/me/profile", json("PUT", { name: "Ada", profile: "x" })],
      ["/me/profile", json("PUT", { name: "Ada", profile: "x" }, "tok_nobody")],
    ];
    for (const [path, init] of requests) {
      const res = await app.request(path, init);
      expect([res.status, await res.json()]).toEqual([401, { ok: false, error: "unauthorized" }]);
    }
  });

  test("the typed profile is saved, returned, and read by that wearer's briefs and no one else's", async () => {
    const ada = await signUp("Ada");
    await signUp("Bo");
    const saved = await app.request(
      "/me/profile",
      json("PUT", { name: "Ada Lovelace", profile: " I build engines. " }, ada),
    );
    expect(await account(saved)).toMatchObject({
      name: "Ada Lovelace",
      profile: "I build engines.",
    });
    expect(await services.profile.wearerProfile("u_ada")).toEqual({
      name: "Ada Lovelace",
      summary: "I build engines.",
    });
    expect(await services.profile.wearerProfile("u_bo")).toBeNull();
    expect((await account(await app.request("/me", as("tok_bo")))).profile).toBe("");
  });

  test("a profile over the limit, or with no name, is refused and nothing changes", async () => {
    const ada = await signUp("Ada");
    const bodies = [
      { name: "Ada", profile: "x".repeat(ACCOUNT_LIMITS.profileChars + 1) },
      { name: "", profile: "I build engines." },
      { profile: "I build engines." },
    ];
    for (const body of bodies) {
      const res = await app.request("/me/profile", json("PUT", body, ada));
      expect(res.status).toBe(400);
    }
    expect(services.profiles.get("u_ada")).toEqual({ name: "Ada", profile: "" });
  });

  test("the account shows what the wearer used today against their allowance, live time in whole minutes", async () => {
    const ada = await signUp("Ada");
    services.meter.take("u_ada", "briefs", 1);
    services.meter.add("u_ada", "live_seconds", 61);
    services.meter.add("u_bo", "live_seconds", 600);
    expect((await account(await app.request("/me", as(ada)))).usage).toEqual([
      { kind: "briefs", used: 1, limit: 20 },
      { kind: "live_minutes", used: 2, limit: 120 },
    ]);
  });

  test("a browser page on another origin may send the token and use every method the routes take", async () => {
    const preflight = await app.request("/me/profile", {
      method: "OPTIONS",
      headers: {
        Origin: "https://plugin.example",
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "authorization,content-type",
      },
    });
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toMatch(
      /PUT.*DELETE|DELETE.*PUT/,
    );
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toBe(
      "authorization,content-type",
    );
  });

  test("a relay with no Notion sign-in says so, and refuses to start or end one", async () => {
    const ada = await signUp("Ada");
    expect((await account(await app.request("/me", as(ada)))).notion).toEqual({
      state: "unavailable",
    });
    for (const [path, method] of [
      ["/me/notion/connect", "POST"],
      ["/me/notion", "DELETE"],
    ] as const) {
      const res = await app.request(path, { ...as(ada), method });
      expect([res.status, await res.json()]).toEqual([
        400,
        { ok: false, error: "notion_unavailable" },
      ]);
    }
    expect((await app.request("/notion/callback?state=x&code=y")).status).toBe(400);
  });

  test("the dev wearer keeps the records .env names, and a wearer who signed up does not see them", async () => {
    await signUp("Ada");
    expect(await services.profile.wearerProfile(OWNER_UID)).not.toBeNull();
    expect(await services.profile.playbook("u_ada")).toEqual([]);
    expect(services.records("u_ada").pages).toBeNull();
    expect(services.records(OWNER_UID).pages).not.toBeNull();
  });
});
