import type { ServerMessage } from "@backchannel/shared";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EXPERIMENTS } from "../config";
import type { CueAnswer, CueInput } from "../ports/cue";
import type {
  DeciderInput,
  MatchInput,
  QuestionMatch,
  TurnDecision,
  TurnKind,
} from "../ports/decider";
import type { LiveSegment } from "../ports/stt";
import { TIM_BRIEF } from "../testing";
import type { Outcome } from "./lens";
import { createLiveService, type LiveService } from "./service";

// Random interleavings of turns, decider answers, matches of prepared questions, cue-model answers,
// taps, and time, under a random subset of the coach's experiments, with or without work started
// before turns end on the words heard so far, run through the real service
// with stub ports and a fake clock. Once a sequence settles, every turn the lens
// showed as waiting and every tap has exactly one outcome, and the message that ended it is the
// one on the wire.

const SEQUENCES = 600;
const SEED = 20261127;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Pending<Input, Answer> = { input: Input; resolve(answer: Answer): void; reject(): void };

// Everything the lens and the test saw, in order.
type Seen =
  | { type: "message"; message: ServerMessage }
  | { type: "tap" }
  | { type: "outcome"; outcome: Outcome };

const KINDS: readonly TurnKind[] = ["question", "objection", "opening", "statement", "closing"];
const GAPS_MS = [0, 100, 250, 1_000, 3_000, 4_100, 6_000];

let words = 0;
// Made-up words share nothing with each other, so a line repeats another only when it is meant to.
function freshLine(): string {
  const word = () => `zq${(words++).toString(36)}x`;
  return `${word()} ${word()} ${word()} ${word()} ${word()}.`;
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Every way a wait can end, so a run of sequences that never reaches one fails.
const ENDINGS = [
  "cue",
  "wearer",
  "no_cue quiet",
  "no_cue unsure",
  "no_cue empty",
  "no_cue failed",
  "no_cue repeat",
  "no_cue not_them",
  "no_cue unasked",
];

// How the prepared answers fared, so a run of sequences that never sends or drops one fails.
type Run = { log: string[]; problems: string[]; endings: string[]; prepared: string[] };

async function runSequence(seed: number): Promise<Run> {
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  const rng = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
  // A stream of its own, so the switches leave each sequence's other draws as they were.
  const draw = random(~seed);
  const experiments = new Set(EXPERIMENTS.filter(() => draw() < 0.5));
  const preEndpoint = draw() < 0.5;
  const withDecider = rng() < 0.75;
  const answers = Array.from({ length: Math.floor(rng() * 4) }, () => freshLine());
  const brief = {
    ...TIM_BRIEF,
    ifAsked: answers.map((answer) => ({ question: freshLine(), answer })),
  };
  const prepared: string[] = [];
  const seen: Seen[] = [];
  const said: string[] = [];
  const decisions: Array<Pending<DeciderInput, TurnDecision | null>> = [];
  const matches: Array<Pending<MatchInput, QuestionMatch | null>> = [];
  const cueCalls: Array<Pending<CueInput, CueAnswer>> = [];
  const callOfCue = new Map<string, CueInput>();
  const log: string[] = [
    `decider ${withDecider ? "on" : "off"}, experiments ${[...experiments].join(", ") || "none"}, pre-endpoint ${preEndpoint ? "on" : "off"}, prepared answers ${JSON.stringify(answers)}`,
  ];
  let segment: (segment: LiveSegment) => void = () => undefined;

  const live: LiveService = createLiveService({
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
      cue: (input) =>
        new Promise((resolve, reject) => {
          log.push(
            `  ${input.speculative === true ? "speculative " : ""}${input.trigger} call starts about "${input.turns.at(-1)?.text ?? "nothing"}"`,
          );
          cueCalls.push({ input, resolve, reject: () => reject(new Error("cue model down")) });
        }),
    },
    ...(withDecider
      ? {
          decider: {
            warm: () => undefined,
            match: (input: MatchInput) =>
              new Promise<QuestionMatch | null>((resolve, reject) => {
                matches.push({ input, resolve, reject: () => reject(new Error("down")) });
              }),
            decide: (input: DeciderInput) =>
              new Promise<TurnDecision | null>((resolve, reject) => {
                decisions.push({ input, resolve, reject: () => reject(new Error("down")) });
              }),
          },
        }
      : {}),
    profile: { wearerProfile: async () => ({ name: "Om Alve", summary: "Builds StudyLoop." }) },
    briefs: { get: () => brief },
    contacts: { listAll: () => [] },
    wearerName: () => "Om Alve",
    newId: () => `id-${seen.length}-${rng().toString(36).slice(2, 7)}`,
    nowMs: () => Date.now(),
    config: {
      resumeGraceMs: 120_000,
      maxMinutes: 30,
      cueDebounceMs: 250,
      cueMinGapMs: 4_000,
      ...(experiments.size === 0 ? {} : { experiments }),
      preEndpoint,
    },
    onOutcome: (outcome) => seen.push({ type: "outcome", outcome }),
    onDropped: ({ draft }) => {
      if (answers.includes(draft.text)) prepared.push("dropped");
    },
  });
  live.start("u1", brief.id, {
    send: (message) => {
      seen.push({ type: "message", message });
      if (message.type !== "heard" || message.speaker !== "unknown") {
        log.push(`  lens gets ${JSON.stringify(message)}`);
      }
      if (message.type === "cue" && answers.includes(message.cue.text)) prepared.push("sent");
    },
  });
  await vi.advanceTimersByTimeAsync(0);

  const sentCues = () =>
    seen.flatMap((item) =>
      item.type === "message" && item.message.type === "cue" ? [item.message.cue.text] : [],
    );

  function decision(): TurnDecision | null {
    const kind = pick(KINDS);
    const roll = rng();
    const against = rng() < 0.2 ? 0.9 : 0.1;
    if (roll < 0.25) {
      return {
        speaker: "me",
        speakerProbability: 0.97,
        kind,
        needsLine: rng(),
        turnedAgainst: against,
        askMade: rng(),
      };
    }
    if (roll < 0.5) {
      return {
        speaker: "them",
        speakerProbability: 0.97,
        kind,
        needsLine: 0.9,
        turnedAgainst: against,
        askMade: rng(),
      };
    }
    if (roll < 0.7) {
      return {
        speaker: "them",
        speakerProbability: 0.97,
        kind,
        needsLine: 0.2,
        turnedAgainst: against,
        askMade: rng(),
      };
    }
    if (roll < 0.9) {
      return {
        speaker: pick(["me", "them"] as const),
        speakerProbability: 0.6 + 0.35 * rng(),
        kind,
        needsLine: rng(),
        turnedAgainst: against,
        askMade: rng(),
      };
    }
    return null;
  }

  function cueText(): { text: string; label: string } {
    const roll = rng();
    const cues = sentCues();
    if (roll < 0.15 && cues.length > 0) return { text: pick(cues), label: "repeat of a cue" };
    if (roll < 0.3 && said.length > 0) return { text: pick(said), label: "repeat of a turn" };
    return { text: freshLine(), label: "fresh" };
  }

  async function answerDecider(): Promise<void> {
    const at = Math.floor(rng() * decisions.length);
    const [call] = decisions.splice(at, 1);
    if (call === undefined) return;
    if (rng() < 0.05) {
      log.push(`decider fails on "${call.input.latest}"`);
      call.reject();
    } else {
      const answer = decision();
      log.push(`decider on "${call.input.latest}": ${JSON.stringify(answer)}`);
      call.resolve(answer);
    }
    await vi.advanceTimersByTimeAsync(0);
  }

  // A sure match, one at the edge of the minimum, a doubtful one, no match, or a failure.
  async function answerMatch(): Promise<void> {
    const at = Math.floor(rng() * matches.length);
    const [call] = matches.splice(at, 1);
    if (call === undefined) return;
    const roll = rng();
    if (roll < 0.05) {
      log.push(`matcher fails on "${call.input.latest}"`);
      call.reject();
    } else {
      const index = Math.floor(rng() * call.input.prepared.length);
      const probability = pick([0.95, 0.9, 0.8999, 0.3]);
      const answer =
        roll < 0.15
          ? null
          : { probabilities: call.input.prepared.map((_, n) => (n === index ? probability : 0)) };
      log.push(`matcher on "${call.input.latest}": ${JSON.stringify(answer)}`);
      call.resolve(answer);
    }
    await vi.advanceTimersByTimeAsync(0);
  }

  async function answerCue(): Promise<void> {
    const at = Math.floor(rng() * cueCalls.length);
    const [call] = cueCalls.splice(at, 1);
    if (call === undefined) return;
    const about = `${call.input.trigger} call about "${call.input.turns.at(-1)?.text ?? "nothing"}"`;
    const roll = rng();
    const who = pick(["them", "them", "me", "unsure"] as const);
    if (roll < 0.1) {
      log.push(`${about} fails`);
      call.reject();
    } else if (roll < 0.3) {
      log.push(`${about} answers nothing, who ${who}`);
      call.resolve({ who, cue: null });
    } else {
      const { text, label } = cueText();
      callOfCue.set(text, call.input);
      log.push(`${about} answers "${text}" (${label}), who ${who}`);
      call.resolve({ who, cue: { kind: pick(["say", "ask", "fact", "steer"] as const), text } });
    }
    await vi.advanceTimersByTimeAsync(0);
  }

  async function step(): Promise<void> {
    const roll = rng();
    if (roll < 0.3) {
      const cues = sentCues();
      const voice = pick([0, 1, null]);
      const echo = cues.at(-1);
      const answer = pick(answers);
      const text =
        rng() < 0.1 && echo !== undefined && !said.includes(echo)
          ? echo
          : rng() < 0.1 && answer !== undefined && !said.includes(answer)
            ? answer
            : freshLine();
      // Words heard before the turn ends: all of them, the first few, or words it then drops.
      if (preEndpoint && rng() < 0.4) {
        const heard = pick([text, text.split(" ").slice(0, 4).join(" "), freshLine()]);
        log.push(`voice ${voice} is heard so far saying "${heard}"`);
        segment({ speaker: voice, text: heard, final: false, turnEnd: false });
        const ms = pick([0, 100, 500]);
        if (ms > 0) {
          log.push(`wait ${ms} ms`);
          await vi.advanceTimersByTimeAsync(ms);
        }
      }
      if (voice !== null && rng() < 0.2) {
        const rest = freshLine();
        said.push(`${text} ${rest}`);
        const later = preEndpoint && rng() < 0.5;
        log.push(
          `voice ${voice} says "${text}", then ${later ? "says" : "ends the turn with"} "${rest}"${later ? ", and the utterance ends" : ""}`,
        );
        segment({ speaker: voice, text, final: true, turnEnd: false });
        segment({ speaker: voice, text: rest, final: true, turnEnd: !later });
        if (later) segment({ speaker: voice, text: "", final: true, turnEnd: true });
      } else {
        said.push(text);
        log.push(`voice ${voice} says "${text}"`);
        segment({ speaker: voice, text, final: true, turnEnd: true });
      }
    } else if (roll < 0.38) {
      log.push("tap");
      seen.push({ type: "tap" });
      expect(live.requestCue("u1")).toBe(true);
    } else if (roll < 0.5) {
      await answerDecider();
    } else if (roll < 0.58) {
      await answerMatch();
    } else if (roll < 0.75) {
      await answerCue();
    } else {
      const ms = pick(GAPS_MS);
      log.push(`wait ${ms} ms`);
      await vi.advanceTimersByTimeAsync(ms);
    }
  }

  const steps = 8 + Math.floor(rng() * 20);
  for (let at = 0; at < steps; at++) await step();
  for (let round = 0; round < 200; round++) {
    if (decisions.length > 0) await answerDecider();
    else if (matches.length > 0) await answerMatch();
    else if (cueCalls.length > 0) await answerCue();
    else {
      await vi.advanceTimersByTimeAsync(10_000);
      if (decisions.length === 0 && matches.length === 0 && cueCalls.length === 0) break;
    }
  }
  log.push("settled");
  live.stop("u1");
  vi.useRealTimers();
  const endings = seen.flatMap((item) =>
    item.type === "outcome"
      ? [item.outcome.by === "no_cue" ? `no_cue ${item.outcome.why}` : item.outcome.by]
      : [],
  );
  return { log, problems: check(seen, said, callOfCue), endings, prepared };
}

// The lens model ends a turn's wait on its line shown as the wearer's, and every wait on a cue
// or a no_cue. The ledger is what the service reports; each outcome must follow the message that
// carries it, every no_cue must carry one, and no wait may end twice.
function check(seen: readonly Seen[], said: readonly string[], callOfCue: Map<string, CueInput>) {
  const problems: string[] = [];
  const lensWaiting = new Set<string>();
  let lensTap = false;
  const open = new Map<number | "tap", boolean>();
  const noCueFor = new Set<number>();
  let last: ServerMessage | null = null;
  let carried = true;
  for (const item of seen) {
    if (item.type === "tap") {
      lensTap = true;
      if (open.get("tap") !== true) open.set("tap", true);
      continue;
    }
    if (item.type === "message") {
      const { message } = item;
      if (last?.type === "no_cue" && !carried) problems.push("a no_cue ended no wait");
      last = message;
      carried = false;
      if (message.type === "heard" && message.final && message.speaker === "unknown") {
        lensWaiting.add(message.text);
        const index = said.indexOf(message.text);
        if (open.get(index) === true) problems.push(`turn ${index} shown twice`);
        open.set(index, true);
      }
      if (message.type === "heard" && message.speaker === "me") lensWaiting.delete(message.text);
      if (message.type === "cue" || message.type === "no_cue") {
        lensWaiting.clear();
        lensTap = false;
      }
      if (message.type === "cue") {
        const call = callOfCue.get(message.cue.text);
        const about = said.indexOf(call?.turns.at(-1)?.text ?? "");
        if (call?.trigger === "them_spoke" && noCueFor.has(about)) {
          problems.push(
            `turn ${about} was told no_cue, then got its cue "${message.cue.text}" ${JSON.stringify(call?.turns)}`,
          );
        }
      }
      continue;
    }
    const { outcome } = item;
    carried = true;
    const name = outcome.item === "tap" ? "the tap" : `turn ${outcome.item}`;
    if (open.get(outcome.item) !== true) problems.push(`${name} ended twice (${outcome.by})`);
    open.set(outcome.item, false);
    if (outcome.by === "no_cue" && outcome.item !== "tap") noCueFor.add(outcome.item);
    const carrier =
      outcome.by === "wearer"
        ? last?.type === "heard" &&
          last.speaker === "me" &&
          last.text === said[outcome.item === "tap" ? -1 : outcome.item]
        : last?.type === outcome.by;
    if (!carrier)
      problems.push(
        `${name} ended by ${outcome.by}, but the last message was ${JSON.stringify(last)}`,
      );
  }
  if (last?.type === "no_cue" && !carried) problems.push("a no_cue ended no wait");
  for (const [item, isOpen] of open) {
    if (isOpen) problems.push(`${item === "tap" ? "the tap" : `turn ${item}`} never ended`);
  }
  if (lensWaiting.size > 0 || lensTap) {
    problems.push(
      `the lens still waits on ${[...lensWaiting].map((text) => `"${text}"`).join(", ")}${lensTap ? " and a tap" : ""}`,
    );
  }
  return problems;
}

test(`every wait on the lens ends exactly once, over ${SEQUENCES} random sequences`, async () => {
  const reached = new Map<string, number>();
  for (let at = 0; at < SEQUENCES; at++) {
    const seed = SEED + at;
    const { log, problems, endings, prepared } = await runSequence(seed);
    if (problems.length > 0) {
      expect.fail(`seed ${seed}: ${problems.join("; ")}\n  ${log.join("\n  ")}`);
    }
    for (const ending of [...endings, ...prepared.map((fate) => `prepared ${fate}`)]) {
      reached.set(ending, (reached.get(ending) ?? 0) + 1);
    }
  }
  expect(
    [...ENDINGS, "prepared sent", "prepared dropped"].filter(
      (ending) => (reached.get(ending) ?? 0) < 5,
    ),
  ).toEqual([]);
});
