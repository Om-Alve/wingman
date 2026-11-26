import type { SpeakerRole } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import {
  afterFinal,
  EMPTY_ROLE_LOG,
  logFrame,
  majorityRole,
  type RoleLog,
  segmentRole,
} from "./roles";

// 3200 bytes is 100 ms of 16 kHz, 16-bit, mono PCM.
const FRAME_BYTES = 3200;

function logOf(roles: readonly SpeakerRole[]): RoleLog {
  return roles.reduce((log, role) => logFrame(log, role, FRAME_BYTES), EMPTY_ROLE_LOG);
}

describe("majorityRole", () => {
  test.each<[SpeakerRole[], SpeakerRole]>([
    [["self", "self", "other"], "self"],
    [["other", "unknown", "other", "self"], "other"],
    [["unknown", "unknown", "self"], "unknown"],
    [["self", "other"], "unknown"],
    [["self", "unknown"], "unknown"],
    [[], "unknown"],
  ])("%j is %s", (roles, majority) => {
    expect(majorityRole(roles)).toBe(majority);
  });
});

describe("the role log", () => {
  test("each frame takes the next 100 ms of the stream's clock", () => {
    expect(logOf(["self", "other"])).toEqual({
      frames: [
        { role: "self", startSec: 0, endSec: 0.1 },
        { role: "other", startSec: 0.1, endSec: 0.2 },
      ],
      endSec: 0.2,
    });
  });

  test("a segment with times takes the majority of the frames its words overlap", () => {
    const log = logOf(["self", "self", "self", "other", "other", "other", "self"]);
    expect(segmentRole(log, { startSec: 0, endSec: 0.25 })).toBe("self");
    expect(segmentRole(log, { startSec: 0.32, endSec: 0.6 })).toBe("other");
    expect(segmentRole(log, { startSec: 0.25, endSec: 0.35 })).toBe("unknown");
  });

  test("a segment without times takes the frames since the previous final segment", () => {
    const log = logOf(["self", "self", "other"]);
    expect(segmentRole(log, null)).toBe("self");
    const after = logFrame(
      logFrame(logFrame(afterFinal(log, null), "other", FRAME_BYTES), "other", FRAME_BYTES),
      "self",
      FRAME_BYTES,
    );
    expect(segmentRole(after, null)).toBe("other");
  });

  test("a final segment with times uses up the frames that end inside it", () => {
    const log = logOf(["self", "self", "other", "other"]);
    const left = afterFinal(log, { startSec: 0, endSec: 0.2 });
    expect(left.frames.map((frame) => frame.role)).toEqual(["other", "other"]);
    expect(segmentRole(left, null)).toBe("other");
  });

  test("frames more than a minute old are forgotten", () => {
    const log = logOf(Array.from({ length: 605 }, () => "unknown"));
    expect(log.frames).toHaveLength(600);
    expect(log.frames[0]?.startSec).toBeCloseTo(0.5);
  });
});
