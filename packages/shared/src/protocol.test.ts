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
  STAGE_TEXT_MAX,
  speakerRoleOf,
  tagFrame,
  untagFrame,
} from "./index";

type ByType<U extends { type: string }> = { [K in U["type"]]: Extract<U, { type: K }> };

const elena: ContactDossier = {
  id: "c_elena",
  name: "Elena Petrova",
  company: "TonX",
  role: "BD lead",
  note: "Met at the Even booth",
  lastTouchpoint: "TG Nov 2: sync in Dubai",
  mutuals: ["maya"],
  hooks: ["Raising seed", "Wants G2 pilot"],
  touchpoints: ["Gmail Oct 12: send API docs"],
  sources: ["notion", "gmail", "calendar"],
};

const clientMessages: ByType<ClientMessage> = {
  hello: { type: "hello", protocol: 1, deviceToken: "dev_abc" },
  utterance: { type: "utterance", text: "Elena from TonX, I want a Demo Day slot" },
  audio_start: { type: "audio_start" },
  audio_stop: { type: "audio_stop" },
  audio_cancel: { type: "audio_cancel" },
  execute: { type: "execute", planId: "plan_1", itemIds: ["conversation", "lessons"] },
  discard: { type: "discard", planId: "plan_1" },
  live_start: { type: "live_start", briefId: "brief-elena-volkova" },
  live_stop: { type: "live_stop" },
  cue_request: { type: "cue_request" },
  open_brief: { type: "open_brief", briefId: "brief-elena-volkova" },
  stage_brief: {
    type: "stage_brief",
    stageId: "stage-1",
    text: "Tim Cook from Apple, I want an internship",
  },
};

const TIM_STAGED = {
  briefId: "brief-tim",
  name: "Tim Cook",
  company: "Apple",
  headline: "CEO at Apple",
  goal: "an internship",
  createdAt: "2026-11-26T09:00:00.000Z",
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
      staged: [TIM_STAGED],
    },
  },
  transcript: { type: "transcript", text: "Elena from", final: false },
  executed: {
    type: "executed",
    planId: "plan_1",
    results: [{ itemId: "lessons", ok: false, detail: "Notion timed out" }],
  },
  error: { type: "error", code: "not_found", message: "No contact c_nope" },
  research_progress: { type: "research_progress", step: "people", status: "done", detail: "" },
  brief: { type: "brief", brief: FIXTURE_BRIEF },
  live_state: { type: "live_state", state: "listening", conversationId: "conv-elena-volkova" },
  heard: { type: "heard", speaker: "them", text: "What are your weekly users?", final: true },
  cue: { type: "cue", cue: FIXTURE_CUES[0] },
  no_cue: { type: "no_cue" },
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
  stage_progress: {
    type: "stage_progress",
    stageId: "stage-1",
    step: "people",
    status: "done",
    detail: "LinkedIn profile found",
  },
  brief_staged: { type: "brief_staged", stageId: "stage-1", staged: TIM_STAGED },
  stage_failed: { type: "stage_failed", stageId: "stage-1", message: "Did not catch that" },
};

describe("round trip", () => {
  test("a snapshot from a relay without staging reads as having no staged briefs", () => {
    expect(parseServerMessage('{"type":"snapshot","radar":{"nextUp":null,"recent":[]}}')).toEqual({
      ok: true,
      message: { type: "snapshot", radar: { nextUp: null, recent: [], staged: [] } },
    });
  });

  test("no_cue carries nothing else, and extra fields are dropped", () => {
    expect(parseServerMessage('{"type":"no_cue","text":"x"}')).toEqual({
      ok: true,
      message: { type: "no_cue" },
    });
  });

  test("live_start accepts a null brief id", () => {
    const message: ClientMessage = { type: "live_start", briefId: null };
    expect(parseClientMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });

  test("live_start carries roleTagged when the frames carry a speaker role byte", () => {
    const message: ClientMessage = { type: "live_start", briefId: null, roleTagged: true };
    expect(parseClientMessage(encodeMessage(message))).toEqual({ ok: true, message });
    expect(parseClientMessage('{"type":"live_start","briefId":null}')).toEqual({
      ok: true,
      message: { type: "live_start", briefId: null },
    });
  });

  test.each(Object.values(clientMessages))("client $type", (message) => {
    expect(parseClientMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });

  test.each(Object.values(serverMessages))("server $type", (message) => {
    expect(parseServerMessage(encodeMessage(message))).toEqual({ ok: true, message });
  });
});

describe("role-tagged live frames", () => {
  const PCM = new Uint8Array([10, 20, 30, 40]);

  test.each([
    ["unknown", [0, 10, 20, 30, 40]],
    ["self", [1, 10, 20, 30, 40]],
    ["other", [2, 10, 20, 30, 40]],
  ] as const)("a %s frame is its role byte followed by the PCM", (role, bytes) => {
    expect([...tagFrame(role, PCM)]).toEqual(bytes);
    expect(untagFrame(tagFrame(role, PCM))).toEqual({ role, pcm: PCM });
  });

  test("an unknown role byte reads as unknown and keeps the PCM", () => {
    expect(untagFrame(new Uint8Array([7, 10, 20]))).toEqual({
      role: "unknown",
      pcm: new Uint8Array([10, 20]),
    });
  });

  test.each([
    ["self", "self"],
    ["other", "other"],
    ["unknown", "unknown"],
    ["Self", "unknown"],
    [undefined, "unknown"],
    [2, "unknown"],
  ] as const)("the SDK role %j reads as %s", (value, role) => {
    expect(speakerRoleOf(value)).toBe(role);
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
    ["blank stage text", JSON.stringify({ type: "stage_brief", stageId: "s", text: "  " })],
    [
      "stage text over the limit",
      JSON.stringify({ type: "stage_brief", stageId: "s", text: "x".repeat(STAGE_TEXT_MAX + 1) }),
    ],
    ["stage without id", JSON.stringify({ type: "stage_brief", text: "Tim Cook" })],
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
    [
      "snapshot with six staged briefs",
      JSON.stringify({
        type: "snapshot",
        radar: {
          nextUp: null,
          recent: [],
          staged: Array.from({ length: 6 }, (_, i) => ({ ...TIM_STAGED, briefId: `brief-${i}` })),
        },
      }),
    ],
    ["stage_failed without a message", JSON.stringify({ type: "stage_failed", stageId: "s" })],
  ];

  test.each(invalidServer)("server: %s", (_label, raw) => {
    expect(parseServerMessage(raw)).toMatchObject({ ok: false, error: expect.any(String) });
  });
});
