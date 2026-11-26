import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase } from "./db/database";
import { seedDemo } from "./dev/seed";
import { createFakeCalendar } from "./ports/calendar";
import { buildRadar, type RadarDeps } from "./radar";
import { createContactStore } from "./stores/contacts";
import { type ConversationStore, createConversationStore } from "./stores/conversations";
import { ALEX, fakeDeps } from "./testing";

const UID = "u_wearer";
const NOW = new Date("2026-11-25T10:00:00.000Z");

let radarDeps: RadarDeps;
let conversations: ConversationStore;

function withCalendar(calendar: RadarDeps["calendar"]): RadarDeps {
  return { ...radarDeps, calendar };
}

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z");
  radarDeps = {
    calendar: createFakeCalendar({ now: deps.now, demoMeeting: true }),
    contacts: createContactStore(db, deps),
    conversations: createConversationStore(db),
  };
  conversations = createConversationStore(db);
  seedDemo(radarDeps, UID);
});

describe("buildRadar", () => {
  test("a seeded user gets Alex next up and no recent conversations", async () => {
    expect(await buildRadar(radarDeps, UID, NOW)).toEqual({
      nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
      recent: [],
    });
  });

  test("nextUp is null when the calendar has no meeting", async () => {
    expect(await buildRadar(withCalendar({ nextMeeting: async () => null }), UID, NOW)).toEqual({
      nextUp: null,
      recent: [],
    });
  });

  test("nextUp is null when the attendee matches no contact", async () => {
    const calendar: RadarDeps["calendar"] = {
      nextMeeting: async () => ({
        startsAtIso: "2026-11-25T10:30:00.000Z",
        attendeeName: "Zara Nobody",
        attendeeEmail: "zara@example.com",
      }),
    };
    expect((await buildRadar(withCalendar(calendar), UID, NOW)).nextUp).toBeNull();
  });

  test("another user sees no contacts and no conversations", async () => {
    expect(await buildRadar(radarDeps, "u_stranger", NOW)).toEqual({ nextUp: null, recent: [] });
  });
});

describe("buildRadar recent", () => {
  test("lists the wearer's five newest conversations", async () => {
    for (let day = 20; day <= 25; day++) {
      conversations.save({
        uid: UID,
        personName: `Person ${day}`,
        company: "",
        goal: "",
        atIso: `2026-11-${day}T08:00:00.000Z`,
        minutes: 2,
        debrief: {
          conversationId: `conv-${day}`,
          outcome: "unclear",
          recap: "Talked.",
          wentWell: [],
          improve: [],
          commitments: [],
          nextStep: "",
          lessons: [],
        },
        notionUrl: null,
      });
    }
    const { recent } = await buildRadar(radarDeps, UID, NOW);
    expect(recent.map((summary) => [summary.conversationId, summary.personName])).toEqual([
      ["conv-25", "Person 25"],
      ["conv-24", "Person 24"],
      ["conv-23", "Person 23"],
      ["conv-22", "Person 22"],
      ["conv-21", "Person 21"],
    ]);
    expect((await buildRadar(radarDeps, "u_stranger", NOW)).recent).toEqual([]);
  });
});
