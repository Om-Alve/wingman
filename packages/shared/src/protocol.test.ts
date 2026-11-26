import { describe, expect, test } from "vitest";
import type { ClientMessage, ContactDossier, ServerMessage } from "./index";
import {
  encodeMessage,
  FIXTURE_BRIEF,
  FIXTURE_CUES,
  FIXTURE_DEBRIEF,
  PROTOCOL_VERSION,
  parseClientMessage,
  parseServerMessage,
} from "./index";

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

const clientMessages: ByType<ClientMessage> = {
  hello: { type: "hello", protocol: 1, deviceToken: "dev_abc" },
  utterance: { type: "utterance", text: "Elena from TonX, I want a Demo Day slot" },
  audio_start: { type: "audio_start" },
  audio_stop: { type: "audio_stop" },
  execute: { type: "execute", planId: "plan_1", itemIds: ["tg", "log"] },
  discard: { type: "discard", planId: "plan_1" },
  live_start: { type: "live_start", briefId: "brief-elena-volkova" },
  live_stop: { type: "live_stop" },
  cue_request: { type: "cue_request" },
  open_brief: { type: "open_brief", briefId: "brief-elena-volkova" },
};

const serverMessages: ByType<ServerMessage> = {
  snapshot: {
    type: "snapshot",
    radar: {
      nextUp: { startsAtIso: "2026-11-25T11:00:00+04:00", dossier: elena },
      recent: [
        {
          conversationId: "conv-elena-volkova",
          personName: "Elena Volkova",
          company: "TonX",
          goal: "get a Demo Day slot",
          outcome: "progress",
          atIso: "2026-11-26T10:15:00.000Z",
        },
      ],
    },
  },
  transcript: { type: "transcript", text: "Elena from", final: false },
  plan: {
    type: "plan",
    plan: {
      id: "plan_1",
      kind: "FOLLOW_UP",
      title: "Follow up with Elena",
      items: [
        {
          id: "tg",
          enabled: true,
          action: { kind: "TG_MESSAGE", to: "elena_tonx", text: "Great chat. Deck attached." },
        },
        {
          id: "log",
          enabled: true,
          action: { kind: "NOTION_SAVE_CONTACT", name: "Elena (TonX)", note: "Wants the deck" },
        },
      ],
    },
  },
  executed: {
    type: "executed",
    planId: "plan_1",
    results: [
      { itemId: "tg", ok: true },
      { itemId: "log", ok: false, detail: "Notion timed out" },
    ],
  },
  error: { type: "error", code: "not_found", message: "No contact c_nope" },
  research_progress: { type: "research_progress", step: "people", status: "done", detail: "" },
  brief: { type: "brief", brief: FIXTURE_BRIEF },
  live_state: { type: "live_state", state: "listening", conversationId: "conv-elena-volkova" },
  heard: { type: "heard", speaker: "them", text: "What are your weekly users?", final: true },
  cue: { type: "cue", cue: FIXTURE_CUES[0] },
  debrief: {
    type: "debrief",
    debrief: FIXTURE_DEBRIEF,
    plan: {
      id: "plan_debrief",
      kind: "DEBRIEF",
      title: "Debrief with Elena",
      items: [
        {
          id: "lessons",
          enabled: true,
          action: { kind: "NOTION_ADD_LESSONS", lessons: FIXTURE_DEBRIEF.lessons },
        },
      ],
    },
  },
};

describe("round trip", () => {
  test("live_start accepts a null brief id", () => {
    const message: ClientMessage = { type: "live_start", briefId: null };
    expect(parseClientMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });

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
    ["empty brief id", JSON.stringify({ type: "open_brief", briefId: " " })],
    ["live_start without brief id", JSON.stringify({ type: "live_start" })],
  ];

  test.each(invalidClient)("client: %s", (_label, raw) => {
    expect(parseClientMessage(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });

  const invalidServer: Array<[string, string]> = [
    ["invalid JSON", ""],
    ["unknown type", JSON.stringify({ type: "hello", protocol: 1, deviceToken: "d" })],
    ["missing required field", JSON.stringify({ type: "transcript", text: "hi" })],
    ["unknown error code", JSON.stringify({ type: "error", code: "oops", message: "m" })],
    [
      "unknown research step",
      JSON.stringify({ type: "research_progress", step: "tiktok", status: "done", detail: "" }),
    ],
    [
      "unknown live state",
      JSON.stringify({ type: "live_state", state: "paused", conversationId: "c" }),
    ],
    [
      "unknown speaker",
      JSON.stringify({ type: "heard", speaker: "both", text: "hi", final: true }),
    ],
    [
      "cue over 140 characters",
      JSON.stringify({ type: "cue", cue: { id: "c", kind: "say", text: "x".repeat(141) } }),
    ],
    [
      "debrief plan without items",
      JSON.stringify({
        type: "debrief",
        debrief: FIXTURE_DEBRIEF,
        plan: { id: "p", kind: "DEBRIEF", title: "t", items: [] },
      }),
    ],
    [
      "snapshot with six recent conversations",
      JSON.stringify({
        type: "snapshot",
        radar: {
          nextUp: null,
          recent: Array.from({ length: 6 }, (_, i) => ({
            conversationId: `conv-${i}`,
            personName: "Elena Volkova",
            company: "TonX",
            goal: "",
            outcome: "unclear",
            atIso: "2026-11-26T10:15:00.000Z",
          })),
        },
      }),
    ],
  ];

  test.each(invalidServer)("server: %s", (_label, raw) => {
    expect(parseServerMessage(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});
