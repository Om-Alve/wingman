import { describe, expect, test } from "vitest";
import { createFakeCalendar } from "./calendar";

const NOW = new Date("2026-11-25T10:00:00.000Z");

function calendar() {
  return createFakeCalendar({ now: () => NOW, demoMeeting: true });
}

describe("fake calendar", () => {
  test("without DEMO_MEETING there is no meeting and every range is free", async () => {
    const empty = createFakeCalendar({ now: () => NOW, demoMeeting: false });
    expect(await empty.nextMeeting("u_wearer", NOW)).toBeNull();
    expect(
      await empty.isFree("u_wearer", "2026-11-25T10:00:00.000Z", "2026-11-25T10:09:00.000Z"),
    ).toBe(true);
  });

  test("nextMeeting is Alex Chen 8 minutes after the given time", async () => {
    expect(await calendar().nextMeeting("u_wearer", NOW)).toEqual({
      startsAtIso: "2026-11-25T10:08:00.000Z",
      attendeeName: "Alex Chen",
    });
  });

  test.each([
    ["before the next meeting", "2026-11-25T09:30:00.000Z", "2026-11-25T10:08:00.000Z", true],
    [
      "overlapping the next meeting's start",
      "2026-11-25T10:00:00.000Z",
      "2026-11-25T10:09:00.000Z",
      false,
    ],
    ["inside the next meeting", "2026-11-25T10:15:00+00:00", "2026-11-25T10:20:00+00:00", false],
    [
      "overlapping its end, given with an offset",
      "2026-11-25T14:37:00+04:00",
      "2026-11-25T15:00:00+04:00",
      false,
    ],
    ["right after the next meeting", "2026-11-25T10:38:00.000Z", "2026-11-25T11:08:00.000Z", true],
  ])("a range %s is free: %s", async (_label, startIso, endIso, free) => {
    expect(await calendar().isFree("u_wearer", startIso, endIso)).toBe(free);
  });

  test("hold records events with numbered ids and makes their range busy for that uid only", async () => {
    const fake = calendar();
    const slot = { startIso: "2026-11-26T11:00:00+04:00", endIso: "2026-11-26T11:30:00+04:00" };
    expect(await fake.isFree("u_wearer", slot.startIso, slot.endIso)).toBe(true);

    expect(
      await fake.hold("u_wearer", {
        title: "Coffee with Elena",
        ...slot,
        attendeeEmail: "elena@tonx.org",
      }),
    ).toEqual({ eventId: "event_1" });
    expect(await fake.hold("u_other", { title: "Gym", ...slot })).toEqual({ eventId: "event_2" });

    expect(fake.events).toEqual([
      {
        eventId: "event_1",
        uid: "u_wearer",
        title: "Coffee with Elena",
        startIso: "2026-11-26T11:00:00+04:00",
        endIso: "2026-11-26T11:30:00+04:00",
        attendeeEmail: "elena@tonx.org",
      },
      {
        eventId: "event_2",
        uid: "u_other",
        title: "Gym",
        startIso: "2026-11-26T11:00:00+04:00",
        endIso: "2026-11-26T11:30:00+04:00",
      },
    ]);
    expect(
      await fake.isFree("u_wearer", "2026-11-26T07:29:00.000Z", "2026-11-26T08:00:00.000Z"),
    ).toBe(false);
    expect(
      await fake.isFree("u_wearer", "2026-11-26T07:30:00.000Z", "2026-11-26T08:00:00.000Z"),
    ).toBe(true);
    expect(await fake.isFree("u_third", slot.startIso, slot.endIso)).toBe(true);
  });
});
