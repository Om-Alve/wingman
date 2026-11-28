import type { Brief, ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueDraft, CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import type { TurnPlan } from "./decider";
import { createLiveService, type Dropped, type LiveService } from "./service";

const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };
const SCALE = "Have you ever shipped anything at scale?";
const WHY = "Why Apple and not a startup?";
const SCALE_ANSWER = "Cite StudyLoop 1,200 weekly users";
const WHY_ANSWER = "Learn Swift tooling at source";
// A written cue that makes the point of SCALE_ANSWER.
const SCALE_CUE = "Mention StudyLoop 1,200 weekly users";
const PREPARED = [
  { question: SCALE, answer: SCALE_ANSWER },
  { question: WHY, answer: WHY_ANSWER },
];
const ANSWERED: Brief = { ...TIM_BRIEF, ifAsked: PREPARED };

type Pending<Input, Answer> = { input: Input; answer(answer: Answer): Promise<void> };

let segment: (segment: LiveSegment) => void;
let live: LiveService;
let sent: ServerMessage[];
let cueCalls: Array<Pending<CueInput, CueDraft | null>>;
let decisions: Array<Pending<DeciderInput, TurnDecision | null>>;
let matches: Array<Pending<MatchInput, QuestionMatch | null>>;
let dropped: Dropped[];
let stored: Brief;
let logged: string[];
let plans: Array<[number, TurnPlan]>;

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

async function start(brief: Brief): Promise<void> {
  stored = brief;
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
  plans = [];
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
    briefs: { get: (_uid, briefId) => (briefId === stored.id ? stored : null) },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => `id-${++nextId}`,
    nowMs: () => Date.now(),
    config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
    onDropped: (cue) => dropped.push(cue),
    onPlan: (turn, plan) => plans.push([turn, plan]),
  });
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

const asks = (index: number, probability: number): QuestionMatch => ({
  probabilities: [0, 0].map((_, at) => (at === index ? probability : 0.01)),
});

// Decided lines, cues, and no_cue as the lens receives them, in order.
const told = () =>
  sent.flatMap((message) => {
    if (message.type === "heard") return message.speaker === "unknown" ? [] : [message.speaker];
    if (message.type === "cue") return [`cue ${message.cue.kind} ${message.cue.text}`];
    return message.type === "no_cue" ? ["no_cue"] : [];
  });

// Their turn, decided as theirs with the given need, and matched as given.
async function theirTurn(text: string, match: QuestionMatch | null, need = 0.9): Promise<void> {
  say(1, text);
  const at = decisions.length - 1;
  const matchAt = matches.length - 1;
  await decisions[at]?.answer(decided({ needsLine: need }));
  await matches[matchAt]?.answer(match);
}

describe("the plan hook", () => {
  test("hears each turn's plan once the decision and the match have both settled", async () => {
    await start(ANSWERED);
    say(0, "Hi Tim, I build iOS apps.");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    expect(plans).toEqual([]);
    await matches[0]?.answer(null);
    await theirTurn(WHY, asks(1, 0.93), 0.1);
    await theirTurn("Nice weather today.", null, 0.1);
    expect(plans).toEqual([
      [0, { type: "wearer" }],
      [1, { type: "prepared", index: 1, probability: 0.93, risk: false }],
      [2, { type: "quiet" }],
    ]);
  });
});

describe("the match request", () => {
  test("goes beside the decision, at once, with the turn, the turns before it, and the prepared questions", async () => {
    await start(ANSWERED);
    say(0, "Hi Tim, I build iOS apps.");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    await matches[0]?.answer(null);
    say(1, "Have you shipped anything big?");
    expect(matches.map(({ input }) => input)).toEqual([
      { turns: [], latest: "Hi Tim, I build iOS apps.", prepared: PREPARED },
      {
        turns: [{ speaker: "me", text: "Hi Tim, I build iOS apps." }],
        latest: "Have you shipped anything big?",
        prepared: PREPARED,
      },
    ]);
    expect(decisions).toHaveLength(2);
  });

  test("is not sent when the brief has no prepared answers", async () => {
    await start(TIM_BRIEF);
    say(1, SCALE);
    await decisions[0]?.answer(decided({}));
    expect(matches).toEqual([]);
    expect(cueCalls).toHaveLength(1);
  });

  test("is not sent once every prepared answer is used", async () => {
    await start({ ...ANSWERED, ifAsked: ANSWERED.ifAsked?.slice(0, 1) ?? [] });
    await theirTurn(SCALE, { probabilities: [0.95] });
    say(1, WHY);
    expect(matches).toHaveLength(1);
    await decisions[1]?.answer(decided({}));
    expect(cueCalls.map(({ input }) => input.turns.at(-1)?.text)).toEqual([WHY]);
  });

  test("waits for both answers: a decision alone acts on nothing", async () => {
    await start(ANSWERED);
    say(1, SCALE);
    await decisions[0]?.answer(decided({}));
    expect(told()).toEqual([]);
    await matches[0]?.answer(asks(0, 0.9));
    expect(told()).toEqual(["them", `cue say ${SCALE_ANSWER}`]);
  });
});

describe("a turn of theirs that asks a prepared question", () => {
  test("gets the prepared answer as SAY with no cue-model call", async () => {
    await start(ANSWERED);
    await theirTurn(WHY, asks(1, 0.93));
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      { type: "cue", cue: { id: "id-2", kind: "say", text: WHY_ANSWER } },
    ]);
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toEqual([]);
  });

  test("gets it though the decider found it needs no line", async () => {
    await start(ANSWERED);
    await theirTurn(WHY, asks(1, 0.93), 0.1);
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect(cueCalls).toEqual([]);
  });

  test.each<[string, number, string[], number]>([
    ["at exactly the match minimum gets the prepared answer", 0.8, [`cue say ${SCALE_ANSWER}`], 0],
    ["just below it goes to the cue model as before", 0.7999, [], 1],
  ])("%s", async (_label, probability, cues, calls) => {
    await start(ANSWERED);
    await theirTurn(SCALE, asks(0, probability));
    expect(told()).toEqual(["them", ...cues]);
    expect(cueCalls).toHaveLength(calls);
  });

  test("gets it as a recovery when the conversation turned against the wearer", async () => {
    await start(ANSWERED);
    say(1, SCALE);
    await decisions[0]?.answer(decided({ kind: "objection", turnedAgainst: 0.7 }));
    await matches[0]?.answer(asks(0, 0.9));
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      { type: "cue", cue: { id: "id-2", kind: "say", text: SCALE_ANSWER, risk: true } },
    ]);
  });

  test("gets each answer once: the same question again goes to the cue model", async () => {
    await start(ANSWERED);
    await theirTurn(SCALE, asks(0, 0.95));
    await vi.advanceTimersByTimeAsync(5_000);
    await theirTurn("So, have you shipped at scale or not?", asks(0, 0.97));
    expect(cueCalls.map(({ input }) => input.turns.at(-1)?.text)).toEqual([
      "So, have you shipped at scale or not?",
    ]);
    await cueCalls[0]?.answer({ kind: "say", text: "Yes, 1,200 people use it every week." });
    expect(told()).toEqual([
      "them",
      `cue say ${SCALE_ANSWER}`,
      "them",
      "cue say Yes, 1,200 people use it every week.",
    ]);
  });

  test("is sent inside the four-second gap after the last cue, replacing it on the lens", async () => {
    await start(ANSWERED);
    await theirTurn("What are you building?", asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: "Tell him about the planner." });
    await vi.advanceTimersByTimeAsync(1_000);
    await theirTurn(WHY, asks(1, 0.9));
    expect(told()).toEqual([
      "them",
      "cue say Tell him about the planner.",
      "them",
      `cue say ${WHY_ANSWER}`,
    ]);
    expect(sent.filter((message) => message.type === "no_cue")).toEqual([]);
  });

  test("restarts the gap: a written line ready 3,999 ms after it is held until 4,000 ms", async () => {
    await start(ANSWERED);
    await theirTurn("What are you building?", asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: "Tell him about the planner." });
    await vi.advanceTimersByTimeAsync(1_000);
    await theirTurn(WHY, asks(1, 0.9));
    await vi.advanceTimersByTimeAsync(3_000);
    await theirTurn("And what would you work on?", asks(0, 0.1));
    await vi.advanceTimersByTimeAsync(999);
    await cueCalls[1]?.answer({ kind: "say", text: "Ask how big the intern cohort is." });
    expect(told().at(-1)).toBe("them");
    await vi.advanceTimersByTimeAsync(0);
    expect(told().at(-1)).toBe("them");
    await vi.advanceTimersByTimeAsync(1);
    expect(told().at(-1)).toBe("cue say Ask how big the intern cohort is.");
  });

  test("replaces a written line held in the gap, which is dropped as stale", async () => {
    await start(ANSWERED);
    await theirTurn("What are you building?", asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: "Tell him about the planner." });
    await vi.advanceTimersByTimeAsync(1_000);
    await theirTurn("Interesting, go on.", asks(0, 0.1));
    await cueCalls[1]?.answer({ kind: "ask", text: "Ask what his team ships next." });
    expect(told()).toEqual(["them", "cue say Tell him about the planner.", "them"]);
    await theirTurn(WHY, asks(1, 0.9));
    expect(told()).toEqual([
      "them",
      "cue say Tell him about the planner.",
      "them",
      "them",
      `cue say ${WHY_ANSWER}`,
    ]);
    expect(dropped).toEqual([
      { reason: "stale", draft: { kind: "ask", text: "Ask what his team ships next." } },
    ]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told().at(-1)).toBe(`cue say ${WHY_ANSWER}`);
  });

  test("that repeats an earlier cue is dropped by the repeat rule, and the cue model writes the line", async () => {
    await start(ANSWERED);
    await theirTurn("What are you building?", asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: SCALE_CUE });
    await vi.advanceTimersByTimeAsync(5_000);
    await theirTurn(SCALE, asks(0, 0.95));
    expect(dropped).toEqual([
      { reason: "repeat", draft: { kind: "say", text: SCALE_ANSWER }, of: SCALE_CUE, share: 0.8 },
    ]);
    expect(
      cueCalls.map(({ input }) => [input.trigger, input.kind, input.turns.at(-1)?.text]),
    ).toEqual([
      ["them_spoke", "question", "What are you building?"],
      ["them_spoke", "question", SCALE],
    ]);
    await cueCalls[1]?.answer({ kind: "say", text: "Offer to show the retention numbers." });
    expect(told()).toEqual([
      "them",
      `cue say ${SCALE_CUE}`,
      "them",
      "cue say Offer to show the retention numbers.",
    ]);
  });

  test("that the wearer already said is sent all the same", async () => {
    await start(ANSWERED);
    say(0, "My app StudyLoop has 1,200 weekly users on the App Store.");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    await matches[0]?.answer(null);
    await theirTurn(SCALE, asks(0, 0.95));
    expect(told()).toEqual(["me", "them", `cue say ${SCALE_ANSWER}`]);
    expect(dropped).toEqual([]);
    expect(cueCalls).toEqual([]);
  });
});

describe("a match that is not acted on", () => {
  test("on the wearer's turn does nothing", async () => {
    await start(ANSWERED);
    say(0, SCALE);
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));
    await matches[0]?.answer(asks(0, 0.98));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["me"]);
    expect(cueCalls).toEqual([]);
  });

  test("on an unsure speaker does nothing: the combined call decides, as before", async () => {
    await start(ANSWERED);
    say(1, SCALE);
    await decisions[0]?.answer(decided({ speakerProbability: 0.7 }));
    await matches[0]?.answer(asks(0, 0.98));
    expect(told()).toEqual([]);
    await vi.advanceTimersByTimeAsync(250);
    expect(cueCalls.map(({ input }) => input.turns.at(-1))).toEqual([
      { speaker: "unknown", text: SCALE, voice: 1 },
    ]);
    await cueCalls[0]?.answer({ kind: "say", text: "Lead with the 1,200 users." });
    expect(told()).toEqual(["them", "cue say Lead with the 1,200 users."]);
  });

  test("on an unsure speaker who needs no line stays quiet, as before", async () => {
    await start(ANSWERED);
    say(1, SCALE);
    await decisions[0]?.answer(decided({ speakerProbability: 0.7, needsLine: 0.1 }));
    await matches[0]?.answer(asks(0, 0.98));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["no_cue"]);
    expect(cueCalls).toEqual([]);
  });

  test("no match, as after a timeout, leaves the turn to the cue model", async () => {
    await start(ANSWERED);
    await theirTurn(SCALE, null);
    expect(cueCalls).toHaveLength(1);
    expect(told()).toEqual(["them"]);
  });
});

describe("prepared answers that arrive after the conversation started", () => {
  test("are read from the store on the next finished turn and kept", async () => {
    await start(TIM_BRIEF);
    say(0, "Hi Tim, I build iOS apps.");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    expect(matches).toEqual([]);
    stored = ANSWERED;
    await theirTurn(SCALE, asks(0, 0.9));
    expect(matches.map(({ input }) => input.prepared)).toEqual([PREPARED]);
    expect(told()).toEqual(["me", "them", `cue say ${SCALE_ANSWER}`]);
    stored = TIM_BRIEF;
    say(1, WHY);
    expect(matches.map(({ input }) => input.prepared)).toEqual([PREPARED, PREPARED]);
  });
});

describe("logs", () => {
  test("say which question matched, how sure, and how long the answer took, never its text", async () => {
    await start(ANSWERED);
    say(1, WHY);
    await vi.advanceTimersByTimeAsync(340);
    await decisions[0]?.answer(decided({}));
    await vi.advanceTimersByTimeAsync(20);
    await matches[0]?.answer(asks(1, 0.93));
    say(1, SCALE);
    await decisions[1]?.answer(decided({}));
    await matches[1]?.answer(asks(1, 0.6));
    live.stop("u1");

    expect(logged.filter((line) => line.includes("live decider"))).toEqual([
      "[relay] live decider them 0.97, question, need 0.90, against 0.10, asked 0.90, match question 2 0.93, voice unsure: prepared in 360 ms",
      "[relay] live decider them 0.97, question, need 0.90, against 0.10, asked 0.90, match question 2 0.60, voice unsure: line in 0 ms",
    ]);
    expect(logged.filter((line) => line.includes("prepared answer to"))).toEqual([
      "[relay] live prepared answer to question 2 (0.93) sent 360 ms after the turn ended",
    ]);
    expect(logged.find((line) => line.includes("conversation ended"))).toMatch(
      /; prepared answers 2: sent 1, matched but dropped 0, unused 1$/,
    );
    const text = logged.join(" ");
    for (const words of [WHY, WHY_ANSWER, SCALE]) expect(text).not.toContain(words);
  });

  test("count a prepared answer the repeat rule dropped", async () => {
    await start(ANSWERED);
    await theirTurn("What are you building?", asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: SCALE_CUE });
    await theirTurn(SCALE, asks(0, 0.95));
    live.stop("u1");
    expect(logged.find((line) => line.includes("conversation ended"))).toMatch(
      /dropped as repeats of a cue 1, as stale 0,.*; prepared answers 2: sent 0, matched but dropped 1, unused 1$/,
    );
  });

  test("say nothing of prepared answers when the brief has none", async () => {
    await start(TIM_BRIEF);
    say(1, SCALE);
    await decisions[0]?.answer(decided({}));
    live.stop("u1");
    expect(logged.find((line) => line.includes("conversation ended"))).not.toContain("prepared");
    expect(logged.find((line) => line.includes("live decider"))).not.toContain("match");
  });
});

describe("without a decider", () => {
  test("a brief with prepared answers changes nothing: the cue model writes and the logs say nothing of them", async () => {
    const calls: CueInput[] = [];
    let reads = 0;
    const plain = createLiveService({
      stt: {
        open: () => {
          throw new Error("command mode is not used by live conversations");
        },
        openLive({ onSegment }) {
          segment = onSegment;
          return { write: () => undefined, close: async () => undefined };
        },
      },
      llm: {
        cue: async (input) => {
          calls.push(input);
          return { who: "them", cue: { kind: "say", text: "Lead with the 1,200 users." } };
        },
      },
      profile: { wearerProfile: async () => WEARER },
      briefs: {
        get: () => {
          reads += 1;
          return ANSWERED;
        },
      },
      contacts: { listAll: () => [] },
      wearerName: () => "Om Alve",
      newId: () => "id",
      nowMs: () => Date.now(),
      config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
    });
    plain.start("u1", ANSWERED.id, { send: (message) => sent.push(message) });
    await vi.advanceTimersByTimeAsync(0);
    say(1, SCALE);
    await vi.advanceTimersByTimeAsync(250);
    plain.stop("u1");
    expect(calls.map((input) => input.turns.at(-1)?.text)).toEqual([SCALE]);
    expect(told()).toEqual(["them", "cue say Lead with the 1,200 users."]);
    expect(reads).toBe(1);
    expect(logged.find((line) => line.includes("conversation ended"))).not.toContain("prepared");
  });
});
