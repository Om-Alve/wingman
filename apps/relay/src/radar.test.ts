import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase } from "./db/database";
import { seedDemo } from "./dev/seed";
import { createFakeCalendar } from "./ports/calendar";
import { buildRadar, type RadarDeps, startOfUtcDay } from "./radar";
import { createContactStore } from "./stores/contacts";
import { type ConversationStore, createConversationStore } from "./stores/conversations";
import { createIntroStore } from "./stores/intros";
import { ALEX, ELENA, type FakeDeps, fakeDeps } from "./testing";

const UID = "u_wearer";
const NOW = new Date("2026-11-25T10:00:00.000Z");

let deps: FakeDeps;
let radarDeps: RadarDeps;
let conversations: ConversationStore;

function withCalendar(calendar: RadarDeps["calendar"]): RadarDeps {
  return { ...radarDeps, calendar };
}

beforeEach(() => {
  const db = openDatabase(":memory:");
  deps = fakeDeps("2026-11-25T09:00:00.000Z", { ids: ["i_1", "i_2", "i_3", "i_4"] });
  radarDeps = {
    calendar: createFakeCalendar({ now: deps.now }),
    contacts: createContactStore(db, deps),
    intros: createIntroStore(db, deps),
    conversations: createConversationStore(db),
  };
  conversations = createConversationStore(db);
  seedDemo(radarDeps, UID);

  const { intros } = radarDeps;
  deps.setNow("2026-11-24T18:00:00.000Z");
  intros.createDraft({ requesterUid: UID, personA: ELENA, personB: ALEX, context: "Yesterday" });
  intros.apply("i_3", { type: "send" });
  intros.apply("i_3", { type: "accept" });
  deps.setNow("2026-11-25T09:30:00.000Z");
  intros.createDraft({ requesterUid: UID, personA: ALEX, personB: ELENA, context: "This morning" });
  intros.apply("i_4", { type: "send" });
  intros.apply("i_4", { type: "accept" });
});

describe("buildRadar", () => {
  test("a seeded user gets Alex next up, two pending intros, and one connection today", async () => {
    expect(await buildRadar(radarDeps, UID, NOW)).toEqual({
      nextUp: { startsAtIso: "2026-11-25T10:08:00.000Z", dossier: ALEX },
      pendingIntros: [
        {
          id: "i_1",
          personAName: "Elena Volkova",
          personBName: "Alex Chen",
          context: "G2 distribution",
          status: "PENDING_OPT_IN",
          updatedAt: "2026-11-25T09:00:00.000Z",
        },
        {
          id: "i_2",
          personAName: "Alex Chen",
          personBName: "Elena Volkova",
          context: "Demo Day slot",
          status: "PENDING_OPT_IN",
          updatedAt: "2026-11-25T09:00:00.000Z",
        },
      ],
      connectedToday: 1,
      recent: [],
    });
  });

  test("nextUp is null when the calendar has no meeting", async () => {
    const radar = await buildRadar(withCalendar({ nextMeeting: async () => null }), UID, NOW);
    expect(radar.nextUp).toBeNull();
    expect(radar.pendingIntros.map((intro) => intro.id)).toEqual(["i_1", "i_2"]);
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

  test("another user sees no contacts and no intros", async () => {
    expect(await buildRadar(radarDeps, "u_stranger", NOW)).toEqual({
      nextUp: null,
      pendingIntros: [],
      connectedToday: 0,
      recent: [],
    });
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

describe("startOfUtcDay", () => {
  test.each([
    ["2026-11-25T10:00:00.000Z", "2026-11-25T00:00:00.000Z"],
    ["2026-11-25T00:00:00.000Z", "2026-11-25T00:00:00.000Z"],
    ["2026-11-25T23:59:59.999Z", "2026-11-25T00:00:00.000Z"],
    ["2026-11-26T01:30:00+05:00", "2026-11-25T00:00:00.000Z"],
  ])("%s starts its UTC day at %s", (now, dayStart) => {
    expect(startOfUtcDay(new Date(now)).toISOString()).toBe(dayStart);
  });
});
