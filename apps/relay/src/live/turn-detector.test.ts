import { describe, expect, test } from "vitest";
import {
  createTurnDetector,
  pitchOf,
  type TurnDetector,
  type TurnDetectorSignal,
  type TurnScoreInput,
  textCompleteness,
} from "./turn-detector";

const RATE = 16_000;

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// A voice with five harmonics whose pitch and loudness glide linearly over its length, on a
// faint noise floor.
function voice(
  ms: number,
  { hz, gain = [1, 1] }: { hz: [number, number]; gain?: [number, number] },
): Float32Array {
  const length = (ms * RATE) / 1000;
  const noise = random(ms);
  const samples = new Float32Array(length);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const at = i / length;
    phase += (2 * Math.PI * (hz[0] + (hz[1] - hz[0]) * at)) / RATE;
    let sample = 0;
    for (let k = 1; k <= 5; k++) sample += Math.sin(k * phase) / k;
    samples[i] = 0.06 * (gain[0] + (gain[1] - gain[0]) * at) * sample + (noise() - 0.5) * 1e-3;
  }
  return samples;
}

function noise(ms: number, level: (atMs: number) => number = () => 1e-3, seed = 7): Float32Array {
  const next = random(seed);
  return Float32Array.from({ length: (ms * RATE) / 1000 }, (_, i) => {
    return (next() - 0.5) * 2 * level((i * 1000) / RATE);
  });
}

function pcm(samples: Float32Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => {
    view.setInt16(2 * i, Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), true);
  });
  return bytes;
}

type Heard = { atMs: number; signal: TurnDetectorSignal };

// Feeds the audio in 20 ms chunks on a clock that the caller carries between calls.
function feed(detector: TurnDetector, samples: Float32Array, clock: { ms: number }): Heard[] {
  const heard: Heard[] = [];
  const bytes = pcm(samples);
  for (let at = 0; at < bytes.length; at += 640) {
    clock.ms += 20;
    const signal = detector.pushAudio(bytes.subarray(at, at + 640), clock.ms);
    if (signal !== null) heard.push({ atMs: clock.ms, signal });
  }
  return heard;
}

const QUESTION = { hz: [190, 290] as [number, number] };
const STATEMENT = { hz: [210, 140] as [number, number], gain: [1, 0.3] as [number, number] };
const LEVEL = { hz: [180, 181] as [number, number] };

// Lead-in noise, then 500 ms of level voice and 400 ms with the given contour, then the text.
function speak(
  detector: TurnDetector,
  clock: { ms: number },
  ending: Parameters<typeof voice>[1],
  text: string | null,
): Heard[] {
  const heard = [
    ...feed(detector, noise(300), clock),
    ...feed(detector, voice(500, { hz: [ending.hz[0], ending.hz[0]] }), clock),
    ...feed(detector, voice(400, ending), clock),
  ];
  if (text !== null) detector.updateText(text, clock.ms);
  return heard;
}

describe("createTurnDetector", () => {
  test("a finished question and a 240 ms pause give one eager turn end", () => {
    const detector = createTurnDetector();
    const clock = { ms: 0 };
    expect(speak(detector, clock, QUESTION, "So what are you working on?")).toEqual([]);
    const speechEndMs = clock.ms;
    const heard = feed(detector, noise(800), clock);

    expect(heard).toHaveLength(1);
    const [{ atMs, signal }] = heard as [Heard];
    expect(signal.type).toBe("eager_turn_end");
    if (signal.type !== "eager_turn_end") return;
    expect(signal.silenceMs).toBeGreaterThanOrEqual(220);
    expect(signal.silenceMs).toBeLessThanOrEqual(300);
    expect(atMs - speechEndMs).toBe(signal.silenceMs);
    expect(signal.confidence).toBeGreaterThan(0.8);
  });

  test("a falling, fading statement ends the turn early too", () => {
    const detector = createTurnDetector();
    const clock = { ms: 0 };
    speak(detector, clock, STATEMENT, "I build study tools for students.");
    const heard = feed(detector, noise(800), clock);

    expect(heard.map(({ signal }) => signal.type)).toEqual(["eager_turn_end"]);
  });

  test("a level voice trailing off on 'and...' holds off for the whole pause", () => {
    const detector = createTurnDetector();
    const clock = { ms: 0 };
    speak(detector, clock, LEVEL, "So we could ship it on Monday and...");

    expect(feed(detector, noise(1_900), clock)).toEqual([]);
  });

  test("without a transcript the voice alone decides", () => {
    const rising = createTurnDetector();
    const level = createTurnDetector();
    const clock = { ms: 0 };
    speak(rising, clock, QUESTION, null);
    speak(level, { ms: 0 }, LEVEL, null);

    expect(feed(rising, noise(800), clock).map(({ signal }) => signal.type)).toEqual([
      "eager_turn_end",
    ]);
    expect(feed(level, noise(1_900), { ms: clock.ms })).toEqual([]);
  });

  test("speech after an eager turn end resumes the turn once, and the next pause may end it again", () => {
    const detector = createTurnDetector();
    const clock = { ms: 0 };
    speak(detector, clock, QUESTION, "What brings you here?");
    const heard = [
      ...feed(detector, noise(400), clock),
      ...feed(detector, voice(600, QUESTION), clock),
      ...feed(detector, noise(600), clock),
    ];

    expect(heard.map(({ signal }) => signal.type)).toEqual([
      "eager_turn_end",
      "turn_resumed",
      "eager_turn_end",
    ]);
  });

  test("a click in the pause neither resumes the turn nor restarts the silence", () => {
    const detector = createTurnDetector();
    const clock = { ms: 0 };
    speak(detector, clock, QUESTION, "What brings you here?");
    const heard = [
      ...feed(detector, noise(100), clock),
      ...feed(detector, voice(20, QUESTION), clock),
      ...feed(detector, noise(600), clock),
    ];

    expect(heard).toHaveLength(1);
    expect(heard[0]?.signal).toMatchObject({ type: "eager_turn_end", silenceMs: 240 });
  });

  test("background noise that swells, steps up, and settles never ends a turn", () => {
    const detector = createTurnDetector();
    detector.updateText("Right?", 0);
    const swelling = (atMs: number) =>
      (atMs < 2_000 ? 2e-3 : 3e-2) * (1 + 0.4 * Math.sin((2 * Math.PI * atMs) / 700));

    expect(feed(detector, noise(7_000, swelling, 11), { ms: 0 })).toEqual([]);
  });

  test("a scorer gets the pause, the text, the voice's contour, and the utterance audio, and may answer late", () => {
    const inputs: Array<Omit<TurnScoreInput, "audio"> & { audioMs: number }> = [];
    const detector = createTurnDetector({
      scorer: {
        score(input) {
          inputs.push({ ...input, audioMs: (input.audio().length * 1000) / RATE });
          return inputs.length < 3 ? null : 0.9;
        },
      },
    });
    const clock = { ms: 0 };
    speak(detector, clock, QUESTION, "Where are you based?");
    const heard = feed(detector, noise(600), clock);

    expect(heard.map(({ signal }) => signal)).toEqual([
      { type: "eager_turn_end", confidence: 0.9, silenceMs: 280 },
    ]);
    expect(inputs.map(({ silenceMs }) => silenceMs)).toEqual([240, 260, 280]);
    const [first] = inputs;
    expect(new Set(inputs.map(({ pauseId }) => pauseId)).size).toBe(1);
    expect(first?.text).toBe("Where are you based?");
    expect(first?.prosody.pitchSlope).toBeGreaterThan(8);
    expect(first?.audioMs).toBeGreaterThanOrEqual(1_100);
    expect(first?.audioMs).toBeLessThanOrEqual(1_200);
  });

  test("reset forgets the text, and text from before an utterance is not its own", () => {
    const texts: string[] = [];
    const detector = createTurnDetector({
      scorer: {
        score({ text }) {
          texts.push(text);
          return 1;
        },
      },
    });
    const clock = { ms: 0 };
    speak(detector, clock, QUESTION, "First question?");
    feed(detector, noise(300), clock);
    detector.reset();
    detector.updateText("Old words.", clock.ms);
    speak(detector, clock, QUESTION, null);
    feed(detector, noise(300), clock);

    expect(texts).toEqual(["First question?", ""]);
  });

  test("odd-sized chunks are read across their boundaries", () => {
    const detector = createTurnDetector();
    const bytes = pcm(
      Float32Array.from([
        ...noise(300),
        ...voice(500, { hz: [190, 190] }),
        ...voice(400, QUESTION),
        ...noise(600),
      ]),
    );
    const heard: TurnDetectorSignal[] = [];
    for (let at = 0; at < bytes.length; at += 333) {
      const signal = detector.pushAudio(bytes.subarray(at, at + 333), at / 32);
      if (signal !== null) heard.push(signal);
    }

    expect(heard.map((signal) => signal.type)).toEqual(["eager_turn_end"]);
  });
});

describe("pitchOf", () => {
  test.each([90, 150, 220, 320])("finds %d Hz in a harmonic voice", (hz) => {
    const pitch = pitchOf(voice(40, { hz: [hz, hz] }));
    expect(pitch).not.toBeNull();
    expect(Math.abs(12 * Math.log2((pitch ?? 0) / hz))).toBeLessThan(0.5);
  });

  test("finds none in noise", () => {
    expect(pitchOf(noise(40, () => 0.1))).toBeNull();
  });
});

describe("textCompleteness", () => {
  test.each([
    ["What do you work on?", 0.95],
    ["I build study tools.", 0.85],
    ['He said "ship it!"', 0.85],
    ["and then we could...", 0.1],
    ["so the thing is,", 0.1],
    ["we were going to —", 0.1],
    ["we were thinking", 0.5],
    ["", 0.5],
  ])("%j scores %d", (text, score) => {
    expect(textCompleteness(text)).toBe(score);
  });
});
