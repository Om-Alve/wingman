import type { Brief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { createLiveService, type LiveDeps, type LiveService, STALL_RESCUE_MS } from "./service";
import { SAMPLE_RATE } from "./voiceprint";

const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };
const BRIEF: Brief = {
  ...TIM_BRIEF,
  ifAsked: [{ question: "Have you shipped at scale?", answer: "StudyLoop has 1,200 weekly users" }],
};

// Simple voiced harmonic wave at 16 kHz mono s16le with a short leading pause so the noise floor
// calibrates as it does in real speech.
function voicedPcm(f0Hz: number, seconds: number, amplitude = 0.25): Uint8Array {
  const silenceSamples = Math.round(0.25 * SAMPLE_RATE);
  const voiceSamples = Math.round(seconds * SAMPLE_RATE);
  const out = new Int16Array(silenceSamples + voiceSamples);
  for (let i = 0; i < voiceSamples; i++) {
    const t = i / SAMPLE_RATE;
    const raw =
      0.5 * Math.sin(2 * Math.PI * f0Hz * t) +
      0.3 * Math.sin(2 * Math.PI * f0Hz * 2 * t) +
      0.2 * Math.sin(2 * Math.PI * f0Hz * 3 * t);
    out[silenceSamples + i] = Math.round(raw * amplitude * 32_767);
  }
  return new Uint8Array(out.buffer);
}

type Pending<Input, Answer> = { input: Input; answer(answer: Answer): Promise<void> };

function pending<Input, Answer, Result>(
  list: Array<Pending<Input, Answer>>,
  input: Input,
  toResult: (answer: Answer) => Result,
): Promise<Result> {
  return new Promise((resolve) => {
    list.push({
      input,
      answer: async (answer) => {
        resolve(toResult(answer));
        await vi.advanceTimersByTimeAsync(0);
      },
    });
  });
}

describe("live service end-to-end wiring", () => {
  let segment: (seg: LiveSegment) => void;
  let sent: ServerMessage[];
  let cueCalls: Array<Pending<CueInput, CueDraft | null>>;
  let decisions: Array<Pending<DeciderInput, TurnDecision | null>>;
  let matches: Array<Pending<MatchInput, QuestionMatch | null>>;
  let live: LiveService;

  function setup(preEndpoint = false): LiveService {
    let nextId = 0;
    const deps: LiveDeps = {
      stt: {
        open: () => {
          throw new Error("unused");
        },
        openLive({ onSegment }) {
          segment = onSegment;
          return { write: () => undefined, close: async () => undefined };
        },
      },
      llm: {
        cue: (input) => pending(cueCalls, input, (cue): CueAnswer => ({ who: "them", cue })),
      },
      profile: { wearerProfile: async () => WEARER },
      briefs: { get: () => BRIEF },
      contacts: { listAll: () => [] },
      wearerName: () => "Om Alve",
      newId: () => `id-${++nextId}`,
      nowMs: () => Date.now(),
      config: {
        resumeGraceMs: 120_000,
        maxMinutes: 30,
        cueDebounceMs: 250,
        cueMinGapMs: 4_000,
        preEndpoint,
      },
      decider: {
        decide: (input) => pending(decisions, input, (answer) => answer),
        match: (input) => pending(matches, input, (answer) => answer),
        warm: () => undefined,
      },
    };
    return createLiveService(deps);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    cueCalls = [];
    decisions = [];
    matches = [];
    live = setup(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("enrolls wearer voiceprint and tags mono audio frames as self so wearer turns skip decider", async () => {
    const wearerVoice = voicedPcm(120, 1.0, 0.35);
    expect(live.enrollVoice?.("u1", wearerVoice)).toBe(true);

    live.start("u1", "brief-1", { send: (msg) => sent.push(msg) });
    await vi.advanceTimersByTimeAsync(0);

    // Stream 1 second of wearer voice tagged as unknown (mono glasses mic).
    const chunkBytes = 3_200; // 100 ms
    for (let offset = 0; offset < wearerVoice.byteLength; offset += chunkBytes) {
      live.write("u1", wearerVoice.subarray(offset, offset + chunkBytes), "unknown");
      await vi.advanceTimersByTimeAsync(100);
    }

    segment({
      text: "Hey Tim, great to finally meet you in person",
      final: true,
      turnEnd: true,
      speaker: 0,
      span: { startSec: 0.2, endSec: 0.9 },
    });
    await vi.advanceTimersByTimeAsync(0);

    // Acoustic self-role settled the wearer turn before calling the decider or cue LLM.
    expect(decisions).toHaveLength(0);
    expect(cueCalls).toHaveLength(0);
    expect(sent).toContainEqual({
      type: "heard",
      speaker: "me",
      text: "Hey Tim, great to finally meet you in person",
      final: true,
    });
  });

  test("native eagerTurnEnd starts a head start even when preEndpoint is off and drops it on turnResumed", async () => {
    live.start("u1", "brief-1", { send: (msg) => sent.push(msg) });
    await vi.advanceTimersByTimeAsync(0);

    segment({
      text: "What are you building these days",
      final: false,
      turnEnd: false,
      eagerTurnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(decisions).toHaveLength(1);

    // Speaker resumes talking: head start is dropped, so final turn asks afresh.
    segment({
      text: "What are you building these days at school",
      final: false,
      turnEnd: false,
      turnResumed: true,
      speaker: 1,
    });
    segment({
      text: "What are you building these days at school?",
      final: true,
      turnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(decisions).toHaveLength(2);
  });

  test("stall rescue promotes a borderline-quiet turn after silence and cancels on wearer onset", async () => {
    const wearerVoice = voicedPcm(120, 1.0, 0.35);
    expect(live.enrollVoice?.("u1", wearerVoice)).toBe(true);

    live.start("u1", "brief-1", { send: (msg) => sent.push(msg) });
    await vi.advanceTimersByTimeAsync(0);

    // Turn 1: borderline-quiet (needsLine = 0.45, below normal line threshold), silence follows.
    segment({
      text: "Yeah we have been looking closely at student developer projects lately.",
      final: true,
      turnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(decisions).toHaveLength(1);
    await decisions[0]?.answer({
      speaker: "them",
      speakerProbability: 0.95,
      kind: "statement",
      needsLine: 0.45,
      turnedAgainst: 0.05,
      askMade: 0.02,
    });
    await matches[0]?.answer(null);

    // Still quiet before STALL_RESCUE_MS.
    expect(cueCalls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(STALL_RESCUE_MS);
    expect(cueCalls).toHaveLength(1);
    await cueCalls[0]?.answer({ kind: "say", text: "Mention StudyLoop Swift tooling" });

    // Turn 2: borderline-quiet again, but wearer speaks before STALL_RESCUE_MS — no rescue cue.
    segment({
      text: "That sounds like a nice little side project.",
      final: true,
      turnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    await decisions[1]?.answer({
      speaker: "them",
      speakerProbability: 0.95,
      kind: "statement",
      needsLine: 0.45,
      turnedAgainst: 0.05,
      askMade: 0.02,
    });
    await matches[1]?.answer(null);

    // Feed wearer voice to trigger wearer_onset well before STALL_RESCUE_MS.
    for (let offset = 0; offset < wearerVoice.byteLength; offset += 3_200) {
      live.write("u1", wearerVoice.subarray(offset, offset + 3_200), "unknown");
      await vi.advanceTimersByTimeAsync(100);
    }
    await vi.advanceTimersByTimeAsync(STALL_RESCUE_MS);
    expect(cueCalls).toHaveLength(1);
  });

  test("feeds conversation memory ledger context into cue requests after earlier turns settle", async () => {
    live.start("u1", "brief-1", { send: (msg) => sent.push(msg) });
    await vi.advanceTimersByTimeAsync(0);

    // Turn 1 mentions a person and a commitment.
    segment({
      text: "You should really talk to Sarah Park on our Swift team, I will introduce you.",
      final: true,
      turnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    await decisions[0]?.answer({
      speaker: "them",
      speakerProbability: 0.95,
      kind: "statement",
      needsLine: 0.1,
      turnedAgainst: 0.01,
      askMade: 0.01,
    });
    await matches[0]?.answer(null);

    // Turn 2 triggers a cue request, which should now carry the memory ledger.
    segment({
      text: "What would you want to build with us this summer?",
      final: true,
      turnEnd: true,
      speaker: 1,
    });
    await vi.advanceTimersByTimeAsync(0);
    await decisions[1]?.answer({
      speaker: "them",
      speakerProbability: 0.95,
      kind: "question",
      needsLine: 0.92,
      turnedAgainst: 0.02,
      askMade: 0.02,
    });
    await matches[1]?.answer(null);

    expect(cueCalls).toHaveLength(1);
    expect(cueCalls[0]?.input.ledger).toContain("Sarah Park");
  });
});
