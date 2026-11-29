import { describe, expect, test } from "vitest";
import { type AudioLog, EMPTY_AUDIO_LOG, logAudio, takeAudio } from "./audio-log";

// 3200 bytes is 100 ms of 16 kHz, 16-bit, mono PCM.
const FRAME_BYTES = 3200;

// Frame n is filled with the byte n, so a cut shows which frames it came from.
function logOf(frames: number): AudioLog {
  return Array.from({ length: frames }, (_, index) =>
    new Uint8Array(FRAME_BYTES).fill(index),
  ).reduce(logAudio, EMPTY_AUDIO_LOG);
}

const runs = (pcm: Uint8Array) =>
  [...new Set(pcm)].map((value) => [value, pcm.filter((byte) => byte === value).length]);

describe("the audio log", () => {
  test("each frame takes the next 100 ms of the stream's clock", () => {
    const log = logOf(2);
    expect(log.endSec).toBeCloseTo(0.2);
    expect(log.chunks.map(({ startSec, endSec }) => [startSec, endSec])).toEqual([
      [0, 0.1],
      [0.1, 0.2],
    ]);
  });

  test("a segment with times takes its sound to the sample, across frames", () => {
    const { pcm } = takeAudio(logOf(4), { startSec: 0.05, endSec: 0.25 });
    expect(runs(pcm)).toEqual([
      [0, FRAME_BYTES / 2],
      [1, FRAME_BYTES],
      [2, FRAME_BYTES / 2],
    ]);
  });

  test("a final segment with times uses up the sound that ends inside it", () => {
    const first = takeAudio(logOf(4), { startSec: 0, endSec: 0.15 });
    expect(first.log.chunks.map((chunk) => chunk.pcm[0])).toEqual([1, 2, 3]);
    const second = takeAudio(first.log, { startSec: 0.15, endSec: 0.4 });
    expect(runs(second.pcm)).toEqual([
      [1, FRAME_BYTES / 2],
      [2, FRAME_BYTES],
      [3, FRAME_BYTES],
    ]);
    expect(second.log.chunks).toEqual([]);
  });

  test("a segment without times takes everything since the previous final segment", () => {
    const first = takeAudio(logOf(2), null);
    expect(first.pcm.byteLength).toBe(2 * FRAME_BYTES);
    expect(first.log.chunks).toEqual([]);
    const next = logAudio(first.log, new Uint8Array(FRAME_BYTES).fill(9));
    expect(runs(takeAudio(next, null).pcm)).toEqual([[9, FRAME_BYTES]]);
  });

  test("a segment outside what is kept has no sound", () => {
    expect(takeAudio(logOf(2), { startSec: 5, endSec: 6 }).pcm.byteLength).toBe(0);
  });

  test("sound more than a minute old is forgotten", () => {
    const log = logOf(605);
    expect(log.chunks).toHaveLength(600);
    expect(log.chunks[0]?.startSec).toBeCloseTo(0.5);
  });
});
