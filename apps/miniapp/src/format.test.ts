import { expect, test } from "vitest";
import {
  countdownText,
  groupCode,
  minutesText,
  relativeTime,
  secondsUntil,
  shortDate,
} from "./format";
import { OUTCOME_LABELS, statusRows } from "./labels";

const NOW = Date.parse("2026-11-25T12:00:00.000Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

test("countdownText shows minutes and seconds, then Expired", () => {
  expect(countdownText(600)).toBe("Expires in 10:00");
  expect(countdownText(61)).toBe("Expires in 1:01");
  expect(countdownText(1)).toBe("Expires in 0:01");
  expect(countdownText(0)).toBe("Expired");
  expect(countdownText(-30)).toBe("Expired");
});

test("secondsUntil rounds a partial second up so the last second still shows", () => {
  expect(secondsUntil("2026-11-25T12:10:00.000Z", NOW)).toBe(600);
  expect(secondsUntil("2026-11-25T12:00:00.400Z", NOW)).toBe(1);
  expect(secondsUntil("2026-11-25T12:00:00.000Z", NOW)).toBe(0);
  expect(secondsUntil("2026-11-25T11:59:30.000Z", NOW)).toBe(-30);
  expect(countdownText(secondsUntil("2026-11-25T12:01:01.000Z", NOW))).toBe("Expires in 1:01");
});

test("relativeTime at several offsets", () => {
  expect(relativeTime(ago(-30), NOW)).toBe("just now");
  expect(relativeTime(ago(0), NOW)).toBe("just now");
  expect(relativeTime(ago(59), NOW)).toBe("just now");
  expect(relativeTime(ago(60), NOW)).toBe("1 min ago");
  expect(relativeTime(ago(45 * 60), NOW)).toBe("45 min ago");
  expect(relativeTime(ago(2 * 3600 + 59), NOW)).toBe("2 h ago");
  expect(relativeTime(ago(26 * 3600), NOW)).toBe("yesterday");
  expect(relativeTime(ago(3 * 86400), NOW)).toBe("3 days ago");
});

test("groupCode splits six digits 3 and 3", () => {
  expect(groupCode("123456")).toBe("123 456");
  expect(groupCode("007001")).toBe("007 001");
});

test("statusRows puts glasses first, then the coach sources, then unknown keys", () => {
  const me = {
    ok: true as const,
    user: { uid: "tg:1", name: "Ada" },
    adapters: {
      stt: "fake",
      ocr: "live",
      telegram: "live",
      crm: "fake",
      mail: "fake",
      social: "fake",
      profile: "live",
    } as const,
    devices: { count: 2, lastSeenAtIso: ago(300) },
    botUsername: null,
  };
  expect(statusRows(me, NOW)).toEqual([
    { label: "Glasses", value: "2 paired, last seen 5 min ago" },
    { label: "Your profile, Notion", value: "Connected" },
    { label: "X posts", value: "Demo mode" },
    { label: "Voice", value: "Demo mode" },
    { label: "Notion writes", value: "Demo mode" },
    { label: "Telegram bot", value: "Connected" },
    { label: "ocr", value: "Connected" },
    { label: "Gmail", value: "Demo mode" },
  ]);
  expect(
    statusRows({ ...me, adapters: {}, devices: { count: 0, lastSeenAtIso: null } }, NOW),
  ).toEqual([{ label: "Glasses", value: "Not paired yet" }]);
  expect(
    statusRows({ ...me, adapters: {}, devices: { count: 1, lastSeenAtIso: null } }, NOW),
  ).toEqual([{ label: "Glasses", value: "1 paired" }]);
});

test("outcome labels", () => {
  expect(OUTCOME_LABELS).toEqual({
    achieved: "Got it",
    progress: "Progress",
    missed: "Missed",
    unclear: "Unclear",
  });
});

test("shortDate shows month, day, and year", () => {
  expect(shortDate("2026-11-25T12:00:00.000Z")).toBe("Nov 25, 2026");
  expect(shortDate("2026-01-03T12:00:00.000Z")).toBe("Jan 3, 2026");
});

test("minutesText says under a minute for zero", () => {
  expect(minutesText(0)).toBe("Under a minute");
  expect(minutesText(1)).toBe("1 min");
  expect(minutesText(42)).toBe("42 min");
});
