import { describe, expect, test } from "vitest";
import {
  type AcousticSnapshot,
  createAcousticClassifier,
  enrollWearerVoiceprint,
  SAMPLE_RATE,
  type WearerVoiceprint,
} from "./voiceprint";

// Deterministic noise, so every run hears the same room.
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Formants = readonly [number, number, number];

// A voice: its pitch, and its vocal tract as a few vowels' formants scaled by its length.
type Voice = { f0: number; tract: number; vowels: readonly Formants[] };

const VOWELS: readonly Formants[] = [
  [730, 1090, 2440],
  [270, 2290, 3010],
  [530, 1840, 2480],
  [570, 840, 2410],
];

// The wearer: a low voice. The other person: a higher voice and a shorter vocal tract.
const WEARER: Voice = { f0: 115, tract: 1, vowels: VOWELS };
const OTHER: Voice = { f0: 225, tract: 1.3, vowels: VOWELS };

type Piece = { voice: Voice; seconds: number; db: number } | { silence: number };

const NOISE_DB = -62;

// Harmonics of a wobbling pitch shaped by formant resonances, moving through the voice's vowels
// a syllable at a time, over a faint noise floor.
function render(pieces: readonly Piece[], seed: number): Float64Array {
  const next = random(seed);
  const total = Math.round(
    pieces.reduce((sum, piece) => sum + ("silence" in piece ? piece.silence : piece.seconds), 0) *
      SAMPLE_RATE,
  );
  const out = new Float64Array(total);
  const noise = 10 ** (NOISE_DB / 20) * Math.sqrt(3);
  for (let n = 0; n < total; n++) out[n] = noise * (2 * next() - 1);
  let offset = 0;
  for (const piece of pieces) {
    if ("silence" in piece) {
      offset += Math.round(piece.silence * SAMPLE_RATE);
      continue;
    }
    const { voice } = piece;
    const length = Math.round(piece.seconds * SAMPLE_RATE);
    const syllable = 0.22 + 0.06 * next();
    const vowelOffset = Math.floor(next() * voice.vowels.length);
    const vibratoPhase = next() * 2 * Math.PI;
    const harmonics = Math.floor(7_000 / (voice.f0 * 1.05));
    const phases = Array.from({ length: harmonics }, () => next() * 2 * Math.PI);
    const segment = new Float64Array(length);
    let phase = 0;
    for (let n = 0; n < length; n++) {
      const t = n / SAMPLE_RATE;
      const index = Math.floor(t / syllable);
      const vowel = voice.vowels[(index + vowelOffset) % voice.vowels.length] ?? [];
      const f0 = voice.f0 * (1 + 0.04 * Math.sin(2 * Math.PI * 4.5 * t + vibratoPhase));
      phase += (2 * Math.PI * f0) / SAMPLE_RATE;
      const within = (t % syllable) / syllable;
      const envelope = 0.55 + 0.45 * Math.sin(Math.PI * within);
      let sample = 0;
      for (let h = 1; h <= harmonics; h++) {
        const hz = h * f0;
        let gain = 0.02;
        for (const formant of vowel) {
          const center = formant * voice.tract;
          const width = 60 + center * 0.06;
          gain += 1 / (1 + ((hz - center) / width) ** 2);
        }
        sample += (gain / h ** 0.5) * Math.sin(h * phase + (phases[h - 1] ?? 0));
      }
      segment[n] = envelope * sample;
    }
    let energy = 0;
    for (const value of segment) energy += value * value;
    const scale = 10 ** (piece.db / 20) / Math.sqrt(energy / length);
    for (let n = 0; n < length; n++)
      out[offset + n] = (out[offset + n] ?? 0) + (segment[n] ?? 0) * scale;
    offset += length;
  }
  return out;
}

function pcm(samples: Float64Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  samples.forEach((value, n) => {
    const int = Math.max(-32_768, Math.min(32_767, Math.round(value * 32_768)));
    bytes[2 * n] = int & 0xff;
    bytes[2 * n + 1] = (int >> 8) & 0xff;
  });
  return bytes;
}

// 100 ms chunks, as the glasses send them, each stamped with the time at its end.
function chunks(bytes: Uint8Array, chunkMs = 100): Uint8Array[] {
  const size = (SAMPLE_RATE / 1000) * chunkMs * 2;
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) =>
    bytes.subarray(i * size, (i + 1) * size),
  );
}

function stream(
  profile: WearerVoiceprint | null,
  bytes: Uint8Array,
  startMs = 0,
): AcousticSnapshot[] {
  const classifier = createAcousticClassifier(profile);
  let nowMs = startMs;
  return chunks(bytes).map((chunk) => {
    nowMs += chunk.length / 32;
    return classifier.push(chunk, nowMs);
  });
}

const BRIEFING: Piece[] = [
  { silence: 0.3 },
  { voice: WEARER, seconds: 1.4, db: -20 },
  { silence: 0.25 },
  { voice: WEARER, seconds: 1.6, db: -20 },
  { silence: 0.3 },
];

function enrolled(): WearerVoiceprint {
  const profile = enrollWearerVoiceprint(chunks(pcm(render(BRIEFING, 1))));
  if (profile === null) throw new Error("enrollment failed");
  return profile;
}

// A stream opens in the room's quiet before anyone talks.
function talking(voice: Voice, db: number, seed: number, seconds = 2): Uint8Array {
  return pcm(render([{ silence: 0.3 }, { voice, seconds, db }], seed));
}

function roles(snapshots: readonly AcousticSnapshot[]) {
  const counts = { self: 0, other: 0, unknown: 0 };
  for (const snapshot of snapshots) if (snapshot.speechActive) counts[snapshot.role]++;
  return counts;
}

describe("enrollWearerVoiceprint", () => {
  test("describes the wearer's voice and loudness from a spoken briefing", () => {
    const profile = enrolled();
    expect(profile.mfccMean).toHaveLength(12);
    expect(profile.mfccVar).toHaveLength(12);
    expect(profile.voicedMs).toBeGreaterThan(2_500);
    expect(profile.voicedMs).toBeLessThan(3_100);
    expect(profile.rmsDb).toBeGreaterThan(-26);
    expect(profile.rmsDb).toBeLessThan(-14);
    expect(profile.centroidHz).toBeGreaterThan(300);
  });

  test("reads PCM split at odd byte boundaries the same", () => {
    const bytes = pcm(render(BRIEFING, 1));
    const odd = Array.from({ length: Math.ceil(bytes.length / 777) }, (_, i) =>
      bytes.subarray(i * 777, (i + 1) * 777),
    );
    expect(enrollWearerVoiceprint(odd)).toEqual(enrolled());
  });

  test("is null for silence, a room's noise, or under half a second of speech", () => {
    expect(enrollWearerVoiceprint([])).toBeNull();
    expect(enrollWearerVoiceprint([new Uint8Array(SAMPLE_RATE * 2 * 3)])).toBeNull();
    expect(enrollWearerVoiceprint([pcm(render([{ silence: 3 }], 2))])).toBeNull();
    const short = render(
      [{ silence: 0.5 }, { voice: WEARER, seconds: 0.3, db: -20 }, { silence: 0.5 }],
      3,
    );
    expect(enrollWearerVoiceprint([pcm(short)])).toBeNull();
  });
});

describe("createAcousticClassifier", () => {
  test("tags the wearer's voice as self and another voice as other", () => {
    const profile = enrolled();
    const wearer = stream(profile, talking(WEARER, -20, 11));
    const other = stream(profile, talking(OTHER, -32, 12));
    const self = roles(wearer);
    const them = roles(other);
    expect(self.self).toBeGreaterThanOrEqual(15);
    expect(self.other).toBe(0);
    expect(them.other).toBeGreaterThanOrEqual(15);
    expect(them.self).toBe(0);
    expect(wearer.some((snapshot) => snapshot.wearerSpeaking)).toBe(true);
    expect(other.some((snapshot) => snapshot.wearerSpeaking)).toBe(false);
  });

  test("still tells the voices apart when AGC makes them equally loud", () => {
    const profile = enrolled();
    for (const db of [-14, -20, -26]) {
      const self = roles(stream(profile, talking(WEARER, db, 21)));
      const them = roles(stream(profile, talking(OTHER, db, 22)));
      expect({ db, self: self.other, them: them.self }).toEqual({ db, self: 0, them: 0 });
      expect(self.self).toBeGreaterThanOrEqual(12);
      expect(them.other).toBeGreaterThanOrEqual(12);
    }
  });

  test("without a profile it still tracks speech but never names a speaker", () => {
    const snapshots = stream(null, talking(WEARER, -20, 31, 1));
    expect(snapshots.some((snapshot) => snapshot.speechActive)).toBe(true);
    expect(snapshots.every((snapshot) => snapshot.role === "unknown")).toBe(true);
    expect(snapshots.every((snapshot) => !snapshot.wearerSpeaking)).toBe(true);
  });

  test("fires speech, other_speech_end and wearer_onset events at the right times", () => {
    const profile = enrolled();
    const audio = render(
      [
        { silence: 0.3 },
        { voice: OTHER, seconds: 1.5, db: -30 },
        { silence: 0.6 },
        { voice: WEARER, seconds: 1.2, db: -20 },
        { silence: 0.6 },
      ],
      41,
    );
    const snapshots = stream(profile, pcm(audio), 10_000);
    const events = snapshots.flatMap((snapshot) => snapshot.events);
    // Times to the nearest 50 ms: a frame is 25 ms long and starts every 10 ms.
    const rounded = events.map((event) =>
      Object.fromEntries(
        Object.entries(event).map(([key, value]) => [
          key,
          typeof value === "number" && key !== "detectedAtMs" ? Math.round(value / 50) * 50 : value,
        ]),
      ),
    );
    expect(rounded).toEqual([
      { type: "speech_start", atMs: 10_300 },
      { type: "speech_end", atMs: 11_800, silenceMs: 250, role: "other" },
      { type: "other_speech_end", atMs: 11_800, silenceMs: 250 },
      { type: "speech_start", atMs: 12_400 },
      { type: "wearer_onset", atMs: 12_400, detectedAtMs: expect.any(Number) },
      { type: "speech_end", atMs: 13_600, silenceMs: 250, role: "self" },
    ]);
    const onset = events.find((event) => event.type === "wearer_onset");
    expect(onset?.type === "wearer_onset" && onset.detectedAtMs - onset.atMs).toBeLessThan(400);
    expect(snapshots.map((snapshot) => snapshot.wearerSpeaking).lastIndexOf(true)).toBeLessThan(
      snapshots.length - 1,
    );
  });

  test("counts silence since the last voiced frame", () => {
    const audio = render(
      [{ silence: 0.3 }, { voice: WEARER, seconds: 0.5, db: -20 }, { silence: 1 }],
      51,
    );
    const snapshots = stream(null, pcm(audio));
    expect(snapshots[0]?.silenceMs).toBe(100);
    expect(snapshots[5]?.silenceMs).toBe(0);
    expect(snapshots.at(-1)?.silenceMs).toBeGreaterThan(900);
    expect(snapshots.at(-1)?.silenceMs).toBeLessThan(1_050);
    expect(snapshots.at(-1)?.speechActive).toBe(false);
  });

  test("hears speech over a coffee shop's noise floor", () => {
    const profile = enrolled();
    const loud = render(
      [{ silence: 1 }, { voice: WEARER, seconds: 1.5, db: -20 }, { silence: 0.5 }],
      61,
    );
    const next = random(62);
    const noisy = loud.map((value) => value + 0.02 * (2 * next() - 1));
    const snapshots = stream(profile, pcm(noisy));
    const starts = snapshots.flatMap((snapshot) =>
      snapshot.events.filter((event) => event.type === "speech_start"),
    );
    expect(starts).toHaveLength(1);
    expect(starts[0]?.atMs).toBeGreaterThan(950);
    expect(starts[0]?.atMs).toBeLessThan(1_100);
    expect(roles(snapshots).self).toBeGreaterThanOrEqual(10);
  });

  test("analyses 100 ms of audio in well under 2 ms", () => {
    const profile = enrolled();
    const bytes = talking(OTHER, -25, 71, 10);
    const classifier = createAcousticClassifier(profile);
    const parts = chunks(bytes);
    const started = performance.now();
    for (const [i, chunk] of parts.entries()) classifier.push(chunk, (i + 1) * 100);
    const perChunk = (performance.now() - started) / parts.length;
    expect(perChunk).toBeLessThan(2);
  });

  test("reset forgets the stream", () => {
    const classifier = createAcousticClassifier(enrolled());
    const bytes = talking(WEARER, -20, 81, 1);
    for (const [i, chunk] of chunks(bytes).entries()) classifier.push(chunk, (i + 1) * 100);
    classifier.reset();
    const after = classifier.push(new Uint8Array(3_200), 5_000);
    expect(after).toMatchObject({ speechActive: false, role: "unknown", noiseFloorDb: -100 });
  });
});
