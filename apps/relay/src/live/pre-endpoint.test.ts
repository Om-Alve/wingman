import type { Brief, ServerMessage } from "@wingman/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { spokenWords } from "./pre-endpoint";
import { createLiveService, type LiveDeps, type LiveService } from "./service";

const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };
const SCALE = "Have you ever shipped anything at scale?";
const WHY = "Why Apple and not a startup?";
const SCALE_ANSWER = "Cite StudyLoop 1,200 weekly users";
const WHY_ANSWER = "Learn Swift tooling at source";
const ANSWERED: Brief = {
  ...TIM_BRIEF,
  ifAsked: [
    { question: SCALE, answer: SCALE_ANSWER },
    { question: WHY, answer: WHY_ANSWER },
  ],
};
const BUILDING = "What are you building these days?";
const FRAME = new Uint8Array(3_200);

type Pending<Input, Answer> = { input: Input; answer(answer: Answer): Promise<void> };

let segment: (segment: LiveSegment) => void;
let live: LiveService;
let sent: ServerMessage[];
let cueCalls: Array<Pending<CueInput, CueDraft | null>>;
let decisions: Array<Pending<DeciderInput, TurnDecision | null>>;
let matches: Array<Pending<MatchInput, QuestionMatch | null>>;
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

function service(withDecider: boolean, preEndpoint = true): LiveService {
  let nextId = 0;
  const deps: LiveDeps = {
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
      cue: (input) => pending(cueCalls, input, (cue): CueAnswer => ({ who: "them", cue })),
    },
    profile: { wearerProfile: async () => WEARER },
    briefs: { get: () => ANSWERED },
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
  };
  return createLiveService(
    withDecider
      ? {
          ...deps,
          decider: {
            decide: (input) => pending(decisions, input, (answer) => answer),
            match: (input) => pending(matches, input, (answer) => answer),
            warm: () => undefined,
          },
        }
      : deps,
  );
}

async function start(withDecider = true, preEndpoint = true): Promise<void> {
  live = service(withDecider, preEndpoint);
  live.start("u1", ANSWERED.id, { send: (message) => sent.push(message) });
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
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const interim = (voice: number, text: string) =>
  segment({ speaker: voice, text, final: false, turnEnd: false });
const chunk = (voice: number, text: string) =>
  segment({ speaker: voice, text, final: true, turnEnd: false });
const ends = async (voice: number, text: string) => {
  segment({ speaker: voice, text, final: true, turnEnd: true });
  await vi.advanceTimersByTimeAsync(0);
};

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

const endLog = () => {
  live.stop("u1");
  return logged.find((line) => line.includes("conversation ended")) ?? "";
};

describe("a question heard before the recogniser ends the turn", () => {
  test("is decided and matched at once, and its prepared answer goes 0 ms after the turn ends, with one call of each", async () => {
    await start();
    interim(1, WHY);
    expect(decisions.map(({ input }) => input.latest)).toEqual([WHY]);
    expect(matches.map(({ input }) => input.latest)).toEqual([WHY]);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(1, 0.93));
    await vi.advanceTimersByTimeAsync(600);
    expect(told()).toEqual([]);

    await ends(1, WHY);
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect(decisions).toHaveLength(1);
    expect(matches).toHaveLength(1);
    expect(cueCalls).toEqual([]);
    expect(logged.filter((line) => line.includes("prepared answer to"))).toEqual([
      "[relay] live prepared answer to question 2 (0.93) sent 0 ms after the turn ended",
    ]);
  });

  test("ending with other punctuation still reads as the same words", async () => {
    await start();
    interim(1, "Why Apple, and not a startup?");
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(1, 0.93));
    await ends(1, "why apple and not a startup");
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect(decisions).toHaveLength(1);
  });

  test("still answers when the turn ends before the early decision does, with no second call", async () => {
    await start();
    interim(1, WHY);
    await ends(1, WHY);
    expect(told()).toEqual([]);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(1, 0.93));
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect([decisions.length, matches.length, cueCalls.length]).toEqual([1, 1, 0]);
  });
});

describe("a turn the early decision says needs a line", () => {
  test("has its line written before the turn ends, and sent only once it ends", async () => {
    await start();
    interim(1, BUILDING);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.1));
    expect(cueCalls.map(({ input }) => [input.theirs, input.turns])).toEqual([
      [true, [{ speaker: "them", text: BUILDING, voice: 1 }]],
    ]);
    await cueCalls[0]?.answer({ kind: "say", text: "Show the planner demo" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(told()).toEqual([]);

    await ends(1, BUILDING);
    expect(told()).toEqual(["them", "cue say Show the planner demo"]);
    expect([decisions.length, matches.length, cueCalls.length]).toEqual([1, 1, 1]);
  });

  test("is decided and written afresh when a cue went to the lens before the turn ended", async () => {
    await start();
    await ends(1, "Who do you report to?");
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.1));
    interim(1, BUILDING);
    await decisions[1]?.answer(decided({}));
    await matches[1]?.answer(asks(0, 0.1));
    expect(cueCalls).toHaveLength(2);
    await cueCalls[0]?.answer({ kind: "fact", text: "Tim leads Swift tooling" });
    await cueCalls[1]?.answer({ kind: "say", text: "Show the planner demo" });
    await vi.advanceTimersByTimeAsync(5_000);

    await ends(1, BUILDING);
    expect(decisions.map(({ input }) => input.shown.at(-1))).toEqual([
      TIM_BRIEF.ask,
      TIM_BRIEF.ask,
      "Tim leads Swift tooling",
    ]);
    await decisions[2]?.answer(decided({}));
    await matches[2]?.answer(asks(0, 0.1));
    expect(cueCalls).toHaveLength(3);
    expect(cueCalls[2]?.input.cues).toEqual([{ kind: "fact", text: "Tim leads Swift tooling" }]);
    await cueCalls[2]?.answer({ kind: "say", text: "Offer the retention numbers" });
    expect(told()).toEqual([
      "them",
      "cue fact Tim leads Swift tooling",
      "them",
      "cue say Offer the retention numbers",
    ]);
  });
});

describe("a line written early, for a turn whose decision still holds", () => {
  test("is not used once a cue held for the gap went to the lens before its request ran", async () => {
    await start();
    await ends(1, "What are you building?");
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: "Show the planner demo" });
    await vi.advanceTimersByTimeAsync(1_000);
    await ends(1, "And who uses it today?");
    await decisions[1]?.answer(decided({}));
    await matches[1]?.answer(asks(0, 0.1));
    await cueCalls[1]?.answer({ kind: "fact", text: "Name the 1,200 students" });
    expect(told()).toEqual(["them", "cue say Show the planner demo", "them"]);

    interim(1, "Which part was hardest to build?");
    await decisions[2]?.answer(decided({}));
    await matches[2]?.answer(asks(0, 0.1));
    await cueCalls[2]?.answer({ kind: "say", text: "Mention the sync engine" });
    await ends(1, "Which part was hardest to build?");
    expect(decisions).toHaveLength(3);
    expect(cueCalls.map(({ input }) => input.cues.map((cue) => cue.text))).toEqual([
      [],
      ["Show the planner demo"],
      ["Show the planner demo"],
      ["Show the planner demo", "Name the 1,200 students"],
    ]);
    await cueCalls[3]?.answer({ kind: "say", text: "Talk about offline mode" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(told().slice(3)).toEqual([
      "them",
      "cue fact Name the 1,200 students",
      "cue say Talk about offline mode",
    ]);
  });
});

describe("a speaker who keeps talking", () => {
  test("and changes the question has the early work dropped: the ended turn is decided afresh and gets one cue", async () => {
    await start();
    interim(1, SCALE);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.95));
    expect(told()).toEqual([]);

    await ends(1, `${SCALE} Actually, forget that. ${WHY}`);
    expect(decisions.map(({ input }) => input.latest)).toEqual([
      SCALE,
      `${SCALE} Actually, forget that. ${WHY}`,
    ]);
    await decisions[1]?.answer(decided({}));
    await matches[1]?.answer(asks(1, 0.93));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect(cueCalls).toEqual([]);
    expect(endLog()).toMatch(
      /; head starts before turns ended 1: used 0, dropped as the turn went on 1, dropped otherwise 0; lines written early 0, used 0$/,
    );
  });

  test("starts at most twice on one turn, and the newer start replaces the older", async () => {
    await start();
    interim(1, "So what are you building?");
    interim(1, "So what are you building, and for whom?");
    interim(1, "So what are you building, and for whom, and why now?");
    expect(decisions).toHaveLength(2);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.1));
    expect(cueCalls).toEqual([]);

    await ends(1, "So what are you building, and for whom?");
    await decisions[1]?.answer(decided({ needsLine: 0.1 }));
    await matches[1]?.answer(asks(0, 0.1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect([decisions.length, cueCalls.length]).toEqual([2, 0]);
    expect(told()).toEqual(["them", "no_cue"]);
    expect(endLog()).toMatch(
      /head starts before turns ended 2: used 1, dropped as the turn went on 1,/,
    );
  });

  test("without pausing starts nothing until the words hold", async () => {
    await start();
    interim(1, "I think we should talk about");
    await vi.advanceTimersByTimeAsync(399);
    interim(1, "I think we should talk about the roadmap");
    await vi.advanceTimersByTimeAsync(399);
    expect(decisions).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(decisions.map(({ input }) => input.latest)).toEqual([
      "I think we should talk about the roadmap",
    ]);
    interim(1, "I think we should talk about the roadmap");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decisions).toHaveLength(1);
  });
});

describe("the wearer speaking", () => {
  test("by the Even app's role starts nothing early, and the turn is the wearer's", async () => {
    await start();
    live.write("u1", FRAME, "self");
    live.write("u1", FRAME, "self");
    interim(0, "I built StudyLoop for students last year.");
    await vi.advanceTimersByTimeAsync(1_000);
    expect([decisions.length, matches.length, cueCalls.length]).toEqual([0, 0, 0]);
    await ends(0, "I built StudyLoop for students last year.");
    expect(told()).toEqual(["me"]);
    expect([decisions.length, cueCalls.length]).toEqual([0, 0]);
  });

  test("reading the opener off the lens starts nothing early", async () => {
    await start();
    interim(0, TIM_BRIEF.opener);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([decisions.length, matches.length, cueCalls.length]).toEqual([0, 0, 0]);
    await ends(0, TIM_BRIEF.opener);
    expect(told()).toEqual(["me"]);
  });

  test("on a short turn starts nothing early", async () => {
    await start();
    interim(1, "Sure, go on.");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decisions).toEqual([]);
  });
});

describe("a turn sent in chunks and ended by the end of the utterance", () => {
  test("starts on the chunk that ends its question, and its prepared answer goes as the turn ends", async () => {
    await start();
    chunk(1, "So tell me,");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decisions).toEqual([]);
    chunk(1, "why Apple and not a startup?");
    expect(decisions.map(({ input }) => input.latest)).toEqual([
      "So tell me, why Apple and not a startup?",
    ]);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(1, 0.93));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(told()).toEqual([]);

    await ends(1, "");
    expect(sent.filter((message) => message.type === "heard" && message.final)).toEqual([
      {
        type: "heard",
        speaker: "unknown",
        text: "So tell me, why Apple and not a startup?",
        final: true,
      },
      {
        type: "heard",
        speaker: "them",
        text: "So tell me, why Apple and not a startup?",
        final: true,
      },
    ]);
    expect(told()).toEqual(["them", `cue say ${WHY_ANSWER}`]);
    expect([decisions.length, matches.length, cueCalls.length]).toEqual([1, 1, 0]);
    expect(endLog()).toMatch(
      /; head starts before turns ended 1: used 1, dropped as the turn went on 0, dropped otherwise 0; lines written early 0, used 0$/,
    );
  });
});

describe("without a decider", () => {
  test("the combined cue call starts before the turn ends, and its cue goes once it ends", async () => {
    await start(false);
    interim(1, BUILDING);
    expect(cueCalls.map(({ input }) => input.turns)).toEqual([
      [{ speaker: "unknown", text: BUILDING, voice: 1 }],
    ]);
    await cueCalls[0]?.answer({ kind: "say", text: "Show the planner demo" });
    expect(told()).toEqual([]);

    await ends(1, BUILDING);
    await vi.advanceTimersByTimeAsync(250);
    expect(told()).toEqual(["them", "cue say Show the planner demo"]);
    expect(cueCalls).toHaveLength(1);
    expect(endLog()).toMatch(/lines written early 1, used 1$/);
  });

  test("a turn that went on gets a fresh call and one cue", async () => {
    await start(false);
    interim(1, BUILDING);
    await cueCalls[0]?.answer({ kind: "say", text: "Show the planner demo" });
    await ends(1, `${BUILDING} And who is it for?`);
    await vi.advanceTimersByTimeAsync(250);
    expect(cueCalls.map(({ input }) => input.turns.at(-1)?.text)).toEqual([
      BUILDING,
      `${BUILDING} And who is it for?`,
    ]);
    await cueCalls[1]?.answer({ kind: "say", text: "Name the student users" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["them", "cue say Name the student users"]);
  });
});

describe("switched off", () => {
  test("nothing starts before the turn ends", async () => {
    await start(true, false);
    interim(1, WHY);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decisions).toEqual([]);
    await ends(1, WHY);
    expect(decisions).toHaveLength(1);
    expect(endLog()).not.toContain("head starts");
  });
});

describe("the end-of-conversation log", () => {
  test("counts head starts and never carries what was said", async () => {
    await start();
    interim(1, BUILDING);
    await decisions[0]?.answer(decided({}));
    await matches[0]?.answer(asks(0, 0.1));
    await cueCalls[0]?.answer({ kind: "say", text: "Show the planner demo" });
    await ends(1, BUILDING);
    interim(1, WHY);
    const line = endLog();
    expect(line).toMatch(
      /; head starts before turns ended 2: used 1, dropped as the turn went on 0, dropped otherwise 1; lines written early 1, used 1$/,
    );
    for (const words of [BUILDING, WHY, "planner"]) expect(logged.join(" ")).not.toContain(words);
  });
});

describe("spokenWords", () => {
  test.each([
    ["Why Apple, and not a startup?", "why apple and not a startup"],
    ["StudyLoop has 1,200 users.", "studyloop has 1200 users"],
    ["Is that right?", "is that right"],
  ])("%s reads as %s", (text, words) => {
    expect(spokenWords(text)).toBe(words);
  });
});
