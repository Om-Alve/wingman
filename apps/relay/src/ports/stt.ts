export interface SttStream {
  write(pcm: Uint8Array): void;
  finish(): Promise<string>;
  abort(): void;
}

export interface SttPort {
  open(options: { hints: string[]; onInterim(text: string): void }): SttStream;
}

export type SttCounts = { frames: number; bytes: number };

export type ScriptedStt = SttPort & {
  script(transcripts: readonly string[]): void;
  lastFinished(): SttCounts | null;
};

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

export function createScriptedStt(): ScriptedStt {
  let queue: string[] = [];
  let last: SttCounts | null = null;

  return {
    script(transcripts) {
      queue = [...transcripts];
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
  };
}
