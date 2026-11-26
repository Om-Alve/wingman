import { expect, test } from "vitest";
import { fixtureRadar, RadarSnapshotSchema } from "./index";

test("fixtureRadar parses and has no recent conversations", () => {
  const radar = fixtureRadar(new Date("2026-11-26T10:00:00.000Z"));
  expect(RadarSnapshotSchema.parse(radar)).toEqual(radar);
  expect(radar.recent).toEqual([]);
});
