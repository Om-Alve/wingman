import type { Brief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Experiment } from "../config";
import type { CueDraft, CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { createLiveService, type Dropped, type LiveService } from "./service";

const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };
const SCALE = "Have you ever shipped anything at scale?";
const SCALE_ANSWER = "StudyLoop has 1,200 weekly users on the App Store.";
const ANSWERED: Brief = { ...TIM_BRIEF, ifAsked: [{ question: SCALE, answer: SCALE_ANSWER }] };

type Pending<Input, Answer> = { input: Input; answer(answer: Answer): Promise<void> };

let segment: (segment: LiveSegment) => void;
let live: LiveService;
let sent: ServerMessage[];
let cueCalls: Array<Pending<CueInput, CueDraft | null>>;
let decisions: Array<Pending<DeciderInput, TurnDecision | null>>;
let matches: Array<Pending<MatchInput, QuestionMatch | null>>;
let dropped: Dropped[];
let logged: string[];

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

// A live service with a decider and the given experiments on, started on the brief.
async function start(on: Experiment[], brief: Brief = TIM_BRIEF): Promise<void> {
  let nextId = 0;
  live = createLiveService({
    stt: {
      open: () => {
        throw new Error("command mode is not used by live conversations");
      },
      openLive({ onSegment }) {
        segment = onSegment;
        return { write: () => undefined, close: async () => undefined };
      },
    },
    llm: { cue: (input) => pending(cueCalls, input, (cue) => ({ who: "them", cue })) },
    decider: {
      decide: (input) => pending(decisions, input, (answer) => answer),
      match: (input) => pending(matches, input, (answer) => answer),
      warm: () => undefined,
    },
    profile: { wearerProfile: async () => WEARER },
    briefs: { get: (_uid, briefId) => (briefId === brief.id ? brief : null) },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => `id-${++nextId}`,
    nowMs: () => Date.now(),
    config: {
      resumeGraceMs: 120_000,
      maxMinutes: 30,
      cueDebounceMs: 250,
      cueMinGapMs: 4_000,
      ...(on.length === 0 ? {} : { experiments: new Set(on) }),
    },
    onDropped: (cue) => dropped.push(cue),
  });
  live.start("u1", brief.id, { send: (message) => sent.push(message) });
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  logged = [];
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    logged.push(String(line));
  });
  sent = [];
  cueCalls = [];
  decisions = [];
  matches = [];
  dropped = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const say = (voice: number, text: string) =>
  segment({ speaker: voice, text, final: true, turnEnd: true });

const decided = (overrides: Partial<TurnDecision>): TurnDecision => ({
  speaker: "them",
  speakerProbability: 0.97,
  kind: "question",
  needsLine: 0.9,
  turnedAgainst: 0.1,
  askMade: 0.9,
  ...overrides,
});

// Decided lines, cues, and no_cue as the lens receives them, in order.
const told = () =>
  sent.flatMap((message) => {
    if (message.type === "heard") return message.speaker === "unknown" ? [] : [message.speaker];
    if (message.type === "cue") return [`cue ${message.cue.kind} ${message.cue.text}`];
    return message.type === "no_cue" ? ["no_cue"] : [];
  });

const endLine = () => logged.find((line) => line.includes("conversation ended")) ?? "";

const QUESTION = "Why should we take a student who has never shipped at scale?";
const DRAFT: CueDraft = { kind: "say", text: "StudyLoop has 1,200 weekly users." };

describe("speculate", () => {
  test("off: the cue model is asked only once the decider has answered", async () => {
    await start([]);
    say(1, QUESTION);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cueCalls).toEqual([]);
    await decisions[0]?.answer(decided({}));
    expect(cueCalls.map(({ input }) => [input.kind, input.speculative])).toEqual([
      ["question", undefined],
    ]);
  });

  test("on: a turn's end starts the write at once, beside the decision, without a kind", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    expect(decisions).toHaveLength(1);
    expect(cueCalls.map(({ input }) => input)).toEqual([
      {
        goal: "an internship",
        wearer: WEARER,
        brief: TIM_BRIEF,
        turns: [{ speaker: "them", text: QUESTION, voice: 1 }],
        cues: [],
        avoid: [],
        voiceSays: null,
        trigger: "them_spoke",
        speculative: true,
      },
    ]);
  });

  test("on: a turn a code rule gave to the wearer starts no write", async () => {
    await start(["speculate"]);
    say(0, TIM_BRIEF.opener);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cueCalls).toEqual([]);
  });

  test("on: a turn on a voice trusted as the wearer starts no speculative write", async () => {
    await start(["speculate"]);
    say(0, "Hi Tim, I came over about internships.");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    say(0, "I built StudyLoop, an iOS planner.");
    await decisions[1]?.answer(decided({ speaker: "me" }));
    const before = cueCalls.length;
    say(0, "It tracks deadlines and syncs across devices.");
    expect(decisions).toHaveLength(3);
    expect(cueCalls).toHaveLength(before);
  });

  test("plan line keeps a draft that is already written: it is sent when the decision arrives", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    await cueCalls[0]?.answer(DRAFT);
    expect(told()).toEqual([]);
    await decisions[0]?.answer(decided({}));
    expect(told()).toEqual(["them", `cue say ${DRAFT.text}`]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toHaveLength(1);
  });

  test("plan line waits for a draft still being written", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    await decisions[0]?.answer(decided({}));
    expect(told()).toEqual(["them"]);
    expect(cueCalls).toHaveLength(1);
    await cueCalls[0]?.answer(DRAFT);
    expect(told()).toEqual(["them", `cue say ${DRAFT.text}`]);
  });

  test("plan line keeps a recovery's flag on the kept draft", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    await cueCalls[0]?.answer(DRAFT);
    await decisions[0]?.answer(decided({ kind: "objection", turnedAgainst: 0.8 }));
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      { type: "cue", cue: { id: "id-2", kind: "say", text: DRAFT.text, risk: true } },
    ]);
  });

  test("plan prepared sends the prepared answer and discards the draft", async () => {
    await start(["speculate"], ANSWERED);
    say(1, SCALE);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer({ probabilities: [0.95] });
    await cueCalls[0]?.answer(DRAFT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["them", `cue say ${SCALE_ANSWER}`]);
    expect(cueCalls).toHaveLength(1);
  });

  test.each<[string, Partial<TurnDecision>, string[]]>([
    ["wearer", { speaker: "me" }, ["me"]],
    ["quiet", { kind: "statement", needsLine: 0.2 }, ["them", "no_cue"]],
    ["quiet_unsure", { speakerProbability: 0.7, needsLine: 0.2 }, ["no_cue"]],
  ])("plan %s discards the draft, which is never sent", async (_plan, decision, lens) => {
    await start(["speculate"]);
    say(1, QUESTION);
    await decisions[0]?.answer(decided(decision));
    await cueCalls[0]?.answer(DRAFT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(lens);
    expect(cueCalls).toHaveLength(1);
  });

  test("plan ask discards the draft and writes the ask as before", async () => {
    await start(["speculate"]);
    say(1, "Good luck with it, I have to go.");
    await cueCalls[0]?.answer(DRAFT);
    await decisions[0]?.answer(decided({ kind: "closing", needsLine: 0.2, askMade: 0.1 }));
    expect(cueCalls.map(({ input }) => [input.kind, input.askNow, input.speculative])).toEqual([
      [undefined, undefined, true],
      ["closing", true, undefined],
    ]);
    await cueCalls[1]?.answer({ kind: "say", text: "Could I apply for the internship?" });
    expect(told()).toEqual(["them", "cue say Could I apply for the internship?"]);
  });

  test("plan fallback discards the draft and asks the combined call as before", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ speakerProbability: 0.7 }));
    await cueCalls[0]?.answer(DRAFT);
    await vi.advanceTimersByTimeAsync(250);
    expect(
      cueCalls.map(({ input }) => [input.kind, input.speculative, input.turns.at(-1)]),
    ).toEqual([
      [undefined, true, { speaker: "them", text: QUESTION, voice: 1 }],
      [undefined, undefined, { speaker: "unknown", text: QUESTION, voice: 1 }],
    ]);
    await cueCalls[1]?.answer({ kind: "say", text: "I ship every week." });
    expect(told()).toEqual(["them", "cue say I ship every week."]);
  });

  test("a discarded draft never counts as a line a later cue repeats", async () => {
    await start(["speculate"]);
    say(1, "We build developer tools for students.");
    await cueCalls[0]?.answer(DRAFT);
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    say(1, QUESTION);
    await decisions[1]?.answer(decided({}));
    await cueCalls[1]?.answer(DRAFT);
    expect(told()).toEqual(["them", "no_cue", "them", `cue say ${DRAFT.text}`]);
    expect(dropped).toEqual([]);
  });

  test("the end line counts writes started, kept, and discarded, the last including any unused", async () => {
    await start(["speculate"]);
    say(1, QUESTION);
    await decisions[0]?.answer(decided({}));
    await cueCalls[0]?.answer(DRAFT);
    say(1, "We build developer tools for students.");
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    say(1, "And what else?");
    live.stop("u1");
    expect(endLine()).toMatch(/; speculative writes started 3, kept 1, discarded 2$/);
    expect(logged).toContain(
      "[relay] live conversation started (with brief; experiments speculate)",
    );
  });

  test("off: the end line says nothing of experiments", async () => {
    await start([]);
    say(1, QUESTION);
    live.stop("u1");
    expect(endLine()).not.toContain("speculative");
    expect(logged).toContain("[relay] live conversation started (with brief)");
  });
});

describe("avoid", () => {
  const A = "I build StudyLoop in Swift.";
  const B = "I came over for the internship talk.";
  const C = "It was a good keynote.";
  const X = "Ask what his team ships next.";
  const REPEAT_OF_A: CueDraft = { kind: "say", text: "Swift is what I build StudyLoop in." };
  const FRESH: CueDraft = { kind: "say", text: "Mention the 1,200 weekly users." };

  async function wearer(text: string): Promise<void> {
    say(0, text);
    await decisions.at(-1)?.answer(decided({ speaker: "me" }));
  }

  // Three wearer lines and one cue shown, then their question, decided to need a line.
  async function upToTheQuestion(on: Experiment[]): Promise<void> {
    await start(on);
    await wearer(A);
    say(1, "What brings you here?");
    await decisions.at(-1)?.answer(decided({}));
    await cueCalls.at(-1)?.answer({ kind: "ask", text: X });
    await wearer(B);
    await wearer(C);
    await vi.advanceTimersByTimeAsync(5_000);
    say(1, QUESTION);
    await decisions.at(-1)?.answer(decided({}));
  }

  test("off: a write request avoids nothing, and a repeat ends in no_cue with no retry", async () => {
    await upToTheQuestion([]);
    expect(cueCalls[1]?.input.avoid).toEqual([]);
    expect(cueCalls[1]?.input.avoidAll).toBeUndefined();
    await cueCalls[1]?.answer(REPEAT_OF_A);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told().slice(-2)).toEqual(["them", "no_cue"]);
    expect(cueCalls).toHaveLength(2);
  });

  test("on: every write request carries the wearer's last two lines and the cues shown", async () => {
    await upToTheQuestion(["avoid"]);
    expect(cueCalls.map(({ input }) => [input.avoid, input.avoidAll])).toEqual([
      [[A], true],
      [[B, C, X], true],
    ]);
  });

  test("on: a combined call for an unsure speaker carries nothing to avoid, as before", async () => {
    await start(["avoid"]);
    await wearer(A);
    say(1, QUESTION);
    await decisions.at(-1)?.answer(decided({ speakerProbability: 0.7 }));
    await vi.advanceTimersByTimeAsync(250);
    expect(cueCalls.map(({ input }) => [input.kind, input.avoid, input.avoidAll])).toEqual([
      [undefined, [], undefined],
    ]);
  });

  test("on: a planned line dropped as a repeat is retried once about the same turn, with the draft added", async () => {
    await upToTheQuestion(["avoid"]);
    await cueCalls[1]?.answer(REPEAT_OF_A);
    expect(cueCalls.map(({ input }) => input.avoid)).toEqual([
      [A],
      [B, C, X],
      [B, C, X, A, REPEAT_OF_A.text],
    ]);
    expect(cueCalls[2]?.input).toMatchObject({
      trigger: "them_spoke",
      kind: "question",
      avoidAll: true,
    });
    expect(cueCalls[2]?.input.turns.at(-1)?.text).toBe(QUESTION);
    await cueCalls[2]?.answer(FRESH);
    expect(told().slice(-2)).toEqual(["them", `cue say ${FRESH.text}`]);
    live.stop("u1");
    expect(endLine()).toMatch(
      /; planned lines dropped as repeats on a first try 1, retried 1, retries that gave a cue 1$/,
    );
  });

  test("on: a retry that repeats too ends in no_cue, with no third call", async () => {
    await upToTheQuestion(["avoid"]);
    await cueCalls[1]?.answer(REPEAT_OF_A);
    await cueCalls[2]?.answer({ kind: "say", text: B });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told().slice(-2)).toEqual(["them", "no_cue"]);
    expect(cueCalls).toHaveLength(3);
    live.stop("u1");
    expect(endLine()).toMatch(
      /; planned lines dropped as repeats on a first try 1, retried 1, retries that gave a cue 0$/,
    );
  });
});

describe("need", () => {
  test.each<[string, Experiment[], Partial<TurnDecision>, string[]]>([
    ["on, need 0.45: a line", ["need"], { needsLine: 0.45 }, ["them", `cue say ${DRAFT.text}`]],
    ["off, need 0.45: quiet", [], { needsLine: 0.45 }, ["them", "no_cue"]],
    [
      "on, against 0.5: a recovery line",
      ["need"],
      { needsLine: 0.2, turnedAgainst: 0.5 },
      ["them", `cue say ${DRAFT.text}`],
    ],
    ["off, against 0.5: quiet", [], { needsLine: 0.2, turnedAgainst: 0.5 }, ["them", "no_cue"]],
  ])("%s", async (_label, on, decision, lens) => {
    await start(on);
    say(1, "Send me the report names with a date.");
    await decisions[0]?.answer(decided({ kind: "statement", ...decision }));
    await cueCalls[0]?.answer(DRAFT);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(lens);
  });

  test("a line given for a turn against the wearer is shown as a recovery", async () => {
    await start(["need"]);
    say(1, "Send me the report names with a date.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2, turnedAgainst: 0.5 }));
    expect(cueCalls.map(({ input }) => input.kind)).toEqual(["statement"]);
    await cueCalls[0]?.answer(DRAFT);
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      { type: "cue", cue: { id: "id-2", kind: "say", text: DRAFT.text, risk: true } },
    ]);
  });
});

describe("opener", () => {
  const LINES = ["Say you liked the keynote.", "Mention StudyLoop.", "Ask about interns."];

  // Three turns of theirs of the given kinds, with a wearer turn after each, each line answered.
  async function threeTurns(on: Experiment[], kinds: TurnDecision["kind"][]): Promise<void> {
    await start(on);
    for (const [at, kind] of kinds.entries()) {
      say(1, `Their turn ${at + 1}, what brings you here?`);
      await decisions.at(-1)?.answer(decided({ kind }));
      await cueCalls.at(-1)?.answer({ kind: "say", text: LINES[at] ?? "" });
      say(0, `My reply ${at + 1} about planners.`);
      await decisions.at(-1)?.answer(decided({ speaker: "me" }));
      await vi.advanceTimersByTimeAsync(5_000);
    }
  }

  const requests = () => cueCalls.map(({ input }) => [input.kind, input.early]);

  test("on: their first and second turns that open or ask hold the ask back, the third does not", async () => {
    await threeTurns(["opener"], ["opening", "question", "opening"]);
    expect(requests()).toEqual([
      ["opening", true],
      ["question", true],
      ["opening", undefined],
    ]);
  });

  test("off: no turn holds the ask back", async () => {
    await threeTurns([], ["opening", "question", "opening"]);
    expect(requests()).toEqual([
      ["opening", undefined],
      ["question", undefined],
      ["opening", undefined],
    ]);
  });

  test("on: an early statement or objection is written as before", async () => {
    await threeTurns(["opener"], ["statement", "objection"]);
    expect(requests()).toEqual([
      ["statement", undefined],
      ["objection", undefined],
    ]);
  });

  test("with speculate: an early opening discards its draft and writes the line that holds the ask", async () => {
    await start(["speculate", "opener"]);
    say(1, "What did you want to discuss?");
    await cueCalls[0]?.answer({ kind: "ask", text: "Could I apply for the internship?" });
    await decisions[0]?.answer(decided({ kind: "opening" }));
    expect(cueCalls.map(({ input }) => [input.speculative, input.early])).toEqual([
      [true, undefined],
      [undefined, true],
    ]);
    await cueCalls[1]?.answer({ kind: "say", text: "I loved the Swift keynote this morning." });
    expect(told()).toEqual(["them", "cue say I loved the Swift keynote this morning."]);
    live.stop("u1");
    expect(endLine()).toMatch(/; speculative writes started 1, kept 0, discarded 1$/);
  });
});
