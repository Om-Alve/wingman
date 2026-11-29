import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CueDraft, CueInput, Who } from "../ports/cue";
import type { DeciderInput, MatchInput, QuestionMatch, TurnDecision } from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import { createLiveService, type LiveService } from "./service";

const FRAME = new Uint8Array(3200);
const WEARER = { name: "Om Alve", summary: "Builds StudyLoop in Swift." };

type Pending<Input, Answer> = { input: Input; answer(answer: Answer): Promise<void> };

let segment: (segment: LiveSegment) => void;
let live: LiveService;
let sent: ServerMessage[];
let cueCalls: Array<Pending<CueInput, { draft: CueDraft | null; who?: Who }>>;
let decisions: Array<Pending<DeciderInput, TurnDecision | null>>;
let matches: Array<Pending<MatchInput, QuestionMatch | null>>;
let nextId: number;
let warmed: number;
let warmedCue: number;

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

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  sent = [];
  cueCalls = [];
  decisions = [];
  matches = [];
  nextId = 0;
  warmed = 0;
  warmedCue = 0;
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
    llm: {
      cue: (input) => pending(cueCalls, input, ({ draft, who = "them" }) => ({ who, cue: draft })),
      warmCue: () => {
        warmedCue += 1;
      },
    },
    decider: {
      decide: (input) => pending(decisions, input, (answer) => answer),
      match: (input) => pending(matches, input, (answer) => answer),
      warm: () => {
        warmed += 1;
      },
    },
    profile: { wearerProfile: async () => WEARER },
    briefs: { get: (_uid, briefId) => (briefId === TIM_BRIEF.id ? TIM_BRIEF : null) },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => `id-${++nextId}`,
    nowMs: () => Date.now(),
    config: { resumeGraceMs: 120_000, maxMinutes: 30, cueDebounceMs: 250, cueMinGapMs: 4_000 },
  });
  live.start("u1", TIM_BRIEF.id, { send: (message) => sent.push(message) });
  await vi.advanceTimersByTimeAsync(0);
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

const heard = () =>
  sent.flatMap((message) =>
    message.type === "heard" && message.speaker !== "unknown"
      ? [[message.speaker, message.text]]
      : [],
  );

const cues = () => sent.flatMap((message) => (message.type === "cue" ? [message.cue.text] : []));

const QUESTION = "Why should we take a student who has never shipped at scale?";

describe("live coach with a decider", () => {
  test("starting a conversation warms the decider's connection and the cue model's", () => {
    expect(warmed).toBe(1);
    expect(warmedCue).toBe(1);
  });

  test("the decider is asked once per finished turn with what is known, at once", () => {
    say(0, "Hi Tim, I came over about internships.");
    expect(decisions.map(({ input }) => input)).toEqual([
      {
        wearer: WEARER,
        goal: "an internship",
        other: { name: "Tim Cook", role: "CEO", company: "Apple" },
        turns: [],
        latest: "Hi Tim, I came over about internships.",
        shown: [TIM_BRIEF.opener, TIM_BRIEF.ask],
        ask: TIM_BRIEF.ask,
      },
    ]);
  });

  test("the role tag wins: a self turn asks nobody, and an other turn keeps its side", async () => {
    live.write("u1", FRAME, "self");
    say(0, "Hi Tim, I came over about internships.");
    live.write("u1", FRAME, "other");
    say(0, QUESTION);
    await decisions[0]?.answer(
      decided({ speaker: "me", speakerProbability: 0.99, kind: "objection" }),
    );

    expect(decisions.map(({ input }) => input.latest)).toEqual([QUESTION]);
    expect(heard()).toEqual([
      ["me", "Hi Tim, I came over about internships."],
      ["them", QUESTION],
    ]);
    expect(cueCalls.map(({ input }) => input.theirs)).toEqual([true]);
  });

  test("the echo of a shown line wins and asks nobody", async () => {
    say(0, TIM_BRIEF.opener);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(decisions).toEqual([]);
    expect(cueCalls).toEqual([]);
    expect(heard()).toEqual([["me", TIM_BRIEF.opener]]);
  });

  test("a confident wearer turn is shown as theirs at once and asks for no cue", async () => {
    say(0, "I built StudyLoop, an iOS planner.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.96 }));
    expect(heard()).toEqual([["me", "I built StudyLoop, an iOS planner."]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toEqual([]);
  });

  test("a confident turn of theirs that needs a line is shown at once, then the cue model only writes the line", async () => {
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ kind: "objection", needsLine: 0.91 }));
    expect(heard()).toEqual([["them", QUESTION]]);
    expect(cueCalls.map(({ input }) => [input.trigger, input.theirs, input.turns])).toEqual([
      ["them_spoke", true, [{ speaker: "them", text: QUESTION, voice: 1 }]],
    ]);
    await cueCalls[0]?.answer({
      draft: { kind: "say", text: "StudyLoop has 1,200 weekly users." },
    });
    expect(cues()).toEqual(["StudyLoop has 1,200 weekly users."]);
  });

  test("a confident turn of theirs that needs no line is shown and stays quiet", async () => {
    say(1, "We build developer tools for students.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    expect(heard()).toEqual([["them", "We build developer tools for students."]]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toEqual([]);
    expect(cues()).toEqual([]);
  });

  test.each<[string, TurnDecision | null]>([
    ["a decider below the speaker minimum", decided({ speakerProbability: 0.7 })],
    ["a decider that gave no decision", null],
  ])("%s falls back to the combined cue call immediately", async (_label, decision) => {
    say(1, QUESTION);
    await decisions[0]?.answer(decision);
    expect(heard()).toEqual([]);
    expect(cueCalls.map(({ input }) => [input.trigger, input.theirs, input.turns.at(-1)])).toEqual([
      ["them_spoke", undefined, { speaker: "unknown", text: QUESTION, voice: 1 }],
    ]);
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "I ship every week." }, who: "them" });
    expect(heard()).toEqual([["them", QUESTION]]);
    expect(cues()).toEqual(["I ship every week."]);
  });

  test("a voice trusted as the wearer's overrules a sure decider, and the combined call decides with it", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const REPLY = "Well, I think we are faster, so we would just keep shipping.";
    say(0, "Hi Tim, I came over about internships.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));
    say(0, "I built StudyLoop, an iOS planner.");
    await decisions[1]?.answer(decided({ speaker: "me", speakerProbability: 0.96 }));
    say(0, REPLY);
    await decisions[2]?.answer(
      decided({ speaker: "them", speakerProbability: 0.98, kind: "statement", needsLine: 0.7 }),
    );
    expect(heard().at(-1)).toEqual(["me", "I built StudyLoop, an iOS planner."]);
    await vi.advanceTimersByTimeAsync(250);
    expect(
      cueCalls.map(({ input }) => [
        input.trigger,
        input.theirs,
        input.voiceSays,
        input.turns.at(-1),
      ]),
    ).toEqual([["them_spoke", undefined, "me", { speaker: "unknown", text: REPLY, voice: 0 }]]);
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "Mention CI." }, who: "me" });

    expect(heard().at(-1)).toEqual(["me", REPLY]);
    expect(cues()).toEqual([]);
    expect(logged.mock.calls.flat().filter((line) => String(line).includes("decider"))).toEqual([
      "[relay] live decider me 0.99, question, need 0.90, against 0.10, asked 0.90, voice unsure: wearer in 0 ms",
      "[relay] live decider me 0.96, question, need 0.90, against 0.10, asked 0.90, voice unsure: wearer in 0 ms",
      "[relay] live decider them 0.98, statement, need 0.70, against 0.10, asked 0.90, voice me: fallback in 0 ms",
    ]);
  });

  test.each<[string, number, Record<string, unknown>]>([
    ["at the recover minimum is sent as a recovery", 0.5, { risk: true }],
    ["just below it is sent as a plain line", 0.4999, {}],
  ])("a line for a turn that turned against the wearer %s", async (_label, against, flag) => {
    say(1, "Speed is not a moat. That answer tells me nothing.");
    await decisions[0]?.answer(
      decided({ kind: "objection", needsLine: 0.9, turnedAgainst: against }),
    );
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "Three teams run it in CI today." } });
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      {
        type: "cue",
        cue: { id: "id-2", kind: "say", text: "Three teams run it in CI today.", ...flag },
      },
    ]);
  });

  test("a recovery is counted at the end, with no turn text", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    say(1, "Speed is not a moat.");
    await decisions[0]?.answer(decided({ kind: "objection", turnedAgainst: 0.93 }));
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "Three teams run it in CI." } });
    live.stop("u1");
    const lines = logged.mock.calls.flat().map(String);
    expect(lines.find((line) => line.includes("live decider"))).toBe(
      "[relay] live decider them 0.97, objection, need 0.90, against 0.93, asked 0.90, voice unsure: line in 0 ms",
    );
    expect(lines.find((line) => line.includes("conversation ended"))).toContain(
      "decider: wearer 0, line 1 (recover 1), ask now 0, quiet 0, quiet unsure who 0, fallback 0",
    );
    expect(lines.join(" ")).not.toContain("moat");
  });

  test("a tap asks for a line for their latest turn though it needed none", async () => {
    say(1, "We build developer tools for students.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.1 }));
    say(0, "Nice.");
    await decisions[1]?.answer(decided({ speaker: "me", speakerProbability: 0.95 }));
    live.requestCue("u1");
    expect(
      cueCalls.map(({ input }) => [input.trigger, input.theirs, input.turns.at(-1)?.text]),
    ).toEqual([["requested", true, "We build developer tools for students."]]);
    await cueCalls[0]?.answer({ draft: { kind: "ask", text: "Which tools do interns work on?" } });
    expect(cues()).toEqual(["Which tools do interns work on?"]);
  });

  test("a quiet turn of theirs leaves the cue for their question to land", async () => {
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ kind: "question", needsLine: 0.9 }));
    say(1, "Take your time.");
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.1 }));
    await cueCalls[0]?.answer({
      draft: { kind: "say", text: "I shipped StudyLoop to 1,200 users." },
    });
    expect(cues()).toEqual(["I shipped StudyLoop to 1,200 users."]);
  });

  test("at the end every turn is decided: unsure ones by the decider's guess, the rest by order", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    say(0, "Hi Tim, I came over about internships.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));
    say(1, "Sure.");
    await decisions[1]?.answer(decided({ speaker: "them", speakerProbability: 0.62 }));
    await vi.advanceTimersByTimeAsync(250);
    await cueCalls[0]?.answer({ draft: null, who: "unsure" });
    say(1, "So what do you build?");
    segment({ speaker: 0, text: "A planner for", final: true, turnEnd: false });
    live.stop("u1");
    await decisions[2]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));

    expect(live.takeEnded("u1", "id-1")?.turns.map(({ speaker, text }) => [speaker, text])).toEqual(
      [
        ["me", "Hi Tim, I came over about internships."],
        ["them", "Sure."],
        ["me", "So what do you build?"],
        ["them", "A planner for"],
      ],
    );
    expect(
      logged.mock.calls.flat().find((line) => String(line).includes("conversation ended")),
    ).toBe(
      "[relay] live conversation ended (stopped) after 0 s: 4 turns (me 2, them 2, unknown 0; decided by role 0, echo 0, model 0, voice 0), cues sent 0, none from the model 1, no_cue sent 1, dropped as repeats of a cue 0, as stale 0, as not theirs 0, retried 0; audio roles self 0, other 0, unknown 0; decider: wearer 1, line 0 (recover 0), ask now 0, quiet 0, quiet unsure who 0, fallback 1 (no decision 0); turns decided by the decider 2, by order at the end 2",
    );
  });

  test("no log line carries turn text, and decisions log only labels, probabilities, and time", async () => {
    const logged: unknown[][] = [];
    for (const level of ["log", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const SPOKEN = ["Zanzibar marmalade", "quokka telescope", "violet harmonica"];
    say(0, SPOKEN[0] ?? "");
    await decisions[0]?.answer(decided({ speaker: "me" }));
    say(1, SPOKEN[1] ?? "");
    await vi.advanceTimersByTimeAsync(345);
    await decisions[1]?.answer(decided({ kind: "objection", needsLine: 0.91 }));
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "Mention pangolin cartography" } });
    say(1, SPOKEN[2] ?? "");
    await decisions[2]?.answer(null);
    live.stop("u1");

    const text = JSON.stringify(logged);
    expect(logged.flat().filter((line) => String(line).includes("live decider"))).toEqual([
      "[relay] live decider me 0.97, question, need 0.90, against 0.10, asked 0.90, voice unsure: wearer in 0 ms",
      "[relay] live decider them 0.97, objection, need 0.91, against 0.10, asked 0.90, voice unsure: line in 345 ms",
      "[relay] live decider no decision, voice unsure: fallback in 0 ms",
    ]);
    for (const words of [...SPOKEN, "Mention pangolin cartography"]) {
      for (const word of words.split(" ")) expect(text).not.toContain(word);
    }
  });
});

describe("no line needed and the speaker not settled", () => {
  test("a trusted wearer's voice takes the turn at once, with no cue call and no no_cue", async () => {
    say(0, "Hi Tim, I came over about internships.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));
    say(0, "I built StudyLoop, an iOS planner.");
    await decisions[1]?.answer(decided({ speaker: "me", speakerProbability: 0.96 }));
    say(0, "Thanks, that would be great.");
    await decisions[2]?.answer(
      decided({ speaker: "them", speakerProbability: 0.98, kind: "closing", needsLine: 0.02 }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["me", "me", "me"]);
    expect(cueCalls).toEqual([]);
  });

  test("a trusted voice of theirs takes the turn at once and the lens is told no_cue", async () => {
    say(1, "We build developer tools for students.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    say(1, "Most interns start in June.");
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    say(1, "Good luck today.");
    await decisions[2]?.answer(
      decided({ speaker: "me", speakerProbability: 0.7, kind: "closing", needsLine: 0.1 }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(heard().at(-1)).toEqual(["them", "Good luck today."]);
    expect(told()).toEqual(["them", "no_cue", "them", "no_cue", "them", "no_cue"]);
    expect(cueCalls).toEqual([]);
  });

  test("with no trusted voice the turn stays undecided, the lens is told no_cue, and the end decides it", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    say(1, "Lovely to meet you.");
    await decisions[0]?.answer(
      decided({ speaker: "me", speakerProbability: 0.56, kind: "closing", needsLine: 0.02 }),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["no_cue"]);
    expect(cueCalls).toEqual([]);
    live.stop("u1");
    expect(live.takeEnded("u1", "id-1")?.turns.map(({ speaker }) => speaker)).toEqual(["me"]);
    const lines = logged.mock.calls.flat().map(String);
    expect(lines.find((line) => line.includes("live decider"))).toBe(
      "[relay] live decider me 0.56, closing, need 0.02, against 0.10, asked 0.90, voice unsure: quiet_unsure in 0 ms",
    );
    expect(lines.find((line) => line.includes("conversation ended"))).toContain(
      "decider: wearer 0, line 0 (recover 0), ask now 0, quiet 0, quiet unsure who 1, fallback 0",
    );
  });

  test.each<[string, number, number]>([
    ["just below the need minimum makes no cue call", 0.5999, 0],
    ["at exactly the need minimum falls back to the combined call", 0.6, 1],
  ])("an unsure speaker %s", async (_label, need, calls) => {
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ speakerProbability: 0.7, needsLine: need }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toHaveLength(calls);
  });
});

describe("prompting the ask when they close before the wearer has asked", () => {
  const CLOSE = "Great to meet you, I have to run.";
  const closing = (overrides: Partial<TurnDecision>) =>
    decided({ kind: "closing", needsLine: 0.1, askMade: 0.1, ...overrides });

  test("the first such close asks the cue model for the ask, and the line is sent as SAY", async () => {
    say(1, CLOSE);
    await decisions[0]?.answer(closing({}));
    expect(
      cueCalls.map(({ input }) => [input.trigger, input.theirs, input.askNow, input.turns.at(-1)]),
    ).toEqual([["them_spoke", true, true, { speaker: "them", text: CLOSE, voice: 1 }]]);
    await cueCalls[0]?.answer({
      draft: { kind: "ask", text: "Could I apply for your internship next summer?" },
    });
    expect(sent.filter((message) => message.type === "cue")).toEqual([
      {
        type: "cue",
        cue: { id: "id-2", kind: "say", text: "Could I apply for your internship next summer?" },
      },
    ]);
  });

  test("it fires once a conversation: a second close stays quiet", async () => {
    say(1, CLOSE);
    await decisions[0]?.answer(closing({}));
    await cueCalls[0]?.answer({ draft: null });
    say(1, "Really, I have to go now.");
    await decisions[1]?.answer(closing({}));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toHaveLength(1);
    expect(told()).toEqual(["them", "no_cue", "them", "no_cue"]);
  });

  test("a close after the ask was made stays quiet", async () => {
    say(1, CLOSE);
    await decisions[0]?.answer(closing({ askMade: 0.3 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toEqual([]);
    expect(told()).toEqual(["them", "no_cue"]);
  });

  test("a conversation with no goal never prompts it", async () => {
    live.stop("u1");
    live.start("u1", null, { send: (message) => sent.push(message) });
    await vi.advanceTimersByTimeAsync(0);
    say(1, CLOSE);
    await decisions[0]?.answer(closing({}));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(cueCalls).toEqual([]);
  });

  test("the plan is logged and counted with no turn text", async () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    say(1, CLOSE);
    await decisions[0]?.answer(closing({}));
    live.stop("u1");
    const lines = logged.mock.calls.flat().map(String);
    expect(lines.find((line) => line.includes("live decider"))).toBe(
      "[relay] live decider them 0.97, closing, need 0.10, against 0.10, asked 0.10, voice unsure: ask in 0 ms",
    );
    expect(lines.find((line) => line.includes("conversation ended"))).toContain(
      "decider: wearer 0, line 0 (recover 0), ask now 1, quiet 0,",
    );
  });
});

// Decided lines, cues, and no_cue as the lens receives them, in order.
const told = () =>
  sent.flatMap((message) => {
    if (message.type === "heard") return message.speaker === "unknown" ? [] : [message.speaker];
    if (message.type === "cue") return [`cue ${message.cue.text}`];
    return message.type === "no_cue" ? ["no_cue"] : [];
  });

describe("no_cue with a decider", () => {
  test("a quiet turn of theirs is told no_cue right after its line", async () => {
    say(1, "We build developer tools for students.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    expect(told()).toEqual(["them", "no_cue"]);
  });

  test("a wearer's turn is never told no_cue", async () => {
    say(0, "I built StudyLoop, an iOS planner.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.96 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["me"]);
  });

  test("a line the cue model writes nothing for is told no_cue", async () => {
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ kind: "question", needsLine: 0.9 }));
    await cueCalls[0]?.answer({ draft: null });
    expect(told()).toEqual(["them", "no_cue"]);
  });

  test("a quiet turn is not told no_cue while the cue for their question is still written", async () => {
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ kind: "question", needsLine: 0.9 }));
    say(1, "Take your time.");
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.1 }));
    expect(told()).toEqual(["them", "them"]);
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "I shipped StudyLoop." } });
    expect(told()).toEqual(["them", "them", "cue I shipped StudyLoop."]);
  });

  test("a quiet turn is not told no_cue while a newer turn is being decided", async () => {
    say(1, "We build developer tools for students.");
    say(1, QUESTION);
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    expect(told()).toEqual(["them"]);
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.3 }));
    expect(told()).toEqual(["them", "them", "no_cue"]);
  });

  // The fallback call decides who spoke and takes two seconds; the wearer's turn it is about
  // expects no line, so the quiet turn does not wait on it.
  test("a quiet turn is told no_cue at once, though the fallback call for an earlier turn still runs", async () => {
    say(0, "Thank you, that would be great.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.88 }));
    await vi.advanceTimersByTimeAsync(250);
    say(1, "Good. Keep it short.");
    await decisions[1]?.answer(decided({ kind: "statement", needsLine: 0.3 }));
    expect(told()).toEqual(["them", "no_cue"]);
    await cueCalls[0]?.answer({ draft: { kind: "say", text: "I will." }, who: "me" });
    expect(told()).toEqual(["them", "no_cue", "me"]);
  });

  test("a wearer's turn the fallback call decides is not told no_cue", async () => {
    say(0, "Thank you, that would be great.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.88 }));
    await vi.advanceTimersByTimeAsync(250);
    await cueCalls[0]?.answer({ draft: null, who: "me" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(told()).toEqual(["me"]);
  });

  test("a turn still being spoken is not shown as waiting, and one another voice cuts off still ends", async () => {
    segment({ speaker: 1, text: "Speed is not a moat.", final: true, turnEnd: false });
    expect(sent.filter((message) => message.type === "heard")).toEqual([
      { type: "heard", speaker: "unknown", text: "Speed is not a moat.", final: false },
    ]);
    say(0, "Right.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.2 }));
    expect(told()).toEqual(["them"]);
    await decisions[1]?.answer(decided({ speaker: "me", speakerProbability: 0.95 }));
    expect(told()).toEqual(["them", "me", "no_cue"]);
  });

  // As on the walk on Nov 27, the wearer's reply ends while the objection's line is written.
  // Here the line repeats an earlier cue.
  test("the objection's line dropped as a repeat is told no_cue while the wearer's reply is still asked about", async () => {
    const USERS = "Who runs it today?";
    const CI = "Three teams at TurboML run it in CI.";
    const OBJECTION =
      "That is a small sample. Why wouldn't a company like ours just build this into Copilot?";
    const REPLY =
      "Well, I think we are faster, and we really care about agents, so we would just keep shipping.";
    say(0, "Hi Satya, I'm Om. I build developer tools for AI agents.");
    await decisions[0]?.answer(decided({ speaker: "me", speakerProbability: 0.99 }));
    say(1, USERS);
    await decisions[1]?.answer(decided({ kind: "question", needsLine: 0.95 }));
    await cueCalls[0]?.answer({ draft: { kind: "say", text: CI } });
    say(0, "It caught a regression for them last week.");
    await decisions[2]?.answer(decided({ speaker: "me", speakerProbability: 0.98 }));
    say(1, OBJECTION);
    await decisions[3]?.answer(decided({ kind: "objection", needsLine: 0.95 }));
    say(0, REPLY);
    await decisions[4]?.answer(
      decided({ speaker: "them", speakerProbability: 0.98, kind: "statement", needsLine: 0.7 }),
    );
    await vi.advanceTimersByTimeAsync(250);
    await cueCalls[1]?.answer({
      draft: { kind: "say", text: "Three teams at TurboML run it in CI today." },
    });
    expect(told()).toEqual(["me", "them", `cue ${CI}`, "me", "them", "no_cue"]);
    await vi.advanceTimersByTimeAsync(250);
    await cueCalls[2]?.answer({ draft: null, who: "me" });
    expect(cueCalls.map(({ input }) => input.turns.at(-1)?.text)).toEqual([
      USERS,
      OBJECTION,
      REPLY,
    ]);
    expect(told()).toEqual(["me", "them", `cue ${CI}`, "me", "them", "no_cue", "me"]);
  });

  test("a tap on a quiet turn is told no_cue when the cue model writes nothing", async () => {
    say(1, "We build developer tools for students.");
    await decisions[0]?.answer(decided({ kind: "statement", needsLine: 0.1 }));
    live.requestCue("u1");
    await cueCalls[0]?.answer({ draft: null });
    expect(told()).toEqual(["them", "no_cue", "no_cue"]);
  });
});
