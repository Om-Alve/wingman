// Scores the wearer's voiceprint on synthesized voices, with the relay's own model and rules and
// no network. Each voice takes a turn as the wearer: it is enrolled on one spoken briefing, and
// every line of every voice is then judged against it, clean and under noise. It prints how many
// of the wearer's lines and of other people's were called the wearer's, someone else's, or left
// undecided, with the scores behind them and the time an embedding takes. It fails when a
// wearer's line is called someone else's or another person's line is called the wearer's.
// macOS only: the voices are the system's. Audio goes to files under the temp directory.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import {
  cosine,
  createWearerVoiceprints,
  MAX_SPEECH_SECONDS,
  MIN_SPEECH_SECONDS,
  OTHER_MAX,
  SELF_MIN,
} from "../src/live/voiceprint.ts";
import { createSherpaVoiceprint } from "../src/ports/voiceprint-sherpa.ts";

const BYTES_PER_SECOND = 32_000;
// Kathy and Junior are one synthesiser at two pitches, and Rishi and Aman share an accent and a
// maker: the nearest this set comes to two people who sound alike.
const VOICES = [
  "Daniel",
  "Karen",
  "Rishi",
  "Aman",
  "Samantha",
  "Fred",
  "Kathy",
  "Ralph",
  "Albert",
  "Junior",
];
const BRIEFING = "Tim Cook from Apple, I want an internship.";
const LINES = [
  "Right.",
  "Sorry, it's loud in here.",
  "What brings you to the event today?",
  "I built a small language model from scratch last year, and I would love to show you how it decodes.",
  "That sounds interesting, but why would a large company not just build this themselves, given the size of their research team?",
];
// Speech this many decibels above white noise. At 5 the noise is as loud as a third of the speech.
const CONDITIONS = [
  { name: "clean", snrDb: null },
  { name: "noise at 15 dB", snrDb: 15 },
  { name: "noise at 5 dB", snrDb: 5 },
];

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`voice eval: config: ${problem}`);
  process.exit(2);
}
const { voiceprintModel } = parsed.config;
if (voiceprintModel === null) {
  console.error(
    "voice eval: needs VOICE_MODEL_PATH. Run pnpm --filter @wingman/relay voice:model, add the line it prints to the repository root .env, then rerun.",
  );
  process.exit(2);
}

// macOS writes extra chunks before the samples, so the header is not a fixed 44 bytes.
function pcmOf(wav) {
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === "data") return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  throw new Error("no data chunk in the WAV file");
}

// A voice this Mac does not have is left out.
function synthesize() {
  const dir = mkdtempSync(join(tmpdir(), "voice-eval-"));
  const say = (voice, text) => {
    const path = join(dir, "line.wav");
    execFileSync(
      "say",
      ["-v", voice, "--file-format=WAVE", "--data-format=LEI16@16000", "-o", path, text],
      { stdio: "ignore" },
    );
    return new Uint8Array(pcmOf(readFileSync(path)));
  };
  try {
    return VOICES.flatMap((voice) => {
      try {
        return [
          { voice, briefing: say(voice, BRIEFING), lines: LINES.map((text) => say(voice, text)) },
        ];
      } catch {
        return [];
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The same noise every run.
function noisy(pcm, snrDb, seed) {
  if (snrDb === null) return pcm;
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let power = 0;
  for (let at = 0; at + 1 < pcm.byteLength; at += 2) power += view.getInt16(at, true) ** 2;
  // Uniform noise between -a and a has an RMS of a over the square root of three.
  const reach = (Math.sqrt(power / (pcm.byteLength / 2)) / 10 ** (snrDb / 20)) * Math.sqrt(3);
  const out = new Uint8Array(pcm.byteLength);
  const outView = new DataView(out.buffer);
  let state = seed;
  for (let at = 0; at + 1 < pcm.byteLength; at += 2) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const sample = view.getInt16(at, true) + (state / 2 ** 31 - 1) * reach;
    outView.setInt16(at, Math.max(-32_768, Math.min(32_767, Math.round(sample))), true);
  }
  return out;
}

const range = (values) =>
  values.length === 0
    ? "none"
    : `${Math.min(...values).toFixed(2)} to ${Math.max(...values).toFixed(2)}`;

const spoken = synthesize();
if (spoken.length < 4) {
  console.error(`voice eval: needs four or more of these voices installed: ${VOICES.join(", ")}`);
  process.exit(2);
}
const port = createSherpaVoiceprint({ modelPath: voiceprintModel });
// The end of a line, as the relay judges it.
const judged = (pcm) =>
  pcm.subarray(Math.max(0, pcm.byteLength - MAX_SPEECH_SECONDS * BYTES_PER_SECOND) & ~1);
const judgingMs = [];

console.log(
  `voices: ${spoken.map(({ voice }) => voice).join(", ")}. Each is enrolled on "${BRIEFING}" (${range(spoken.map(({ briefing }) => briefing.byteLength / BYTES_PER_SECOND))} s).`,
);
console.log(
  `rules: the wearer's at ${SELF_MIN} or more, someone else's at ${OTHER_MAX} or less, lines of ${MIN_SPEECH_SECONDS} s or more.\n`,
);

let failures = 0;
for (const [conditionIndex, condition] of CONDITIONS.entries()) {
  const counts = {
    own: { self: 0, other: 0, unknown: 0 },
    others: { self: 0, other: 0, unknown: 0 },
  };
  const scores = { own: [], others: [] };
  const short = { own: [], others: [] };
  for (const [wearerIndex, wearer] of spoken.entries()) {
    const seed = conditionIndex * 1000 + wearerIndex * 100;
    const briefing = noisy(wearer.briefing, condition.snrDb, seed);
    // console.log is silenced while enrolling: the relay's own line about it is not this eval's.
    const voiceprints = createWearerVoiceprints(port);
    const log = console.log;
    console.log = () => {};
    voiceprints.enroll("wearer", briefing);
    console.log = log;
    const print = port.embed(briefing);
    for (const [speakerIndex, speaker] of spoken.entries()) {
      const whose = speaker === wearer ? "own" : "others";
      for (const [lineIndex, line] of speaker.lines.entries()) {
        const pcm = noisy(line, condition.snrDb, seed + speakerIndex * 10 + lineIndex + 1);
        const embedding = port.embed(judged(pcm));
        const score = print === null || embedding === null ? null : cosine(print, embedding);
        if (line.byteLength / BYTES_PER_SECOND < MIN_SPEECH_SECONDS) {
          if (score !== null) short[whose].push(score);
          continue;
        }
        const startedMs = performance.now();
        counts[whose][voiceprints.judge("wearer", pcm).role] += 1;
        judgingMs.push(performance.now() - startedMs);
        if (score !== null) scores[whose].push(score);
      }
    }
  }
  const row = (label, { self, other, unknown }) =>
    `  ${label.padEnd(22)} the wearer's ${String(self).padStart(3)}, someone else's ${String(other).padStart(3)}, undecided ${String(unknown).padStart(3)}`;
  console.log(condition.name);
  console.log(`${row("the wearer's lines:", counts.own)}   scores ${range(scores.own)}`);
  console.log(`${row("other people's lines:", counts.others)}   scores ${range(scores.others)}`);
  console.log(
    `  lines under ${MIN_SPEECH_SECONDS} s, never judged: the wearer's scored ${range(short.own)}, other people's ${range(short.others)}`,
  );
  failures += counts.own.other + counts.others.self;
}

judgingMs.sort((a, b) => a - b);
console.log(
  `\njudging a line took ${judgingMs[Math.floor(judgingMs.length / 2)]?.toFixed(0)} ms at the median and ${judgingMs.at(-1)?.toFixed(0)} ms at the longest, of the ${MAX_SPEECH_SECONDS} s at most it hears`,
);
console.log(
  failures === 0
    ? "PASS no wearer's line was called someone else's, and no one else's line the wearer's"
    : `FAIL ${failures} lines were given to the wrong side`,
);
process.exit(failures === 0 ? 0 : 1);
