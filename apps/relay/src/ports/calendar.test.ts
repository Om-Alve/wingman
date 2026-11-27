import { describe, expect, test } from "vitest";
import { createFakeCalendar } from "./calendar";

const NOW = new Date("2026-11-25T10:00:00.000Z");

describe("fake calendar", () => {
  test("without DEMO_MEETING there is no meeting", async () => {
    expect(
      await createFakeCalendar({ demoMeeting: false }).nextMeeting("u_wearer", NOW),
    ).toBeNull();
  });

  test("nextMeeting is Alex Chen 8 minutes after the given time", async () => {
    expect(await createFakeCalendar({ demoMeeting: true }).nextMeeting("u_wearer", NOW)).toEqual({
      startsAtIso: "2026-11-25T10:08:00.000Z",
      attendeeName: "Alex Chen",
    });
  });
});
