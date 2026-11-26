import {
  ApiErrorSchema,
  ContactResponseSchema,
  ContactsResponseSchema,
  IntrosResponseSchema,
  MeResponseSchema,
  MINIAPP_PATHS,
  miniappContactPath,
  OkResponseSchema,
  PairingCodeResponseSchema,
} from "@backchannel/shared";
import type { Hono } from "hono";
import { beforeEach, describe, expect, test } from "vitest";
import type { z } from "zod";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { TEST_BOT_TOKEN, TEST_BOT_USERNAME } from "../ports/intercepted-bot";
import { createServices, type Services } from "../services";
import { ALEX, ELENA, type FakeDeps, fakeDeps } from "../testing";

const ADA = "Ada Wearer";
const ADA_UID = "dev:ada-wearer";
const BOB = "Bob Builder";

const MAYA = {
  id: "c_1",
  name: "Maya Patel",
  company: "Even Realities",
  role: "Developer Relations",
  telegramHandle: "maya_k",
  email: "maya@even.example",
  note: "Met at the G2 booth",
  lastTouchpoint: "Added Nov 25",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: [],
};

const MAYA_INPUT = {
  name: "  Maya Patel ",
  company: "Even Realities",
  role: "Developer Relations",
  telegramHandle: "Maya_K",
  email: "maya@even.example",
  note: "Met at the G2 booth",
};

let deps: FakeDeps;
let services: Services;
let app: Hono;

beforeEach(() => {
  deps = fakeDeps("2026-11-25T23:59:00.000Z", {
    ids: ["c_1", "c_2", "c_3", "i_1", "i_2", "i_3"],
    codes: ["482913"],
    tokens: ["tok_ada"],
  });
  services = createServices(openDatabase(":memory:"), deps, {
    telegram: null,
    deepgram: null,
    anthropic: null,
    openAiCompat: null,
    exa: null,
    notion: null,
    x: null,
    publicUrl: null,
    timeZone: "Asia/Dubai",
    deckUrl: null,
    researchTimeoutMs: 8_000,
    live: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  });
  app = createApp({
    services,
    startedAt: new Date("2026-11-25T10:00:00.000Z"),
    devRoutes: true,
    telegram: { botToken: TEST_BOT_TOKEN, botUsername: TEST_BOT_USERNAME },
    miniappDist: "/nonexistent/miniapp/dist",
  });
});

type Call = { as?: string | null; body?: unknown; rawBody?: string };

async function call(
  method: "GET" | "POST" | "DELETE",
  path: string,
  { as = ADA, body, rawBody }: Call = {},
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = {};
  if (as !== null) headers.Authorization = `dev ${as}`;
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  const res = await app.request(path, { method, headers, body: payload });
  return { status: res.status, json: await res.json() };
}

function parsedWith<T>(schema: z.ZodType<T>, json: unknown): T {
  return schema.parse(json);
}

describe("mini app API", () => {
  test("me reports the dev user, fake adapters, no devices, and the bot username", async () => {
    const res = await call("GET", MINIAPP_PATHS.me);
    expect(res.status).toBe(200);
    expect(parsedWith(MeResponseSchema, res.json)).toEqual({
      ok: true,
      user: { uid: ADA_UID, name: ADA },
      adapters: {
        calendar: "fake",
        llm: "fake",
        telegram: "fake",
        crm: "fake",
        stt: "fake",
        profile: "fake",
        research: "fake",
        social: "fake",
        cue: "fake",
      },
      devices: { count: 0, lastSeenAtIso: null },
      botUsername: "bc_demo_bot",
    });
  });

  test("pairing-code issues a code that pairs a device for this user", async () => {
    const issued = await call("POST", MINIAPP_PATHS.pairingCode);
    expect(issued.status).toBe(200);
    expect(parsedWith(PairingCodeResponseSchema, issued.json)).toEqual({
      ok: true,
      code: "482913",
      expiresAtIso: "2026-11-26T00:09:00.000Z",
    });

    const paired = await app.request("/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "482913" }),
    });
    expect(await paired.json()).toEqual({ ok: true, deviceToken: "tok_ada" });
    expect(services.pairing.authenticate("tok_ada")).toEqual({ uid: ADA_UID });

    const after = await call("GET", MINIAPP_PATHS.me);
    expect(parsedWith(MeResponseSchema, after.json).devices).toEqual({
      count: 1,
      lastSeenAtIso: "2026-11-25T23:59:00.000Z",
    });
  });

  test("contacts starts empty, and POST creates a dossier with a normalised handle", async () => {
    const empty = await call("GET", MINIAPP_PATHS.contacts);
    expect(parsedWith(ContactsResponseSchema, empty.json)).toEqual({ ok: true, contacts: [] });

    const created = await call("POST", MINIAPP_PATHS.contacts, { body: MAYA_INPUT });
    expect(created.status).toBe(201);
    expect(parsedWith(ContactResponseSchema, created.json)).toEqual({ ok: true, contact: MAYA });

    const listed = await call("GET", MINIAPP_PATHS.contacts);
    expect(parsedWith(ContactsResponseSchema, listed.json)).toEqual({
      ok: true,
      contacts: [MAYA],
    });
    expect(services.contacts.findByHandle(ADA_UID, "@maya_k")).toEqual(MAYA);
  });

  test("POST contacts with only the required fields omits every optional one", async () => {
    deps.setNow("2026-01-05T00:30:00.000+01:00");
    const created = await call("POST", MINIAPP_PATHS.contacts, {
      body: { name: "Sam", company: "" },
    });
    expect(parsedWith(ContactResponseSchema, created.json)).toEqual({
      ok: true,
      contact: {
        id: "c_1",
        name: "Sam",
        company: "",
        lastTouchpoint: "Added Jan 4",
        mutuals: [],
        hooks: [],
        touchpoints: [],
        sources: [],
      },
    });
  });

  test("a second contact with the same handle, in any case, is 409 duplicate_handle", async () => {
    await call("POST", MINIAPP_PATHS.contacts, { body: MAYA_INPUT });
    const again = await call("POST", MINIAPP_PATHS.contacts, {
      body: { name: "Other Maya", company: "", telegramHandle: "MAYA_K" },
    });
    expect(again.status).toBe(409);
    expect(parsedWith(ApiErrorSchema, again.json)).toEqual({
      ok: false,
      error: "duplicate_handle",
    });
    const listed = await call("GET", MINIAPP_PATHS.contacts);
    expect(parsedWith(ContactsResponseSchema, listed.json).contacts).toEqual([MAYA]);
  });

  test.each([
    ["invalid JSON", { rawBody: "{nope" }],
    ["no body", {}],
    ["a missing name", { body: { company: "TonX" } }],
    ["a handle with @", { body: { name: "Maya", company: "", telegramHandle: "@Maya_K" } }],
    ["a bad email", { body: { name: "Maya", company: "", email: "maya at even" } }],
  ])("POST contacts with %s is 400 bad_request", async (_label, request) => {
    const res = await call("POST", MINIAPP_PATHS.contacts, request);
    expect(res.status).toBe(400);
    expect(res.json).toEqual({ ok: false, error: "bad_request" });
  });

  test("DELETE removes a contact, then a second DELETE is 404 not_found", async () => {
    await call("POST", MINIAPP_PATHS.contacts, { body: MAYA_INPUT });
    const removed = await call("DELETE", miniappContactPath("c_1"));
    expect(removed.status).toBe(200);
    expect(parsedWith(OkResponseSchema, removed.json)).toEqual({ ok: true });

    const again = await call("DELETE", miniappContactPath("c_1"));
    expect(again.status).toBe(404);
    expect(again.json).toEqual({ ok: false, error: "not_found" });
  });

  test("DELETE decodes an id with a slash and a space", async () => {
    services.pairing.ensureUser(ADA_UID, ADA);
    services.contacts.upsert(ADA_UID, { ...MAYA, id: "notion/page 1" });
    const removed = await call("DELETE", miniappContactPath("notion/page 1"));
    expect(removed).toEqual({ status: 200, json: { ok: true } });
    expect(services.contacts.listAll(ADA_UID)).toEqual([]);
  });

  test("demo-contacts upserts the fixtures, adds no intros, and is idempotent", async () => {
    await call("POST", MINIAPP_PATHS.contacts, { body: MAYA_INPUT });
    const first = await call("POST", MINIAPP_PATHS.demoContacts);
    const second = await call("POST", MINIAPP_PATHS.demoContacts);
    expect(first.status).toBe(200);
    expect(parsedWith(ContactsResponseSchema, first.json)).toEqual({
      ok: true,
      contacts: [ALEX, ELENA, MAYA],
    });
    expect(second.json).toEqual(first.json);
    expect(services.intros.countByRequester(ADA_UID)).toBe(0);
  });

  test("intros lists the caller's intros newest first, ties by id", async () => {
    const empty = await call("GET", MINIAPP_PATHS.intros);
    expect(parsedWith(IntrosResponseSchema, empty.json)).toEqual({ ok: true, intros: [] });

    const create = (requesterUid: string, context: string) =>
      services.intros.createDraft({ requesterUid, personA: ELENA, personB: ALEX, context });
    deps.setNow("2026-11-25T09:00:00.000Z");
    const older = create(ADA_UID, "older");
    services.intros.apply(older.id, { type: "send" });
    create("dev:bob-builder", "bob's");
    deps.setNow("2026-11-25T10:00:00.000Z");
    create(ADA_UID, "newer");

    const listed = await call("GET", MINIAPP_PATHS.intros);
    expect(parsedWith(IntrosResponseSchema, listed.json)).toEqual({
      ok: true,
      intros: [
        {
          id: "c_3",
          personAName: "Elena Volkova",
          personBName: "Alex Chen",
          context: "newer",
          status: "DRAFT",
          updatedAt: "2026-11-25T10:00:00.000Z",
        },
        {
          id: "c_1",
          personAName: "Elena Volkova",
          personBName: "Alex Chen",
          context: "older",
          status: "PENDING_OPT_IN",
          updatedAt: "2026-11-25T09:00:00.000Z",
        },
      ],
    });
  });

  test("a second user sees and deletes none of the first user's contacts", async () => {
    await call("POST", MINIAPP_PATHS.contacts, { body: MAYA_INPUT });
    await call("POST", MINIAPP_PATHS.demoContacts);

    const bobs = await call("GET", MINIAPP_PATHS.contacts, { as: BOB });
    expect(bobs.json).toEqual({ ok: true, contacts: [] });
    const bobDelete = await call("DELETE", miniappContactPath("c_1"), { as: BOB });
    expect(bobDelete).toEqual({ status: 404, json: { ok: false, error: "not_found" } });
    const bobMaya = await call("POST", MINIAPP_PATHS.contacts, {
      as: BOB,
      body: { name: "Maya", company: "", telegramHandle: "maya_k" },
    });
    expect(bobMaya.status).toBe(201);

    const adas = await call("GET", MINIAPP_PATHS.contacts);
    expect(parsedWith(ContactsResponseSchema, adas.json).contacts.map((c) => c.id)).toEqual([
      "alex-chen",
      "elena-volkova",
      "c_1",
    ]);
  });

  test.each([
    ["GET", MINIAPP_PATHS.me],
    ["POST", MINIAPP_PATHS.pairingCode],
    ["GET", MINIAPP_PATHS.contacts],
    ["POST", MINIAPP_PATHS.contacts],
    ["DELETE", miniappContactPath("c_1")],
    ["POST", MINIAPP_PATHS.demoContacts],
    ["GET", MINIAPP_PATHS.intros],
    ["GET", "/miniapp/api/nope"],
  ] as const)("%s %s without credentials is 401 unauthorized", async (method, path) => {
    const res = await call(method, path, {
      as: null,
      ...(method === "POST" ? { body: MAYA_INPUT } : {}),
    });
    expect(res).toEqual({ status: 401, json: { ok: false, error: "unauthorized" } });
  });

  test("an unknown API path with credentials is a JSON 404", async () => {
    expect(await call("GET", "/miniapp/api/nope")).toEqual({
      status: 404,
      json: { ok: false, error: "not_found" },
    });
  });
});
