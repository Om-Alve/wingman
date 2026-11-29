import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { VoiceprintPort } from "../ports/voiceprint";
import {
  cosine,
  createWearerVoiceprints,
  MAX_SPEECH_SECONDS,
  MIN_SPEECH_SECONDS,
  OTHER_MAX,
  SELF_MIN,
} from "./voiceprint";

const BYTES_PER_SECOND = 32_000;

// A stretch of speech whose every byte is its voice: the fake embedding turns by that angle, in
// degrees, so two voices are as alike as the cosine of the angle between them.
const speech = (degrees: number, seconds = 2) =>
  new Uint8Array(seconds * BYTES_PER_SECOND).fill(degrees);

function anglePort(): VoiceprintPort & { heard: Uint8Array[] } {
  const heard: Uint8Array[] = [];
  return {
    heard,
    embed(pcm) {
      heard.push(pcm);
      const radians = ((pcm[0] ?? 0) * Math.PI) / 180;
      return Float32Array.of(Math.cos(radians), Math.sin(radians));
    },
  };
}

const degreesAt = (alike: number) => (Math.acos(alike) * 180) / Math.PI;

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cosine", () => {
  test("is 1 for one direction, 0 across, and 0 against silence", () => {
    expect(cosine(Float32Array.of(2, 0), Float32Array.of(5, 0))).toBeCloseTo(1);
    expect(cosine(Float32Array.of(1, 0), Float32Array.of(0, 3))).toBeCloseTo(0);
    expect(cosine(Float32Array.of(0, 0), Float32Array.of(1, 1))).toBe(0);
  });
});

describe("wearer voiceprints", () => {
  test("a wearer with no voiceprint has every voice unknown, and nothing is embedded", () => {
    const port = anglePort();
    const voiceprints = createWearerVoiceprints(port);
    expect(voiceprints.judge("u1", speech(0))).toEqual({ role: "unknown", alike: null });
    expect(port.heard).toEqual([]);
  });

  test("speech is the wearer's at the bar, someone else's under the other, and unknown between", () => {
    const voiceprints = createWearerVoiceprints(anglePort());
    voiceprints.enroll("u1", speech(0));
    expect(voiceprints.judge("u1", speech(0)).role).toBe("self");
    expect(voiceprints.judge("u1", speech(Math.floor(degreesAt(SELF_MIN)))).role).toBe("self");
    expect(voiceprints.judge("u1", speech(Math.ceil(degreesAt(SELF_MIN)))).role).toBe("unknown");
    expect(voiceprints.judge("u1", speech(Math.floor(degreesAt(OTHER_MAX)))).role).toBe("unknown");
    expect(voiceprints.judge("u1", speech(Math.ceil(degreesAt(OTHER_MAX)))).role).toBe("other");
    expect(voiceprints.judge("u1", speech(90)).role).toBe("other");
    expect(voiceprints.judge("u1", speech(60)).alike).toBeCloseTo(0.5);
  });

  test("one wearer's voiceprint says nothing of another wearer's speech", () => {
    const voiceprints = createWearerVoiceprints(anglePort());
    voiceprints.enroll("u1", speech(0));
    expect(voiceprints.judge("u2", speech(0)).role).toBe("unknown");
  });

  test("too little speech neither enrolls nor is judged", () => {
    const port = anglePort();
    const voiceprints = createWearerVoiceprints(port);
    const short = new Uint8Array(MIN_SPEECH_SECONDS * BYTES_PER_SECOND - 2);
    voiceprints.enroll("u1", short);
    expect(voiceprints.judge("u1", speech(0)).role).toBe("unknown");
    voiceprints.enroll("u1", speech(0));
    port.heard.length = 0;
    expect(voiceprints.judge("u1", short).role).toBe("unknown");
    expect(port.heard).toEqual([]);
  });

  test("a long stretch is judged by its end", () => {
    const port = anglePort();
    const voiceprints = createWearerVoiceprints(port);
    voiceprints.enroll("u1", speech(0));
    const long = new Uint8Array((MAX_SPEECH_SECONDS + 3) * BYTES_PER_SECOND);
    long.fill(90, 0, 3 * BYTES_PER_SECOND);
    expect(voiceprints.judge("u1", long).role).toBe("self");
    expect(port.heard.at(-1)?.byteLength).toBe(MAX_SPEECH_SECONDS * BYTES_PER_SECOND);
  });

  test("each briefing adds to the voiceprint by its seconds of speech", () => {
    const voiceprints = createWearerVoiceprints(anglePort());
    voiceprints.enroll("u1", speech(0, 2));
    voiceprints.enroll("u1", speech(90, 6));
    // The sum leans three to one towards the longer briefing: about 72 degrees.
    expect(voiceprints.judge("u1", speech(72)).role).toBe("self");
    expect(voiceprints.judge("u1", speech(0)).role).toBe("unknown");
  });

  test("speech that gives no embedding neither enrolls nor is judged", () => {
    let answers = true;
    const voiceprints = createWearerVoiceprints({
      embed: () => (answers ? Float32Array.of(1, 0) : null),
    });
    answers = false;
    voiceprints.enroll("u1", speech(0));
    answers = true;
    expect(voiceprints.judge("u1", speech(0)).role).toBe("unknown");
    voiceprints.enroll("u1", speech(0));
    answers = false;
    expect(voiceprints.judge("u1", speech(0)).role).toBe("unknown");
  });

  test("learning a voice logs seconds and never sound", () => {
    const logged = vi.spyOn(console, "log").mockImplementation(() => undefined);
    createWearerVoiceprints(anglePort()).enroll("u1", speech(0, 3));
    expect(logged.mock.calls).toEqual([["[relay] wearer voiceprint learned from 3.0 s of speech"]]);
  });
});
