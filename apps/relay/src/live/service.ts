import type {
  Brief,
  ContactDossier,
  ServerMessage,
  Speaker,
  SpeakerRole,
} from "@backchannel/shared";
import type { LiveConfig } from "../config";
import type { CueAnswer, CueDraft, CueTrigger } from "../ports/cue";
import type { DeciderPort, Side, TurnDecision, TurnKind } from "../ports/decider";
import type { LlmPort } from "../ports/llm";
import type { ProfilePort, WearerProfile } from "../ports/research";
import type { LiveSegment, LiveStream, SttPort } from "../ports/stt";
import {
  type Decision,
  decideAfterModel,
  decideBeforeModel,
  learn,
  NO_VOTES,
  type Signal,
  trustedSide,
  type VoiceVotes,
} from "./attribution";
import {
  addFinal,
  type Conversation,
  endedTurns,
  liveHints,
  type TurnFacts,
  turnSoFar,
} from "./conversation";
import { type CueEvent, type CueState, type DroppedCue, IDLE, stepCue } from "./cues";
import { deciderInput, planTurn, sidesByOrder, type TurnPlan } from "./decider";
import {
  afterFinal,
  countRoles,
  EMPTY_ROLE_LOG,
  logFrame,
  majorityRole,
  NO_ROLES,
  type RoleCounts,
  type RoleLog,
  segmentRole,
} from "./roles";

export type LiveSink = { send(message: ServerMessage): void };

export type Dropped = DroppedCue | { reason: "not_them"; draft: CueDraft };

export type LiveDeps = {
  stt: SttPort;
  llm: Pick<LlmPort, "cue">;
  profile: Pick<ProfilePort, "wearerProfile">;
  briefs: { get(uid: string, briefId: string): Brief | null };
  contacts: { listAll(uid: string): ContactDossier[] };
  wearerName(uid: string): string | null;
  newId(): string;
  nowMs(): number;
  config: LiveConfig;
  // Absent, the cue model decides who spoke each turn and whether it gets a cue.
  decider?: DeciderPort;
  // Hears every cue the model wrote that was not sent, with its text, for evals. The relay
  // leaves it unset, so what was said never reaches its logs.
  onDropped?(dropped: Dropped): void;
};

export type LiveService = {
  start(
    uid: string,
    briefId: string | null,
    sink: LiveSink,
  ): { conversationId: string; resumed: boolean };
  // role is the Even app's guess at who is speaking in this frame.
  write(uid: string, pcm: Uint8Array, role: SpeakerRole): void;
  stop(uid: string): string | null;
  detach(uid: string, sink: LiveSink): void;
  // False when the wearer has no conversation to ask about.
  requestCue(uid: string): boolean;
  takeEnded(uid: string, conversationId: string): Conversation | null;
};

export const ENDED_KEEP_MS = 10 * 60_000;
// The profile is usually cached by the brief; a cold Notion read takes about a second.
export const HINT_WAIT_MS = 1_500;
// 1.5 seconds of 16 kHz, 16-bit, mono PCM with room to spare.
const OPENING_BUFFER_BYTES = 128 * 1024;

type Timer = ReturnType<typeof setTimeout>;

type Frame = { pcm: Uint8Array; role: SpeakerRole };

// failures counts errors since the stream last produced a segment, so a stream that recovered
// may be reopened again later. While the wearer's profile loads, audio waits in memory, so the
// stream opens with the profile's names as hints. roles follows the stream's own clock.
type SttState =
  | { kind: "opening"; buffered: Frame[]; bytes: number; timer: Timer }
  | { kind: "open"; stream: LiveStream; failures: number; roles: RoleLog }
  | { kind: "stopped" };

type Entry = {
  conversation: Conversation;
  sink: LiveSink | null;
  hints: string[];
  stt: SttState;
  maxTimer: Timer;
  graceTimer: Timer | null;
  cue: CueState;
  themVersion: number;
  debounceTimer: Timer | null;
  gapTimer: Timer | null;
  // Frames per role over the whole conversation, logged when it ends.
  roleCounts: RoleCounts;
  // One per turn of the conversation, in the same order.
  facts: TurnFacts[];
  voices: VoiceVotes;
  // The turn whose speaker the running cue request decides, and every turn a request after
  // a turn ended was asked to decide.
  judging: number | null;
  asked: Set<number>;
  // Turns the decider is deciding now, and what it answered about each turn it decided.
  deciding: Set<number>;
  guesses: Map<number, Side>;
  kinds: Map<number, TurnKind>;
  // Turns of theirs whose line is a recovery.
  recover: Set<number>;
  tally: Tally;
};

// What happened over a conversation, logged when it ends. Counts only, never text.
type Tally = {
  decidedBy: Record<Signal, number>;
  sent: number;
  empty: number;
  noCue: number;
  // Repeats of an earlier cue, repeats of the wearer's own words, stale, and not theirs.
  dropped: { cue: number; said: number; stale: number; not_them: number };
  retried: number;
  planned: Record<TurnPlan["type"], number>;
  recover: number;
  undecided: number;
};

const EMPTY_TALLY: Tally = {
  decidedBy: { role: 0, echo: 0, model: 0, voice: 0, decider: 0, order: 0 },
  sent: 0,
  empty: 0,
  noCue: 0,
  dropped: { cue: 0, said: 0, stale: 0, not_them: 0 },
  retried: 0,
  planned: { wearer: 0, line: 0, quiet: 0, fallback: 0 },
  recover: 0,
  undecided: 0,
};

function describeDecider({ decidedBy, planned, recover, undecided }: Tally): string {
  return [
    `; decider: wearer ${planned.wearer}, line ${planned.line} (recover ${recover}), quiet ${planned.quiet}, fallback ${planned.fallback}`,
    `(no decision ${undecided}); turns decided by the decider ${decidedBy.decider}, by order at the end ${decidedBy.order}`,
  ].join(" ");
}

function describeEnd(
  conversation: Conversation,
  tally: Tally,
  roles: RoleCounts,
  withDecider: boolean,
): string {
  const said = (speaker: Speaker) =>
    conversation.turns.filter((turn) => turn.speaker === speaker).length;
  const { decidedBy, dropped } = tally;
  return [
    `${conversation.turns.length} turns (me ${said("me")}, them ${said("them")}, unknown ${said("unknown")};`,
    `decided by role ${decidedBy.role}, echo ${decidedBy.echo}, model ${decidedBy.model}, voice ${decidedBy.voice}),`,
    `cues sent ${tally.sent}, none from the model ${tally.empty}, no_cue sent ${tally.noCue},`,
    `dropped as repeats of a cue ${dropped.cue}, of the wearer's words ${dropped.said}, as stale ${dropped.stale}, as not theirs ${dropped.not_them},`,
    `retried ${tally.retried};`,
    `audio roles self ${roles.self}, other ${roles.other}, unknown ${roles.unknown}${withDecider ? describeDecider(tally) : ""}`,
  ].join(" ");
}

function describeDecision(
  decision: TurnDecision | null,
  voice: Side | null,
  plan: TurnPlan,
  ms: number,
): string {
  const read =
    decision === null
      ? "no decision"
      : `${decision.speaker} ${decision.speakerProbability.toFixed(2)}, ${decision.kind}, need ${decision.needsLine.toFixed(2)}, against ${decision.turnedAgainst.toFixed(2)}`;
  return `[relay] live decider ${read}, voice ${voice ?? "unsure"}: ${plan.type} in ${ms} ms`;
}

function dropKey(dropped: Dropped): keyof Tally["dropped"] {
  return dropped.reason === "repeat" ? dropped.of.from : dropped.reason;
}

type EndReason = "stopped" | "max length" | "detached" | "replaced";

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause;
}

export function createLiveService(deps: LiveDeps): LiveService {
  const { config, decider } = deps;
  const active = new Map<string, Entry>();
  const ended = new Map<string, { conversation: Conversation; timer: Timer }>();

  const isActive = (entry: Entry) => active.get(entry.conversation.uid) === entry;

  function openStream(entry: Entry, failures: number): void {
    const isCurrent = () =>
      isActive(entry) && entry.stt.kind === "open" && entry.stt.stream === stream;
    const stream = deps.stt.openLive({
      hints: entry.hints,
      onSegment: (segment) => {
        if (isCurrent()) receive(entry, segment);
      },
      onError: (error) => {
        if (isCurrent()) sttFailed(entry, error);
      },
    });
    entry.stt = { kind: "open", stream, failures, roles: EMPTY_ROLE_LOG };
  }

  function send(entry: Entry, { pcm, role }: Frame): void {
    if (entry.stt.kind !== "open") return;
    entry.stt.stream.write(pcm);
    entry.stt.roles = logFrame(entry.stt.roles, role, pcm.byteLength);
  }

  function sttFailed(entry: Entry, error: Error): void {
    if (entry.stt.kind !== "open") return;
    if (entry.stt.failures === 0) {
      console.warn(`[relay] live speech recognition failed, reopening: ${error.message}`);
      openStream(entry, 1);
      return;
    }
    console.warn(`[relay] live speech recognition stopped: ${error.message}`);
    entry.stt = { kind: "stopped" };
    entry.sink?.send({
      type: "error",
      code: "upstream_failed",
      message: "Speech recognition stopped",
    });
  }

  function receive(entry: Entry, segment: LiveSegment): void {
    const { conversation } = entry;
    const atMs = deps.nowMs();
    const span = segment.span ?? null;
    const text = segment.text.trim();
    let role: SpeakerRole = "unknown";
    if (entry.stt.kind === "open") {
      entry.stt.failures = 0;
      role = segmentRole(entry.stt.roles, span);
      if (segment.final && text !== "") entry.stt.roles = afterFinal(entry.stt.roles, span);
    }
    conversation.lastActivityMs = atMs;
    const voice = segment.speaker;
    if (text !== "") {
      entry.sink?.send({
        type: "heard",
        speaker: "unknown",
        text: turnSoFar(conversation.turns, entry.facts, conversation.turnOpen, voice, text),
        final: segment.final,
      });
    }
    if (!segment.final) return;
    const next = addFinal(
      conversation.turns,
      entry.facts,
      conversation.turnOpen,
      { voice, role, text, turnEnd: segment.turnEnd },
      atMs,
    );
    conversation.turns = next.turns;
    conversation.turnOpen = next.turnOpen;
    entry.facts = next.facts;
    for (const index of next.ended) turnEnded(entry, index);
  }

  // Lines the lens has shown the wearer, which the wearer may read aloud.
  function shownLines(entry: Entry): string[] {
    const { brief, cues } = entry.conversation;
    return [
      ...(brief === null ? [] : [brief.opener, brief.ask].filter((line) => line !== "")),
      ...cues.map(({ cue }) => cue.text),
    ];
  }

  // A turn decided now goes to the lens again with its speaker. A wearer turn asks for
  // nothing. Any other turn goes to the decider when there is one, else asks for a cue, and an
  // undecided one is decided by that request.
  function turnEnded(entry: Entry, index: number): void {
    const turn = entry.conversation.turns[index];
    const facts = entry.facts[index];
    if (turn === undefined || facts === undefined) return;
    const decision = decideBeforeModel(
      { text: turn.text, role: majorityRole(facts.roles), voice: facts.voice },
      shownLines(entry),
      entry.voices,
    );
    if (decision !== null) settle(entry, index, decision, true);
    if (decision?.speaker === "me") return;
    if (decider !== undefined) {
      askDecider(entry, decider, index);
      return;
    }
    askForCue(entry, facts.voice);
  }

  // A turn on a voice trusted as the wearer's still asks the model, but does not make a cue
  // for the other person's last turn stale.
  function askForCue(entry: Entry, voice: number | null): void {
    if (trustedSide(entry.voices, voice) !== "me") entry.themVersion++;
    themSpoke(entry);
  }

  function askDecider(entry: Entry, port: DeciderPort, index: number): void {
    const startedMs = deps.nowMs();
    entry.deciding.add(index);
    port
      .decide(deciderInput(entry.conversation, index, shownLines(entry)))
      .catch((cause: unknown): TurnDecision | null => {
        console.warn(
          `[relay] live decider failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
        );
        return null;
      })
      .then((decision) => {
        entry.deciding.delete(index);
        if (isActive(entry)) decided(entry, index, decision, deps.nowMs() - startedMs);
      });
  }

  // Only a turn of theirs that needs a line asks the cue model, and only that makes a cue for
  // their earlier turn stale; a quiet turn leaves a cue in flight to land.
  function decided(entry: Entry, index: number, decision: TurnDecision | null, ms: number): void {
    const turn = entry.conversation.turns[index];
    if (turn === undefined) return;
    if (decision !== null) {
      entry.guesses.set(index, decision.speaker);
      entry.kinds.set(index, decision.kind);
    } else {
      entry.tally.undecided += 1;
    }
    const voice = trustedSide(entry.voices, entry.facts[index]?.voice ?? null);
    const plan = planTurn(turn.speaker === "unknown" ? null : turn.speaker, voice, decision);
    entry.tally.planned[plan.type] += 1;
    console.log(describeDecision(decision, voice, plan, ms));
    switch (plan.type) {
      case "wearer":
        settle(entry, index, { speaker: "me", by: "decider" }, true);
        return;
      case "quiet":
        settle(entry, index, { speaker: "them", by: "decider" }, true);
        noCue(entry, false);
        return;
      case "line":
        if (plan.risk) {
          entry.recover.add(index);
          entry.tally.recover += 1;
        }
        settle(entry, index, { speaker: "them", by: "decider" }, true);
        entry.themVersion++;
        dispatch(entry, { type: "trigger", trigger: "them_spoke" });
        return;
      case "fallback":
        askForCue(entry, entry.facts[index]?.voice ?? null);
        return;
    }
  }

  function settle(entry: Entry, index: number, decision: Decision, announce: boolean): void {
    const { conversation } = entry;
    const turn = conversation.turns[index];
    const facts = entry.facts[index];
    if (turn === undefined || facts === undefined || turn.speaker !== "unknown") return;
    conversation.turns = conversation.turns.map((other, at) =>
      at === index ? { ...turn, speaker: decision.speaker } : other,
    );
    entry.tally.decidedBy[decision.by] += 1;
    entry.voices = learn(entry.voices, facts.voice, decision);
    if (announce) {
      entry.sink?.send({ type: "heard", speaker: decision.speaker, text: turn.text, final: true });
    }
    if (decision.by !== "voice") settleByVoice(entry, false);
  }

  // Turns no cue request will ask about take their voice id's side once it is trusted. They
  // are not shown again, since a newer line is already on the lens. Until the conversation
  // ends, the newest finished turn is left for the model.
  function settleByVoice(entry: Entry, all: boolean): void {
    const ended = endedTurns(entry.conversation);
    const last = all ? ended : ended - 1;
    for (let index = 0; index < last; index++) {
      if ((index === entry.judging || entry.deciding.has(index)) && !all) continue;
      if (entry.conversation.turns[index]?.speaker !== "unknown") continue;
      const decision = decideAfterModel(null, entry.facts[index]?.voice ?? null, entry.voices);
      if (decision !== null) settle(entry, index, decision, false);
    }
  }

  // A turn split across several segments ends once, after the last of them.
  function themSpoke(entry: Entry): void {
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      dispatch(entry, { type: "trigger", trigger: "them_spoke" });
    }, config.cueDebounceMs);
  }

  // The run's end when it sent no cue and started no other run, and null otherwise.
  function dispatch(entry: Entry, event: CueEvent): { requested: boolean } | null {
    if (!isActive(entry)) return null;
    const last = entry.conversation.cues.at(-1);
    const step = stepCue(entry.cue, event, {
      nowMs: deps.nowMs(),
      themVersion: entry.themVersion,
      lastCueAtMs: last?.atMs ?? null,
      earlier: [
        ...entry.conversation.cues.map(({ cue }) => ({ from: "cue" as const, text: cue.text })),
        ...entry.conversation.turns.flatMap((turn) =>
          turn.speaker === "me" ? [{ from: "said" as const, text: turn.text }] : [],
        ),
      ],
      minGapMs: config.cueMinGapMs,
    });
    entry.cue = step.state;
    let nothing: { requested: boolean } | null = null;
    for (const effect of step.effects) {
      switch (effect.type) {
        case "generate":
          if (effect.avoid.length > 0) entry.tally.retried += 1;
          generateCue(entry, effect.trigger, effect.avoid);
          break;
        case "wait":
          waitForGap(entry, effect.untilMs);
          break;
        case "cancel_wait":
          cancelWait(entry);
          break;
        case "send":
          sendCue(entry, effect.draft);
          break;
        case "drop":
          drop(entry, effect.dropped);
          break;
        case "nothing":
          nothing = { requested: effect.requested };
          break;
      }
    }
    return nothing;
  }

  // The lens shows ANALYZING... until a turn's cue arrives, so it is told when none will. A tap
  // is always answered. A turn of theirs is not while a run, a debounced request, or a decision
  // that could still cue the newest turn is pending.
  function noCue(entry: Entry, requested: boolean): void {
    const pending =
      entry.cue.kind !== "idle" || entry.debounceTimer !== null || entry.deciding.size > 0;
    if (pending && !requested) return;
    entry.tally.noCue += 1;
    entry.sink?.send({ type: "no_cue" });
  }

  function drop(entry: Entry, dropped: Dropped): void {
    entry.tally.dropped[dropKey(dropped)] += 1;
    deps.onDropped?.(dropped);
  }

  function waitForGap(entry: Entry, untilMs: number): void {
    cancelWait(entry);
    entry.gapTimer = setTimeout(
      () => {
        entry.gapTimer = null;
        dispatch(entry, { type: "gap_ended" });
      },
      Math.max(0, untilMs - deps.nowMs()),
    );
  }

  function cancelWait(entry: Entry): void {
    if (entry.gapTimer !== null) clearTimeout(entry.gapTimer);
    entry.gapTimer = null;
  }

  // The request is about the newest finished turn, and decides its speaker if nothing has.
  // With a decider it is about the newest turn that may be the other person's and is not
  // still being decided, and when the decider read that turn, the model only writes the line.
  // A cue for the other person's turn is only sent when that turn is theirs.
  function generateCue(entry: Entry, trigger: CueTrigger, avoid: readonly string[]): void {
    const { conversation } = entry;
    const startedMs = deps.nowMs();
    const ended = endedTurns(conversation);
    const target =
      decider === undefined ? (ended > 0 ? ended - 1 : null) : lineTarget(entry, ended);
    entry.judging =
      target !== null && conversation.turns[target]?.speaker === "unknown" ? target : null;
    const kind = target === null || entry.judging !== null ? undefined : entry.kinds.get(target);
    if (entry.judging !== null && trigger === "them_spoke") entry.asked.add(entry.judging);
    settleByVoice(entry, false);
    deps.llm
      .cue({
        goal: conversation.brief?.goal ?? "",
        wearer: conversation.wearer,
        brief: conversation.brief,
        turns: conversation.turns
          .slice(0, target === null ? ended : target + 1)
          .map(({ speaker, text }, index) => ({
            speaker,
            text,
            voice: entry.facts[index]?.voice ?? null,
          })),
        cues: conversation.cues.map(({ cue }) => ({ kind: cue.kind, text: cue.text })),
        avoid: [...avoid],
        voiceSays:
          target === null ? null : trustedSide(entry.voices, entry.facts[target]?.voice ?? null),
        trigger,
        ...(kind === undefined ? {} : { kind }),
      })
      .catch((cause: unknown): CueAnswer | null => {
        console.warn(
          `[relay] live cue failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
        );
        return null;
      })
      .then((answer) => {
        console.log(
          `[relay] live cue (${trigger}) ${answer?.cue?.kind ?? "none"} in ${deps.nowMs() - startedMs} ms`,
        );
        if (!isActive(entry)) return;
        const judged = entry.judging;
        entry.judging = null;
        if (judged !== null) {
          const decision = decideAfterModel(
            answer?.who ?? null,
            entry.facts[judged]?.voice ?? null,
            entry.voices,
          );
          if (decision !== null) settle(entry, judged, decision, true);
        }
        const draft = usableDraft(entry, trigger, target, answer);
        const nothing = dispatch(entry, { type: "finished", draft });
        askAboutNewest(entry);
        // The lens waits on the newest finished turn, and a decided wearer's line already ended
        // that wait. A newer turn of theirs that waited on this run is told now.
        const newest = conversation.turns[endedTurns(conversation) - 1];
        const wearers = newest?.speaker === "me";
        if (nothing !== null && (nothing.requested || !wearers)) noCue(entry, nothing.requested);
      });
  }

  function lineTarget(entry: Entry, ended: number): number | null {
    for (let index = ended - 1; index >= 0; index--) {
      if (entry.deciding.has(index) || entry.conversation.turns[index]?.speaker === "me") continue;
      return index;
    }
    return null;
  }

  // A turn that ended while the wearer's request ran, and that request left undecided, still
  // gets its own request once, so it can be shown as theirs and get its own cue.
  function askAboutNewest(entry: Entry): void {
    if (!isActive(entry) || entry.cue.kind !== "idle") return;
    const newest = endedTurns(entry.conversation) - 1;
    if (newest < 0 || entry.asked.has(newest) || entry.deciding.has(newest)) return;
    if (entry.conversation.turns[newest]?.speaker !== "unknown") return;
    themSpoke(entry);
  }

  function usableDraft(
    entry: Entry,
    trigger: CueTrigger,
    target: number | null,
    answer: CueAnswer | null,
  ): CueDraft | null {
    const draft = answer?.cue ?? null;
    if (draft === null) {
      entry.tally.empty += 1;
      return null;
    }
    const theirs = target !== null && entry.conversation.turns[target]?.speaker === "them";
    const recover = target !== null && entry.recover.has(target);
    if (trigger === "requested" || theirs) return recover ? { ...draft, risk: true } : draft;
    drop(entry, { reason: "not_them", draft });
    return null;
  }

  function sendCue(entry: Entry, draft: CueDraft): void {
    const cue = {
      id: deps.newId(),
      kind: draft.kind,
      text: draft.text,
      ...(draft.risk === true ? { risk: true } : {}),
    };
    entry.conversation.cues.push({ cue, atMs: deps.nowMs() });
    entry.tally.sent += 1;
    entry.sink?.send({ type: "cue", cue });
  }

  function end(entry: Entry, reason: EndReason): void {
    if (!isActive(entry)) return;
    const { conversation } = entry;
    active.delete(conversation.uid);
    clearTimeout(entry.maxTimer);
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    cancelWait(entry);
    settleAtEnd(entry);
    if (entry.stt.kind === "open") void entry.stt.stream.close();
    if (entry.stt.kind === "opening") clearTimeout(entry.stt.timer);
    entry.stt = { kind: "stopped" };
    conversation.state = "ended";
    const timer = setTimeout(() => ended.delete(conversation.id), ENDED_KEEP_MS);
    ended.set(conversation.id, { conversation, timer });
    // The session debriefs on this message, so the conversation must be ready to take.
    if (reason === "max length") {
      entry.sink?.send({ type: "live_state", state: "ended", conversationId: conversation.id });
    }
    const seconds = Math.round((deps.nowMs() - conversation.startedAtMs) / 1000);
    console.log(
      `[relay] live conversation ended (${reason}) after ${seconds} s: ${describeEnd(conversation, entry.tally, entry.roleCounts, decider !== undefined)}`,
    );
  }

  // With a decider no turn reaches the debrief undecided: the decider's best guess for a turn
  // it was unsure of comes first, then the voice map, then the order of turns. Without one,
  // only the voice map decides what is left, as before the decider existed.
  function settleAtEnd(entry: Entry): void {
    if (decider !== undefined) {
      for (const [index, speaker] of entry.guesses) {
        if (entry.conversation.turns[index]?.speaker !== "unknown") continue;
        settle(entry, index, { speaker, by: "decider" }, false);
      }
    }
    settleByVoice(entry, true);
    if (decider === undefined) return;
    const sides = sidesByOrder(entry.conversation.turns.map((turn) => turn.speaker));
    sides.forEach((speaker, index) => {
      if (entry.conversation.turns[index]?.speaker === "unknown") {
        settle(entry, index, { speaker, by: "order" }, false);
      }
    });
  }

  function attach(entry: Entry, sink: LiveSink): void {
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    entry.graceTimer = null;
    entry.sink = sink;
  }

  function openWithHints(entry: Entry, wearer: WearerProfile | null): void {
    if (!isActive(entry) || entry.stt.kind !== "opening") return;
    const { conversation } = entry;
    const { buffered, timer } = entry.stt;
    clearTimeout(timer);
    entry.hints = liveHints(
      conversation.brief,
      wearer,
      deps.wearerName(conversation.uid),
      deps.contacts.listAll(conversation.uid),
    );
    openStream(entry, 0);
    for (const frame of buffered) send(entry, frame);
    console.log(`[relay] live speech recognition opened with ${entry.hints.length} hints`);
  }

  function create(uid: string, briefId: string | null, sink: LiveSink, nowMs: number): Entry {
    const brief = briefId === null ? null : deps.briefs.get(uid, briefId);
    const conversation: Conversation = {
      id: deps.newId(),
      uid,
      briefId,
      brief,
      wearer: null,
      startedAtMs: nowMs,
      lastActivityMs: nowMs,
      turns: [],
      turnOpen: false,
      cues: [],
      state: "listening",
    };
    const entry: Entry = {
      conversation,
      sink,
      hints: [],
      stt: {
        kind: "opening",
        buffered: [],
        bytes: 0,
        timer: setTimeout(() => openWithHints(entry, conversation.wearer), HINT_WAIT_MS),
      },
      maxTimer: setTimeout(() => end(entry, "max length"), config.maxMinutes * 60_000),
      graceTimer: null,
      cue: IDLE,
      themVersion: 0,
      debounceTimer: null,
      gapTimer: null,
      roleCounts: NO_ROLES,
      facts: [],
      voices: NO_VOTES,
      judging: null,
      asked: new Set(),
      deciding: new Set(),
      guesses: new Map(),
      kinds: new Map(),
      recover: new Set(),
      tally: structuredClone(EMPTY_TALLY),
    };
    active.set(uid, entry);
    decider?.warm();
    deps.profile.wearerProfile(uid).then(
      (wearer) => {
        conversation.wearer = wearer;
        openWithHints(entry, wearer);
      },
      (cause: unknown) => {
        console.warn(`[relay] live wearer profile unavailable: ${describe(cause)}`);
        openWithHints(entry, null);
      },
    );
    console.log(
      `[relay] live conversation started (${brief === null ? "no brief" : "with brief"})`,
    );
    return entry;
  }

  return {
    start(uid, briefId, sink) {
      const nowMs = deps.nowMs();
      const existing = active.get(uid);
      if (
        existing !== undefined &&
        nowMs - existing.conversation.lastActivityMs <= config.resumeGraceMs
      ) {
        attach(existing, sink);
        existing.conversation.lastActivityMs = nowMs;
        console.log("[relay] live conversation resumed");
        return { conversationId: existing.conversation.id, resumed: true };
      }
      if (existing !== undefined) end(existing, "replaced");
      return { conversationId: create(uid, briefId, sink, nowMs).conversation.id, resumed: false };
    },

    write(uid, pcm, role) {
      const entry = active.get(uid);
      if (entry === undefined || entry.stt.kind === "stopped") return;
      entry.conversation.lastActivityMs = deps.nowMs();
      entry.roleCounts = countRoles(entry.roleCounts, [role]);
      if (entry.stt.kind === "open") {
        send(entry, { pcm, role });
        return;
      }
      if (entry.stt.bytes + pcm.byteLength > OPENING_BUFFER_BYTES) return;
      entry.stt.buffered.push({ pcm, role });
      entry.stt.bytes += pcm.byteLength;
    },

    stop(uid) {
      const entry = active.get(uid);
      if (entry === undefined) return null;
      end(entry, "stopped");
      return entry.conversation.id;
    },

    // The conversation outlives its socket until the resume grace runs out, counted from the
    // last thing heard from the wearer.
    detach(uid, sink) {
      const entry = active.get(uid);
      if (entry === undefined || entry.sink !== sink) return;
      entry.sink = null;
      const remainingMs = entry.conversation.lastActivityMs + config.resumeGraceMs - deps.nowMs();
      entry.graceTimer = setTimeout(() => end(entry, "detached"), Math.max(0, remainingMs));
    },

    requestCue(uid) {
      const entry = active.get(uid);
      if (entry === undefined) return false;
      dispatch(entry, { type: "trigger", trigger: "requested" });
      return true;
    },

    takeEnded(uid, conversationId) {
      const record = ended.get(conversationId);
      if (record === undefined || record.conversation.uid !== uid) return null;
      clearTimeout(record.timer);
      ended.delete(conversationId);
      return record.conversation;
    },
  };
}
