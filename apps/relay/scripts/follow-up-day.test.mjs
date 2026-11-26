import { expect, test } from "vitest";
import { dubaiDayAhead } from "./follow-up-day.mjs";

test.each([
  ["2026-11-26T09:00:00.000Z", "Sunday", "2026-11-29T11:00:00+04:00"],
  ["2026-11-26T21:30:00.000Z", "Monday", "2026-11-30T11:00:00+04:00"],
  ["2026-12-30T12:00:00.000Z", "Saturday", "2027-01-02T11:00:00+04:00"],
  ["2026-11-25T23:59:00.000Z", "Sunday", "2026-11-29T11:00:00+04:00"],
])("at %s the day three days ahead in Dubai is %s, held at %s", (nowIso, weekday, startIso) => {
  expect(dubaiDayAhead(new Date(nowIso))).toEqual({ weekday, startIso });
});
