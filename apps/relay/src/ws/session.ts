import {
  type ClientMessage,
  type ContactDossier,
  type ErrorCode,
  type ParseResult,
  type RadarSnapshot,
  type ServerMessage,
  stagedBrief,
  untagFrame,
} from "@wingman/shared";
import type { BriefIntent, BriefService } from "../briefs/service";
import type { DebriefService } from "../debrief/service";
import type { IntentService } from "../intents/service";
import type { LiveService, LiveSink } from "../live/service";
import type { PlanExecution } from "../plans/execution";
import type { SttPort, SttStream } from "../ports/stt";
import type { ContactStore } from "../stores/contacts";
import { limitReached } from "../usage/metered";

export type SessionIO = { send(message: ServerMessage): void; close(): void };

export type SessionDeps = {
  authenticate(deviceToken: string): { uid: string } | null;
  contacts: ContactStore;
  intents: IntentService;
  execution: Pick<PlanExecution, "execute">;
  stt: SttPort;
  briefs: BriefService;
  live: LiveService;
  // False once the wearer has no live time left today. Absent, there is no limit.
  liveAllowed?(uid: string): boolean;
  debriefs: DebriefService;
  radar(uid: string): Promise<RadarSnapshot>;
  // The start of each voice briefing that was transcribed, so the wearer's voice can be learned.
  onBriefingAudio?(uid: string, pcm: Uint8Array): void;
};

export const HELLO_TIMEOUT_MS = 5_000;
export const AUDIO_FRAME_LIMIT_BYTES = 64 * 1024;
// 60 seconds of 16 kHz, 16-bit, mono PCM.
export const AUDIO_STREAM_LIMIT_BYTES = 60 * 16_000 * 2;
// The first 10 seconds of a briefing are kept for onBriefingAudio.
export const BRIEFING_AUDIO_LIMIT_BYTES = 10 * 16_000 * 2;
const HINT_LIMIT = 50;
// Staged briefs researching at once for one session, so a form sent over and over cannot fan
// out research without bound.
export const STAGING_LIMIT = 3;
// A staged brief is not cancelled when its session closes: it is stored, and the next hello's
// snapshot lists it.
const NEVER_ABORTED = new AbortController().signal;

type AudioState =
  | { kind: "idle" }
  | { kind: "streaming"; stream: SttStream; bytes: number; kept: Uint8Array[] }
  | { kind: "live"; sink: LiveSink; roleTagged: boolean };

type ReadyState = {
  kind: "ready";
  uid: string;
  audio: AudioState;
  research: AbortController | null;
  // Every debrief this session started. Aborting it leaves their results for the next hello.
  debriefs: AbortController;
  // The stageIds still researching up to their brief.
  staging: Set<string>;
};

type SessionState = { kind: "awaiting_hello" } | ReadyState | { kind: "closed" };

type MessageOfType = { [M in ClientMessage as M["type"]]: M };

type ReadyContext = Pick<
  SessionDeps,
  | "contacts"
  | "intents"
  | "execution"
  | "stt"
  | "briefs"
  | "live"
  | "liveAllowed"
  | "debriefs"
  | "onBriefingAudio"
> & {
  uid: string;
  ready: ReadyState;
  send(message: ServerMessage): void;
  startBrief(intent: BriefIntent): void;
  startDebrief(conversationId: string): void;
  stageBrief(stageId: string, text: string): Reply;
  liveSink(): LiveSink;
};

type Reply = ServerMessage | null;

type ReadyHandlers = {
  [T in keyof MessageOfType]: (
    ctx: ReadyContext,
    message: MessageOfType[T],
  ) => Reply | Promise<Reply>;
};

const error = (code: ErrorCode, message: string): ServerMessage => ({
  type: "error",
  code,
  message,
});

export function sttHints(contacts: readonly ContactDossier[]): string[] {
  const names = contacts.map((contact) => contact.name);
  const companies = contacts.map((contact) => contact.company);
  const hints = [...names, ...companies].map((hint) => hint.trim()).filter((hint) => hint !== "");
  return [...new Set(hints)].slice(0, HINT_LIMIT);
}

function startAudio({ uid, contacts, stt, ready, send }: ReadyContext): Reply {
  if (ready.audio.kind === "live") return error("bad_message", "Finish the conversation first");
  if (ready.audio.kind === "streaming") ready.audio.stream.abort();
  const stream: SttStream = stt.open({
    hints: sttHints(contacts.listAll(uid)),
    // Interims skip the frame queue: behind queued frames and audio_stop they would land after
    // the final transcript.
    onInterim: (text) => {
      if (ready.audio.kind === "streaming" && ready.audio.stream === stream) {
        send({ type: "transcript", text, final: false });
      }
    },
  });
  ready.audio = { kind: "streaming", stream, bytes: 0, kept: [] };
  return null;
}

async function stopAudio(ctx: ReadyContext): Promise<Reply> {
  const { uid, intents, ready, send } = ctx;
  const { audio } = ready;
  if (audio.kind !== "streaming") return error("bad_message", "Not recording");
  ready.audio = { kind: "idle" };
  const text = await audio.stream.finish().catch((cause: unknown) => {
    console.error("[relay] speech recognition failed", cause);
    return null;
  });
  if (text === null) return error("upstream_failed", "Speech recognition failed");
  send({ type: "transcript", text, final: true });
  shareBriefingAudio(ctx, audio.kept);
  return intents.handleUtterance(uid, text, ctx);
}

function shareBriefingAudio({ uid, onBriefingAudio }: ReadyContext, kept: Uint8Array[]): void {
  if (onBriefingAudio === undefined || kept.length === 0) return;
  const pcm = new Uint8Array(kept.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  kept.reduce((offset, chunk) => {
    pcm.set(chunk, offset);
    return offset + chunk.byteLength;
  }, 0);
  try {
    onBriefingAudio(uid, pcm);
  } catch (cause) {
    console.error("[relay] briefing audio handler failed", cause);
  }
}

// A cancelled recording is never transcribed, so no brief starts from it.
function cancelAudio({ ready }: ReadyContext): Reply {
  if (ready.audio.kind !== "streaming") return null;
  ready.audio.stream.abort();
  ready.audio = { kind: "idle" };
  return null;
}

// A live_start after a reconnect resumes the conversation, so it answers the same way.
function startLive(ctx: ReadyContext, briefId: string | null, roleTagged: boolean): Reply {
  const { uid, ready, live } = ctx;
  if (ctx.liveAllowed?.(uid) === false) return limitReached("live");
  if (ready.audio.kind === "streaming") ready.audio.stream.abort();
  const sink = ready.audio.kind === "live" ? ready.audio.sink : ctx.liveSink();
  const { conversationId } = live.start(uid, briefId, sink);
  ready.audio = { kind: "live", sink, roleTagged };
  return { type: "live_state", state: "listening", conversationId };
}

// The debrief's messages queue behind this reply.
function stopLive({ uid, ready, live, startDebrief }: ReadyContext): Reply {
  const conversationId = live.stop(uid);
  if (ready.audio.kind === "live") ready.audio = { kind: "idle" };
  if (conversationId === null) return error("bad_message", "No conversation");
  startDebrief(conversationId);
  return { type: "live_state", state: "ended", conversationId };
}

const READY_HANDLERS: ReadyHandlers = {
  hello: () => null,
  utterance: (ctx, { text }) => ctx.intents.handleUtterance(ctx.uid, text, ctx),
  audio_start: startAudio,
  audio_stop: stopAudio,
  audio_cancel: cancelAudio,
  execute: ({ uid, execution }, { planId, itemIds }) => execution.execute(uid, planId, itemIds),
  discard: ({ uid, intents, debriefs }, { planId }) => {
    intents.discard(uid, planId);
    debriefs.drop(uid, planId);
    return null;
  },
  live_start: (ctx, { briefId, roleTagged }) => startLive(ctx, briefId, roleTagged === true),
  live_stop: stopLive,
  open_brief: ({ uid, briefs }, { briefId }) => {
    const brief = briefs.get(uid, briefId);
    return brief === null
      ? error("not_found", `No brief with id "${briefId}"`)
      : { type: "brief", brief };
  },
  stage_brief: (ctx, { stageId, text }) => ctx.stageBrief(stageId, text),
};

function handleReady<T extends keyof MessageOfType>(
  ctx: ReadyContext,
  type: T,
  message: MessageOfType[T],
): Reply | Promise<Reply> {
  return READY_HANDLERS[type](ctx, message);
}

async function replyTo(ctx: ReadyContext, message: ClientMessage): Promise<Reply> {
  try {
    return await handleReady(ctx, message.type, message);
  } catch (cause) {
    console.error(`[relay] ${message.type} handler failed`, cause);
    return error("upstream_failed", "Something went wrong");
  }
}

export class Session {
  private state: SessionState = { kind: "awaiting_hello" };
  private readonly helloTimer: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private queued = 0;

  constructor(
    private readonly deps: SessionDeps,
    private readonly io: SessionIO,
  ) {
    this.helloTimer = setTimeout(
      () => this.fail("unauthorized", `No hello within ${HELLO_TIMEOUT_MS / 1000} seconds`),
      HELLO_TIMEOUT_MS,
    );
  }

  get readyUid(): string | null {
    return this.state.kind === "ready" ? this.state.uid : null;
  }

  // Resolves once the frame and every push queued behind it have been sent.
  async receive(frame: ParseResult<ClientMessage>): Promise<void> {
    await this.enqueue(() => this.handle(frame));
    while (this.queued > 0) await this.queue;
  }

  async receiveAudio(pcm: Uint8Array): Promise<void> {
    if (pcm.byteLength > AUDIO_FRAME_LIMIT_BYTES) return;
    await this.enqueue(() => this.handleAudio(pcm));
    while (this.queued > 0) await this.queue;
  }

  // A push caused by a frame, such as the snapshot after an execute, must follow that
  // frame's reply, so a push waits behind any queued work.
  deliver(message: ServerMessage): boolean {
    if (this.state.kind !== "ready") return false;
    if (this.queued === 0) {
      this.io.send(message);
    } else {
      void this.enqueue(() => {
        if (this.state.kind === "ready") this.io.send(message);
      });
    }
    return true;
  }

  dispose(): void {
    clearTimeout(this.helloTimer);
    if (this.state.kind === "ready") {
      const { audio, uid } = this.state;
      if (audio.kind === "streaming") audio.stream.abort();
      if (audio.kind === "live") this.deps.live.detach(uid, audio.sink);
      this.state.research?.abort();
      this.state.debriefs.abort();
    }
    this.state = { kind: "closed" };
  }

  // One research job per session. Its messages take the push path, so frames that arrive while
  // it runs are answered at once.
  private startBrief(ready: ReadyState, intent: BriefIntent): void {
    if (this.state !== ready) return;
    ready.research?.abort();
    const controller = new AbortController();
    ready.research = controller;
    const { signal } = controller;
    const emit = (message: ServerMessage) => {
      if (!signal.aborted) this.deliver(message);
    };
    this.deps.briefs
      .run(ready.uid, intent, emit, signal)
      .catch((cause: unknown) => {
        console.error("[relay] brief research failed", cause);
        emit(error("upstream_failed", "Research failed"));
      })
      .finally(() => {
        if (ready.research === controller) ready.research = null;
      });
  }

  // A staged brief never touches the lens: its progress and its brief go out under their own
  // message types, so a screen the wearer is on stays as it is.
  private stageBrief(ready: ReadyState, stageId: string, text: string): Reply {
    if (this.state !== ready || ready.staging.has(stageId)) return null;
    if (ready.staging.size >= STAGING_LIMIT) {
      return { type: "stage_failed", stageId, message: "Too many briefs in progress" };
    }
    ready.staging.add(stageId);
    void this.runStage(ready, stageId, text).finally(() => ready.staging.delete(stageId));
    return null;
  }

  private async runStage(ready: ReadyState, stageId: string, text: string): Promise<void> {
    const { uid } = ready;
    const fail = (message: string) => this.deliver({ type: "stage_failed", stageId, message });
    try {
      const intents: BriefIntent[] = [];
      const reply = await this.deps.intents.handleUtterance(uid, text, {
        startBrief: (intent) => intents.push(intent),
      });
      const [intent] = intents;
      if (intent === undefined) {
        fail(reply?.type === "error" ? reply.message : "Did not catch that");
        return;
      }
      let staged = false;
      let refused = "Research failed";
      // The brief is sent again once its prepared answers are written. The store already has
      // them, so only the first copy is announced.
      const emit = (message: ServerMessage) => {
        if (message.type === "error") {
          refused = message.message;
        } else if (message.type === "research_progress") {
          const { step, status, detail } = message;
          this.deliver({ type: "stage_progress", stageId, step, status, detail });
        } else if (message.type === "brief" && !staged) {
          staged = true;
          ready.staging.delete(stageId);
          this.deliver({ type: "brief_staged", stageId, staged: stagedBrief(message.brief) });
          void this.pushRadar(uid);
        }
      };
      await this.deps.briefs.run(uid, intent, emit, NEVER_ABORTED);
      if (!staged) fail(refused);
    } catch (cause) {
      console.error("[relay] staged brief failed", cause);
      fail("Research failed");
    }
  }

  private async pushRadar(uid: string): Promise<void> {
    const radar = await this.deps.radar(uid).catch((cause: unknown) => {
      console.error("[relay] radar after staging failed", cause);
      return null;
    });
    if (radar !== null) this.deliver({ type: "snapshot", radar });
  }

  private startDebrief(ready: ReadyState, conversationId: string): void {
    if (this.state !== ready) return;
    const { signal } = ready.debriefs;
    const emit = (message: ServerMessage) => {
      if (!signal.aborted) this.deliver(message);
    };
    this.deps.debriefs.run(ready.uid, conversationId, emit, signal).catch((cause: unknown) => {
      console.error(
        `[relay] debrief failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
      );
      emit(error("upstream_failed", "Debrief failed"));
    });
  }

  // The conversation can end by itself, and then this session is no longer live.
  private liveSink(ready: ReadyState): LiveSink {
    const sink: LiveSink = {
      send: (message) => {
        const ends = message.type === "live_state" && message.state === "ended";
        if (ends && ready.audio.kind === "live" && ready.audio.sink === sink) {
          ready.audio = { kind: "idle" };
        }
        this.deliver(message);
        if (ends) this.startDebrief(ready, message.conversationId);
      },
    };
    return sink;
  }

  private enqueue(work: () => void | Promise<void>): Promise<void> {
    this.queued++;
    this.queue = this.queue.then(work).finally(() => {
      this.queued--;
    });
    return this.queue;
  }

  private fail(code: ErrorCode, message: string): void {
    this.io.send(error(code, message));
    this.dispose();
    this.io.close();
  }

  private async handle(frame: ParseResult<ClientMessage>): Promise<void> {
    switch (this.state.kind) {
      case "closed":
        return;
      case "awaiting_hello":
        return this.handleHello(frame);
      case "ready": {
        if (!frame.ok) {
          this.io.send(error("bad_message", frame.error));
          return;
        }
        const {
          contacts,
          intents,
          execution,
          stt,
          briefs,
          live,
          liveAllowed,
          debriefs,
          onBriefingAudio,
        } = this.deps;
        const ready = this.state;
        const send = (message: ServerMessage) => {
          if (this.state === ready) this.io.send(message);
        };
        const startBrief = (intent: BriefIntent) => this.startBrief(ready, intent);
        const ctx = {
          uid: ready.uid,
          ready,
          contacts,
          intents,
          execution,
          stt,
          briefs,
          live,
          liveAllowed,
          debriefs,
          onBriefingAudio,
          send,
          startBrief,
          startDebrief: (conversationId: string) => this.startDebrief(ready, conversationId),
          stageBrief: (stageId: string, text: string) => this.stageBrief(ready, stageId, text),
          liveSink: () => this.liveSink(ready),
        };
        const reply = await replyTo(ctx, frame.message);
        if (reply !== null) send(reply);
        return;
      }
    }
  }

  private handleAudio(pcm: Uint8Array): void {
    if (this.state.kind !== "ready") return;
    const { audio, uid } = this.state;
    if (audio.kind === "live") {
      const frame = audio.roleTagged ? untagFrame(pcm) : { role: "unknown" as const, pcm };
      this.deps.live.write(uid, frame.pcm, frame.role);
      return;
    }
    if (audio.kind !== "streaming") return;
    if (audio.bytes + pcm.byteLength > AUDIO_STREAM_LIMIT_BYTES) return;
    const keep = Math.min(pcm.byteLength, BRIEFING_AUDIO_LIMIT_BYTES - audio.bytes);
    if (keep > 0) audio.kept.push(new Uint8Array(pcm.subarray(0, keep)));
    audio.bytes += pcm.byteLength;
    audio.stream.write(pcm);
  }

  private async handleHello(frame: ParseResult<ClientMessage>): Promise<void> {
    if (!frame.ok) return this.fail("bad_message", frame.error);
    if (frame.message.type !== "hello") return this.fail("unauthorized", "Send hello first");
    const auth = this.deps.authenticate(frame.message.deviceToken);
    if (auth === null) return this.fail("unauthorized", "Unknown device token");

    clearTimeout(this.helloTimer);
    const radar = await this.deps.radar(auth.uid).catch((cause: unknown) => {
      console.error("[relay] radar for hello failed", cause);
      return null;
    });
    if (this.state.kind === "closed") return;
    if (radar === null) return this.fail("upstream_failed", "Something went wrong");
    this.state = {
      kind: "ready",
      uid: auth.uid,
      audio: { kind: "idle" },
      research: null,
      debriefs: new AbortController(),
      staging: new Set(),
    };
    this.io.send({ type: "snapshot", radar });
    const debrief = this.deps.debriefs.unsent(auth.uid);
    if (debrief !== null) this.io.send(debrief);
  }
}
