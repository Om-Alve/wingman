import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createLiveService } from "../live/service";
import type { CueAnswer, CueDraft, CueInput, Who } from "../ports/cue";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { askOfCue, type CueAsk, coachText, timeCue, turnOfHeard } from "./tracking";

const ask = (coachTurn: number | null, draft: CueDraft | null, sent = false): CueAsk => ({
  coachTurn,
  askedAtMs: 0,
  answeredAtMs: 0,
  who: "them",
  draft,
  sent,
  dropped: null,
});

const A: CueDraft = { kind: "ask", text: "Ask about his interns." };
const B: CueDraft = { kind: "say", text: "Copilot covers code, not agent runs." };

test("a cue belongs to the newest unclaimed request that wrote it", () => {
  const asks = [ask(1, A), ask(2, null), ask(3, B), ask(5, A)];
  expect(askOfCue(asks, B)).toBe(2);
  expect(askOfCue(asks, A)).toBe(3);
  expect(askOfCue([ask(1, A), ask(5, A, true)], A)).toBe(0);
  expect(askOfCue([ask(1, A), { ...ask(5, A), dropped: "stale" }], A)).toBe(0);
  expect(askOfCue(asks, { kind: "say", text: A.text })).toBe(3);
  expect(askOfCue(asks, { kind: "say", text: "Something else." })).toBe(null);
  expect(askOfCue([], A)).toBe(null);
});

test("the coach's text of a turn joins what recognition kept of it", () => {
  expect(coachText(["Speed, mostly. ", "", "We ship weekly."])).toBe(
    "Speed, mostly. We ship weekly.",
  );
  expect(coachText(["", ""])).toBe("");
  expect(turnOfHeard(["Hi.", "Why not Copilot?", "Hi."], "Hi.")).toBe(2);
  expect(turnOfHeard(["Hi.", "Why not Copilot?"], "Why not")).toBe(null);
});

test("a cue is timed from the end of the turn that triggered it to when it reached the lens", () => {
  const question = { speaker: "counterpart" as const, endedAtMs: 10_000, replyDelayMs: 1_300 };
  expect(timeCue(question, 12_200)).toEqual({ latencyMs: 2_800, inTime: true });
  expect(timeCue(question, 12_201)).toEqual({ latencyMs: 2_801, inTime: false });
  expect(timeCue({ ...question, speaker: "wearer", replyDelayMs: null }, 11_000)).toEqual({
    latencyMs: 1_600,
    inTime: false,
  });
  expect(timeCue(undefined, 11_000)).toEqual({ latencyMs: null, inTime: false });
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-26T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const final = (speaker: number, text: string): LiveSegment => ({
  speaker,
  text,
  final: true,
  turnEnd: true,
});

test("on the live coach, a held cue is credited to the turn that asked for it, not the turn before its arrival", async () => {
  const sent: ServerMessage[] = [];
  const asks: CueAsk[] = [];
  const pending: Array<(cue: CueDraft | null, who: Who) => void> = [];
  let feed: (segment: LiveSegment) => void = () => undefined;
  const live = createLiveService({
    stt: {
      open: () => {
        throw new Error("unused");
      },
      openLive({ onSegment }) {
        feed = onSegment;
        return { write: () => undefined, close: async () => undefined };
      },
    },
    llm: {
      cue: (input: CueInput) => {
        const record = ask(input.turns.length - 1, null);
        asks.push(record);
        return new Promise<CueAnswer>((resolve) => {
          pending.push((cue, who) => {
            record.who = who;
            record.draft = cue;
            resolve({ who, cue });
          });
        });
      },
    },
    profile: { wearerProfile: async () => ({ name: "Om Alve", summary: "Builds StudyLoop." }) },
    briefs: { get: () => TIM_BRIEF },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => "id",
    nowMs: () => Date.now(),
    config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  });
  live.start("u1", TIM_BRIEF.id, { send: (message) => sent.push(message) });
  await vi.advanceTimersByTimeAsync(0);
  const answer = async (index: number, cue: CueDraft | null, who: Who) => {
    pending[index]?.(cue, who);
    await vi.advanceTimersByTimeAsync(0);
  };

  feed(final(0, "Hi Tim, I build StudyLoop for students who learn Swift."));
  await vi.advanceTimersByTimeAsync(250);
  await answer(0, null, "me");
  feed(final(1, "Nice to meet you. What brings you here?"));
  await vi.advanceTimersByTimeAsync(250);
  await answer(1, A, "them");
  await vi.advanceTimersByTimeAsync(1_000);
  feed(final(1, "Why not build this into Copilot?"));
  await vi.advanceTimersByTimeAsync(250);
  await answer(2, B, "them");
  await vi.advanceTimersByTimeAsync(500);
  feed(final(0, "Speed, mostly."));
  await vi.advanceTimersByTimeAsync(250);

  const cues = sent.flatMap((message) => (message.type === "cue" ? [message.cue] : []));
  expect(cues.map((cue) => cue.text)).toEqual([A.text, B.text]);
  expect(asks.map((record) => record.coachTurn)).toEqual([0, 1, 2, 3]);
  const heardAt = (text: string) =>
    sent.findIndex((message) => message.type === "heard" && message.text === text);
  const arrival = sent.findIndex(
    (message) => message.type === "cue" && message.cue.text === B.text,
  );
  expect(heardAt("Speed, mostly.")).toBeLessThan(arrival);
  const claimed = askOfCue(asks, B);
  expect(claimed === null ? null : asks[claimed]?.coachTurn).toBe(2);

  const texts = [
    "Hi Tim, I build StudyLoop for students who learn Swift.",
    "Nice to meet you. What brings you here?",
    "Why not build this into Copilot?",
    "Speed, mostly.",
  ];
  const decided = sent.flatMap((message) =>
    message.type === "heard" && message.speaker !== "unknown"
      ? [[turnOfHeard(texts, message.text), message.speaker]]
      : [],
  );
  expect(decided).toEqual([
    [0, "me"],
    [1, "them"],
    [2, "them"],
  ]);
  live.stop("u1");
});
