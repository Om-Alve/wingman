import type { SpeakerRole } from "@wingman/shared";
import type { VoiceprintPort } from "../ports/voiceprint";

// 16 kHz, 16-bit, mono PCM.
const BYTES_PER_SECOND = 32_000;

// How alike a stretch of speech must be to the wearer's voiceprint to be the wearer's, and how
// unlike to be someone else's. Between the two the voice says nothing, and the turn is decided as
// it is without a voiceprint. Measured on Nov 29 with `eval:voice`, on synthetic voices only: ten
// voices, each enrolled on one briefing of 2 to 4 s and judged on four lines of 1.5 s or more
// from every voice. The wearer's own 40 lines scored 0.61 to 0.84, and 0.45 at the lowest under
// noise as loud as a third of the speech, so none came near OTHER_MAX. Of 360 lines in other
// voices, 309 scored 0.3 or less. Two pairs of voices from one maker reached 0.66 against each
// other, and at a bar of 0.6 one to three of their lines were taken for the wearer's; at 0.7
// none was, and 32 of the wearer's 40 lines still were. The rest are left to the words.
export const SELF_MIN = 0.7;
export const OTHER_MAX = 0.3;
// Shorter speech scores too widely to tell: the wearer's lines under 1.5 s scored as low as 0.3.
export const MIN_SPEECH_SECONDS = 1.5;
// The end of a long stretch tells as much as the whole, and bounds the time an embedding takes.
export const MAX_SPEECH_SECONDS = 4;

// alike is how alike the speech and the voiceprint are, from -1 to 1, and null when nothing was
// compared: the wearer has no voiceprint, there was too little speech, or it gave no embedding.
export type Judged = { role: SpeakerRole; alike: number | null };

const NOT_COMPARED: Judged = { role: "unknown", alike: null };

export type WearerVoiceprints = {
  // Learns a wearer's voice from speech known to be theirs, such as a briefing they held the
  // glasses to say. Each one adds to what is known.
  enroll(uid: string, pcm: Uint8Array): void;
  // Whose voice a stretch of speech is, to that wearer: unknown when nothing was compared, and
  // when the voice is neither clearly theirs nor clearly not.
  judge(uid: string, pcm: Uint8Array): Judged;
};

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let index = 0; index < a.length; index++) {
    const x = a[index] ?? 0;
    const y = b[index] ?? 0;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

const seconds = (pcm: Uint8Array) => pcm.byteLength / BYTES_PER_SECOND;

// Voiceprints live in memory only: a restart forgets them, and the next briefing learns again.
export function createWearerVoiceprints(port: VoiceprintPort): WearerVoiceprints {
  // Each wearer's embeddings summed, each weighed by its seconds of speech. Only the direction
  // of the sum is compared.
  const prints = new Map<string, Float32Array>();

  return {
    enroll(uid, pcm) {
      if (seconds(pcm) < MIN_SPEECH_SECONDS) return;
      const embedding = port.embed(pcm);
      if (embedding === null) return;
      const norm = Math.sqrt(embedding.reduce((sum, value) => sum + value * value, 0));
      if (norm === 0) return;
      const weight = seconds(pcm) / norm;
      const known = prints.get(uid);
      prints.set(
        uid,
        embedding.map((value, index) => (known?.[index] ?? 0) + value * weight),
      );
      console.log(`[relay] wearer voiceprint learned from ${seconds(pcm).toFixed(1)} s of speech`);
    },

    judge(uid, pcm) {
      const print = prints.get(uid);
      if (print === undefined || seconds(pcm) < MIN_SPEECH_SECONDS) return NOT_COMPARED;
      // Whole samples from the end.
      const from = Math.max(0, pcm.byteLength - MAX_SPEECH_SECONDS * BYTES_PER_SECOND) & ~1;
      const embedding = port.embed(pcm.subarray(from));
      if (embedding === null) return NOT_COMPARED;
      const alike = cosine(print, embedding);
      if (alike >= SELF_MIN) return { role: "self", alike };
      return { role: alike <= OTHER_MAX ? "other" : "unknown", alike };
    },
  };
}
