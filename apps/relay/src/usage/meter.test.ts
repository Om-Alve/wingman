import { beforeEach, describe, expect, test } from "vitest";
import { openDatabase } from "../db/database";
import { type FakeDeps, fakeDeps } from "../testing";
import { createMeter, type Meter, type UsageLimits } from "./meter";

const LIMITS: UsageLimits = {
  wearer: { briefs: 2, live_seconds: 600, utterances: 3 },
  total: { briefs: 3 },
};

let deps: FakeDeps;
let meter: Meter;

beforeEach(() => {
  deps = fakeDeps("2026-11-29T23:59:00.000Z");
  meter = createMeter(openDatabase(":memory:"), LIMITS, deps.now);
});

describe("meter", () => {
  test("a wearer can take up to their allowance and no more, and others keep theirs", () => {
    expect(meter.remaining("ada", "utterances")).toBe(3);
    expect([1, 2, 3, 4].map(() => meter.take("ada", "utterances", 1))).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect([meter.used("ada", "utterances"), meter.remaining("ada", "utterances")]).toEqual([3, 0]);
    expect(meter.remaining("bo", "utterances")).toBe(3);
  });

  test("a take larger than what remains takes nothing", () => {
    expect(meter.take("ada", "live_seconds", 601)).toBe(false);
    expect(meter.used("ada", "live_seconds")).toBe(0);
    expect(meter.take("ada", "live_seconds", 600)).toBe(true);
  });

  test("use counted afterwards may pass the allowance, and what remains is never below zero", () => {
    meter.add("ada", "live_seconds", 590);
    meter.add("ada", "live_seconds", 45);
    expect([meter.used("ada", "live_seconds"), meter.remaining("ada", "live_seconds")]).toEqual([
      635, 0,
    ]);
  });

  test("a ceiling on everyone together stops a wearer who still has allowance of their own", () => {
    expect(meter.take("ada", "briefs", 1)).toBe(true);
    expect(meter.take("ada", "briefs", 1)).toBe(true);
    expect(meter.take("bo", "briefs", 1)).toBe(true);
    expect(meter.remaining("cy", "briefs")).toBe(0);
    expect(meter.take("cy", "briefs", 1)).toBe(false);
    expect(meter.remaining("cy", "utterances")).toBe(3);
  });

  test("the day turns at midnight UTC, when every allowance is whole again", () => {
    expect(meter.resetsAt().toISOString()).toBe("2026-11-30T00:00:00.000Z");
    meter.take("ada", "briefs", 2);
    expect(meter.remaining("ada", "briefs")).toBe(0);
    deps.advance(60_000);
    expect([meter.used("ada", "briefs"), meter.remaining("ada", "briefs")]).toEqual([0, 2]);
    expect(meter.resetsAt().toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});
