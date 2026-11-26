import type { Brief, ContactDossier, ServerMessage } from "@backchannel/shared";
import type { LiveConfig } from "../config";
import type { ProfilePort } from "../ports/research";
import type { LiveSegment, LiveStream, SttPort } from "../ports/stt";
import {
  addFinal,
  type Conversation,
  EMPTY_SPEAKER_MAP,
  liveHints,
  mapSpeaker,
} from "./conversation";

export type LiveSink = { send(message: ServerMessage): void };

export type LiveDeps = {
  stt: SttPort;
  profile: ProfilePort;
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
  write(uid: string, pcm: Uint8Array): void;
  stop(uid: string): string | null;
  detach(uid: string, sink: LiveSink): void;
  takeEnded(uid: string, conversationId: string): Conversation | null;
};

export const ENDED_KEEP_MS = 10 * 60_000;

type Timer = ReturnType<typeof setTimeout>;

// failures counts errors since the stream last produced a segment, so a stream that recovered
// may be reopened again later.
type SttState = { kind: "open"; stream: LiveStream; failures: number } | { kind: "stopped" };

type Entry = {
  conversation: Conversation;
  sink: LiveSink | null;
  hints: string[];
  stt: SttState;
  maxTimer: Timer;
  graceTimer: Timer | null;
};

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
    entry.stt = { kind: "open", stream, failures };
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
    if (entry.stt.kind === "open") entry.stt.failures = 0;
    conversation.lastActivityMs = atMs;
    const { speaker, map } = mapSpeaker(conversation.speakerMap, segment.speaker);
    conversation.speakerMap = map;
    const text = segment.text.trim();
    if (text !== "") entry.sink?.send({ type: "heard", speaker, text, final: segment.final });
    if (!segment.final) return;
    const next = addFinal(
      conversation.turns,
      conversation.turnOpen,
      { speaker, text, turnEnd: segment.turnEnd },
      atMs,
    );
    conversation.turns = next.turns;
    conversation.turnOpen = next.turnOpen;
  }

  function end(entry: Entry, reason: EndReason): void {
    if (!isActive(entry)) return;
    const { conversation } = entry;
    active.delete(conversation.uid);
    clearTimeout(entry.maxTimer);
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    if (entry.stt.kind === "open") void entry.stt.stream.close();
    entry.stt = { kind: "stopped" };
    conversation.state = "ended";
    if (reason === "max length") {
      entry.sink?.send({ type: "live_state", state: "ended", conversationId: conversation.id });
    }
    const timer = setTimeout(() => ended.delete(conversation.id), ENDED_KEEP_MS);
    ended.set(conversation.id, { conversation, timer });
    const seconds = Math.round((deps.nowMs() - conversation.startedAtMs) / 1000);
    console.log(
      `[relay] live conversation ended (${reason}) after ${seconds} s: ${conversation.turns.length} turns, ${conversation.cues.length} cues`,
    );
  }

  function attach(entry: Entry, sink: LiveSink): void {
    if (entry.graceTimer !== null) clearTimeout(entry.graceTimer);
    entry.graceTimer = null;
    entry.sink = sink;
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
      hints: liveHints(brief, deps.wearerName(uid), deps.contacts.listAll(uid)),
      stt: { kind: "stopped" },
      maxTimer: setTimeout(() => end(entry, "max length"), config.maxMinutes * 60_000),
      graceTimer: null,
    };
    active.set(uid, entry);
    openStream(entry, 0);
    deps.profile.wearerProfile(uid).then(
      (wearer) => {
        conversation.wearer = wearer;
      },
      (cause: unknown) =>
        console.warn(`[relay] live wearer profile unavailable: ${describe(cause)}`),
    );
    console.log(
      `[relay] live conversation started (${brief === null ? "no brief" : "with brief"}, ${entry.hints.length} hints)`,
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

    write(uid, pcm) {
      const entry = active.get(uid);
      if (entry === undefined || entry.stt.kind !== "open") return;
      entry.conversation.lastActivityMs = deps.nowMs();
      entry.stt.stream.write(pcm);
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

    takeEnded(uid, conversationId) {
      const record = ended.get(conversationId);
      if (record === undefined || record.conversation.uid !== uid) return null;
      clearTimeout(record.timer);
      ended.delete(conversationId);
      return record.conversation;
    },
  };
}
