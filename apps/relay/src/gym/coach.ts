import type { Brief, ServerMessage, Speaker } from "@backchannel/shared";
import { createLiveService, type LiveSink } from "../live/service";
import type { CueAnswer, CueDraft, CueInput } from "../ports/cue";
import type { DeciderPort, QuestionMatch } from "../ports/decider";
import { createKeptAliveFetch, type Fetch } from "../ports/fetch";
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

function bestMatch(match: QuestionMatch | null): DecisionRecord["match"] {
  if (match === null) return null;
  const probability = Math.max(0, ...match.probabilities);
  return {
    index: match.probabilities.indexOf(probability),
    probability,
    none: match.noneProbability ?? null,
  };
}

// The brief's opener as the lens shows it before the wearer has spoken.
export function openerDraft(brief: Pick<Brief, "opener">): CueDraft {
  return { kind: "say", text: brief.opener };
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
  // The brief's opener as the line the lens held for a turn of theirs that no cue reached before
  // the wearer first spoke, at byMs. The lens shows what it is thinking about until the coach
  // ends the wait, so the opener was back on it only if a no_cue for the turn came by then. Null
  // otherwise, when the brief has no opener, and when the coach told the lens the turn was the
  // wearer's, which takes the opener off it.
  opener(turn: TurnRecord, byMs: number): CueRecord | null;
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
  const decisions: Array<{ coachTurn: number; record: DecisionRecord }> = [];
  // The decision asked about each coach turn, which the plan for that turn fills in.
  const decisionOf = new Map<number, DecisionRecord>();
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

  // As the relay builds it: connections the cue model's requests keep, one set per conversation,
  // as each relay serves one wearer, which the live service opens when the conversation starts.
  // Only a cue request counts as failed: the GET that opens a connection gets a 404 by design.
  const keptAlive = createKeptAliveFetch();
  const countingFetch: Fetch = async (input, init) => {
    const asksForCue = init?.method === "POST";
    const response = await keptAlive(input, init).catch((error: unknown) => {
      if (asksForCue) cueErrors.push("no response");
      throw error;
    });
    if (asksForCue && !response.ok) cueErrors.push(`HTTP ${response.status}`);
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
    const answer = await realCue.cue(input);
    ask.answeredAtMs = Math.round(now());
    ask.who = answer?.who ?? null;
    ask.draft = answer?.cue ?? null;
    return answer;
  };

  const realDecider = deps.makeDecider?.() ?? null;
  const decider: DeciderPort | undefined =
    realDecider === null
      ? undefined
      : {
          warm: () => realDecider.warm(),
          async match(input) {
            const record = decisionOf.get(input.turns.length);
            const match = await realDecider.match(input);
            if (record !== undefined && !stopped) record.match = bestMatch(match);
            return match;
          },
          async decide(input) {
            const coachTurn = input.turns.length;
            const record: DecisionRecord = {
              turn: coachToGym[coachTurn] ?? null,
              askedAtMs: Math.round(now()),
              answeredAtMs: null,
              decision: null,
              plan: null,
            };
            decisions.push({ coachTurn, record });
            decisionOf.set(coachTurn, record);
            deps.calls.decider++;
            const decision = await realDecider.decide(input);
            if (stopped) return decision;
            record.answeredAtMs = Math.round(now());
            record.decision = decision;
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
    llm: { cue, warmCue: realCue.warmCue },
    ...(decider === undefined ? {} : { decider }),
    onDropped(dropped) {
      const index = askOfCue(asks, dropped.draft);
      const ask = index === null ? undefined : asks[index];
      if (ask === undefined) cueErrors.push("dropped cue matched no request");
      else ask.dropped = dropReasonOf(dropped);
    },
    onPlan(turn, plan) {
      const record = decisionOf.get(turn);
      if (record === undefined) cueErrors.push("plan matched no decision");
      else record.plan = plan.type;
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
    opener(turn, byMs) {
      if (brief.opener === "" || turn.decidedSpeaker === "me") return null;
      const waitEnded = noCues.some(
        (ended) => ended.turn === turn.index && ended.atMs >= turn.endedAtMs && ended.atMs <= byMs,
      );
      if (!waitEnded) return null;
      const record: CueRecord = {
        id: `${setup.scenarioId}-opener-${turn.index + 1}`,
        ...openerDraft(brief),
        followsTurn: turn.index,
        coachTurn: null,
        askedAtMs: null,
        answeredAtMs: null,
        receivedAtMs: turn.endedAtMs,
        prepared: false,
        opener: true,
        ...timeCue(turn, turn.endedAtMs),
      };
      // The opener was on the lens before any cue that came too late for the turn.
      const later = cues.findIndex((cue) => cue.receivedAtMs > record.receivedAtMs);
      cues.splice(later === -1 ? cues.length : later, 0, record);
      return record;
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
        decisions: decisions.map(({ coachTurn, record }) => ({
          ...record,
          turn: record.turn ?? coachToGym[coachTurn] ?? null,
        })),
        noCues,
        cueErrors,
      };
    },
  };
}
