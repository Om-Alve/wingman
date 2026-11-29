import type { Brief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { createLiveService, type LiveDeps, type LiveService } from "./service";

const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };
const BRIEF: Brief = {
  ...TIM_BRIEF,
  ifAsked: [{ question: "Have you shipped at scale?", answer: "StudyLoop has 1,200 weekly users" }],
};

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

  test("reads the ledger with the wearer's profile, so a project named in it counts as covered", async () => {
    live.start("u1", "brief-1", { send: (msg) => sent.push(msg) });
    await vi.advanceTimersByTimeAsync(0);

    // No number and not the ask: only the profile marks StudyLoop as the wearer's proof.
    segment({
      text: "I built StudyLoop for my classmates.",
      final: true,
      turnEnd: true,
      speaker: 0,
    });
    await vi.advanceTimersByTimeAsync(0);
    await decisions[0]?.answer({
      speaker: "me",
      speakerProbability: 0.95,
      kind: "statement",
      needsLine: 0.05,
      turnedAgainst: 0.01,
      askMade: 0.01,
    });
    await matches[0]?.answer(null);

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
    expect(cueCalls[0]?.input.ledger).toBe(
      "Wearer already covered: I built StudyLoop for my classmates.",
    );
  });
});
