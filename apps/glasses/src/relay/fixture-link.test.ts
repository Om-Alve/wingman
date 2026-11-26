import {
  type ActionPlan,
  ActionPlanSchema,
  type ClientMessage,
  ContactDossierSchema,
  FIXTURE_CONTACTS,
  fixtureRadar,
  PROTOCOL_VERSION,
  RadarSnapshotSchema,
  type ServerMessage,
} from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { createFixtureLink } from "./fixture-link";

const NOW = new Date("2026-11-25T10:00:00.000Z");

const ELENA = FIXTURE_CONTACTS.find((contact) => contact.id === "elena-volkova");
const ALEX = FIXTURE_CONTACTS.find((contact) => contact.id === "alex-chen");

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function session(acceptDelayMs = 0) {
  const link = createFixtureLink({ now: () => NOW, delayMs: 0, acceptDelayMs });
  let received: ServerMessage[] = [];
  link.onMessage((reply) => received.push(reply));
  return {
    async exchange(message: ClientMessage, waitMs = 5): Promise<ServerMessage[]> {
      received = [];
      link.send(message);
      expect(received).toEqual([]);
      await settle(waitMs);
      return received;
    },
    received: () => received,
  };
}

const exchange = (message: ClientMessage) => session().exchange(message);

function introPlan(id: string, text: string): ActionPlan {
  return {
    id,
    kind: "WARM_INTRO",
    title: "Intro Elena to Alex",
    items: [
      { id: "opt-in", enabled: true, action: { kind: "TG_OPT_IN", to: "alexchen", text } },
      {
        id: "log",
        enabled: true,
        action: { kind: "NOTION_LOG_INTRO", summary: "Elena <-> Alex (Pending)" },
      },
    ],
  };
}

const G2_PLAN = introPlan("plan-1", "Want an intro to Elena (TonX) re: Even G2 distribution?");

describe("demo dataset", () => {
  test("contacts and radar parse with the shared schemas", () => {
    expect(FIXTURE_CONTACTS.map((contact) => ContactDossierSchema.parse(contact).name)).toEqual([
      "Elena Volkova",
      "Alex Chen",
    ]);
    const radar = RadarSnapshotSchema.parse(fixtureRadar(NOW));
    expect(radar.nextUp?.startsAtIso).toBe("2026-11-25T10:08:00.000Z");
    expect(radar.nextUp?.dossier).toEqual(ALEX);
    expect(radar.connectedToday).toBe(5);
    expect(
      radar.pendingIntros.map((intro) => `${intro.personAName} <-> ${intro.personBName}`),
    ).toEqual(["Elena Volkova <-> Alex Chen", "Maya Patel <-> Elena Volkova"]);
  });

  test("every string is ASCII", () => {
    const json = JSON.stringify([FIXTURE_CONTACTS, fixtureRadar(NOW)]);
    expect(json.match(/[^\x20-\x7e]/g)).toBeNull();
  });
});

const SILENT: ClientMessage[] = [
  { type: "audio_start" },
  { type: "discard", planId: "plan-1" },
  { type: "live_start", briefId: null },
  { type: "live_stop" },
  { type: "cue_request" },
  { type: "open_brief", briefId: "brief-elena-volkova" },
];

describe("fixture link", () => {
  test("hello answers with the radar snapshot, asynchronously", async () => {
    expect(
      await exchange({ type: "hello", protocol: PROTOCOL_VERSION, deviceToken: "fixture" }),
    ).toEqual([{ type: "snapshot", radar: fixtureRadar(NOW) }]);
  });

  test("lookup finds a contact by first name, case-insensitive", async () => {
    expect(await exchange({ type: "lookup", query: "check @ALEXchen" })).toEqual([
      { type: "dossier", dossier: ALEX },
    ]);
  });

  test("utterance answers with the first fixture contact named in it", async () => {
    expect(await exchange({ type: "utterance", text: "Elena from TonX, Alex knows her" })).toEqual([
      { type: "dossier", dossier: ELENA },
    ]);
  });

  test("an intro utterance answers with a warm intro plan", async () => {
    const [reply] = await exchange({
      type: "utterance",
      text: "Intro Elena from TonX to Alex about Even G2 distribution.",
    });
    expect(reply).toEqual({ type: "plan", plan: G2_PLAN });
    expect(ActionPlanSchema.parse(G2_PLAN)).toEqual(G2_PLAN);
  });

  test("an intro utterance is case-insensitive and the topic is optional", async () => {
    expect(await exchange({ type: "utterance", text: "INTRO elena TO alex" })).toEqual([
      { type: "plan", plan: introPlan("plan-1", "Want an intro to Elena (TonX)?") },
    ]);
  });

  test("an intro naming someone unknown is not_found", async () => {
    expect(await exchange({ type: "utterance", text: "Intro Bob to Alex about tea" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Bob"' },
    ]);
    expect(await exchange({ type: "utterance", text: "intro Elena to Zed" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Zed"' },
    ]);
  });

  test("an unknown name is not_found", async () => {
    expect(await exchange({ type: "utterance", text: "Bob from Acme" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "Bob from Acme"' },
    ]);
    expect(await exchange({ type: "lookup", query: "nobody" })).toEqual([
      { type: "error", code: "not_found", message: 'No match for "nobody"' },
    ]);
  });

  test("open_dossier answers by id", async () => {
    expect(await exchange({ type: "open_dossier", contactId: "elena-volkova" })).toEqual([
      { type: "dossier", dossier: ELENA },
    ]);
    expect(await exchange({ type: "open_dossier", contactId: "ghost" })).toEqual([
      { type: "error", code: "not_found", message: 'No contact "ghost"' },
    ]);
  });

  test("audio_stop cycles through a lookup and an intro", async () => {
    const link = session();
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      { type: "dossier", dossier: ELENA },
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      {
        type: "transcript",
        text: "Intro Elena to Alex about Even G2 distribution",
        final: true,
      },
      { type: "plan", plan: G2_PLAN },
    ]);
    expect(await link.exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      { type: "dossier", dossier: ELENA },
    ]);
    expect((await link.exchange({ type: "audio_stop" }))[1]).toEqual({
      type: "plan",
      plan: { ...G2_PLAN, id: "plan-2" },
    });
  });

  test("execute reports every item ok, then the intro goes pending, then connected", async () => {
    const link = session();
    await link.exchange({
      type: "utterance",
      text: "Intro Elena to Alex about Even G2 distribution",
    });
    const pending = {
      id: "intro-plan-1",
      personAName: "Elena Volkova",
      personBName: "Alex Chen",
      context: "Even G2 distribution",
      status: "PENDING_OPT_IN",
      updatedAt: "2026-11-25T10:00:00.000Z",
    } as const;
    expect(
      await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["opt-in", "log"] }),
    ).toEqual([
      {
        type: "executed",
        planId: "plan-1",
        results: [
          { itemId: "opt-in", ok: true },
          { itemId: "log", ok: true },
        ],
      },
      { type: "intro_update", intro: pending },
      { type: "intro_update", intro: { ...pending, status: "CONNECTED" } },
    ]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test("the target accepts only after acceptDelayMs", async () => {
    const link = session(60);
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    const early = await link.exchange({
      type: "execute",
      planId: "plan-1",
      itemIds: ["opt-in", "log"],
    });
    expect(early.map((message) => message.type)).toEqual(["executed", "intro_update"]);
    await settle(80);
    expect(link.received().at(-1)).toEqual({
      type: "intro_update",
      intro: {
        id: "intro-plan-1",
        personAName: "Elena Volkova",
        personBName: "Alex Chen",
        context: "",
        status: "CONNECTED",
        updatedAt: "2026-11-25T10:00:00.060Z",
      },
    });
  });

  test("execute without the opt-in item creates no intro", async () => {
    const link = session();
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
      { type: "executed", planId: "plan-1", results: [{ itemId: "log", ok: true }] },
    ]);
  });

  test("a discarded plan can no longer be executed", async () => {
    const link = session();
    await link.exchange({ type: "utterance", text: "Intro Elena to Alex" });
    expect(await link.exchange({ type: "discard", planId: "plan-1" })).toEqual([]);
    expect(await link.exchange({ type: "execute", planId: "plan-1", itemIds: ["log"] })).toEqual([
      { type: "error", code: "not_found", message: 'No plan "plan-1"' },
    ]);
  });

  test.each(SILENT)("$type answers nothing", async (message) => {
    expect(await exchange(message)).toEqual([]);
  });

  test("sendAudio discards the bytes, answers nothing, and counts frames and bytes", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0 });
    const received: ServerMessage[] = [];
    link.onMessage((reply) => received.push(reply));
    expect(link.audioReceived()).toEqual({ frames: 0, bytes: 0 });
    link.sendAudio(new Uint8Array(3200));
    link.sendAudio(new Uint8Array(3200));
    link.sendAudio(new Uint8Array(1600));
    await settle();
    expect(link.audioReceived()).toEqual({ frames: 3, bytes: 8000 });
    expect(received).toEqual([]);
  });

  test("delivers to every handler", async () => {
    const link = createFixtureLink({ now: () => NOW, delayMs: 0 });
    const first: string[] = [];
    const second: string[] = [];
    link.onMessage((reply) => first.push(reply.type));
    link.onMessage((reply) => second.push(reply.type));
    link.send({ type: "audio_stop" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect([first, second]).toEqual([
      ["transcript", "dossier"],
      ["transcript", "dossier"],
    ]);
  });
});
