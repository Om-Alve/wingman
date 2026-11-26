export interface SttStream {
  write(pcm: Uint8Array): void;
  finish(): Promise<string>;
  abort(): void;
}

// Seconds of audio from the start of the stream.
export type SegmentSpan = { startSec: number; endSec: number };

// One run of speech from one speaker. A final segment with empty text only marks a turn end.
// span is present when the recogniser reports when the words were spoken.
export type LiveSegment = {
  speaker: number | null;
  text: string;
  final: boolean;
  turnEnd: boolean;
  span?: SegmentSpan;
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

export type SttCounts = { frames: number; bytes: number };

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
            const { speaker, text, final, turnEnd } = next;
            onSegment({ speaker, text, final, turnEnd });
          }
        },
        async close() {
          closed = true;
        },
      };
    },
  };
}
