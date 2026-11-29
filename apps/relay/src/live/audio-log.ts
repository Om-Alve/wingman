import type { SegmentSpan } from "../ports/stt";

// 16 kHz, 16-bit, mono PCM.
const BYTES_PER_SECOND = 32_000;
// Recognisers finalise speech within seconds, so older sound can no longer be asked about.
const KEEP_SECONDS = 60;

type Chunk = { pcm: Uint8Array; startSec: number; endSec: number };

// The sound one recognition stream was sent in its last minute, on that stream's clock, so the
// voice of a segment can be heard again. It lives in memory while the stream does.
export type AudioLog = { chunks: readonly Chunk[]; endSec: number };

export const EMPTY_AUDIO_LOG: AudioLog = { chunks: [], endSec: 0 };

export function logAudio(log: AudioLog, pcm: Uint8Array): AudioLog {
  const endSec = log.endSec + pcm.byteLength / BYTES_PER_SECOND;
  const chunk = { pcm, startSec: log.endSec, endSec };
  return {
    chunks: [...log.chunks.filter((kept) => kept.endSec > endSec - KEEP_SECONDS), chunk],
    endSec,
  };
}

// The part of a chunk inside the span, cut on whole samples.
function within(chunk: Chunk, span: SegmentSpan): Uint8Array {
  const byteAt = (sec: number) =>
    Math.min(
      chunk.pcm.byteLength,
      Math.max(0, Math.round((sec - chunk.startSec) * BYTES_PER_SECOND)) & ~1,
    );
  return chunk.pcm.subarray(byteAt(span.startSec), byteAt(span.endSec));
}

// The sound of a final segment, and the log once that segment has used it up. Without times
// from the recogniser, a segment is everything heard since the last final one.
export function takeAudio(
  log: AudioLog,
  span: SegmentSpan | null,
): { pcm: Uint8Array; log: AudioLog } {
  const parts =
    span === null
      ? log.chunks.map((chunk) => chunk.pcm)
      : log.chunks
          .filter((chunk) => chunk.endSec > span.startSec && chunk.startSec < span.endSec)
          .map((chunk) => within(chunk, span));
  const pcm = new Uint8Array(parts.reduce((bytes, part) => bytes + part.byteLength, 0));
  parts.reduce((offset, part) => {
    pcm.set(part, offset);
    return offset + part.byteLength;
  }, 0);
  return {
    pcm,
    log: {
      chunks: span === null ? [] : log.chunks.filter((chunk) => chunk.endSec > span.endSec),
      endSec: log.endSec,
    },
  };
}
