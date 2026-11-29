import type { WebSocket } from "ws";

export interface SttStream {
  write(pcm: Uint8Array): void;
  finish(): Promise<string>;
  abort(): void;
}

// Seconds of audio from the start of the stream.
export type SegmentSpan = { startSec: number; endSec: number };

export type SpeakerRun = { speaker: number | null; text: string; span?: SegmentSpan };

// Consecutive items from one speaker form one group.
export function groupBySpeaker<T>(
  items: readonly T[],
  speakerOf: (item: T) => number | null,
): Array<{ speaker: number | null; items: T[] }> {
  const groups: Array<{ speaker: number | null; items: T[] }> = [];
  for (const item of items) {
    const speaker = speakerOf(item);
    const last = groups.at(-1);
    if (last !== undefined && last.speaker === speaker) last.items.push(item);
    else groups.push({ speaker, items: [item] });
  }
  return groups;
}

// One run of speech from one speaker. A final segment with empty text only marks a turn end.
// span is present when the recogniser reports when the words were spoken.
export type LiveSegment = {
  speaker: number | null;
  text: string;
  final: boolean;
  turnEnd: boolean;
  span?: SegmentSpan;
  // On an interim: a turn detector expects the turn to end with these words, so work on a reply
  // may start before the turn ends. Absent is false.
  eagerTurnEnd?: boolean;
  // On an interim: the speaker went on after an eagerTurnEnd, so work started on it is stale.
  // Absent is false.
  turnResumed?: boolean;
};

export type LiveOptions = {
  hints: string[];
  onSegment(segment: LiveSegment): void;
  onError(error: Error): void;
};

export interface LiveStream {
  write(pcm: Uint8Array): void;
  close(): Promise<void>;
}

export interface SttPort {
  open(options: { hints: string[]; onInterim(text: string): void }): SttStream;
  openLive(options: LiveOptions): LiveStream;
}

// What a streaming recogniser's WebSocket expects around the audio: an optional first text
// frame, a frame that keeps an idle stream open, and a frame that ends the audio.
type AudioSocketProtocol = {
  name: string;
  start?: string;
  keepAlive: string | Uint8Array;
  keepAliveMs: number;
  end: string;
  closeTimeoutMs: number;
};

export type AudioSocket = {
  write(pcm: Uint8Array): void;
  // Ends the audio and waits for the upstream to close, or for the close timeout.
  close(): Promise<void>;
  // Drops the socket, reporting error unless the stream was already closing.
  abort(error?: Error): void;
};

// Audio written before the socket opens waits for it, and only a failure that close or abort
// did not cause reaches onFailure, once.
export function driveAudioSocket(
  socket: WebSocket,
  protocol: AudioSocketProtocol,
  events: { onText(text: string): void; onFailure(error: Error): void },
): AudioSocket {
  type Phase =
    | { kind: "connecting"; pending: Uint8Array[]; closeRequested: boolean }
    | { kind: "streaming" }
    | { kind: "closing" }
    | { kind: "ended" };
  let phase: Phase = { kind: "connecting", pending: [], closeRequested: false };
  let audioSinceKeepAlive = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

  function endAudio(): void {
    socket.send(protocol.end);
    phase = { kind: "closing" };
  }

  function fail(error: Error): void {
    const expected =
      phase.kind === "closing" ||
      phase.kind === "ended" ||
      (phase.kind === "connecting" && phase.closeRequested);
    phase = { kind: "ended" };
    clearInterval(keepAlive);
    if (!expected) events.onFailure(error);
  }

  socket.on("open", () => {
    if (phase.kind !== "connecting") return;
    const { pending, closeRequested } = phase;
    if (protocol.start !== undefined) socket.send(protocol.start);
    for (const pcm of pending) socket.send(pcm);
    phase = { kind: "streaming" };
    keepAlive = setInterval(() => {
      if (phase.kind === "streaming" && !audioSinceKeepAlive) socket.send(protocol.keepAlive);
      audioSinceKeepAlive = false;
    }, protocol.keepAliveMs);
    if (closeRequested) endAudio();
  });
  socket.on("message", (data, isBinary) => {
    if (!isBinary && phase.kind !== "ended") events.onText(data.toString());
  });
  socket.on("error", (error) => fail(new Error(`${protocol.name}: ${error.message}`)));
  socket.on("close", (code) => fail(new Error(`${protocol.name}: connection closed (${code})`)));

  return {
    write(pcm) {
      if (phase.kind === "connecting") {
        if (!phase.closeRequested) phase.pending.push(pcm);
      } else if (phase.kind === "streaming") {
        socket.send(pcm);
        audioSinceKeepAlive = true;
      }
    },

    async close() {
      if (phase.kind === "connecting") phase.closeRequested = true;
      if (phase.kind === "streaming") endAudio();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), protocol.closeTimeoutMs);
      });
      const late = await Promise.race([closed.then(() => false), timedOut]);
      clearTimeout(timer);
      clearInterval(keepAlive);
      if (late) socket.terminate();
    },

    abort(error) {
      if (error === undefined) phase = { kind: "ended" };
      fail(error ?? new Error(`${protocol.name}: aborted`));
      socket.close();
    },
  };
}

type SttCounts = { frames: number; bytes: number };

export type ScriptedSegment = LiveSegment & { afterFrames: number };

export type ScriptedStt = SttPort & {
  script(transcripts: readonly string[]): void;
  scriptLive(segments: readonly ScriptedSegment[]): void;
  lastFinished(): SttCounts | null;
};

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

export function createScriptedStt(): ScriptedStt {
  let queue: string[] = [];
  let last: SttCounts | null = null;
  let liveQueue: ScriptedSegment[] = [];
  let framesSinceScript = 0;

  return {
    script(transcripts) {
      queue = [...transcripts];
    },

    // Frames count from the moment the script is set, so a script can follow a stream that
    // is already open.
    scriptLive(segments) {
      liveQueue = [...segments];
      framesSinceScript = 0;
    },

    lastFinished: () => last,

    open({ onInterim }) {
      const counts: SttCounts = { frames: 0, bytes: 0 };
      let done = false;
      return {
        write(pcm) {
          if (done) return;
          counts.frames++;
          counts.bytes += pcm.byteLength;
          const [first, ...rest] = words(queue[0] ?? "");
          if (counts.frames === 1 && first !== undefined && rest.length > 0) onInterim(first);
        },
        async finish() {
          done = true;
          last = { ...counts };
          return queue.shift() ?? "";
        },
        abort() {
          done = true;
        },
      };
    },

    openLive({ onSegment }) {
      let closed = false;
      return {
        write() {
          if (closed) return;
          framesSinceScript++;
          for (
            let next = liveQueue[0];
            next !== undefined && next.afterFrames <= framesSinceScript;
            next = liveQueue[0]
          ) {
            liveQueue = liveQueue.slice(1);
            const { speaker, text, final, turnEnd, eagerTurnEnd, turnResumed } = next;
            onSegment({
              speaker,
              text,
              final,
              turnEnd,
              ...(eagerTurnEnd === true ? { eagerTurnEnd } : {}),
              ...(turnResumed === true ? { turnResumed } : {}),
            });
          }
        },
        async close() {
          closed = true;
        },
      };
    },
  };
}
