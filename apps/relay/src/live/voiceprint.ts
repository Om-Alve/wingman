import type { SpeakerRole } from "@backchannel/shared";

// Audio everywhere in Backchannel is 16 kHz, 16-bit signed little-endian, mono PCM.
export const SAMPLE_RATE = 16_000;
const SAMPLES_PER_MS = SAMPLE_RATE / 1000;
// 25 ms Hamming-windowed frames every 10 ms.
const FRAME = 400;
const HOP = 160;
const FRAME_MS = FRAME / SAMPLES_PER_MS;
const HOP_MS = HOP / SAMPLES_PER_MS;
const FFT_SIZE = 512;
const BINS = FFT_SIZE / 2 + 1;
const BIN_HZ = SAMPLE_RATE / FFT_SIZE;
const MEL_BANDS = 26;
const MEL_LOW_HZ = 80;
const MEL_HIGH_HZ = 7600;
const PRE_EMPHASIS = 0.97;
const MFCC_COUNT = 13;
// c0 is the frame's energy and moves with gain and AGC, so a voice is told by c1..c12 alone.
const IDENTITY_DIMS = MFCC_COUNT - 1;
const SILENT_RMS = 1e-5;
// A voiceprint needs half a second of voiced speech.
const MIN_ENROLL_MS = 500;
// Hiss and fricatives cross zero far more often than voiced sound, and say little about a voice.
const VOICED_MAX_ZCR = 0.45;
// A floor on each coefficient's variance, so a very steady voice is not matched too strictly.
const MIN_VARIANCE = 1;
// The noise floor moves halfway down to any quieter frame and otherwise rises 3 dB a second.
const FLOOR_RISE = 10 ** (3 / 20 / (1000 / HOP_MS));
// The wearer's own frames sit about one standard deviation from their mean; someone else's sit
// further out. Distances between these read as partly one, partly the other.
const SELF_DISTANCE = 1;
const OTHER_DISTANCE = 1.5;
// Loudness against the wearer's briefing: within 4 dB reads as near-field, 12 dB down as far.
const NEAR_FIELD_DB = -4;
const FAR_FIELD_DB = -12;
// Below the decision thresholds, so loudness can tip a decision but never make one alone.
const LOUDNESS_WEIGHT = 0.25;

export type WearerVoiceprint = {
  // Per-frame statistics of c1..c12 over the wearer's voiced frames.
  mfccMean: number[];
  mfccVar: number[];
  centroidHz: number;
  // The median level of the wearer's voiced frames, recorded near-field by the glasses.
  rmsDb: number;
  voicedMs: number;
};

export type AcousticEvent =
  | { type: "speech_start"; atMs: number }
  | { type: "speech_end"; atMs: number; silenceMs: number; role: SpeakerRole }
  | { type: "wearer_onset"; atMs: number; detectedAtMs: number }
  | { type: "other_speech_end"; atMs: number; silenceMs: number };

export type AcousticSnapshot = {
  // Who is speaking now: unknown in silence, early in speech, or without a profile. Fits RoleLog's
  // logFrame for frames the glasses did not tag.
  role: SpeakerRole;
  speechActive: boolean;
  wearerSpeaking: boolean;
  // Since the last voiced frame ended; 0 while voiced.
  silenceMs: number;
  // Positive for the wearer; null until the speech has enough voiced audio to judge.
  selfScore: number | null;
  noiseFloorDb: number | null;
  // Edges crossed by this chunk's audio, oldest first.
  events: AcousticEvent[];
};

export type AcousticClassifier = {
  readonly profile: WearerVoiceprint | null;
  // nowMs is the wall-clock time at the end of pcm.
  push(pcm: Uint8Array, nowMs: number): AcousticSnapshot;
  reset(): void;
};

export type AcousticClassifierOptions = {
  // The voiced audio a decision looks back over, and how much of it a decision needs.
  windowMs?: number;
  minVoicedMs?: number;
  // Voiced audio in a row that starts speech, and silence that ends it.
  onsetMs?: number;
  hangoverMs?: number;
  // How far above the noise floor, and above what absolute level, a frame counts as voiced.
  vadMarginDb?: number;
  minSpeechDb?: number;
  // selfScore at or above which speech is the wearer's, and at or below which it is not.
  selfThreshold?: number;
  otherThreshold?: number;
};

const DEFAULTS: Required<AcousticClassifierOptions> = {
  windowMs: 600,
  minVoicedMs: 250,
  onsetMs: 30,
  hangoverMs: 250,
  vadMarginDb: 9,
  minSpeechDb: -55,
  selfThreshold: 0.3,
  otherThreshold: -0.3,
};

const at = (values: ArrayLike<number>, index: number): number => values[index] as number;
const toDb = (rms: number) => 20 * Math.log10(Math.max(rms, SILENT_RMS));

const HAMMING = Float64Array.from(
  { length: FRAME },
  (_, n) => 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (FRAME - 1)),
);
const TWIDDLE_COS = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) =>
  Math.cos((2 * Math.PI * k) / FFT_SIZE),
);
const TWIDDLE_SIN = Float64Array.from({ length: FFT_SIZE / 2 }, (_, k) =>
  Math.sin((2 * Math.PI * k) / FFT_SIZE),
);
const BIT_REVERSED = Uint16Array.from({ length: FFT_SIZE }, (_, index) => {
  let reversed = 0;
  for (let bit = 1, rest = index; bit < FFT_SIZE; bit <<= 1, rest >>= 1) {
    reversed = (reversed << 1) | (rest & 1);
  }
  return reversed;
});

const hzToMel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const melToHz = (mel: number) => 700 * (10 ** (mel / 2595) - 1);

// Triangular filters evenly spaced in mel, each as its first FFT bin and weights from there.
const MEL_FILTERS: ReadonlyArray<{ start: number; weights: Float64Array }> = (() => {
  const low = hzToMel(MEL_LOW_HZ);
  const high = hzToMel(MEL_HIGH_HZ);
  const edges = Array.from({ length: MEL_BANDS + 2 }, (_, i) =>
    melToHz(low + ((high - low) * i) / (MEL_BANDS + 1)),
  );
  return Array.from({ length: MEL_BANDS }, (_, band) => {
    const [left, center, right] = edges.slice(band, band + 3) as [number, number, number];
    const start = Math.ceil(left / BIN_HZ);
    const end = Math.min(BINS - 1, Math.floor(right / BIN_HZ));
    const weights = Float64Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => {
      const hz = (start + i) * BIN_HZ;
      return Math.max(
        0,
        hz <= center ? (hz - left) / (center - left) : (right - hz) / (right - center),
      );
    });
    return { start, weights };
  });
})();

// Orthonormal DCT-II, one row of MEL_BANDS per coefficient.
const DCT = Float64Array.from({ length: MFCC_COUNT * MEL_BANDS }, (_, index) => {
  const k = Math.floor(index / MEL_BANDS);
  const n = index % MEL_BANDS;
  return Math.sqrt((k === 0 ? 1 : 2) / MEL_BANDS) * Math.cos((Math.PI * k * (n + 0.5)) / MEL_BANDS);
});

type Frame = {
  rms: number;
  db: number;
  zcr: number;
  centroidHz: number;
  // c0..c12.
  mfcc: Float64Array;
  startSample: number;
};

// Analyses the 25 ms frames of a PCM stream as it arrives. Its buffers are reused, so a frame
// allocates nothing; onFrame must copy what it keeps.
function framer(onFrame: (frame: Readonly<Frame>, receivedSamples: number) => void) {
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const power = new Float64Array(BINS);
  const mel = new Float64Array(MEL_BANDS);
  const frame: Frame = {
    rms: 0,
    db: 0,
    zcr: 0,
    centroidHz: 0,
    mfcc: new Float64Array(MFCC_COUNT),
    startSample: 0,
  };
  let samples = new Float64Array(8_192);
  let buffered = 0;
  // The stream's sample index of samples[0], and of the next frame to analyse.
  let bufferStart = 0;
  let nextFrame = 0;
  let carry: number | null = null;

  function fft(): void {
    for (let i = 0; i < FFT_SIZE; i++) {
      const j = at(BIT_REVERSED, i);
      if (j <= i) continue;
      const r = at(re, i);
      re[i] = at(re, j);
      re[j] = r;
      const m = at(im, i);
      im[i] = at(im, j);
      im[j] = m;
    }
    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let start = 0; start < FFT_SIZE; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = at(TWIDDLE_COS, k * step);
          const wi = -at(TWIDDLE_SIN, k * step);
          const a = start + k;
          const b = a + half;
          const tr = wr * at(re, b) - wi * at(im, b);
          const ti = wr * at(im, b) + wi * at(re, b);
          re[b] = at(re, a) - tr;
          im[b] = at(im, a) - ti;
          re[a] = at(re, a) + tr;
          im[a] = at(im, a) + ti;
        }
      }
    }
  }

  function analyze(offset: number): void {
    let energy = 0;
    let crossings = 0;
    let previous = at(samples, offset);
    for (let n = 0; n < FRAME; n++) {
      const x = at(samples, offset + n);
      energy += x * x;
      if (x >= 0 !== previous >= 0) crossings++;
      re[n] = (x - PRE_EMPHASIS * previous) * at(HAMMING, n);
      previous = x;
    }
    re.fill(0, FRAME);
    im.fill(0);
    fft();
    let total = 0;
    let weighted = 0;
    for (let k = 0; k < BINS; k++) {
      const p = at(re, k) ** 2 + at(im, k) ** 2;
      power[k] = p;
      total += p;
      weighted += p * k * BIN_HZ;
    }
    MEL_FILTERS.forEach(({ start, weights }, band) => {
      let sum = 0;
      for (let i = 0; i < weights.length; i++) sum += at(weights, i) * at(power, start + i);
      mel[band] = Math.log(Math.max(sum, 1e-12));
    });
    for (let k = 0; k < MFCC_COUNT; k++) {
      let sum = 0;
      for (let n = 0; n < MEL_BANDS; n++) sum += at(DCT, k * MEL_BANDS + n) * at(mel, n);
      frame.mfcc[k] = sum;
    }
    frame.rms = Math.sqrt(energy / FRAME);
    frame.db = toDb(frame.rms);
    frame.zcr = crossings / (FRAME - 1);
    frame.centroidHz = total > 0 ? weighted / total : 0;
  }

  function append(pcm: Uint8Array): void {
    const needed = buffered + Math.ceil(pcm.length / 2) + 1;
    if (needed > samples.length) {
      const grown = new Float64Array(Math.max(needed, samples.length * 2));
      grown.set(samples.subarray(0, buffered));
      samples = grown;
    }
    let i = 0;
    let low = carry;
    for (; i < pcm.length; i++) {
      const byte = at(pcm, i);
      if (low === null) {
        low = byte;
        continue;
      }
      samples[buffered++] = (((byte << 24) >> 16) | low) / 32_768;
      low = null;
    }
    carry = low;
  }

  return {
    push(pcm: Uint8Array): void {
      append(pcm);
      const received = bufferStart + buffered;
      for (; nextFrame + FRAME <= received; nextFrame += HOP) {
        analyze(nextFrame - bufferStart);
        frame.startSample = nextFrame;
        onFrame(frame, received);
      }
      samples.copyWithin(0, nextFrame - bufferStart, buffered);
      buffered -= nextFrame - bufferStart;
      bufferStart = nextFrame;
    },
    reset(): void {
      buffered = 0;
      bufferStart = 0;
      nextFrame = 0;
      carry = null;
    },
  };
}

// Energy-based voice activity against an adaptive noise floor, so it works in a quiet room and in
// a coffee shop. The first frame sets the floor.
function voiceDetector(vadMarginDb: number, minSpeechDb: number) {
  let floor: number | null = null;
  return {
    isVoiced(frame: Readonly<Frame>): boolean {
      const current = floor ?? frame.rms;
      floor = Math.max(
        SILENT_RMS,
        frame.rms < current ? (current + frame.rms) / 2 : current * FLOOR_RISE,
      );
      return frame.db > minSpeechDb && frame.db - toDb(current) > vadMarginDb;
    },
    floorDb: (): number | null => (floor === null ? null : toDb(floor)),
    reset(): void {
      floor = null;
    },
  };
}

// Average over dimensions of one frame's squared distance from the wearer's mean, in the
// wearer's variances.
function frameDistance(profile: WearerVoiceprint, mfcc: Float64Array, offset: number): number {
  let distance = 0;
  for (let d = 0; d < IDENTITY_DIMS; d++) {
    const diff = at(mfcc, offset + d) - at(profile.mfccMean, d);
    distance += (diff * diff) / Math.max(at(profile.mfccVar, d), MIN_VARIANCE);
  }
  return distance / IDENTITY_DIMS;
}

// 1 at or below good, -1 at or beyond bad, linear between.
function ramp(value: number, good: number, bad: number): number {
  return Math.max(-1, Math.min(1, 1 - (2 * (value - good)) / (bad - good)));
}

// How much voiced audio sounds like the wearer: timbre from -1 to 1, tipped by loudness.
function wearerScore(mahalanobis: number, loudnessDb: number): number {
  const timbre = ramp(mahalanobis, SELF_DISTANCE, OTHER_DISTANCE);
  const loudness = ramp(-loudnessDb, -NEAR_FIELD_DB, -FAR_FIELD_DB);
  return timbre + LOUDNESS_WEIGHT * loudness;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

// The wearer's voice from the briefing they just spoke. Null with under half a second of voiced
// speech.
export function enrollWearerVoiceprint(
  pcmChunks: readonly Uint8Array[],
  options: Pick<AcousticClassifierOptions, "vadMarginDb" | "minSpeechDb"> = {},
): WearerVoiceprint | null {
  const vad = voiceDetector(
    options.vadMarginDb ?? DEFAULTS.vadMarginDb,
    options.minSpeechDb ?? DEFAULTS.minSpeechDb,
  );
  const sum = new Float64Array(IDENTITY_DIMS);
  const sumSquares = new Float64Array(IDENTITY_DIMS);
  const levels: number[] = [];
  let centroid = 0;
  const frames = framer((frame) => {
    if (!vad.isVoiced(frame) || frame.zcr > VOICED_MAX_ZCR) return;
    for (let d = 0; d < IDENTITY_DIMS; d++) {
      const c = at(frame.mfcc, d + 1);
      sum[d] = at(sum, d) + c;
      sumSquares[d] = at(sumSquares, d) + c * c;
    }
    centroid += frame.centroidHz;
    levels.push(frame.db);
  });
  for (const chunk of pcmChunks) frames.push(chunk);
  const count = levels.length;
  if (count * HOP_MS < MIN_ENROLL_MS) return null;
  const mfccMean = Array.from(sum, (value) => value / count);
  return {
    mfccMean,
    mfccVar: Array.from(sumSquares, (value, d) =>
      Math.max(0, value / count - at(mfccMean, d) ** 2),
    ),
    centroidHz: centroid / count,
    rmsDb: median(levels),
    voicedMs: count * HOP_MS,
  };
}

// Tracks speech in a live stream and, with the wearer's voiceprint, whose it is. Each decision
// looks back over the voiced frames of the current speech, up to windowMs of them.
export function createAcousticClassifier(
  profile: WearerVoiceprint | null,
  options: AcousticClassifierOptions = {},
): AcousticClassifier {
  const settings = { ...DEFAULTS, ...options };
  const onsetFrames = Math.max(1, Math.round(settings.onsetMs / HOP_MS));
  const minVoicedFrames = Math.max(1, Math.round(settings.minVoicedMs / HOP_MS));
  const vad = voiceDetector(settings.vadMarginDb, settings.minSpeechDb);

  // The current speech's voiced frames in a ring: when each ended, its level and its distance.
  const capacity = Math.ceil(settings.windowMs / HOP_MS) + 1;
  const windowEndMs = new Float64Array(capacity);
  const windowDb = new Float64Array(capacity);
  const windowDistance = new Float64Array(capacity);
  let windowHead = 0;
  let windowSize = 0;

  let startedAtMs: number | null = null;
  let voicedRun = 0;
  let runStartMs = 0;
  let lastFrameVoiced = false;
  let lastVoicedEndMs: number | null = null;
  let speechActive = false;
  let role: SpeakerRole = "unknown";
  let score: number | null = null;
  let wearerSpeaking = false;
  let selfFrames = 0;
  let otherFrames = 0;
  let events: AcousticEvent[] = [];
  let nowMs = 0;

  function resetSpeech(): void {
    windowHead = 0;
    windowSize = 0;
    role = "unknown";
    score = null;
    wearerSpeaking = false;
    selfFrames = 0;
    otherFrames = 0;
  }

  function judge(frame: Readonly<Frame>, endMs: number): void {
    if (profile === null) return;
    const newest = (windowHead + windowSize) % capacity;
    if (windowSize === capacity) windowHead = (windowHead + 1) % capacity;
    else windowSize++;
    windowEndMs[newest] = endMs;
    windowDb[newest] = frame.db;
    windowDistance[newest] = frameDistance(profile, frame.mfcc, 1);
    while (at(windowEndMs, windowHead) <= endMs - settings.windowMs) {
      windowHead = (windowHead + 1) % capacity;
      windowSize--;
    }
    if (windowSize < minVoicedFrames) return;
    let distance = 0;
    let db = 0;
    for (let i = 0; i < windowSize; i++) {
      const slot = (windowHead + i) % capacity;
      distance += at(windowDistance, slot);
      db += at(windowDb, slot);
    }
    score = wearerScore(Math.sqrt(distance / windowSize), db / windowSize - profile.rmsDb);
    role =
      score >= settings.selfThreshold
        ? "self"
        : score <= settings.otherThreshold
          ? "other"
          : "unknown";
    if (role === "self") selfFrames++;
    if (role === "other") otherFrames++;
    if (!wearerSpeaking && role === "self") {
      // The wearer has been speaking for at most the window it took to recognise them.
      const atMs = Math.max(runStartMs, endMs - settings.windowMs);
      events.push({ type: "wearer_onset", atMs, detectedAtMs: endMs });
    }
    // Once heard, the wearer is speaking until someone else clearly is.
    if (role !== "unknown") wearerSpeaking = role === "self";
  }

  function endSpeech(endMs: number): void {
    const atMs = lastVoicedEndMs ?? endMs;
    const silenceMs = endMs - atMs;
    const speaker: SpeakerRole =
      selfFrames > otherFrames ? "self" : otherFrames > selfFrames ? "other" : "unknown";
    events.push({ type: "speech_end", atMs, silenceMs, role: speaker });
    if (speaker === "other") events.push({ type: "other_speech_end", atMs, silenceMs });
    speechActive = false;
    resetSpeech();
  }

  const frames = framer((frame, received) => {
    const startMs = nowMs - (received - frame.startSample) / SAMPLES_PER_MS;
    const endMs = startMs + FRAME_MS;
    lastFrameVoiced = vad.isVoiced(frame);
    if (!lastFrameVoiced) {
      voicedRun = 0;
      if (speechActive && endMs - (lastVoicedEndMs ?? endMs) >= settings.hangoverMs) {
        endSpeech(endMs);
      }
      return;
    }
    if (voicedRun === 0 && !speechActive) runStartMs = startMs;
    voicedRun++;
    lastVoicedEndMs = endMs;
    if (!speechActive) {
      if (voicedRun < onsetFrames) return;
      speechActive = true;
      resetSpeech();
      events.push({ type: "speech_start", atMs: runStartMs });
    }
    if (frame.zcr <= VOICED_MAX_ZCR) judge(frame, endMs);
  });

  function push(pcm: Uint8Array, pushedAtMs: number): AcousticSnapshot {
    events = [];
    nowMs = pushedAtMs;
    startedAtMs ??= pushedAtMs - pcm.length / 2 / SAMPLES_PER_MS;
    frames.push(pcm);
    return {
      role: speechActive ? role : "unknown",
      speechActive,
      wearerSpeaking: speechActive && wearerSpeaking,
      silenceMs: lastFrameVoiced ? 0 : Math.max(0, nowMs - (lastVoicedEndMs ?? startedAtMs)),
      selfScore: speechActive ? score : null,
      noiseFloorDb: vad.floorDb(),
      events,
    };
  }

  function reset(): void {
    frames.reset();
    vad.reset();
    startedAtMs = null;
    voicedRun = 0;
    lastFrameVoiced = false;
    lastVoicedEndMs = null;
    speechActive = false;
    resetSpeech();
  }

  return { profile, push, reset };
}
