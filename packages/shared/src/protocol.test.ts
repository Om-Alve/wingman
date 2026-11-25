import { describe, expect, test } from "vitest";
import type { ClientMessage, ContactDossier, IntroSummary, ServerMessage } from "./index";
import { encodeMessage, PROTOCOL_VERSION, parseClientMessage, parseServerMessage } from "./index";

type ByType<U extends { type: string }> = { [K in U["type"]]: Extract<U, { type: K }> };

const elena: ContactDossier = {
  id: "c_elena",
  name: "Elena Petrova",
  company: "TonX",
  role: "BD lead",
  telegramHandle: "elena_tonx",
  email: "elena@tonx.example",
  notionPageId: "np_1",
  note: "Met at the Even booth",
  lastTouchpoint: "TG Nov 2: sync in Dubai",
  mutuals: ["maya"],
  hooks: ["Raising seed", "Wants G2 pilot"],
  touchpoints: ["Gmail Oct 12: send API docs"],
  sources: ["telegram", "notion", "gmail", "calendar"],
};

const pendingIntro: IntroSummary = {
  id: "intro_1",
  personAName: "Elena Petrova",
  personBName: "Alex Chen",
  context: "Even G2 distribution",
  status: "PENDING_OPT_IN",
  updatedAt: "2026-11-25T10:05:00.000Z",
};

const clientMessages: ByType<ClientMessage> = {
  hello: { type: "hello", protocol: 1, deviceToken: "dev_abc" },
  lookup: { type: "lookup", query: "Elena from TonX" },
  utterance: { type: "utterance", text: "Intro Elena to Alex about G2 distribution" },
  audio_start: { type: "audio_start" },
  audio_stop: { type: "audio_stop" },
  open_dossier: { type: "open_dossier", contactId: "c_elena" },
  execute: { type: "execute", planId: "plan_1", itemIds: ["opt_in", "log"] },
  discard: { type: "discard", planId: "plan_1" },
};

const serverMessages: ByType<ServerMessage> = {
  snapshot: {
    type: "snapshot",
    radar: {
      nextUp: { startsAtIso: "2026-11-25T11:00:00+04:00", dossier: elena },
      pendingIntros: [pendingIntro],
      connectedToday: 2,
    },
  },
  transcript: { type: "transcript", text: "Intro Elena", final: false },
  dossier: { type: "dossier", dossier: elena },
  plan: {
    type: "plan",
    plan: {
      id: "plan_1",
      kind: "WARM_INTRO",
      title: "Intro Elena to Alex",
      items: [
        {
          id: "opt_in",
          enabled: true,
          action: { kind: "TG_OPT_IN", to: "alexchen", text: "Want intro to Elena (TonX)?" },
        },
        {
          id: "log",
          enabled: true,
          action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex, pending opt-in" },
        },
      ],
    },
  },
  executed: {
    type: "executed",
    planId: "plan_1",
    results: [
      { itemId: "opt_in", ok: true },
      { itemId: "log", ok: false, detail: "Notion timed out" },
    ],
  },
  intro_update: { type: "intro_update", intro: { ...pendingIntro, status: "CONNECTED" } },
  error: { type: "error", code: "not_found", message: "No contact c_nope" },
};

describe("round trip", () => {
  test.each(Object.values(clientMessages))("client $type", (message) => {
    expect(parseClientMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });

  test.each(Object.values(serverMessages))("server $type", (message) => {
    expect(parseServerMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });
});

test("PROTOCOL_VERSION is 1", () => {
  expect(PROTOCOL_VERSION).toBe(1);
});

describe("rejects without throwing", () => {
  const invalidClient: Array<[string, string]> = [
    ["invalid JSON", "{not json"],
    ["unknown type", JSON.stringify({ type: "teleport" })],
    ["wrong protocol number", JSON.stringify({ type: "hello", protocol: 2, deviceToken: "d" })],
    ["missing required field", JSON.stringify({ type: "execute", planId: "plan_1" })],
    ["not an object", "42"],
  ];

  test.each(invalidClient)("client: %s", (_label, raw) => {
    expect(parseClientMessage(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });

  const invalidServer: Array<[string, string]> = [
    ["invalid JSON", ""],
    ["unknown type", JSON.stringify({ type: "hello", protocol: 1, deviceToken: "d" })],
    ["missing required field", JSON.stringify({ type: "transcript", text: "hi" })],
    ["unknown error code", JSON.stringify({ type: "error", code: "oops", message: "m" })],
  ];

  test.each(invalidServer)("server: %s", (_label, raw) => {
    expect(parseServerMessage(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});
