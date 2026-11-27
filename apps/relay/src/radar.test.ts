import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase } from "./db/database";
import { seedDemo } from "./dev/seed";
import { createFakeCalendar } from "./ports/calendar";
import { buildRadar, type RadarDeps } from "./radar";
import { type BriefStore, createBriefStore } from "./stores/briefs";
import { createContactStore } from "./stores/contacts";
import { type ConversationStore, createConversationStore } from "./stores/conversations";
import { ALEX, fakeDeps, TIM_BRIEF } from "./testing";

const UID = "u_wearer";
const NOW = new Date("2026-11-25T10:00:00.000Z");

let radarDeps: RadarDeps;
let conversations: ConversationStore;
let briefs: BriefStore;

function withCalendar(calendar: RadarDeps["calendar"]): RadarDeps {
  return { ...radarDeps, calendar };
}

beforeEach(() => {
  const db = openDatabase(":memory:");
  const deps = fakeDeps("2026-11-25T09:00:00.000Z");
  briefs = createBriefStore(db);
  radarDeps = {
    calendar: createFakeCalendar({ demoMeeting: true }),
    contacts: createContactStore(db, deps),
    conversations: createConversationStore(db),
    briefStore: briefs,
  };
  conversations = createConversationStore(db);
  seedDemo(radarDeps, UID);
});

describe("buildRadar", () => {
  test("a seeded user gets Alex next up and no recent conversations", async () => {
    expect(await buildRadar(radarDeps, UID, NOW)).toEqual({
      nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
      recent: [],
      staged: [],
    });
  });

  test("nextUp is null when the calendar has no meeting", async () => {
    expect(await buildRadar(withCalendar({ nextMeeting: async () => null }), UID, NOW)).toEqual({
      nextUp: null,
      recent: [],
      staged: [],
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
    expect(await buildRadar(radarDeps, "u_stranger", NOW)).toEqual({
      nextUp: null,
      recent: [],
      staged: [],
    });
  });
});

describe("buildRadar recent", () => {
  test("lists the wearer's five newest conversations", async () => {
    for (let day = 20; day <= 25; day++) {
      conversations.save({
        conversationId: `conv-${day}`,
        uid: UID,
        personName: `Person ${day}`,
        company: "",
        goal: "",
        outcome: "unclear",
        atIso: `2026-11-${day}T08:00:00.000Z`,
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

describe("buildRadar staged", () => {
  test("lists the wearer's five newest briefs, each as its identity and goal", async () => {
    for (let day = 20; day <= 25; day++) {
      briefs.save(UID, {
        ...TIM_BRIEF,
        id: `brief-${day}`,
        person: { ...TIM_BRIEF.person, name: `Person ${day}` },
        createdAt: `2026-11-${day}T08:00:00.000Z`,
      });
    }
    const { staged } = await buildRadar(radarDeps, UID, NOW);
    expect(staged.map((brief) => brief.briefId)).toEqual([
      "brief-25",
      "brief-24",
      "brief-23",
      "brief-22",
      "brief-21",
    ]);
    expect(staged[0]).toEqual({
      briefId: "brief-25",
      name: "Person 25",
      company: "Apple",
      headline: "CEO of Apple",
      goal: "an internship",
      createdAt: "2026-11-25T08:00:00.000Z",
    });
    expect((await buildRadar(radarDeps, "u_stranger", NOW)).staged).toEqual([]);
  });
});
