import type {
  Brief,
  ContactDossier,
  ServerMessage,
  Speaker,
  SpeakerRole,
} from "@backchannel/shared";
import type { Experiment, LiveConfig } from "../config";
import type { CueAnswer, CueDraft, CueInput, CueTrigger } from "../ports/cue";
import type { DeciderPort, QuestionMatch, Side, TurnDecision, TurnKind } from "../ports/decider";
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
  type FinalSegment,
  liveHints,
  type Turn,
  type TurnFacts,
  turnSoFar,
} from "./conversation";
import {
  type CueEffect,
  type CueEvent,
  type CueState,
  type DroppedCue,
  type EarlierLine,
  IDLE,
  repeatOf,
  stepCue,
} from "./cues";
import {
  deciderInput,
  matchInput,
  type PreparedMatch,
  planTurn,
  preparedMatch,
  sidesByOrder,
  type TurnPlan,
} from "./decider";
import {
  type Item,
  type LensEvent,
  NO_WAITS,
  type NoLine,
  noteLens,
  type Outcome,
  replyLens,
  type Wait,
  type Waits,
} from "./lens";
import {
  type ConversationLedger,
  EMPTY_LEDGER,
  extractLedgerUpdate,
  formatLedgerContext,
  mergedPreparedAnswers,
} from "./memory-ledger";
import {
  askedKey,
  endsSentence,
  PRE_ENDPOINT_HOLD_MS,
  PRE_ENDPOINT_MIN_WORDS,
  PRE_ENDPOINT_RUNS_MAX,
  wordCount,
  writtenKey,
} from "./pre-endpoint";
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
import { createTurnDetector, type TurnDetector } from "./turn-detector";
import {
  type AcousticClassifier,
  createAcousticClassifier,
  enrollWearerVoiceprint,
  type WearerVoiceprint,
} from "./voiceprint";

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
  // Hears how each wait on the lens ended, after the message that ended it, for tests and evals.
  onOutcome?(outcome: Outcome): void;
  // Hears the plan made for each turn the decider answered about, by the turn's place in the
  // conversation, once the decision and the match have both settled and before it is acted on.
  onPlan?(turn: number, plan: TurnPlan): void;
};

export type LiveService = {
  start(
    uid: string,
    briefId: string | null,
    sink: LiveSink,
  ): { conversationId: string; resumed: boolean };
  // role is the Even app's guess at who is speaking in this frame.
  write(uid: string, pcm: Uint8Array, role: SpeakerRole): void;
  // Enrolls the wearer's voiceprint from briefing PCM so live mono audio can tag self vs other.
  enrollVoice?(uid: string, pcm: Uint8Array): boolean;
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
// Silence after the other person finishes before a borderline-quiet turn promotes to a rescue cue.
export const STALL_RESCUE_MS = 1_300;
const STALL_RESCUE_NEED_MIN = 0.35;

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
  // Turns of theirs whose line is a recovery, and those the decider found need none.
  recover: Set<number>;
  quiet: Set<number>;
  // Turns a request answered: a tap's, or one after a turn ended that finished before they said
  // more.
  handled: Set<number>;
  // The turn the newest cue request is about, and the closing turn that prompts the ask, once.
  target: number | null;
  nudge: number | null;
  // What the lens is waiting on.
  waits: Waits;
  // When each finished turn ended, for the time to its prepared answer.
  endedAtMs: Map<number, number>;
  // The prepared questions whose answers a turn has taken.
  used: Set<number>;
  // Lines being written for turns the decider is deciding, under the speculate experiment.
  speculating: Map<number, Promise<CueAnswer | null>>;
  // Work on the turn still being heard, and the timer that starts it once the words hold.
  headStart: HeadStart | null;
  headStartTimer: Timer | null;
  // A line written before its turn ended, for the request about that turn to use.
  drafted: Draft | null;
  // Latest interim segment so the local turn detector can trigger an eager head start.
  lastInterim: FinalSegment | null;
  // Acoustic voiceprint classifier and local prosodic turn detector.
  classifier: AcousticClassifier;
  turnDetector: TurnDetector;
  // Promotes a borderline-quiet turn if the wearer stays silent past STALL_RESCUE_MS.
  stallTimer: Timer | null;
  // Rolling summary of earlier covered points, referred people, and commitments.
  ledger: ConversationLedger;
  tally: Tally;
};

// The turn being heard as it would be if it ended now, at index in turns.
type Heard = {
  index: number;
  turns: Turn[];
  facts: TurnFacts[];
  // The side a code-decided rule gives it, as when it ends.
  known: Side | null;
  key: string;
};

type Draft = { index: number; key: string; written: Promise<CueAnswer | null> };

// asked is the decider's and the matcher's answers, absent without a decider. draft is the line
// written once the decider's answers said the turn needs one, or at once without a decider.
// runs counts the head starts on this turn so far.
type HeadStart = {
  index: number;
  key: string;
  runs: number;
  asked: Asked | null;
  draft: Draft | null;
};

// The decider's answer about a turn, and the matcher's when a prepared answer was unused.
type Asked = {
  decision: Promise<TurnDecision | null>;
  match: Promise<QuestionMatch | null> | undefined;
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
  // Prepared answers sent, and those dropped on the way to the lens.
  prepared: { sent: number; dropped: number };
  // Lines written while the decider decided, and what became of them.
  speculative: { started: number; kept: number; discarded: number };
  // Planned lines dropped as repeats on a first try, their retries, and retries that gave a cue.
  avoid: { repeats: number; retries: number; cued: number };
  // Head starts on turns still being heard: started, used when the turn ended with the same
  // words, dropped because the turn went on or ended otherwise, and dropped for any other reason;
  // lines they wrote, and those used.
  preEndpoint: {
    started: number;
    reused: number;
    changed: number;
    dropped: number;
    written: number;
    used: number;
  };
};

const EMPTY_TALLY: Tally = {
  decidedBy: { role: 0, echo: 0, model: 0, voice: 0, decider: 0, order: 0 },
  sent: 0,
  empty: 0,
  noCue: 0,
  dropped: { cue: 0, said: 0, stale: 0, not_them: 0 },
  retried: 0,
  planned: { wearer: 0, prepared: 0, line: 0, ask: 0, quiet: 0, quiet_unsure: 0, fallback: 0 },
  recover: 0,
  undecided: 0,
  prepared: { sent: 0, dropped: 0 },
  speculative: { started: 0, kept: 0, discarded: 0 },
  avoid: { repeats: 0, retries: 0, cued: 0 },
  preEndpoint: { started: 0, reused: 0, changed: 0, dropped: 0, written: 0, used: 0 },
};

function describeDecider({ decidedBy, planned, recover, undecided }: Tally): string {
  return [
    `; decider: wearer ${planned.wearer}, line ${planned.line} (recover ${recover}), ask now ${planned.ask}, quiet ${planned.quiet}, quiet unsure who ${planned.quiet_unsure}, fallback ${planned.fallback}`,
    `(no decision ${undecided}); turns decided by the decider ${decidedBy.decider}, by order at the end ${decidedBy.order}`,
  ].join(" ");
}

// Only a conversation with a decider, whose brief has prepared answers, says what became of them.
function describePrepared(conversation: Conversation, tally: Tally, used: number): string {
  const count = conversation.brief?.ifAsked?.length ?? 0;
  if (count === 0) return "";
  const { sent, dropped } = tally.prepared;
  return `; prepared answers ${count}: sent ${sent}, matched but dropped ${dropped}, unused ${count - used}`;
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

// match is undefined when no match was asked for, and null when none came back.
function describeMatch(match: QuestionMatch | null | undefined): string {
  if (match === undefined) return "";
  if (match === null) return ", no match";
  const best = Math.max(0, ...match.probabilities);
  return `, match question ${match.probabilities.indexOf(best) + 1} ${best.toFixed(2)}`;
}

function describeDecision(
  decision: TurnDecision | null,
  match: QuestionMatch | null | undefined,
  voice: Side | null,
  plan: TurnPlan,
  ms: number,
): string {
  const read =
    decision === null
      ? "no decision"
      : `${decision.speaker} ${decision.speakerProbability.toFixed(2)}, ${decision.kind}, need ${decision.needsLine.toFixed(2)}, against ${decision.turnedAgainst.toFixed(2)}, asked ${decision.askMade.toFixed(2)}`;
  return `[relay] live decider ${read}${describeMatch(match)}, voice ${voice ?? "unsure"}: ${plan.type} in ${ms} ms`;
}

// Only the experiments that are on say what they did.
function describeExperiments(on: ReadonlySet<Experiment>, tally: Tally): string {
  const { started, kept, discarded } = tally.speculative;
  const { repeats, retries, cued } = tally.avoid;
  return [
    ...(on.has("speculate")
      ? [`; speculative writes started ${started}, kept ${kept}, discarded ${discarded}`]
      : []),
    ...(on.has("avoid")
      ? [
          `; planned lines dropped as repeats on a first try ${repeats}, retried ${retries}, retries that gave a cue ${cued}`,
        ]
      : []),
  ].join("");
}

function describePreEndpoint({ preEndpoint }: Tally): string {
  const { started, reused, changed, dropped, written, used } = preEndpoint;
  return `; head starts before turns ended ${started}: used ${reused}, dropped as the turn went on ${changed}, dropped otherwise ${dropped}; lines written early ${written}, used ${used}`;
}

// What a finished request for a planned line did: a repeat on a first try, a retry started, or a
// retry's line sent or held for the gap.
function countAvoid(avoid: Tally["avoid"], run: { retried: boolean }, effects: CueEffect[]) {
  for (const effect of effects) {
    if (effect.type === "drop" && effect.dropped.reason === "repeat" && !run.retried) {
      avoid.repeats += 1;
    }
    if (effect.type === "generate" && effect.trigger === "them_spoke") avoid.retries += 1;
    if ((effect.type === "send" || effect.type === "wait") && run.retried) avoid.cued += 1;
  }
}

function dropKey(dropped: Dropped): keyof Tally["dropped"] {
  return dropped.reason === "repeat" ? dropped.of.from : dropped.reason;
}

type EndReason = "stopped" | "max length" | "detached" | "replaced";

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause;
}

const failed =
  (what: string) =>
  (cause: unknown): null => {
    console.warn(
      `[relay] live ${what} failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
    );
    return null;
  };

export function createLiveService(deps: LiveDeps): LiveService {
  const { config, decider } = deps;
  const experiments = config.experiments ?? new Set<Experiment>();
  const experiment = (name: Experiment) => experiments.has(name);
  const active = new Map<string, Entry>();
  const ended = new Map<string, { conversation: Conversation; timer: Timer }>();
  const voiceprints = new Map<string, WearerVoiceprint>();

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
    // The lens shows a final line as a finished turn waiting for its cue, so a final segment
    // that does not end its turn goes as words still being heard.
    const shownText =
      text === ""
        ? ""
        : turnSoFar(conversation.turns, entry.facts, conversation.turnOpen, voice, text);
    if (text !== "") {
      entry.turnDetector.updateText(shownText, atMs);
      entry.sink?.send({
        type: "heard",
        speaker: "unknown",
        text: shownText,
        final: segment.final && segment.turnEnd,
      });
    }
    // The end of an utterance closes the open turn with no words of its own, so the turn is
    // shown final as it stands.
    const closed = conversation.turnOpen ? conversation.turns.at(-1) : undefined;
    if (text === "" && segment.final && segment.turnEnd && closed !== undefined) {
      entry.sink?.send({ type: "heard", speaker: "unknown", text: closed.text, final: true });
    }
    if (!segment.final) {
      if (segment.turnResumed === true) {
        clearHeadStartTimer(entry);
        dropHeadStart(entry, "changed");
        return;
      }
      if (text !== "") {
        const interim: FinalSegment = { voice, role, text, turnEnd: true };
        entry.lastInterim = interim;
        if (segment.eagerTurnEnd === true) {
          startEagerHeadStart(entry, interim);
          return;
        }
        hearing(entry, interim);
      }
      return;
    }
    if (segment.turnEnd) {
      clearHeadStartTimer(entry);
      entry.lastInterim = null;
      entry.turnDetector.reset();
    }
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
    for (const index of next.ended) {
      entry.endedAtMs.set(index, atMs);
      turnEnded(entry, index);
    }
    if (!segment.turnEnd && text !== "") {
      const open: FinalSegment = { voice, role, text: "", turnEnd: true };
      entry.lastInterim = open;
      hearing(entry, open);
    }
    reply(entry);
  }

  // Starts an eager head start directly from a semantic end-of-turn signal (Deepgram Flux
  // EagerEndOfTurn or the local prosodic turn detector), without waiting on silence timers.
  function startEagerHeadStart(entry: Entry, segment: FinalSegment): void {
    clearHeadStartTimer(entry);
    const heard = heardTurn(entry, segment);
    if (heard !== null && worthStarting(entry, heard)) startHeadStart(entry, heard);
  }

  // Each result of a turn still being heard may start work on it: at once when its words end a
  // sentence, or once they hold. segment is that result as if it ended the turn; an empty one
  // ends the open turn as it stands.
  function hearing(entry: Entry, segment: FinalSegment): void {
    if (config.preEndpoint !== true) return;
    clearHeadStartTimer(entry);
    const heard = heardTurn(entry, segment);
    if (heard === null || !worthStarting(entry, heard)) return;
    const text = heard.turns[heard.index]?.text ?? "";
    if (endsSentence(text)) {
      startHeadStart(entry, heard);
      return;
    }
    entry.headStartTimer = setTimeout(() => {
      entry.headStartTimer = null;
      if (!isActive(entry)) return;
      const held = heardTurn(entry, segment);
      if (held !== null && worthStarting(entry, held)) startHeadStart(entry, held);
    }, PRE_ENDPOINT_HOLD_MS);
  }

  function clearHeadStartTimer(entry: Entry): void {
    if (entry.headStartTimer !== null) clearTimeout(entry.headStartTimer);
    entry.headStartTimer = null;
  }

  function clearStallTimer(entry: Entry): void {
    if (entry.stallTimer !== null) clearTimeout(entry.stallTimer);
    entry.stallTimer = null;
  }

  // Null when the turn is too short, ends more than one turn, or is known to be the wearer's.
  function heardTurn(entry: Entry, segment: FinalSegment): Heard | null {
    const { conversation } = entry;
    const next = addFinal(
      conversation.turns,
      entry.facts,
      conversation.turnOpen,
      segment,
      deps.nowMs(),
    );
    const [index, ...others] = next.ended;
    const turn = index === undefined ? undefined : next.turns[index];
    const facts = index === undefined ? undefined : next.facts[index];
    if (index === undefined || others.length > 0 || turn === undefined || facts === undefined) {
      return null;
    }
    if (wordCount(turn.text) < PRE_ENDPOINT_MIN_WORDS) return null;
    if (trustedSide(entry.voices, facts.voice) === "me") return null;
    const shown = shownLines(entry);
    const known = decideBeforeModel(
      { text: turn.text, role: majorityRole(facts.roles), voice: facts.voice },
      shown,
      entry.voices,
    );
    if (known?.speaker === "me") return null;
    if (decider !== undefined) findLateAnswers(conversation);
    return {
      index,
      turns: next.turns,
      facts: next.facts,
      known: known?.speaker ?? null,
      key: askingKey(entry, next.turns, index),
    };
  }

  // What the decider and the matcher would be asked about the turn at index among turns.
  function askingKey(entry: Entry, turns: Turn[], index: number): string {
    const view = { ...entry.conversation, turns };
    const prepared = mergedPreparedAnswers(entry.conversation.brief, entry.ledger);
    return askedKey(
      deciderInput(view, index, shownLines(entry)),
      matchInput(view, index, prepared),
    );
  }

  // While a prepared answer is unused, a second request beside the decision asks which prepared
  // question the turn asks. It is separate so the decision's answers stay as tuned.
  function ask(entry: Entry, port: DeciderPort, turns: Turn[], index: number): Asked {
    const view = { ...entry.conversation, turns };
    const prepared = mergedPreparedAnswers(entry.conversation.brief, entry.ledger);
    const unused = prepared.length > entry.used.size;
    return {
      decision: port.decide(deciderInput(view, index, shownLines(entry))).catch(failed("decider")),
      match: unused
        ? port.match(matchInput(view, index, prepared)).catch(failed("matcher"))
        : undefined,
    };
  }

  // Words already being worked on need no new start, and a turn gets only so many.
  function worthStarting(entry: Entry, heard: Heard): boolean {
    const current = entry.headStart;
    if (current === null || current.index !== heard.index) return true;
    return current.key !== heard.key && current.runs < PRE_ENDPOINT_RUNS_MAX;
  }

  // With a decider, the decider and the matcher are asked at once, and a line is written once
  // their answers say the turn needs one; without one, the line is written at once. Newer words
  // replace an earlier head start on the same turn.
  function startHeadStart(entry: Entry, heard: Heard): void {
    const previous = entry.headStart;
    const runs = previous?.index === heard.index ? previous.runs + 1 : 1;
    if (previous !== null)
      dropHeadStart(entry, previous.index === heard.index ? "changed" : "dropped");
    entry.tally.preEndpoint.started += 1;
    if (decider === undefined) {
      entry.headStart = { ...heard, runs, asked: null, draft: writeAhead(entry, heard, undefined) };
      return;
    }
    const asked = ask(entry, decider, heard.turns, heard.index);
    const run: HeadStart = { index: heard.index, key: heard.key, runs, asked, draft: null };
    entry.headStart = run;
    Promise.all([asked.decision, asked.match]).then(([decision, match]) => {
      if (entry.headStart !== run || !isActive(entry)) return;
      const voice = trustedSide(entry.voices, heard.facts[heard.index]?.voice ?? null);
      const plan = planTurn(
        heard.known,
        voice,
        decision,
        askable(entry),
        preparedMatch(match ?? null, entry.used),
      );
      if (plan.type !== "line") return;
      run.draft = writeAhead(entry, heard, plan.kind);
    });
  }

  // The request the turn would make once it ends: with a kind, about a turn decided as theirs.
  function writeAhead(entry: Entry, heard: Heard, kind: TurnKind | undefined): Draft {
    const speaker: Speaker = kind === undefined ? (heard.known ?? "unknown") : "them";
    const turns = heard.turns.map((turn, at) => (at === heard.index ? { ...turn, speaker } : turn));
    const input = cueInput(entry, heard.index, "them_spoke", [], kind, false, {
      turns,
      facts: heard.facts,
    });
    entry.tally.preEndpoint.written += 1;
    return { index: heard.index, key: writtenKey(input), written: callCue(input) };
  }

  function dropHeadStart(entry: Entry, why: "changed" | "dropped"): void {
    if (entry.headStart === null) return;
    entry.tally.preEndpoint[why] += 1;
    entry.headStart = null;
  }

  // The head start on a turn that just ended, if its words and what came before still read the
  // same. One on another turn is dropped.
  function endHeadStart(entry: Entry, index: number, wearer: boolean): HeadStart | null {
    clearHeadStartTimer(entry);
    const run = entry.headStart;
    if (run === null) return null;
    if (run.index !== index || wearer) {
      dropHeadStart(entry, "dropped");
      return null;
    }
    if (decider !== undefined) findLateAnswers(entry.conversation);
    const same = run.key === askingKey(entry, entry.conversation.turns, index);
    entry.headStart = null;
    entry.tally.preEndpoint[same ? "reused" : "changed"] += 1;
    return same ? run : null;
  }

  // The line written for the turn the request is about is used once, if the request would ask
  // the same.
  function keepDraft(
    entry: Entry,
    target: number,
    input: CueInput,
  ): Promise<CueAnswer | null> | undefined {
    const draft = entry.drafted;
    if (draft === null || draft.index !== target) return undefined;
    entry.drafted = null;
    if (draft.key !== writtenKey(input)) return undefined;
    entry.tally.preEndpoint.used += 1;
    return draft.written;
  }

  function discardDraft(entry: Entry, index: number): void {
    if (entry.drafted?.index === index) entry.drafted = null;
  }

  function note(entry: Entry, event: LensEvent): void {
    const step = noteLens(entry.waits, event);
    entry.waits = step.waits;
    for (const outcome of step.outcomes) deps.onOutcome?.(outcome);
  }

  function waitOn(entry: Entry, item: Item, wait: Wait): void {
    note(entry, { type: "now", item, wait });
  }

  // The one place no_cue is sent: when replyLens says a wait ended with no line.
  function reply(entry: Entry): void {
    if (!isActive(entry)) return;
    const idle = entry.cue.kind === "idle" && entry.debounceTimer === null;
    const step = replyLens(entry.waits, idle);
    entry.waits = step.waits;
    if (step.noCue) {
      entry.tally.noCue += 1;
      entry.sink?.send({ type: "no_cue" });
    }
    for (const outcome of step.outcomes) deps.onOutcome?.(outcome);
  }

  // The side the voice map trusts for the voice id of the turn at index.
  function turnVoice(entry: Entry, index: number): Side | null {
    return trustedSide(entry.voices, entry.facts[index]?.voice ?? null);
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
    clearStallTimer(entry);
    const turn = entry.conversation.turns[index];
    const facts = entry.facts[index];
    if (turn === undefined || facts === undefined) return;
    // A turn another voice cut off was never shown final, but its decided line can still leave
    // the lens waiting on it.
    note(entry, { type: "shown", item: index, wait: { on: "decider" } });
    const decision = decideBeforeModel(
      { text: turn.text, role: majorityRole(facts.roles), voice: facts.voice },
      shownLines(entry),
      entry.voices,
    );
    const headStart = endHeadStart(entry, index, decision?.speaker === "me");
    const draft = headStart?.draft ?? null;
    if (draft !== null) entry.drafted = draft;
    if (decision !== null) settle(entry, index, decision, true);
    if (decision?.speaker === "me") return;
    if (decider !== undefined) {
      waitOn(entry, index, { on: "decider" });
      findLateAnswers(entry.conversation);
      askDecider(entry, decider, index, headStart?.asked ?? null);
      if (draft === null) speculate(entry, index);
      return;
    }
    waitOn(entry, index, { on: "cue", line: false, run: false });
    askForCue(entry, facts.voice);
  }

  // A turn on a voice trusted as the wearer's still asks the model, but does not make a cue
  // for the other person's last turn stale.
  function askForCue(entry: Entry, voice: number | null): void {
    if (trustedSide(entry.voices, voice) !== "me") entry.themVersion++;
    themSpoke(entry);
  }

  // The conversation copies its brief when it starts, and the prepared answers may arrive later.
  // Until it has them, each finished turn looks for them in the store.
  function findLateAnswers(conversation: Conversation): void {
    const { brief, briefId, uid } = conversation;
    if (brief === null || briefId === null || (brief.ifAsked?.length ?? 0) > 0) return;
    const ifAsked = deps.briefs.get(uid, briefId)?.ifAsked ?? [];
    if (ifAsked.length > 0) conversation.brief = { ...brief, ifAsked };
  }

  // asked is the answers a head start already asked for, about the same words.
  function askDecider(entry: Entry, port: DeciderPort, index: number, asked: Asked | null): void {
    const startedMs = deps.nowMs();
    entry.deciding.add(index);
    const answers = asked ?? ask(entry, port, entry.conversation.turns, index);
    Promise.all([answers.decision, answers.match]).then(([decision, match]) => {
      entry.deciding.delete(index);
      if (!isActive(entry)) return;
      decided(entry, index, decision, match, deps.nowMs() - startedMs);
      reply(entry);
    });
  }

  // Only a turn of theirs that needs a line asks the cue model, and only that makes a cue for
  // their earlier turn stale; a quiet turn leaves a cue in flight to land.
  function decided(
    entry: Entry,
    index: number,
    decision: TurnDecision | null,
    match: QuestionMatch | null | undefined,
    ms: number,
  ): void {
    const turn = entry.conversation.turns[index];
    if (turn === undefined) return;
    if (decision !== null) {
      entry.guesses.set(index, decision.speaker);
      entry.kinds.set(index, decision.kind);
    } else {
      entry.tally.undecided += 1;
    }
    const voice = turnVoice(entry, index);
    const plan = planTurn(
      turn.speaker === "unknown" ? null : turn.speaker,
      voice,
      decision,
      askable(entry),
      preparedMatch(match ?? null, entry.used),
    );
    entry.tally.planned[plan.type] += 1;
    console.log(describeDecision(decision, match, voice, plan, ms));
    deps.onPlan?.(index, plan);
    if (plan.type !== "line") {
      discardSpeculation(entry, index);
      discardDraft(entry, index);
    }
    switch (plan.type) {
      case "wearer":
        settle(entry, index, { speaker: "me", by: "decider" }, true);
        return;
      case "quiet":
        settle(entry, index, { speaker: "them", by: "decider" }, true);
        entry.quiet.add(index);
        waitOn(entry, index, { on: "nothing", why: "quiet" });
        // When a voiceprint is enrolled we can detect wearer onset; if the wearer stays silent
        // after a borderline-quiet turn, rescue the stall with a cue instead of leaving them blank.
        if (
          entry.classifier.profile !== null &&
          decision !== null &&
          decision.kind !== "closing" &&
          decision.needsLine >= STALL_RESCUE_NEED_MIN
        ) {
          clearStallTimer(entry);
          entry.stallTimer = setTimeout(() => {
            entry.stallTimer = null;
            if (!isActive(entry) || !entry.quiet.has(index)) return;
            entry.quiet.delete(index);
            entry.themVersion++;
            waitOn(entry, index, { on: "cue", line: true, run: false });
            dispatch(entry, { type: "trigger", trigger: "them_spoke" });
            reply(entry);
          }, STALL_RESCUE_MS);
        }
        return;
      // No cue call. A voice the coach trusts says who spoke; with none, the turn waits for the
      // end of the conversation, which decides every turn left.
      case "quiet_unsure":
        if (voice !== null) settle(entry, index, { speaker: voice, by: "voice" }, true);
        entry.quiet.add(index);
        waitOn(entry, index, { on: "nothing", why: "unsure" });
        return;
      case "prepared":
      case "line":
      case "ask":
        if (plan.type === "ask") entry.nudge = index;
        if (plan.type === "prepared") entry.used.add(plan.index);
        if (plan.type !== "ask" && plan.risk) {
          entry.recover.add(index);
          entry.tally.recover += 1;
        }
        settle(entry, index, { speaker: "them", by: "decider" }, true);
        entry.themVersion++;
        if (plan.type === "prepared" && sendPrepared(entry, index, plan)) return;
        waitOn(entry, index, { on: "cue", line: true, run: false });
        dispatch(entry, { type: "trigger", trigger: "them_spoke" });
        return;
      case "fallback":
        waitOn(entry, index, { on: "cue", line: false, run: false });
        if (voice !== "me") entry.themVersion++;
        dispatch(entry, { type: "trigger", trigger: "them_spoke" });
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
    entry.ledger = extractLedgerUpdate(entry.ledger, conversation.turns, conversation.brief);
    entry.tally.decidedBy[decision.by] += 1;
    entry.voices = learn(entry.voices, facts.voice, decision);
    if (announce) {
      entry.sink?.send({ type: "heard", speaker: decision.speaker, text: turn.text, final: true });
      if (decision.speaker === "me") note(entry, { type: "wearer", index });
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
      reply(entry);
    }, config.cueDebounceMs);
  }

  // why is how a finished run ended when it sent no cue, unless a drop says otherwise.
  function dispatch(entry: Entry, event: CueEvent, why: NoLine = "empty"): void {
    if (!isActive(entry)) return;
    const last = entry.conversation.cues.at(-1);
    const before = entry.cue;
    const step = stepCue(entry.cue, event, {
      nowMs: deps.nowMs(),
      themVersion: entry.themVersion,
      lastCueAtMs: last?.atMs ?? null,
      earlier: earlierLines(entry),
      minGapMs: config.cueMinGapMs,
    });
    entry.cue = step.state;
    if (event.type === "finished" && event.retryRepeat === true && "run" in before) {
      countAvoid(entry.tally.avoid, before.run, step.effects);
    }
    let ended = why;
    for (const effect of step.effects) {
      switch (effect.type) {
        case "generate":
          if (effect.avoid.length > 0) entry.tally.retried += 1;
          note(entry, { type: "run_started" });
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
          if (effect.dropped.reason === "repeat") ended = "repeat";
          drop(entry, effect.dropped);
          break;
        case "nothing":
          note(entry, {
            type: "run_ended",
            why: ended,
            stale: effect.stale,
            target: entry.target === debouncedTarget(entry) ? null : entry.target,
          });
          break;
      }
    }
  }

  // Every cue sent, oldest first, then every line the wearer said, as the repeat rule reads them.
  function earlierLines(entry: Entry): EarlierLine[] {
    return [
      ...entry.conversation.cues.map(({ cue }) => ({ from: "cue" as const, text: cue.text })),
      ...entry.conversation.turns.flatMap((turn) =>
        turn.speaker === "me" ? [{ from: "said" as const, text: turn.text }] : [],
      ),
    ];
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
        reply(entry);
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
  // still being decided, and when the decider read that turn, the model only writes the line, or
  // the line written while it was decided is used. A cue for the other person's turn is only sent
  // when that turn is theirs.
  function generateCue(entry: Entry, trigger: CueTrigger, avoid: readonly string[]): void {
    const { conversation } = entry;
    const startedMs = deps.nowMs();
    // A retry after a repeat is about the turn its first try was about.
    const retry = trigger === "them_spoke" && avoid.length > 0;
    const target = retry ? entry.target : targetOf(entry, trigger);
    const version = entry.themVersion;
    entry.target = target;
    entry.judging =
      target !== null && conversation.turns[target]?.speaker === "unknown" ? target : null;
    const kind = target === null || entry.judging !== null ? undefined : entry.kinds.get(target);
    if (entry.judging !== null && trigger === "them_spoke") entry.asked.add(entry.judging);
    settleByVoice(entry, false);
    const input = cueInput(entry, target, trigger, avoid, kind, false);
    const first = trigger === "them_spoke" && avoid.length === 0 && target !== null;
    const drafted = first ? keepDraft(entry, target, input) : undefined;
    const speculated = first && drafted === undefined ? keepSpeculation(entry, target) : undefined;
    const written = drafted ?? speculated ?? callCue(input);
    written.then((answer) => {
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
      if (target !== null && (trigger === "requested" || entry.themVersion === version)) {
        entry.handled.add(target);
      }
      const draft = usableDraft(entry, trigger, target, answer);
      const why: NoLine = answer === null ? "failed" : answer.cue === null ? "empty" : "not_them";
      const retryRepeat = experiment("avoid") && kind !== undefined && trigger === "them_spoke";
      dispatch(
        entry,
        { type: "finished", draft, ...(retryRepeat ? { retryRepeat: true as const } : {}) },
        why,
      );
      askAboutNewest(entry);
      reply(entry);
    });
  }

  // What the cue model is told for a request about the target turn, or about every finished turn
  // when there is none. A speculative request takes the target as theirs, as a request with a
  // kind does. Under the avoid experiment, every request that only writes the line lists the
  // wearer's last two lines and every cue shown as lines not to repeat. heard is the turns to
  // read, which a head start takes from a turn not yet ended.
  function cueInput(
    entry: Entry,
    target: number | null,
    trigger: CueTrigger,
    avoid: readonly string[],
    kind: TurnKind | undefined,
    speculative: boolean,
    heard: { turns: readonly Turn[]; facts: readonly TurnFacts[] } = {
      turns: entry.conversation.turns,
      facts: entry.facts,
    },
  ): CueInput {
    const { conversation } = entry;
    const turns = heard.turns
      .slice(0, target === null ? endedTurns(conversation) : target + 1)
      .map(({ speaker, text }, index) => ({
        speaker: speculative && index === target ? ("them" as const) : speaker,
        text,
        voice: heard.facts[index]?.voice ?? null,
      }));
    const cues = conversation.cues.map(({ cue }) => ({ kind: cue.kind, text: cue.text }));
    const avoidAll = experiment("avoid") && (kind !== undefined || speculative);
    const said = turns.filter((turn) => turn.speaker === "me").slice(-2);
    const ledger = formatLedgerContext(entry.ledger);
    return {
      goal: conversation.brief?.goal ?? "",
      wearer: conversation.wearer,
      brief: conversation.brief,
      turns,
      cues,
      avoid: avoidAll
        ? [...new Set([...said.map((turn) => turn.text), ...cues.map((cue) => cue.text), ...avoid])]
        : [...avoid],
      voiceSays: target === null ? null : turnVoice(entry, target),
      trigger,
      ...(ledger === "" ? {} : { ledger }),
      ...(kind === undefined ? {} : { kind }),
      ...(target !== null && target === entry.nudge ? { askNow: true } : {}),
      ...(avoidAll ? { avoidAll: true } : {}),
      ...(speculative ? { speculative: true } : {}),
    };
  }

  // The conversation has a goal and has not yet prompted the ask.
  function askable(entry: Entry): boolean {
    return entry.nudge === null && (entry.conversation.brief?.goal ?? "") !== "";
  }

  function callCue(input: CueInput): Promise<CueAnswer | null> {
    return deps.llm.cue(input).catch((cause: unknown): CueAnswer | null => {
      console.warn(
        `[relay] live cue failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
      );
      return null;
    });
  }

  // Under the speculate experiment the line for a turn that may be theirs is written while the
  // decider decides it. Not knowing the turn's kind, it is the write-only request without one.
  function speculate(entry: Entry, index: number): void {
    if (!experiment("speculate")) return;
    if (turnVoice(entry, index) === "me") return;
    const startedMs = deps.nowMs();
    entry.tally.speculative.started += 1;
    const written = callCue(cueInput(entry, index, "them_spoke", [], undefined, true));
    entry.speculating.set(index, written);
    written.then((answer) => {
      console.log(
        `[relay] live cue (speculative) ${answer?.cue?.kind ?? "none"} in ${deps.nowMs() - startedMs} ms`,
      );
    });
  }

  // The line written for a turn the decider found needs one is the line its request uses, once.
  function keepSpeculation(entry: Entry, index: number): Promise<CueAnswer | null> | undefined {
    const written = entry.speculating.get(index);
    if (written === undefined) return undefined;
    entry.speculating.delete(index);
    entry.tally.speculative.kept += 1;
    return written;
  }

  // A line written for a turn that gets no written line is never sent, and so never becomes a line
  // a later cue could repeat.
  function discardSpeculation(entry: Entry, index: number): void {
    if (entry.speculating.delete(index)) entry.tally.speculative.discarded += 1;
  }

  // The turn a request about to start will be about, so a run that ends about that same turn
  // has not answered it yet.
  function debouncedTarget(entry: Entry): number | null {
    return entry.debounceTimer === null ? null : targetOf(entry, "them_spoke");
  }

  function targetOf(entry: Entry, trigger: CueTrigger): number | null {
    const ended = endedTurns(entry.conversation);
    if (decider !== undefined) return lineTarget(entry, ended, trigger);
    return ended > 0 ? ended - 1 : null;
  }

  // Unless the wearer tapped, a turn the decider found needs no line is skipped, and so is one an
  // earlier request already answered.
  function lineTarget(entry: Entry, ended: number, trigger: CueTrigger): number | null {
    for (let index = ended - 1; index >= 0; index--) {
      if (entry.deciding.has(index) || entry.conversation.turns[index]?.speaker === "me") continue;
      if (trigger === "them_spoke" && (entry.quiet.has(index) || entry.handled.has(index))) {
        continue;
      }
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
    if (entry.quiet.has(newest) || entry.handled.has(newest)) return;
    if (entry.conversation.turns[newest]?.speaker !== "unknown") return;
    themSpoke(entry);
  }

  // The prepared answer to the question a turn of theirs asks goes to the lens at once, with no
  // cue call. One the repeat rule drops leaves the turn to the cue model, so it still gets a line.
  function sendPrepared(
    entry: Entry,
    index: number,
    pick: PreparedMatch & { risk: boolean },
  ): boolean {
    const item = mergedPreparedAnswers(entry.conversation.brief, entry.ledger)[pick.index];
    if (item === undefined) return false;
    const draft: CueDraft = { kind: "say", text: item.answer };
    const repeat = repeatOf(draft.text, earlierLines(entry));
    if (repeat !== null) {
      entry.tally.prepared.dropped += 1;
      drop(entry, { reason: "repeat", draft, ...repeat });
      return false;
    }
    entry.handled.add(index);
    entry.tally.prepared.sent += 1;
    const endedAtMs = entry.endedAtMs.get(index) ?? deps.nowMs();
    console.log(
      `[relay] live prepared answer to question ${pick.index + 1} (${pick.probability.toFixed(2)}) sent ${deps.nowMs() - endedAtMs} ms after the turn ended`,
    );
    dispatch(entry, { type: "prepared", draft: pick.risk ? { ...draft, risk: true } : draft });
    return true;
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
    if (target !== null && target === entry.nudge) return { ...draft, kind: "say" };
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
    note(entry, { type: "cue" });
  }

  function end(entry: Entry, reason: EndReason): void {
    if (!isActive(entry)) return;
    const { conversation } = entry;
    active.delete(conversation.uid);
    clearTimeout(entry.maxTimer);
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    cancelWait(entry);
    entry.tally.speculative.discarded += entry.speculating.size;
    entry.speculating.clear();
    clearHeadStartTimer(entry);
    clearStallTimer(entry);
    dropHeadStart(entry, "dropped");
    entry.drafted = null;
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
      `[relay] live conversation ended (${reason}) after ${seconds} s: ${describeEnd(conversation, entry.tally, entry.roleCounts, decider !== undefined)}${decider === undefined ? "" : describePrepared(conversation, entry.tally, entry.used.size)}${describeExperiments(experiments, entry.tally)}${config.preEndpoint === true ? describePreEndpoint(entry.tally) : ""}`,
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
      quiet: new Set(),
      handled: new Set(),
      target: null,
      nudge: null,
      waits: NO_WAITS,
      endedAtMs: new Map(),
      used: new Set(),
      speculating: new Map(),
      headStart: null,
      headStartTimer: null,
      drafted: null,
      lastInterim: null,
      classifier: createAcousticClassifier(voiceprints.get(uid) ?? null),
      turnDetector: createTurnDetector(),
      stallTimer: null,
      ledger: EMPTY_LEDGER,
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
      `[relay] live conversation started (${brief === null ? "no brief" : "with brief"}${experiments.size === 0 ? "" : `; experiments ${[...experiments].join(", ")}`})`,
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
      const nowMs = deps.nowMs();
      entry.conversation.lastActivityMs = nowMs;
      let effectiveRole: SpeakerRole = role;
      let wearerSpeaking = false;
      if (entry.classifier.profile !== null) {
        const acoustic = entry.classifier.push(pcm, nowMs);
        wearerSpeaking = acoustic.wearerSpeaking;
        if (effectiveRole === "unknown") effectiveRole = acoustic.role;
        if (acoustic.events.some((event) => event.type === "wearer_onset")) {
          clearStallTimer(entry);
        }
      }
      const turnSignal = entry.turnDetector.pushAudio(pcm, nowMs);
      if (
        config.preEndpoint === true &&
        turnSignal?.type === "eager_turn_end" &&
        !wearerSpeaking &&
        entry.lastInterim !== null
      ) {
        startEagerHeadStart(entry, entry.lastInterim);
      } else if (turnSignal?.type === "turn_resumed") {
        clearHeadStartTimer(entry);
        dropHeadStart(entry, "changed");
      }
      entry.roleCounts = countRoles(entry.roleCounts, [effectiveRole]);
      if (entry.stt.kind === "open") {
        send(entry, { pcm, role: effectiveRole });
        return;
      }
      if (entry.stt.bytes + pcm.byteLength > OPENING_BUFFER_BYTES) return;
      entry.stt.buffered.push({ pcm, role: effectiveRole });
      entry.stt.bytes += pcm.byteLength;
    },

    enrollVoice(uid, pcm) {
      const profile = enrollWearerVoiceprint([pcm]);
      if (profile === null) return false;
      voiceprints.set(uid, profile);
      const existing = active.get(uid);
      if (existing !== undefined) {
        existing.classifier = createAcousticClassifier(profile);
      }
      console.log(
        `[relay] live wearer voiceprint enrolled (${Math.round(profile.voicedMs)} ms voiced, ${profile.rmsDb.toFixed(1)} dB)`,
      );
      return true;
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
      // A tap while a request runs is answered by that request.
      const run = entry.cue.kind === "generating" || entry.cue.kind === "generating_dirty";
      note(entry, { type: "shown", item: "tap", wait: { on: "cue", line: true, run } });
      dispatch(entry, { type: "trigger", trigger: "requested" });
      reply(entry);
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
