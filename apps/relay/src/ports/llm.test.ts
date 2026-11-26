import type { ContactDossier, Intent } from "@backchannel/shared";
import { describe, expect, test } from "vitest";
import { ELENA } from "../testing";
import { createRuleBasedLlm, type FollowUpDraft, type FollowUpMeeting } from "./llm";

const llm = createRuleBasedLlm();

const named = (person: string, company = ""): Intent => ({
  kind: "BRIEF",
  person,
  company,
  goal: "",
});

describe("rule-based LLM routeIntent", () => {
  test.each<[string, Intent]>([
    ["Elena from TonX", named("Elena", "TonX")],
    ["Tim Cook from Apple", named("Tim Cook", "Apple")],
    ["tim cook at apple.", named("tim cook", "apple")],
    ["Check @alexchen", named("@alexchen")],
    ["who is Elena?", named("Elena")],
    ["Look up Alex Chen", named("Alex Chen")],
    ["lookup Maya", named("Maya")],
    ["Brief me on Satya Nadella from Microsoft", named("Satya Nadella", "Microsoft")],
    ["  Elena...  ", named("Elena")],
    ["Tim Cook", named("Tim Cook")],
    ["find the TonX person", { kind: "UNKNOWN", transcript: "find the TonX person" }],
    ["the quick brown fox jumps", { kind: "UNKNOWN", transcript: "the quick brown fox jumps" }],
    [
      "Some very long name of someone from TonX",
      { kind: "UNKNOWN", transcript: "Some very long name of someone from TonX" },
    ],
    ["", { kind: "UNKNOWN", transcript: "" }],
    ["   \t ", { kind: "UNKNOWN", transcript: "" }],
    ["?", { kind: "UNKNOWN", transcript: "" }],
  ])("%j", async (transcript, expected) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual(expected);
  });

  test("ignores known people", async () => {
    expect(
      await llm.routeIntent({
        transcript: "Alina from tonics",
        knownPeople: [{ name: "Elena Volkova", company: "TonX" }],
      }),
    ).toEqual(named("Alina", "tonics"));
  });
});

describe("rule-based LLM routeIntent FOLLOW_UP", () => {
  test.each<[string, Intent]>([
    [
      "Great chat with Elena, send her our deck and suggest coffee Thursday at 11.",
      {
        kind: "FOLLOW_UP",
        person: "Elena",
        asks: ["send her our deck", "suggest coffee Thursday at 11"],
      },
    ],
    [
      "follow up with Alex: send the deck, then book a call",
      { kind: "FOLLOW_UP", person: "Alex", asks: ["send the deck", "book a call"] },
    ],
    [
      "Follow up with Elena from TonX, ping Maya AND the deck",
      { kind: "FOLLOW_UP", person: "Elena from TonX", asks: ["ping Maya", "the deck"] },
    ],
    [
      "great meeting with Maya. Coffee tomorrow at 3",
      { kind: "FOLLOW_UP", person: "Maya", asks: ["Coffee tomorrow at 3"] },
    ],
    [
      "Great talking with Alex send him the traction numbers, then lunch Friday at 1",
      {
        kind: "FOLLOW_UP",
        person: "Alex",
        asks: ["send him the traction numbers", "lunch Friday at 1"],
      },
    ],
    ["Send @elena_tonx the deck", { kind: "FOLLOW_UP", person: "@elena_tonx", asks: ["the deck"] }],
    [
      "Tell Alex thanks for the advice",
      { kind: "FOLLOW_UP", person: "Alex", asks: ["thanks for the advice"] },
    ],
    [
      "tell Alex, thanks and see you Thursday",
      { kind: "FOLLOW_UP", person: "Alex", asks: ["thanks", "see you Thursday"] },
    ],
    ["Follow up with Elena", named("Elena")],
    ["Great chat with Elena.", named("Elena")],
    ["Follow up with Alex:", named("Alex")],
    ["tell Maya", named("Maya")],
  ])("%j", async (transcript, expected) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual(expected);
  });
});

describe("rule-based LLM routeIntent BRIEF", () => {
  const brief = (person: string, company: string, goal: string): Intent => ({
    kind: "BRIEF",
    person,
    company,
    goal,
  });

  test.each<[string, Intent]>([
    ["Tim Cook from Apple, I want an internship", brief("Tim Cook", "Apple", "an internship")],
    [
      "Tim Cook from Apple, I want to get an internship from him.",
      brief("Tim Cook", "Apple", "get an internship from him"),
    ],
    [
      "tim cook at apple i'd like to pitch our seed round",
      brief("tim cook", "apple", "pitch our seed round"),
    ],
    ["Tim Cook of Apple; I’d like a coffee", brief("Tim Cook", "Apple", "a coffee")],
    [
      "Alex Chen at Sequoia: I would like to pitch our seed round",
      brief("Alex Chen", "Sequoia", "pitch our seed round"),
    ],
    ["Elena from TonX. I need a Demo Day slot", brief("Elena", "TonX", "a Demo Day slot")],
    [
      "Elena from TonX, I'm trying to get a Demo Day slot",
      brief("Elena", "TonX", "get a Demo Day slot"),
    ],
    [
      "Elena from TonX, I am trying to get a Demo Day slot",
      brief("Elena", "TonX", "get a Demo Day slot"),
    ],
    [
      "Alex Chen, my goal is to raise our seed round",
      brief("Alex Chen", "", "raise our seed round"),
    ],
    [
      "Alex Chen: goal is a meeting with his partner",
      brief("Alex Chen", "", "a meeting with his partner"),
    ],
    [
      "Satya Nadella from Microsoft help me ask about Copilot jobs",
      brief("Satya Nadella", "Microsoft", "ask about Copilot jobs"),
    ],
    [
      "Satya Nadella from Microsoft, help me to pitch a developer tool",
      brief("Satya Nadella", "Microsoft", "pitch a developer tool"),
    ],
    [
      "Tim Cook, prepare me to ask for an internship",
      brief("Tim Cook", "", "ask for an internship"),
    ],
    ["Tim Cook, prepare me for a chat about hiring", brief("Tim Cook", "", "a chat about hiring")],
    ["Tim Cook, I want", { kind: "UNKNOWN", transcript: "Tim Cook, I want" }],
    ["Tim Cook from Apple", brief("Tim Cook", "Apple", "")],
    ["Tim Cook from Apple, prepare me for our meeting", brief("Tim Cook", "Apple", "our meeting")],
    [
      "Tim Cook I want an internship",
      { kind: "UNKNOWN", transcript: "Tim Cook I want an internship" },
    ],
    [
      "Follow up with Alex, I want to send the deck",
      { kind: "FOLLOW_UP", person: "Alex", asks: ["I want to send the deck"] },
    ],
  ])("%j", async (transcript, expected) => {
    expect(await llm.routeIntent({ transcript, knownPeople: [] })).toEqual(expected);
  });
});

const MAYA: ContactDossier = {
  id: "maya-patel",
  name: "Maya Patel",
  company: "Even Realities",
  lastTouchpoint: "Coffee in Dubai",
  mutuals: [],
  hooks: [],
  touchpoints: [],
  sources: ["notion"],
};

const DECK_URL = "https://example.com/deck";
// Wednesday 2026-11-25: 14:00 in Dubai, 02:00 in Los Angeles.
const WEDNESDAY_10Z = "2026-11-25T10:00:00.000Z";

function planFollowUp(
  asks: string[],
  {
    now = WEDNESDAY_10Z,
    timeZone = "Asia/Dubai",
    deckUrl = DECK_URL,
  }: { now?: string; timeZone?: string; deckUrl?: string | null } = {},
): Promise<FollowUpDraft> {
  return llm.planFollowUp({ person: ELENA, asks, now: new Date(now), timeZone, deckUrl });
}

async function meetingFor(
  ask: string,
  now: string,
  timeZone: string,
): Promise<FollowUpMeeting | null> {
  return (await planFollowUp([ask], { now, timeZone })).meeting;
}

describe("rule-based LLM planFollowUp", () => {
  test("the spec sentence gives the deck link, a coffee question, the note, and Thursday 11:00", async () => {
    expect(await planFollowUp(["send her our deck", "suggest coffee Thursday at 11"])).toEqual({
      message:
        "Great meeting you, Elena. Here is our deck: https://example.com/deck " +
        "Are you free for coffee Thursday at 11?",
      note: "send her our deck; suggest coffee Thursday at 11",
      meeting: {
        title: "Coffee with Elena",
        startIso: "2026-11-26T11:00:00+04:00",
        endIso: "2026-11-26T11:30:00+04:00",
      },
    });
  });

  test("without a deck URL the deck ask is appended as written", async () => {
    expect(await planFollowUp(["send her our deck"], { deckUrl: null })).toEqual({
      message: "Great meeting you, Elena. Send her our deck.",
      note: "send her our deck",
      meeting: null,
    });
  });

  test("other asks are appended as sentences and a meeting without a time is only asked about", async () => {
    expect(await planFollowUp(["thanks for the demo!", "book a call next week"])).toEqual({
      message: "Great meeting you, Elena. Thanks for the demo! Are you free for a call next week?",
      note: "thanks for the demo!; book a call next week",
      meeting: null,
    });
  });

  test("the first ask with a day and a time sets the meeting, titled Meet when not coffee", async () => {
    const draft = await llm.planFollowUp({
      person: MAYA,
      asks: ["lunch sometime", "call Friday at 4:30", "drinks Saturday at 8pm"],
      now: new Date(WEDNESDAY_10Z),
      timeZone: "Asia/Dubai",
      deckUrl: null,
    });
    expect(draft.meeting).toEqual({
      title: "Meet Maya",
      startIso: "2026-11-27T16:30:00+04:00",
      endIso: "2026-11-27T17:00:00+04:00",
    });
  });

  test.each<[string, string, string, string, FollowUpMeeting["startIso"] | null]>([
    [
      "same weekday, later today",
      "coffee Wednesday at 5",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-25T17:00:00+04:00",
    ],
    [
      "same weekday, earlier today",
      "coffee Wednesday at 9am",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-12-02T09:00:00+04:00",
    ],
    [
      "tomorrow",
      "coffee tomorrow at 12:30",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-26T12:30:00+04:00",
    ],
    [
      "today, later",
      "coffee today at 6:15 pm",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-25T18:15:00+04:00",
    ],
    ["today, already past", "coffee today at 9am", WEDNESDAY_10Z, "Asia/Dubai", null],
    [
      "1 to 7 without am or pm is the afternoon",
      "coffee Friday at 7",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-27T19:00:00+04:00",
    ],
    [
      "8 without am or pm is the morning",
      "coffee Friday at 8",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-27T08:00:00+04:00",
    ],
    [
      "12 without am or pm is noon",
      "coffee Friday at 12",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-27T12:00:00+04:00",
    ],
    [
      "12am is midnight",
      "coffee Friday at 12am",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      "2026-11-27T00:00:00+04:00",
    ],
    ["an hour past 23 is no meeting", "coffee Friday at 25", WEDNESDAY_10Z, "Asia/Dubai", null],
    [
      "a weekday with no time is no meeting",
      "coffee Friday morning",
      WEDNESDAY_10Z,
      "Asia/Dubai",
      null,
    ],
    [
      "behind UTC, same instant, still Wednesday",
      "coffee Wednesday at 9am",
      WEDNESDAY_10Z,
      "America/Los_Angeles",
      "2026-11-25T09:00:00-08:00",
    ],
    [
      "behind UTC, local date still Tuesday",
      "coffee tomorrow at 10",
      "2026-11-25T05:00:00.000Z",
      "America/Los_Angeles",
      "2026-11-25T10:00:00-08:00",
    ],
    [
      "ahead of UTC, local date already Wednesday",
      "coffee tomorrow at 10",
      "2026-11-25T05:00:00.000Z",
      "Asia/Dubai",
      "2026-11-26T10:00:00+04:00",
    ],
    [
      "across the autumn DST change",
      "coffee Monday at 10",
      "2026-10-30T19:00:00.000Z",
      "America/Los_Angeles",
      "2026-11-02T10:00:00-08:00",
    ],
    [
      "across the spring DST change",
      "coffee Monday at 9am",
      "2026-03-06T19:00:00.000Z",
      "America/Los_Angeles",
      "2026-03-09T09:00:00-07:00",
    ],
  ])("%s", async (_label, ask, now, timeZone, startIso) => {
    const meeting = await meetingFor(ask, now, timeZone);
    expect(meeting?.startIso ?? null).toBe(startIso);
    if (meeting !== null) {
      expect(Date.parse(meeting.endIso) - Date.parse(meeting.startIso)).toBe(30 * 60_000);
    }
  });

  test("a DST week keeps 30 minutes and the new offset on both ends", async () => {
    expect(
      await meetingFor("coffee Sunday at 9am", "2026-10-30T19:00:00.000Z", "America/Los_Angeles"),
    ).toEqual({
      title: "Coffee with Elena",
      startIso: "2026-11-01T09:00:00-08:00",
      endIso: "2026-11-01T09:30:00-08:00",
    });
  });
});
