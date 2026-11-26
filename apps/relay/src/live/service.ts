import type {
  Brief,
  ContactDossier,
  ServerMessage,
  Speaker,
  SpeakerRole,
} from "@backchannel/shared";
import type { LiveConfig } from "../config";
import type { CueDraft, CueTrigger } from "../ports/cue";
import type { LlmPort } from "../ports/llm";
import type { ProfilePort, WearerProfile } from "../ports/research";
import type { LiveSegment, LiveStream, SttPort } from "../ports/stt";
import {
  addFinal,
  type Conversation,
  EMPTY_SPEAKER_MAP,
  liveHints,
  resolveSpeaker,
  type Signal,
  turnSoFar,
} from "./conversation";
import { type CueEvent, type CueState, type DropReason, IDLE, stepCue } from "./cues";
import {
  afterFinal,
  countRoles,
  EMPTY_ROLE_LOG,
  logFrame,
  NO_ROLES,
  type RoleCounts,
  type RoleLog,
  segmentRole,
} from "./roles";

export type LiveSink = { send(message: ServerMessage): void };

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
  tally: Tally;
};

// What happened over a conversation, logged when it ends. Counts only, never text.
type Tally = {
  decidedBy: Record<Signal, number>;
  sent: number;
  empty: number;
  dropped: Record<DropReason, number>;
};

const EMPTY_TALLY: Tally = {
  decidedBy: { role: 0, voice: 0, none: 0 },
  sent: 0,
  empty: 0,
  dropped: { repeat: 0, stale: 0 },
};

function describeEnd(conversation: Conversation, tally: Tally, roles: RoleCounts): string {
  const said = (speaker: Speaker) =>
    conversation.turns.filter((turn) => turn.speaker === speaker).length;
  const { decidedBy, dropped } = tally;
  return [
    `${conversation.turns.length} turns (me ${said("me")}, them ${said("them")}, unknown ${said("unknown")};`,
    `decided by role ${decidedBy.role}, voice ${decidedBy.voice}, none ${decidedBy.none}),`,
    `cues sent ${tally.sent}, none from the model ${tally.empty},`,
    `dropped as repeats ${dropped.repeat}, dropped as stale ${dropped.stale};`,
    `audio roles self ${roles.self}, other ${roles.other}, unknown ${roles.unknown}`,
  ].join(" ");
}

type EndReason = "stopped" | "max length" | "detached" | "replaced";

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause;
}

export function createLiveService(deps: LiveDeps): LiveService {
  const { config } = deps;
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
    const { speaker, map, by } = resolveSpeaker(conversation.speakerMap, segment.speaker, role);
    conversation.speakerMap = map;
    if (text !== "") {
      entry.sink?.send({
        type: "heard",
        speaker,
        text: turnSoFar(conversation.turns, conversation.turnOpen, speaker, text),
        final: segment.final,
      });
    }
    if (!segment.final) return;
    const next = addFinal(
      conversation.turns,
      conversation.turnOpen,
      { speaker, text, turnEnd: segment.turnEnd },
      atMs,
    );
    if (next.turns.length > conversation.turns.length) entry.tally.decidedBy[by] += 1;
    conversation.turns = next.turns;
    conversation.turnOpen = next.turnOpen;
    if (speaker !== "them") return;
    if (text !== "") entry.themVersion++;
    if (segment.turnEnd) themSpoke(entry);
  }

  // A turn split across several segments ends once, after the last of them.
  function themSpoke(entry: Entry): void {
    if (entry.debounceTimer !== null) clearTimeout(entry.debounceTimer);
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      dispatch(entry, { type: "trigger", trigger: "them_spoke" });
    }, config.cueDebounceMs);
  }

  function dispatch(entry: Entry, event: CueEvent): void {
    if (!isActive(entry)) return;
    const last = entry.conversation.cues.at(-1);
    const step = stepCue(entry.cue, event, {
      nowMs: deps.nowMs(),
      themVersion: entry.themVersion,
      lastCueAtMs: last?.atMs ?? null,
      earlier: entry.conversation.cues.map(({ cue }) => cue.text),
      minGapMs: config.cueMinGapMs,
    });
    entry.cue = step.state;
    for (const effect of step.effects) {
      switch (effect.type) {
        case "generate":
          generateCue(entry, effect.trigger);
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
          entry.tally.dropped[effect.reason] += 1;
          break;
      }
    }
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

  function generateCue(entry: Entry, trigger: CueTrigger): void {
    const { conversation } = entry;
    const startedMs = deps.nowMs();
    deps.llm
      .cue({
        goal: conversation.brief?.goal ?? "",
        wearer: conversation.wearer,
        brief: conversation.brief,
        turns: conversation.turns.map(({ speaker, text }) => ({ speaker, text })),
        cues: conversation.cues.map(({ cue }) => ({ kind: cue.kind, text: cue.text })),
        trigger,
      })
      .catch((cause: unknown) => {
        console.warn(
          `[relay] live cue failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
        );
        return null;
      })
      .then((draft) => {
        if (draft === null) entry.tally.empty += 1;
        console.log(
          `[relay] live cue (${trigger}) ${draft === null ? "none" : draft.kind} in ${deps.nowMs() - startedMs} ms`,
        );
        dispatch(entry, { type: "finished", draft });
      });
  }

  function sendCue(entry: Entry, draft: CueDraft): void {
    const cue = { id: deps.newId(), kind: draft.kind, text: draft.text };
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
      `[relay] live conversation ended (${reason}) after ${seconds} s: ${describeEnd(conversation, entry.tally, entry.roleCounts)}`,
    );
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
      speakerMap: EMPTY_SPEAKER_MAP,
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
      tally: structuredClone(EMPTY_TALLY),
    };
    active.set(uid, entry);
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
