import type { Brief, ServerMessage, Speaker } from "@backchannel/shared";
import { planTurn, type TurnPlan } from "../live/decider";
import { createLiveService, type LiveSink } from "../live/service";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import { DECIDER_NEED_MIN, type DeciderPort, type TurnDecision } from "../ports/decider";
import type { WearerProfile } from "../ports/research";
import type { LiveSegment, SttPort } from "../ports/stt";
import type {
  ConversationRecord,
  CueRecord,
  DecisionRecord,
  Degrade,
  NoCueRecord,
  RunDeps,
  TurnRecord,
} from "./run";
import { askOfCue, type CueAsk, dropReasonOf, timeCue, turnOfHeard } from "./tracking";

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

const LATE_DELAY_MS = 3_000;
const UID = "gym";

// What the gym knows while a conversation plays: the turns as spoken, the cues as the lens got
// them, and how each coach turn maps to a gym turn. A gym turn split in two pieces is two coach
// turns.
export type Tracked = {
  turns: TurnRecord[];
  cues: CueRecord[];
  asks: CueAsk[];
  noCues: NoCueRecord[];
  cueErrors: string[];
  coachToGym: number[];
  // The coach's text of each of its turns, to place a heard message that decides one.
  coachTexts: string[];
  // The turn whose segment is being fed, which an undecided final heard message is about.
  feeding: TurnRecord | null;
  // The newest turn of the other person that a piece of their speech has finished.
  newestTheirs: number | null;
};

export function newTracked(): Tracked {
  return {
    turns: [],
    cues: [],
    asks: [],
    noCues: [],
    cueErrors: [],
    coachToGym: [],
    coachTexts: [],
    feeding: null,
    newestTheirs: null,
  };
}

export type SinkOptions = {
  degrade: Degrade;
  // The line always_restate puts on the lens in place of each cue.
  restatement: string;
  // The answers the brief prepared. A cue with one of these texts and no request that wrote it
  // is a prepared answer, sent without a cue-model call.
  prepared: readonly string[];
  now(): number;
  later(run: () => void, ms: number): void;
};

type Origin = { ask: CueAsk } | { prepared: true };

// The lens as the gym watches it. A cue belongs to the turn its request was about; a prepared
// answer, which no request wrote, to the newest turn of theirs that had finished when it came.
export function trackingSink(tracked: Tracked, options: SinkOptions): LiveSink {
  const { turns, cues, asks } = tracked;

  function deliver(draft: { id: string; kind: CueDraft["kind"]; text: string }, origin: Origin) {
    const receivedAtMs = Math.round(options.now());
    const common = { ...draft, receivedAtMs };
    if ("prepared" in origin) {
      const follows = tracked.newestTheirs;
      cues.push({
        ...common,
        followsTurn: follows,
        coachTurn: null,
        askedAtMs: null,
        answeredAtMs: null,
        prepared: true,
        ...timeCue(follows === null ? undefined : turns[follows], receivedAtMs),
      });
      return;
    }
    const { ask } = origin;
    const follows = ask.coachTurn === null ? null : (tracked.coachToGym[ask.coachTurn] ?? null);
    cues.push({
      ...common,
      followsTurn: follows,
      coachTurn: ask.coachTurn,
      askedAtMs: ask.askedAtMs,
      answeredAtMs: ask.answeredAtMs,
      prepared: false,
      ...timeCue(follows === null ? undefined : turns[follows], receivedAtMs),
    });
  }

  function heard(speaker: Speaker, text: string) {
    if (speaker === "unknown") {
      if (tracked.feeding !== null) tracked.feeding.decidedSpeaker = "unknown";
      return;
    }
    const coach = turnOfHeard(tracked.coachTexts, text);
    const index = coach === null ? undefined : tracked.coachToGym[coach];
    const turn = index === undefined ? undefined : turns[index];
    if (turn === undefined) tracked.cueErrors.push("heard text matched no turn");
    else turn.decidedSpeaker = speaker;
  }

  return {
    send(message: ServerMessage) {
      if (message.type === "heard") {
        if (message.final) heard(message.speaker, message.text);
        return;
      }
      if (message.type !== "cue") return;
      const { id, kind, text } = message.cue;
      const index = askOfCue(asks, { kind, text });
      const ask = index === null ? undefined : asks[index];
      let origin: Origin;
      if (ask !== undefined) {
        ask.sent = true;
        origin = { ask };
      } else if (options.prepared.includes(text)) {
        origin = { prepared: true };
      } else {
        tracked.cueErrors.push("cue matched no request");
        return;
      }
      switch (options.degrade) {
        case "none":
          deliver({ id, kind, text }, origin);
          return;
        case "no_cues":
          return;
        case "always_restate":
          deliver({ id, kind: "say", text: options.restatement }, origin);
          return;
        case "late_3s":
          options.later(() => deliver({ id, kind, text }, origin), LATE_DELAY_MS);
          return;
      }
    },
  };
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

export type CoachSetup = {
  deps: Pick<RunDeps, "makeCue" | "makeDecider" | "live" | "calls">;
  scenarioId: string;
  brief: Brief;
  wearer: WearerProfile;
  degrade: Degrade;
  restatement: string;
  // Milliseconds since the conversation started.
  now(): number;
};

export type Coach = {
  turns: TurnRecord[];
  cues: CueRecord[];
  open(
    turn: Pick<TurnRecord, "index" | "speaker" | "text" | "voiceId" | "replyDelayMs">,
  ): TurnRecord;
  // One final segment. pieceEnd ends the turn as the recogniser would; last says the gym turn
  // is over, which is the same unless the turn is split.
  hear(turn: TurnRecord, said: string, pieceEnd: boolean, last: boolean): void;
  finish(): Pick<
    ConversationRecord,
    "turns" | "cues" | "asks" | "decisions" | "noCues" | "cueErrors"
  >;
};

// The real live coach, with the gym's cue model and decider wrapped to record every request
// and answer, and a sink that records what reached the lens.
export async function startCoach(setup: CoachSetup): Promise<Coach> {
  const { deps, brief, wearer, now } = setup;
  const tracked = newTracked();
  const { turns, cues, asks, noCues, cueErrors, coachToGym, coachTexts } = tracked;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const decisions: DecisionRecord[] = [];
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  let pieceOpen = false;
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
          match: (input) => realDecider.match(input),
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
            later(() => {
              record.plan = planOf(before, turn?.decidedSpeaker ?? null, decision, askable);
            }, 0);
            return decision;
          },
        };

  const sink = trackingSink(tracked, {
    degrade: setup.degrade,
    restatement: setup.restatement,
    prepared: (brief.ifAsked ?? []).map((item) => item.answer),
    now,
    later,
  });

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
    newId: () => `${setup.scenarioId}-${++ids}`,
    nowMs: () => Date.now(),
    config: deps.live,
  });
  const { conversationId } = service.start(UID, brief.id, sink);
  const feed = await stt.opened;

  return {
    turns,
    cues,
    open(spec) {
      const turn: TurnRecord = {
        ...spec,
        heard: [],
        startedAtMs: Math.round(now()),
        endedAtMs: 0,
        decidedSpeaker: null,
        shownCueId: null,
        usedCue: false,
      };
      turns.push(turn);
      return turn;
    },
    hear(turn, said, pieceEnd, last) {
      if (said !== "") {
        if (!pieceOpen) {
          coachToGym.push(turn.index);
          coachTexts.push("");
          pieceOpen = true;
        }
        const text = coachTexts.at(-1) ?? "";
        coachTexts[coachTexts.length - 1] = text === "" ? said.trim() : `${text} ${said.trim()}`;
      }
      turn.heard.push(said);
      if (last) turn.endedAtMs = Math.round(now());
      if (pieceEnd) {
        pieceOpen = false;
        if (turn.speaker === "counterpart") tracked.newestTheirs = turn.index;
      }
      tracked.feeding = turn;
      feed({ speaker: turn.voiceId, text: said, final: true, turnEnd: pieceEnd });
      tracked.feeding = null;
    },
    finish() {
      service.stop(UID);
      stopped = true;
      service.takeEnded(UID, conversationId);
      for (const timer of timers) clearTimeout(timer);
      // A cue on the first piece of a split turn reached the lens before the turn ended, so
      // every cue is timed once the turns are complete.
      const timed = cues.map((record) => ({
        ...record,
        ...timeCue(
          record.followsTurn === null ? undefined : turns[record.followsTurn],
          record.receivedAtMs,
        ),
      }));
      return {
        turns,
        cues: timed,
        asks: asks.map((ask) => ({
          ...ask,
          followsTurn: ask.coachTurn === null ? null : (coachToGym[ask.coachTurn] ?? null),
        })),
        decisions: decisions.map((record) => ({ ...record })),
        noCues,
        cueErrors,
      };
    },
  };
}
