// Guesses that a speaker has finished their turn a few hundred milliseconds into a pause,
// from 16 kHz mono linear16 audio and the transcript so far, before a recogniser that ends
// turns on a silence timer would. A guess is only a head start: the recogniser still ends
// the turn.

export type TurnDetectorSignal =
  | { type: "eager_turn_end"; confidence: number; silenceMs: number }
  | { type: "turn_resumed" };

// How the voice moved over the last 400 ms of speech before the pause.
export type ProsodyFeatures = {
  // Semitones per second; positive rises. Null when too little of it had a pitch.
  pitchSlope: number | null;
  // How far the loudness fell, in dB; positive falls.
  energyDropDb: number;
};

export type TurnScoreInput = {
  // Changes with each pause, so a scorer can keep work for one pause.
  pauseId: number;
  silenceMs: number;
  // The transcript of the utterance, or "" when none arrived since it began.
  text: string;
  prosody: ProsodyFeatures;
  // Up to the last 8 seconds of the utterance as 16 kHz samples from -1 to 1, the input of
  // audio turn models such as Smart Turn. Built on each call.
  audio(): Float32Array;
};

// Scores how likely the turn is over, from 0 to 1. Null means no answer yet: the detector
// asks again on each frame of the same pause, so a model that runs asynchronously can start
// on the first call and answer once it has finished.
export interface TurnEndpointScorer {
  score(input: TurnScoreInput): number | null;
}

export type TurnDetectorOptions = {
  scorer?: TurnEndpointScorer;
  threshold?: number;
  minPauseMs?: number;
};

export type TurnDetector = {
  pushAudio(pcm: Uint8Array, nowMs: number): TurnDetectorSignal | null;
  updateText(text: string, nowMs: number): void;
  reset(): void;
};

const SAMPLE_RATE = 16_000;
const FRAME_SAMPLES = 320;
const FRAME_MS = 20;
const AUDIO_SAMPLES = 8 * SAMPLE_RATE;
// The noise floor is the quietest frame of the last 3 seconds; speech is 10 dB above it.
const FLOOR_FRAMES = 150;
const SPEECH_MARGIN_DB = 10;
const MIN_SPEECH_DB = -50;
const PROSODY_FRAMES = 20;
// An utterance needs this many frames with a pitch before a pause in it may end a turn.
// Noise, however loud, has no pitch.
const MIN_PITCHED_FRAMES = 10;
// Speech this long ends a pause, so a click or a breath does not.
const RESUME_FRAMES = 3;
// Past this much silence the recogniser has ended the turn, and the next speech is new.
const MAX_PAUSE_MS = 2_000;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

// How finished the words look from their final punctuation: a question or sentence end looks
// done, a comma, dash, or ellipsis looks cut off, and bare words say nothing.
export function textCompleteness(text: string): number {
  const trimmed = text.trim().replace(/["')\]]+$/, "");
  if (/(\.\.\.|…|[,;:\-–—])$/.test(trimmed)) return 0.1;
  if (trimmed.endsWith("?")) return 0.95;
  if (/[.!]$/.test(trimmed)) return 0.85;
  return 0.5;
}

// A clear fall, as at the end of a statement, or a clear rise, as at the end of a question,
// sounds finished; a level voice holding its loudness sounds mid-thought.
export function prosodyCompleteness({ pitchSlope, energyDropDb }: ProsodyFeatures): number {
  const contour =
    pitchSlope === null ? 0.5 : 0.2 + 0.8 * clamp01(Math.max(-pitchSlope - 2, pitchSlope - 3) / 10);
  return 0.7 * contour + 0.3 * (0.3 + 0.7 * clamp01(energyDropDb / 8));
}

// Words and voice weigh equally, and the score grows as the pause lengthens.
export const heuristicScorer: TurnEndpointScorer = {
  score({ silenceMs, text, prosody }) {
    const voice = prosodyCompleteness(prosody);
    const base = text.trim() === "" ? voice : (textCompleteness(text) + voice) / 2;
    return base + (1 - base) * 0.25 * clamp01((silenceMs - 200) / 1_000);
  },
};

function decibels(samples: Float32Array): number {
  const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
  return rms === 0 ? -100 : Math.max(-100, 20 * Math.log10(rms));
}

const HALF_RATE = SAMPLE_RATE / 2;
const MIN_LAG = Math.floor(HALF_RATE / 350);
const MAX_LAG = Math.ceil(HALF_RATE / 80);

// The fundamental frequency from 80 to 350 Hz by normalised autocorrelation, or null when the
// window is not periodic enough to have one.
export function pitchOf(window: Float32Array): number | null {
  // Averaging pairs halves the rate: the voice band survives and the search costs a quarter.
  const x = new Float32Array(window.length >> 1);
  for (let i = 0; i < x.length; i++) x[i] = ((window[2 * i] ?? 0) + (window[2 * i + 1] ?? 0)) / 2;
  const offset = mean(Array.from(x));
  for (let i = 0; i < x.length; i++) x[i] = (x[i] ?? 0) - offset;
  const clarity = new Float32Array(MAX_LAG + 2);
  for (let lag = MIN_LAG - 1; lag <= MAX_LAG + 1; lag++) {
    let xy = 0;
    let xx = 0;
    let yy = 0;
    for (let i = 0; i + lag < x.length; i++) {
      const a = x[i] ?? 0;
      const b = x[i + lag] ?? 0;
      xy += a * b;
      xx += a * a;
      yy += b * b;
    }
    clarity[lag] = xx === 0 || yy === 0 ? 0 : xy / Math.sqrt(xx * yy);
  }
  const best = Math.max(...clarity.subarray(MIN_LAG, MAX_LAG + 1));
  if (best < 0.5) return null;
  // The shortest strong period, so a multiple of the period is not taken for it.
  for (let lag = MIN_LAG; lag <= MAX_LAG; lag++) {
    const [before, here, after] = [clarity[lag - 1] ?? 0, clarity[lag] ?? 0, clarity[lag + 1] ?? 0];
    if (here < 0.9 * best || here < before || here < after) continue;
    const curve = before - 2 * here + after;
    return HALF_RATE / (lag + (curve === 0 ? 0 : (0.5 * (before - after)) / curve));
  }
  return null;
}

type Frame = { energyDb: number; loud: boolean; f0: number | null };

function slopeOf(points: ReadonlyArray<readonly [number, number]>): number {
  const meanT = mean(points.map(([t]) => t));
  const meanY = mean(points.map(([, y]) => y));
  let num = 0;
  let den = 0;
  for (const [t, y] of points) {
    num += (t - meanT) * (y - meanY);
    den += (t - meanT) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

function prosodyOf(frames: readonly Frame[]): ProsodyFeatures {
  const pitched = frames.flatMap(({ f0 }, index) =>
    f0 === null ? [] : [[index * (FRAME_MS / 1000), 12 * Math.log2(f0 / 100)] as const],
  );
  // Points far from the median pitch are octave slips.
  const median = pitched.map(([, semitones]) => semitones).sort((a, b) => a - b)[
    pitched.length >> 1
  ];
  const steady = pitched.filter(([, semitones]) => Math.abs(semitones - (median ?? 0)) <= 7);
  const loud = frames.filter((frame) => frame.loud).map((frame) => frame.energyDb);
  return {
    pitchSlope: steady.length < 4 ? null : slopeOf(steady),
    energyDropDb:
      loud.length < 6 ? 0 : mean(loud.slice(0, loud.length >> 1)) - mean(loud.slice(-3)),
  };
}

type Pause = { id: number; prosody: ProsodyFeatures; fired: boolean };

export function createTurnDetector(options: TurnDetectorOptions = {}): TurnDetector {
  const { scorer = heuristicScorer, threshold = 0.6, minPauseMs = 240 } = options;

  // The last 8 seconds of audio, a ring indexed by the count of samples seen.
  const recent = new Float32Array(AUDIO_SAMPLES);
  let samplesSeen = 0;
  let oddByte: number | null = null;
  const floor: number[] = [];

  let frames: Frame[] = [];
  let pitchedFrames = 0;
  let loudRun = 0;
  let quietRun = 0;
  let utterance: { startSample: number; startMs: number } | null = null;
  let pause: Pause | null = null;
  let pauses = 0;
  let text = { value: "", atMs: Number.NEGATIVE_INFINITY };

  function samplesSince(start: number): Float32Array {
    const from = Math.max(start, samplesSeen - recent.length);
    return Float32Array.from(
      { length: samplesSeen - from },
      (_, i) => recent[(from + i) % recent.length] ?? 0,
    );
  }

  function endUtterance(): void {
    frames = [];
    pitchedFrames = 0;
    loudRun = 0;
    quietRun = 0;
    utterance = null;
    pause = null;
  }

  function speech(nowMs: number): TurnDetectorSignal | null {
    loudRun++;
    utterance ??= { startSample: samplesSeen - FRAME_SAMPLES, startMs: nowMs };
    if (loudRun < RESUME_FRAMES) return null;
    quietRun = 0;
    if (pause === null) return null;
    const resumed = pause.fired;
    pause = null;
    return resumed ? { type: "turn_resumed" } : null;
  }

  function silence(): TurnDetectorSignal | null {
    loudRun = 0;
    quietRun++;
    const silenceMs = quietRun * FRAME_MS;
    if (silenceMs > MAX_PAUSE_MS) endUtterance();
    if (utterance === null || pitchedFrames < MIN_PITCHED_FRAMES) return null;
    pauses += pause === null ? 1 : 0;
    pause ??= {
      id: pauses,
      prosody: prosodyOf(frames.slice(-PROSODY_FRAMES - quietRun, -quietRun)),
      fired: false,
    };
    if (pause.fired || silenceMs < minPauseMs) return null;
    const { startSample, startMs } = utterance;
    const confidence = scorer.score({
      pauseId: pause.id,
      silenceMs,
      text: text.atMs >= startMs ? text.value : "",
      prosody: pause.prosody,
      audio: () => samplesSince(startSample),
    });
    if (confidence === null || confidence < threshold) return null;
    pause.fired = true;
    return { type: "eager_turn_end", confidence, silenceMs };
  }

  function frameEnded(nowMs: number): TurnDetectorSignal | null {
    const samples = samplesSince(samplesSeen - FRAME_SAMPLES);
    const energyDb = decibels(samples);
    floor.push(energyDb);
    if (floor.length > FLOOR_FRAMES) floor.shift();
    const loud = energyDb >= MIN_SPEECH_DB && energyDb >= Math.min(...floor) + SPEECH_MARGIN_DB;
    const f0 = loud ? pitchOf(samplesSince(samplesSeen - 2 * FRAME_SAMPLES)) : null;
    frames.push({ energyDb, loud, f0 });
    if (frames.length > 2 * PROSODY_FRAMES) frames.shift();
    if (f0 !== null) pitchedFrames++;
    return loud ? speech(nowMs) : silence();
  }

  return {
    pushAudio(pcm, nowMs) {
      let signal: TurnDetectorSignal | null = null;
      for (const byte of pcm) {
        if (oddByte === null) {
          oddByte = byte;
          continue;
        }
        recent[samplesSeen % recent.length] = (((oddByte | (byte << 8)) << 16) >> 16) / 32_768;
        samplesSeen++;
        oddByte = null;
        if (samplesSeen % FRAME_SAMPLES === 0) signal = frameEnded(nowMs) ?? signal;
      }
      return signal;
    },

    updateText(value, atMs) {
      text = { value, atMs };
    },

    // Starts a new utterance; the noise floor carries over.
    reset() {
      endUtterance();
      text = { value: "", atMs: Number.NEGATIVE_INFINITY };
    },
  };
}
