import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import type { VoiceprintPort } from "./voiceprint";

const SAMPLE_RATE = 16_000;

// The part of sherpa-onnx-node this adapter uses. The package ships no types.
type Stream = {
  acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
  inputFinished(): void;
};
type Extractor = {
  createStream(): Stream;
  isReady(stream: Stream): boolean;
  // external false copies the embedding out of the extractor's memory.
  compute(stream: Stream, external: boolean): Float32Array;
};
type Sherpa = {
  SpeakerEmbeddingExtractor: new (config: {
    model: string;
    numThreads: number;
    debug: boolean;
  }) => Extractor;
};

// The library is built against glibc, so it loads on Debian and not on Alpine.
function loadSherpa(): Sherpa {
  try {
    return createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
  } catch (cause) {
    throw new Error(
      "the voiceprint library did not load on this system; on Linux it needs glibc, so not an Alpine image",
      { cause },
    );
  }
}

// A speaker verification model run in this process by sherpa-onnx. The native library is loaded
// only here, so a relay with no model never needs it. Measured on Nov 29 with 3D-Speaker's
// ERes2Net on an M-series laptop: about 15 ms for each second of speech, on one thread.
export function createSherpaVoiceprint(options: { modelPath: string }): VoiceprintPort {
  if (!existsSync(options.modelPath)) {
    throw new Error(
      `voiceprint model not found at ${options.modelPath}; run pnpm --filter @wingman/relay voice:model`,
    );
  }
  const extractor = new (loadSherpa().SpeakerEmbeddingExtractor)({
    model: options.modelPath,
    numThreads: 1,
    debug: false,
  });
  return {
    embed(pcm) {
      const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      const samples = new Float32Array(pcm.byteLength >> 1);
      for (let index = 0; index < samples.length; index++) {
        samples[index] = view.getInt16(index * 2, true) / 32_768;
      }
      try {
        const stream = extractor.createStream();
        stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples });
        stream.inputFinished();
        return extractor.isReady(stream) ? extractor.compute(stream, false) : null;
      } catch (cause) {
        console.warn(
          `[relay] voiceprint failed: ${cause instanceof Error ? cause.constructor.name : typeof cause}`,
        );
        return null;
      }
    },
  };
}
