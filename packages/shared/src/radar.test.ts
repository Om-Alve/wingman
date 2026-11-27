import { expect, test } from "vitest";
import {
  FIXTURE_BRIEF,
  fixtureRadar,
  identityLine,
  RadarSnapshotSchema,
  stagedBrief,
} from "./index";

test("fixtureRadar parses and has no recent conversations or staged briefs", () => {
  const radar = fixtureRadar(new Date("2026-11-26T10:00:00.000Z"));
  expect(RadarSnapshotSchema.parse(radar)).toEqual(radar);
  expect(radar.recent).toEqual([]);
  expect(radar.staged).toEqual([]);
});

test("a staged brief names the person the research found, and the goal", () => {
  const staged = stagedBrief(FIXTURE_BRIEF);
  expect(staged).toEqual({
    briefId: "brief-elena-volkova",
    name: "Elena Volkova",
    company: "TonX",
    headline: "Runs ecosystem and Demo Day selection at TonX, the TON accelerator",
    goal: "get a Demo Day slot",
    createdAt: FIXTURE_BRIEF.createdAt,
  });
  expect(identityLine(staged)).toBe(
    "Elena Volkova \u2014 Runs ecosystem and Demo Day selection at TonX, the TON accelerator",
  );
});
