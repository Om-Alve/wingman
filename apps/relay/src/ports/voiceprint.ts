// A voice as numbers: the speaker embedding of some speech. Two embeddings of one person's speech
// point the same way, whatever was said.
export interface VoiceprintPort {
  // pcm is 16 kHz, 16-bit signed little-endian, mono. Null when the sound gave no embedding.
  // The answer comes in the same tick, so a turn is attributed before anything acts on it.
  embed(pcm: Uint8Array): Float32Array | null;
}
