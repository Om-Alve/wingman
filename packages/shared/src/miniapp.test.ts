import { expect, test } from "vitest";
import {
  ApiErrorSchema,
  ContactResponseSchema,
  ContactsResponseSchema,
  FIXTURE_CONTACTS,
  IntrosResponseSchema,
  MeResponseSchema,
  MINIAPP_PATHS,
  miniappContactPath,
  NewContactInputSchema,
  OkResponseSchema,
  PairingCodeResponseSchema,
  parseTelegramHandle,
} from "./index";

const HANDLE_CASES: ReadonlyArray<readonly [string, string | null]> = [
  ["https://t.me/elena_tonx", "elena_tonx"],
  ["http://t.me/elena_tonx", "elena_tonx"],
  ["t.me/elena_tonx", "elena_tonx"],
  ["HTTPS://T.ME/Elena_TonX", "elena_tonx"],
  ["https://www.t.me/elena_tonx", "elena_tonx"],
  ["https://t.me/elena_tonx/", "elena_tonx"],
  ["https://t.me/elena_tonx//?utm_source=badge", "elena_tonx"],
  ["https://t.me/elena_tonx#about", "elena_tonx"],
  ["tg://resolve?domain=elena_tonx", "elena_tonx"],
  ["TG://RESOLVE?DOMAIN=Elena_TonX&start=hi", "elena_tonx"],
  ["tg://resolve?start=hi&domain=elena_tonx", "elena_tonx"],
  ["@elena_tonx", "elena_tonx"],
  ["  @AlexChen  ", "alexchen"],
  ["elena_tonx", null],
  ["https://t.me/joinchat/AAAAAE", null],
  ["https://t.me/joinchat", null],
  ["https://t.me/addstickers/Animals", null],
  ["https://t.me/share?url=https://example.com", null],
  ["https://t.me/share/url?url=x", null],
  ["https://t.me/+AbCdEfGhIjK", null],
  ["@+15551234567", null],
  ["https://t.me/elena_tonx/42", null],
  ["https://t.me/", null],
  ["https://t.me/abcd", null],
  ["@elena-tonx", null],
  ["https://example.com/elena_tonx", null],
  ["https://nott.me/elena_tonx", null],
  ["tg://resolve?phone=15551234567", null],
  ["tg://msg?domain=elena_tonx", null],
  ["mailto:elena@tonx.org", null],
  ["", null],
];

test.each(HANDLE_CASES)("parseTelegramHandle(%j) is %j", (input, expected) => {
  expect(parseTelegramHandle(input)).toBe(expected);
});

test("paths are the literal relay routes", () => {
  expect(MINIAPP_PATHS).toEqual({
    app: "/miniapp/",
    api: "/miniapp/api",
    me: "/miniapp/api/me",
    pairingCode: "/miniapp/api/pairing-code",
    contacts: "/miniapp/api/contacts",
    contact: "/miniapp/api/contacts/:id",
    demoContacts: "/miniapp/api/demo-contacts",
    intros: "/miniapp/api/intros",
  });
  expect(miniappContactPath("elena volkova/1")).toBe("/miniapp/api/contacts/elena%20volkova%2F1");
});

const ELENA = FIXTURE_CONTACTS[0];

const VALID_ME = {
  ok: true,
  user: { uid: "tg:42", name: "Ada Wearer", telegramHandle: "ada" },
  adapters: { telegram: "live", crm: "fake" },
  devices: { count: 1, lastSeenAtIso: "2026-11-25T10:00:00.000Z" },
  botUsername: "backchannel_demo_bot",
};

const INTRO = {
  id: "intro-1",
  personAName: "Elena Volkova",
  personBName: "Alex Chen",
  context: "G2 distribution",
  status: "PENDING_OPT_IN",
  updatedAt: "2026-11-25T10:00:00.000Z",
};

test("MeResponseSchema accepts a full body and rejects an unknown adapter mode", () => {
  expect(MeResponseSchema.safeParse(VALID_ME).success).toBe(true);
  expect(
    MeResponseSchema.safeParse({ ...VALID_ME, devices: { count: 0, lastSeenAtIso: null } }).success,
  ).toBe(true);
  expect(MeResponseSchema.safeParse({ ...VALID_ME, adapters: { crm: "mock" } }).success).toBe(
    false,
  );
});

test("PairingCodeResponseSchema requires exactly six digits", () => {
  const valid = { ok: true, code: "012345", expiresAtIso: "2026-11-25T10:10:00.000Z" };
  expect(PairingCodeResponseSchema.safeParse(valid).success).toBe(true);
  expect(PairingCodeResponseSchema.safeParse({ ...valid, code: "12345" }).success).toBe(false);
  expect(PairingCodeResponseSchema.safeParse({ ...valid, code: "12345a" }).success).toBe(false);
});

test("ContactsResponseSchema checks every contact", () => {
  expect(ContactsResponseSchema.safeParse({ ok: true, contacts: [ELENA] }).success).toBe(true);
  expect(
    ContactsResponseSchema.safeParse({ ok: true, contacts: [{ ...ELENA, telegramHandle: "@x" }] })
      .success,
  ).toBe(false);
});

test("ContactResponseSchema wraps one contact", () => {
  expect(ContactResponseSchema.safeParse({ ok: true, contact: ELENA }).success).toBe(true);
  expect(ContactResponseSchema.safeParse({ ok: true, contact: { id: "x" } }).success).toBe(false);
});

test("OkResponseSchema only accepts ok true", () => {
  expect(OkResponseSchema.safeParse({ ok: true }).success).toBe(true);
  expect(OkResponseSchema.safeParse({ ok: false }).success).toBe(false);
});

test("IntrosResponseSchema checks the intro status", () => {
  expect(IntrosResponseSchema.safeParse({ ok: true, intros: [INTRO] }).success).toBe(true);
  expect(
    IntrosResponseSchema.safeParse({ ok: true, intros: [{ ...INTRO, status: "SENT" }] }).success,
  ).toBe(false);
});

test("ApiErrorSchema needs a non-empty error code", () => {
  expect(ApiErrorSchema.safeParse({ ok: false, error: "unauthorized" }).success).toBe(true);
  expect(ApiErrorSchema.safeParse({ ok: false, error: "" }).success).toBe(false);
});

test("NewContactInputSchema trims text and keeps the handle without @", () => {
  expect(
    NewContactInputSchema.parse({
      name: "  Elena Volkova ",
      company: " TonX ",
      role: "Head of Ecosystem",
      telegramHandle: "elena_tonx",
      email: "elena@tonx.org",
      note: "Met at the G2 booth",
    }),
  ).toEqual({
    name: "Elena Volkova",
    company: "TonX",
    role: "Head of Ecosystem",
    telegramHandle: "elena_tonx",
    email: "elena@tonx.org",
    note: "Met at the G2 booth",
  });
  expect(NewContactInputSchema.parse({ name: "Maya", company: "" })).toEqual({
    name: "Maya",
    company: "",
  });
});

test("NewContactInputSchema rejects each invalid field", () => {
  const base = { name: "Maya", company: "" };
  const failures = [
    { ...base, name: "   " },
    { ...base, name: "x".repeat(81) },
    { ...base, company: "x".repeat(81) },
    { ...base, role: "x".repeat(81) },
    { ...base, telegramHandle: "@maya_p" },
    { ...base, telegramHandle: "maya" },
    { ...base, telegramHandle: "x".repeat(33) },
    { ...base, email: "maya at example" },
    { ...base, note: "x".repeat(201) },
  ];
  expect(failures.map((input) => NewContactInputSchema.safeParse(input).success)).toEqual(
    failures.map(() => false),
  );
});
