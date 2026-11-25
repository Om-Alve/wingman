import { describe, expect, test } from "vitest";
import type { ContactDossier, IntroEvent, IntroStatus, WarmIntroRequest } from "./index";
import { summarizeIntro, transitionIntro, WarmIntroRequestSchema } from "./index";

const expectations: Array<[IntroStatus, IntroEvent["type"], unknown]> = [
  ["DRAFT", "send", { ok: true, status: "PENDING_OPT_IN", changed: true }],
  ["DRAFT", "accept", { ok: false, reason: "not_sent" }],
  ["DRAFT", "decline", { ok: false, reason: "not_sent" }],
  ["PENDING_OPT_IN", "send", { ok: false, reason: "already_sent" }],
  ["PENDING_OPT_IN", "accept", { ok: true, status: "CONNECTED", changed: true }],
  ["PENDING_OPT_IN", "decline", { ok: true, status: "DECLINED", changed: true }],
  ["CONNECTED", "send", { ok: false, reason: "already_resolved" }],
  ["CONNECTED", "accept", { ok: true, status: "CONNECTED", changed: false }],
  ["CONNECTED", "decline", { ok: false, reason: "already_resolved" }],
  ["DECLINED", "send", { ok: false, reason: "already_resolved" }],
  ["DECLINED", "accept", { ok: false, reason: "already_resolved" }],
  ["DECLINED", "decline", { ok: true, status: "DECLINED", changed: false }],
];

describe("transitionIntro", () => {
  test("the expectations table covers all 12 status and event pairs", () => {
    const pairs = new Set(expectations.map(([status, event]) => `${status}+${event}`));
    expect(pairs.size).toBe(12);
  });

  test.each(expectations)("%s + %s", (status, type, expected) => {
    expect(transitionIntro(status, { type })).toEqual(expected);
  });
});

const elena: ContactDossier = {
  id: "c_elena",
  name: "Elena Petrova",
  company: "TonX",
  telegramHandle: "elena_tonx",
  lastTouchpoint: "TG Nov 2: sync in Dubai",
  mutuals: ["maya"],
  hooks: ["Raising seed"],
  touchpoints: [],
  sources: ["telegram", "notion"],
};

const alex: ContactDossier = {
  id: "c_alex",
  name: "Alex Chen",
  company: "Even Realities",
  lastTouchpoint: "Gmail Nov 20: API docs",
  mutuals: [],
  hooks: [],
  touchpoints: ["Calendar Oct 3: coffee"],
  sources: ["gmail", "calendar"],
};

const request: WarmIntroRequest = {
  id: "intro_1",
  requesterUid: "u_1",
  personA: elena,
  personB: alex,
  context: "Even G2 distribution",
  status: "PENDING_OPT_IN",
  telegramMessageId: 42,
  createdAt: "2026-11-25T10:00:00.000Z",
};

test("summarizeIntro lists names, context, status, and the given update time", () => {
  expect(summarizeIntro(request, "2026-11-25T10:05:00.000Z")).toEqual({
    id: "intro_1",
    personAName: "Elena Petrova",
    personBName: "Alex Chen",
    context: "Even G2 distribution",
    status: "PENDING_OPT_IN",
    updatedAt: "2026-11-25T10:05:00.000Z",
  });
});

test("WarmIntroRequest rejects a non-ISO createdAt and a handle stored with @", () => {
  expect(WarmIntroRequestSchema.safeParse(request).success).toBe(true);
  expect(WarmIntroRequestSchema.safeParse({ ...request, createdAt: "yesterday" }).success).toBe(
    false,
  );
  const withAt = { ...request, personA: { ...elena, telegramHandle: "@elena_tonx" } };
  expect(WarmIntroRequestSchema.safeParse(withAt).success).toBe(false);
});
