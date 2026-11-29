// Fetches the speaker verification model the relay's voiceprints use into apps/relay/models,
// which git ignores, and checks it against its SHA-256. The model is 3D-Speaker's ERes2Net,
// trained on VoxCeleb (English), 26.5 MB, under the Apache License 2.0, in the ONNX form
// sherpa-onnx publishes. A file that is already there and whole is left alone.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RELAY_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx";
const URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${NAME}`;
const SHA_256 = "c4947caf150b8502fdd75bbe4089b971ab1ec42e90ee3ba547faca2cde44d9ee";
const path = resolve(RELAY_DIR, "models", NAME);

const whole = (bytes) => createHash("sha256").update(bytes).digest("hex") === SHA_256;

if (existsSync(path) && whole(readFileSync(path))) {
  console.log(`voice model: already at ${path}`);
} else {
  console.log(`voice model: fetching ${URL}`);
  const response = await fetch(URL);
  if (!response.ok) {
    console.error(`voice model: the download answered ${response.status}`);
    process.exit(1);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!whole(bytes)) {
    console.error("voice model: the download does not match its SHA-256, so it was not kept");
    process.exit(1);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  console.log(`voice model: wrote ${path}`);
}
console.log(
  `voice model: to turn voiceprints on, add this line to the repository root .env:\nVOICE_MODEL_PATH=./${relative(RELAY_DIR, path)}`,
);
