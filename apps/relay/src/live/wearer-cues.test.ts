import type { Brief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import type { LiveSegment } from "../ports/stt";
import { createLiveService } from "./service";

const BRIEF: Brief = {
  id: "brief-dana",
  person: { name: "Dana Okafor", company: "Throttle", headline: "Founder of Throttle" },
  goal: "an internship on the agent infrastructure team",
  hooks: [],
  history: [],
  angle: [],
  opener: "Dana, I build computer-use and search agents at TurboML.",
  ask: "Could I intern on your agent infrastructure team next summer?",
  avoid: [],
  lessons: [],
  sources: [],
  coverage: "thin",
  createdAt: "2026-11-26T09:00:00.000Z",
};

type Line = { who: "wearer" | "founder"; text: string; cue?: CueDraft };

// The wearer reads each cue aloud, and the recogniser mishears a word of it.
const SCRIPT: readonly Line[] = [
  { who: "wearer", text: "Dana, I build computer use and search agents at Turbo ML." },
  { who: "founder", text: "One planning step fans out into forty tool calls in under a second." },
  { who: "wearer", text: "Sorry, could you say that again?" },
  {
    who: "founder",
    text: "One agent plan fans out into forty calls, so every API behind it sees a spike.",
    cue: { kind: "ask", text: "Which team handles bursty traffic and retries for agents?" },
  },
  { who: "wearer", text: "Which team handles postage traffic and retries for agents?" },
  {
    who: "founder",
    text: "Mine does. What have you built with agents yourself?",
    cue: { kind: "say", text: "I built smolGPT, a small GPT trained from scratch." },
  },
  { who: "wearer", text: "I built small GPT, a small GPT trained from scratch." },
  { who: "founder", text: "Good one, let me think." },
];

// Asked about one of the wearer's own lines, the model still has something to say.
const ABOUT_THE_WEARER: CueDraft = { kind: "ask", text: "Ask what else the platform team ships." };

// A model that reads who spoke correctly, as the cue model does from content.
function scriptedModel(input: CueInput): Promise<CueAnswer | null> {
  const newest = SCRIPT.find((line) => line.text === input.turns.at(-1)?.text);
  if (newest === undefined) return Promise.resolve(null);
  return Promise.resolve(
    newest.who === "wearer"
      ? { who: "me", cue: ABOUT_THE_WEARER }
      : { who: "them", cue: newest.cue ?? null },
  );
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-26T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Condition (b) of the attribution eval: after the first turn the recogniser gives both voices
// one id, as it did in the owner's session.
test("no cue follows a turn the wearer spoke when the recogniser hears one voice", async () => {
  let segment: (segment: LiveSegment) => void = () => undefined;
  const sent: ServerMessage[] = [];
  const live = createLiveService({
    stt: {
      open: () => {
        throw new Error("command mode is not used by live conversations");
      },
      openLive({ onSegment }) {
        segment = onSegment;
        return { write: () => undefined, close: async () => undefined };
      },
    },
    llm: { cue: scriptedModel },
    profile: { wearerProfile: async () => ({ name: "Om Alve", summary: "Builds agents." }) },
    briefs: { get: () => BRIEF },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => `id-${sent.length}`,
    nowMs: () => Date.now(),
    config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  });
  live.start("u1", BRIEF.id, { send: (message) => sent.push(message) });
  await vi.advanceTimersByTimeAsync(0);

  const cuedAfter: number[] = [];
  for (const [index, line] of SCRIPT.entries()) {
    const before = sent.filter((message) => message.type === "cue").length;
    segment({ speaker: index === 0 ? 0 : 1, text: line.text, final: true, turnEnd: true });
    await vi.advanceTimersByTimeAsync(10_000);
    if (sent.filter((message) => message.type === "cue").length > before) cuedAfter.push(index);
  }

  const wearerTurns = SCRIPT.flatMap((line, index) => (line.who === "wearer" ? [index] : []));
  expect(cuedAfter.filter((index) => wearerTurns.includes(index))).toEqual([]);
  expect(cuedAfter).toEqual([3, 5]);
});
