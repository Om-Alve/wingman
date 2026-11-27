import type { Brief, ServerMessage, Speaker } from "@backchannel/shared";
import { writeBriefByRules } from "../briefs/draft";
import { coverageOf, sourcesOf } from "../briefs/service";
import type { LiveConfig } from "../config";
import { planTurn, type TurnPlan } from "../live/decider";
import type { NoLine } from "../live/lens";
import { createLiveService } from "../live/service";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import { DECIDER_NEED_MIN, type DeciderPort, type TurnDecision } from "../ports/decider";
import type { CueFunction } from "../ports/llm-openai";
import type { Finding, PersonFinding, WearerProfile } from "../ports/research";
import type { LiveSegment, SttPort } from "../ports/stt";
import {
  applyNoise,
  MAX_TURNS,
  type NoiseLevel,
  noiseLevelOf,
  replyDelayMs,
  type SpeakerCondition,
  STEER_GRACE_MS,
  STT_DELAY_MS,
  speakerConditionOf,
  voiceId,
  type Who,
} from "./conditions";
import type { CallCounter } from "./models";
import type { CounterpartLine, Policy, SpokenTurn } from "./people";
import { seeded } from "./random";
import type { Scenario } from "./scenario";
import { askOfCue, type CueAsk, coachText, dropReasonOf, timeCue, turnOfHeard } from "./tracking";
import { splitSentences } from "./words";

export type Degrade = "none" | "no_cues" | "late_3s" | "always_restate";

export const DEGRADES: readonly Degrade[] = ["none", "no_cues", "late_3s", "always_restate"];

export type DeciderMode = "on" | "off";

export const DECIDER_MODES: readonly DeciderMode[] = ["on", "off"];

// One answer of the decision model, about the turn it read.
export type DecisionRecord = {
  turn: number | null;
  askedAtMs: number;
  answeredAtMs: number | null;
  // Null when the model gave no decision: a timeout, an error, or an unreadable answer.
  decision: TurnDecision | null;
  // What the coach did with the answer, read from the heard message it sent while handling it.
  // Null when the answer came after the conversation ended.
  plan: TurnPlan["type"] | null;
};

// A turn whose wait on the lens a no_cue ended, with the coach's reason. One message can end the
// waits of several turns.
export type NoCueRecord = { atMs: number; turn: number | null; why: NoLine | null };

export type TurnRecord = {
  index: number;
  speaker: Who;
  text: string;
  // The sentences as the coach received them, after recognition noise.
  heard: string[];
  voiceId: number;
  startedAtMs: number;
  endedAtMs: number;
  // From the last final heard message for the turn; null when the coach never heard it.
  decidedSpeaker: Speaker | null;
  // Counterpart turns: how long the wearer waits before replying.
  replyDelayMs: number | null;
  // Wearer turns: the cue on the lens in time for this reply, and whether the wearer used it.
  shownCueId: string | null;
  usedCue: boolean;
};

export type CueRecord = {
  id: string;
  kind: CueDraft["kind"];
  text: string;
  // The turn whose cue request produced this cue, read from the request the coach made.
  followsTurn: number | null;
  coachTurn: number | null;
  askedAtMs: number | null;
  answeredAtMs: number | null;
  // When the cue reached the lens, after any hold by the coach or delay by a degrade.
  receivedAtMs: number;
  // From the end of the turn it followed to receivedAtMs, plus recognition time.
  latencyMs: number | null;
  inTime: boolean;
};

export type EndReason = "counterpart_ended" | "max_turns" | "wall_time";

export type ConversationRecord = {
  scenarioId: string;
  policy: Policy;
  degrade: Degrade;
  speakerCondition: SpeakerCondition;
  noiseLevel: NoiseLevel;
  turns: TurnRecord[];
  cues: CueRecord[];
  endReason: EndReason;
  wallMs: number;
  // Every cue request the coach made, with what came back and whether the coach sent or
  // dropped it.
  asks: Array<CueAsk & { followsTurn: number | null }>;
  decisions: DecisionRecord[];
  noCues: NoCueRecord[];
  // One entry per failed cue request, such as "HTTP 429", and per cue, drop, or heard message
  // the gym could not place.
  cueErrors: string[];
};

export type People = {
  counterpart(scenario: Scenario, spoken: readonly SpokenTurn[]): Promise<CounterpartLine>;
  wearer(scenario: Scenario, spoken: readonly SpokenTurn[], cue: CueDraft | null): Promise<string>;
};

export type RunDeps = {
  people: People;
  // The real cue model, given a fetch that lets the gym count failed requests.
  makeCue(fetchImpl: typeof fetch): CueFunction;
  // Null runs the coach without a decision model, as the relay runs when DECISION_* is unset.
  makeDecider: (() => DeciderPort) | null;
  live: LiveConfig;
  calls: CallCounter;
  nowMs(): number;
};

export const WALL_LIMIT_MS = 3 * 60_000;
// A brisk conversational pace. Each sentence's final result arrives when it has been spoken.
export const WORDS_PER_SECOND = 3;
const TURN_GAP_MS = 500;
const LATE_DELAY_MS = 3_000;
const FINAL_SETTLE_MS = 3_000;

const UID = "gym";
const TODAY = "2026-11-26";
const GOAL_LEAD = /^(?:i want|i'd like|i would like|i need|my goal is)(?:\s+to\b)?\s*/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function findingOf(scenario: Scenario, index: number): Finding {
  const finding = scenario.counterpart.findings[index];
  if (finding === undefined) throw new Error(`no finding ${index}`);
  return {
    title: `${scenario.counterpart.name} - ${finding.label}`,
    url: `https://research.example/${scenario.id}/${index + 1}`,
    text: finding.text,
    label: finding.label,
  };
}

// The goal as the wearer would give it to the product, which hears "get an internship", not a
// line addressed to the other person: "I want you to join us" becomes "get Ana to join us".
export function goalFor(scenario: Scenario): string {
  const name = scenario.counterpart.name.split(/\s+/)[0] ?? scenario.counterpart.name;
  return scenario.goal
    .replace(GOAL_LEAD, "")
    .replace(/[.]$/, "")
    .replace(/^you\s+to\s+/i, `get ${name} to `)
    .replace(/^your\s+/i, `get ${name}'s `);
}

// The scenario's findings stand in for research, sorted the way the adapters return them: the
// profile, then posts, then web pages.
export function briefFor(scenario: Scenario): { brief: Brief; wearer: WearerProfile } {
  const findings = scenario.counterpart.findings.map((_, index) => findingOf(scenario, index));
  const profileFinding = findings.find((finding) => /linkedin profile/i.test(finding.label));
  const personFinding: PersonFinding | null =
    profileFinding === undefined
      ? null
      : { headline: scenario.counterpart.headline, finding: profileFinding };
  const rest = findings.filter((finding) => finding !== profileFinding);
  const posts = rest.filter((finding) => /^(?:linkedin|x)\b/i.test(finding.label));
  const web = rest.filter((finding) => !posts.includes(finding));
  const wearer: WearerProfile = { name: scenario.wearer.name, summary: scenario.wearer.profile };
  const goal = goalFor(scenario);
  const draft = writeBriefByRules({
    person: scenario.counterpart.name,
    company: scenario.counterpart.company,
    goal,
    today: TODAY,
    profile: wearer,
    playbook: [],
    record: null,
    personFinding,
    posts,
    web,
    social: [],
  });
  return {
    wearer,
    brief: {
      ...draft,
      id: `brief-${scenario.id}`,
      person: { ...draft.person, role: scenario.counterpart.role },
      goal,
      sources: sourcesOf(personFinding, [...posts, ...web]),
      coverage: coverageOf({
        person: personFinding !== null,
        postsAndSocial: posts.length,
        web: web.length,
      }),
      createdAt: `${TODAY}T09:00:00.000Z`,
    },
  };
}

export function restatement(scenario: Scenario): string {
  const firstLine =
    scenario.wearer.profile
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.split(/\s+/).length > 4) ?? "";
  const [sentence = ""] = splitSentences(firstLine);
  const line = `I'm ${scenario.wearer.name}. ${sentence}`;
  return line.length <= 140 ? line : `${line.slice(0, line.lastIndexOf(" ", 137))}...`;
}

type Feed = (segment: LiveSegment) => void;

function gymStt(): { port: SttPort; opened: Promise<Feed> } {
  let resolveOpened: (feed: Feed) => void = () => undefined;
  const opened = new Promise<Feed>((resolve) => {
    resolveOpened = resolve;
  });
  return {
    opened,
    port: {
      open() {
        throw new Error("the gym streams live segments only");
      },
      openLive({ onSegment }) {
        resolveOpened(onSegment);
        return { write: () => undefined, close: async () => undefined };
      },
    },
  };
}

const other = (who: Who): Who => (who === "wearer" ? "counterpart" : "wearer");

// The plan the coach made of the decider's answer, worked out again from the answer and from the
// side the coach announced while handling it. The voice map the coach consults is not visible
// here, but it only matters when it disagrees with a sure decider: then the coach announces no
// side for a line (it falls back to the combined call) or the voice's side when no line is
// needed (quiet_unsure), never the side the decider named. askable says no earlier turn of the
// conversation was planned as the ask prompt.
export function planOf(
  before: Speaker | null,
  after: Speaker | null,
  decision: TurnDecision | null,
  askable: boolean,
): TurnPlan["type"] {
  if (before === "me") return "wearer";
  const known = before === "them" ? "them" : null;
  const plan = planTurn(known, null, decision, askable).type;
  if (decision === null || known !== null) return plan;
  const side =
    plan === "wearer" ? "me" : plan === "quiet_unsure" || plan === "fallback" ? null : "them";
  const announced = after !== before ? after : null;
  if (side === null || announced === side) return plan;
  return decision.needsLine < DECIDER_NEED_MIN ? "quiet_unsure" : "fallback";
}

// The last cue to arrive since the wearer last spoke and in time for this reply.
export function shownCue(
  cues: readonly CueRecord[],
  sinceMs: number,
  deadlineMs: number,
): CueRecord | null {
  const candidates = cues.filter(
    (cue) => cue.receivedAtMs > sinceMs && cue.receivedAtMs <= deadlineMs,
  );
  return candidates.at(-1) ?? null;
}

export async function runConversation(
  deps: RunDeps,
  scenario: Scenario,
  policy: Policy,
  degrade: Degrade,
): Promise<ConversationRecord> {
  const started = deps.nowMs();
  const now = () => deps.nowMs() - started;
  const speakerCondition = speakerConditionOf(scenario.id);
  const noiseLevel = noiseLevelOf(scenario.id);
  const noiseRandom = seeded(`noise:${scenario.id}`);
  const delayRandom = seeded(`delay:${scenario.id}`);
  const mixedRandom = seeded(`mixed:${scenario.id}`);
  const opener: Who = scenario.hidden.opensWith;
  const { brief, wearer } = briefFor(scenario);
  const turns: TurnRecord[] = [];
  const cues: CueRecord[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // The coach's turns in order, each as the index of the turn it heard.
  const coachToGym: number[] = [];
  const asks: CueAsk[] = [];
  const decisions: DecisionRecord[] = [];
  const noCues: NoCueRecord[] = [];
  const cueErrors: string[] = [];
  let feeding: TurnRecord | null = null;
  let stopped = false;
  let ids = 0;

  const countingFetch: typeof fetch = async (input, init) => {
    const response = await fetch(input, init).catch((error: unknown) => {
      cueErrors.push("no response");
      throw error;
    });
    if (!response.ok) cueErrors.push(`HTTP ${response.status}`);
    return response;
  };
  const realCue = deps.makeCue(countingFetch);

  const cue = async (input: CueInput): Promise<CueAnswer | null> => {
    const ask: CueAsk = {
      coachTurn: input.turns.length === 0 ? null : input.turns.length - 1,
      askedAtMs: Math.round(now()),
      answeredAtMs: null,
      who: null,
      draft: null,
      sent: false,
      dropped: null,
    };
    asks.push(ask);
    deps.calls.cue++;
    const answer = await realCue(input);
    ask.answeredAtMs = Math.round(now());
    ask.who = answer?.who ?? null;
    ask.draft = answer?.cue ?? null;
    return answer;
  };

  // The service handles an answer in the promise reactions that follow it, so a zero-delay
  // timer reads the plan from what the coach announced while acting on it.
  const realDecider = deps.makeDecider?.() ?? null;
  const decider: DeciderPort | undefined =
    realDecider === null
      ? undefined
      : {
          warm: () => realDecider.warm(),
          async decide(input) {
            const record: DecisionRecord = {
              turn: coachToGym[input.turns.length] ?? null,
              askedAtMs: Math.round(now()),
              answeredAtMs: null,
              decision: null,
              plan: null,
            };
            decisions.push(record);
            deps.calls.decider++;
            const decision = await realDecider.decide(input);
            if (stopped) return decision;
            record.answeredAtMs = Math.round(now());
            record.decision = decision;
            const turn = record.turn === null ? undefined : turns[record.turn];
            const before = turn?.decidedSpeaker ?? null;
            const askable = !decisions.some((earlier) => earlier.plan === "ask");
            const timer = setTimeout(() => {
              timers.delete(timer);
              record.plan = planOf(before, turn?.decidedSpeaker ?? null, decision, askable);
            }, 0);
            timers.add(timer);
            return decision;
          },
        };

  const deadlineOf = (turn: TurnRecord) =>
    turn.endedAtMs + (turn.replyDelayMs ?? 0) + STEER_GRACE_MS - STT_DELAY_MS;

  function deliver(draft: { id: string; kind: CueDraft["kind"]; text: string }, ask: CueAsk) {
    const receivedAtMs = Math.round(now());
    const follows = ask.coachTurn === null ? null : (coachToGym[ask.coachTurn] ?? null);
    cues.push({
      ...draft,
      followsTurn: follows,
      coachTurn: ask.coachTurn,
      askedAtMs: ask.askedAtMs,
      answeredAtMs: ask.answeredAtMs,
      receivedAtMs,
      ...timeCue(follows === null ? undefined : turns[follows], receivedAtMs),
    });
  }

  function heard(speaker: Speaker, text: string) {
    if (speaker === "unknown") {
      if (feeding !== null) feeding.decidedSpeaker = "unknown";
      return;
    }
    const index = turnOfHeard(
      turns.map((turn) => coachText(turn.heard)),
      text,
    );
    const turn = index === null ? undefined : turns[index];
    if (turn === undefined) cueErrors.push("heard text matched no turn");
    else turn.decidedSpeaker = speaker;
  }

  const sink = {
    send(message: ServerMessage) {
      if (message.type === "heard") {
        if (message.final) heard(message.speaker, message.text);
        return;
      }
      if (message.type !== "cue") return;
      const { id, kind, text } = message.cue;
      const index = askOfCue(asks, { kind, text });
      const ask = index === null ? undefined : asks[index];
      if (ask === undefined) {
        cueErrors.push("cue matched no request");
        return;
      }
      ask.sent = true;
      switch (degrade) {
        case "none":
          deliver({ id, kind, text }, ask);
          return;
        case "no_cues":
          return;
        case "always_restate":
          deliver({ id, kind: "say", text: restatement(scenario) }, ask);
          return;
        case "late_3s": {
          const timer = setTimeout(() => {
            timers.delete(timer);
            deliver({ id, kind, text }, ask);
          }, LATE_DELAY_MS);
          timers.add(timer);
          return;
        }
      }
    },
  };

  const stt = gymStt();
  const service = createLiveService({
    stt: stt.port,
    llm: { cue },
    ...(decider === undefined ? {} : { decider }),
    onDropped(dropped) {
      const index = askOfCue(asks, dropped.draft);
      const ask = index === null ? undefined : asks[index];
      if (ask === undefined) cueErrors.push("dropped cue matched no request");
      else ask.dropped = dropReasonOf(dropped);
    },
    onOutcome(outcome) {
      if (outcome.by !== "no_cue") return;
      const turn = outcome.item === "tap" ? null : (coachToGym[outcome.item] ?? null);
      noCues.push({ atMs: Math.round(now()), turn, why: outcome.why });
    },
    profile: { wearerProfile: async () => wearer },
    briefs: { get: () => brief },
    contacts: { listAll: () => [] },
    wearerName: () => wearer.name,
    newId: () => `${scenario.id}-${++ids}`,
    nowMs: () => Date.now(),
    config: deps.live,
  });
  const { conversationId } = service.start(UID, brief.id, sink);
  const feed = await stt.opened;

  // Every sentence but the last is fed only when recognition kept some of it. The last always
  // is, so the coach sees the turn end, and the next turn starts a new coach turn.
  async function speak(index: number, speaker: Who, text: string, delay: number | null) {
    const sentences = splitSentences(text);
    const spoken = sentences.length === 0 ? [text] : sentences;
    const id = voiceId(speakerCondition, index, speaker, opener);
    const turn: TurnRecord = {
      index,
      speaker,
      text,
      heard: [],
      voiceId: id,
      startedAtMs: Math.round(now()),
      endedAtMs: 0,
      decidedSpeaker: null,
      replyDelayMs: delay,
      shownCueId: null,
      usedCue: false,
    };
    turns.push(turn);
    for (const [position, sentence] of spoken.entries()) {
      const words = sentence.split(/\s+/).length;
      await sleep((words / WORDS_PER_SECOND) * 1000);
      const said = applyNoise(sentence, noiseLevel, noiseRandom);
      const last = position === spoken.length - 1;
      if (said === "" && !last) continue;
      if (said !== "" && coachText(turn.heard) === "") coachToGym.push(index);
      turn.heard.push(said);
      if (last) turn.endedAtMs = Math.round(now());
      feeding = turn;
      feed({ speaker: id, text: said, final: true, turnEnd: last });
      feeding = null;
    }
    return turn;
  }

  async function converse(): Promise<EndReason> {
    const spoken: SpokenTurn[] = [];
    let pending: Promise<{ line: string; ended: boolean }> | null = null;
    let reason: EndReason = "max_turns";
    for (let index = 0; index < MAX_TURNS; index++) {
      if (now() >= WALL_LIMIT_MS) {
        reason = "wall_time";
        break;
      }
      const speaker = index % 2 === 0 ? opener : other(opener);
      if (speaker === "counterpart") {
        const next = await (pending ?? deps.people.counterpart(scenario, spoken));
        pending = null;
        const previous = turns.at(-1);
        if (previous !== undefined) await sleep(previous.endedAtMs + TURN_GAP_MS - now());
        spoken.push({ speaker, text: next.line });
        const turn = await speak(index, speaker, next.line, replyDelayMs(delayRandom));
        if (next.ended) {
          await sleep(deadlineOf(turn) - now());
          return "counterpart_ended";
        }
        continue;
      }
      const asked = turns.at(-1);
      let shown: CueRecord | null = null;
      if (asked !== undefined) {
        await sleep(deadlineOf(asked) - now());
        const since = turns.at(-2)?.endedAtMs ?? 0;
        shown = shownCue(cues, since, deadlineOf(asked));
      }
      const coin = mixedRandom();
      const use = shown !== null && (policy === "follows" || (policy === "mixed" && coin < 0.5));
      const line = await deps.people.wearer(
        scenario,
        spoken,
        use && shown !== null ? { kind: shown.kind, text: shown.text } : null,
      );
      spoken.push({ speaker, text: line });
      pending = deps.people.counterpart(scenario, [...spoken]);
      pending.catch(() => undefined);
      const turn = await speak(index, speaker, line, null);
      turn.shownCueId = policy === "ignores" ? null : (shown?.id ?? null);
      turn.usedCue = use;
    }
    // The coach still answers the last turn, so its cue, if any, reaches the lens first.
    const last = turns.at(-1);
    if (last !== undefined) await sleep(last.endedAtMs + FINAL_SETTLE_MS - now());
    return reason;
  }

  let endReason: EndReason;
  try {
    endReason = await converse();
  } finally {
    service.stop(UID);
    stopped = true;
    service.takeEnded(UID, conversationId);
    for (const timer of timers) clearTimeout(timer);
  }
  return {
    scenarioId: scenario.id,
    policy,
    degrade,
    speakerCondition,
    noiseLevel,
    turns,
    cues,
    endReason,
    wallMs: Math.round(now()),
    asks: asks.map((ask) => ({
      ...ask,
      followsTurn: ask.coachTurn === null ? null : (coachToGym[ask.coachTurn] ?? null),
    })),
    decisions: decisions.map((record) => ({ ...record })),
    noCues,
    cueErrors,
  };
}
