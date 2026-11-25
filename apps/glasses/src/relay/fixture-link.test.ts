import {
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

async function exchange(message: ClientMessage): Promise<ServerMessage[]> {
  const link = createFixtureLink({ now: () => NOW, delayMs: 0 });
  const received: ServerMessage[] = [];
  link.onMessage((reply) => received.push(reply));
  link.send(message);
  expect(received).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 5));
  return received;
}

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
  { type: "execute", planId: "plan-1", itemIds: ["i1"] },
  { type: "discard", planId: "plan-1" },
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
    expect(await exchange({ type: "utterance", text: "Intro Elena to Alex" })).toEqual([
      { type: "dossier", dossier: ELENA },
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

  test("audio_stop stands in for speech recognition", async () => {
    expect(await exchange({ type: "audio_stop" })).toEqual([
      { type: "transcript", text: "Elena from TonX", final: true },
      { type: "dossier", dossier: ELENA },
    ]);
  });

  test.each(SILENT)("$type answers nothing", async (message) => {
    expect(await exchange(message)).toEqual([]);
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
