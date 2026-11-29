// Plays a synthesized two-voice conversation through a relay with the real Deepgram and cue
// adapters, in real time, and prints what was heard and cued with timings. The briefing is spoken
// first in the wearer's voice, as on the glasses, so a relay with VOICE_MODEL_PATH learns that
// voice and tells it from the other, and its closing line counts what the voiceprint decided.
// Printing transcript and cue text is the point of this eval; the relay itself never logs them.
// Audio goes to files under the temp directory and never to the speakers.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseConfig, RELAY_DIR } from "../src/config.ts";
import { pairDemo, startRelay } from "./lib.mjs";

const FRAME_BYTES = 3200;
const FRAME_MS = 100;
const PAUSE_MS = 1_500;
const TAIL_MS = 6_000;
const TIM = "Tim Cook from Apple, I want an internship";
// Two male voices (Rishi and Daniel) were tried first and came back as one speaker label after
// the first sentence, so the measured runs use voices that differ more.
const VOICES = {
  me: process.env.LIVE_EVAL_ME_VOICE ?? "Rishi",
  them: process.env.LIVE_EVAL_THEM_VOICE ?? "Samantha",
};

const UTTERANCES = [
  {
    speaker: "me",
    text: "Hi Tim, I'm Om. I build AI inference systems at TurboML. Do you have a minute?",
  },
  { speaker: "them", text: "Sure, nice to meet you. What brings you over today?" },
  { speaker: "me", text: "I'm hoping to land a summer internship at Apple." },
  { speaker: "them", text: "Interesting. What have you built that you are proud of?" },
  { speaker: "me", text: "I trained a small GPT model from scratch. It's called smol GPT." },
  { speaker: "them", text: "Nice. How many people actually use it?" },
];

const rootEnvFile = resolve(RELAY_DIR, "../../.env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const parsed = parseConfig(process.env);
if (!parsed.ok) {
  for (const problem of parsed.problems) console.error(`live eval: config: ${problem}`);
  process.exit(2);
}
const { deepgram, openAiCompat, notion, voiceprintModel } = parsed.config;
if (deepgram === null || openAiCompat === null) {
  console.error(
    "live eval: needs DEEPGRAM_API_KEY, OPENAI_COMPAT_BASE_URL, and OPENAI_COMPAT_API_KEY. Add them to the repository root .env, then rerun.",
  );
  process.exit(2);
}

// The smoke helper blanks every live key, so the ones this eval needs go back in. Briefs stay
// on the fake research and the rules, so only speech and cues are live.
const LIVE_ENV = {
  DEEPGRAM_API_KEY: deepgram.apiKey,
  OPENAI_COMPAT_BASE_URL: openAiCompat.baseUrl,
  OPENAI_COMPAT_API_KEY: openAiCompat.apiKey,
  ...(notion === null
    ? {}
    : { NOTION_TOKEN: notion.token, NOTION_PROFILE_PAGE_ID: notion.profilePageId }),
  ...(voiceprintModel === null ? {} : { VOICE_MODEL_PATH: voiceprintModel }),
};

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

// The briefing in the wearer's voice, then each utterance in its speaker's.
function synthesize() {
  const dir = mkdtempSync(join(tmpdir(), "live-eval-"));
  try {
    return [{ speaker: "me", text: TIM }, ...UTTERANCES].map((utterance, index) => {
      const path = join(dir, `utterance-${index}.wav`);
      execFileSync("say", [
        "-v",
        VOICES[utterance.speaker],
        "--file-format=WAVE",
        "--data-format=LEI16@16000",
        "-o",
        path,
        utterance.text,
      ]);
      return pcmOf(readFileSync(path));
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function framesOf(pcm) {
  const frames = [];
  for (let start = 0; start < pcm.length; start += FRAME_BYTES) {
    const frame = new Uint8Array(FRAME_BYTES);
    frame.set(pcm.subarray(start, start + FRAME_BYTES));
    frames.push(frame);
  }
  return frames;
}

const silence = (ms) => Array.from({ length: ms / FRAME_MS }, () => new Uint8Array(FRAME_BYTES));

// One list of frames, with where each utterance starts and ends in it.
function schedule(pcms) {
  const frames = [];
  const spans = [];
  for (const [index, pcm] of pcms.entries()) {
    frames.push(...silence(PAUSE_MS));
    const first = frames.length;
    frames.push(...framesOf(pcm));
    spans.push({ ...UTTERANCES[index], first, last: frames.length - 1 });
  }
  frames.push(...silence(TAIL_MS));
  return { frames, spans };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connect(url) {
  const socket = new WebSocket(url);
  socket.binaryType = "arraybuffer";
  const messages = [];
  const waiters = [];
  socket.addEventListener("message", (event) => {
    const message = { at: performance.now(), body: JSON.parse(String(event.data)) };
    messages.push(message);
    for (const waiter of waiters.splice(0)) waiter();
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("socket error")), { once: true });
  });
  async function waitFor(predicate, label, timeoutMs = 30_000) {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const found = messages.find(predicate);
      if (found !== undefined) return found;
      if (performance.now() > deadline) throw new Error(`timed out waiting for ${label}`);
      await Promise.race([new Promise((resolve) => waiters.push(resolve)), sleep(200)]);
    }
  }
  return {
    opened,
    messages,
    waitFor,
    send: (message) => socket.send(JSON.stringify(message)),
    sendBinary: (frame) => socket.send(frame),
    close: () => socket.close(),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

const stat = (values) =>
  values.length === 0 ? "none" : `median ${median(values)} ms, worst ${Math.max(...values)} ms`;

async function paced(socket, frames) {
  const t0 = performance.now();
  for (const [index, frame] of frames.entries()) {
    const wait = t0 + index * FRAME_MS - performance.now();
    if (wait > 0) await sleep(wait);
    socket.sendBinary(frame);
  }
  return t0;
}

async function run() {
  const [briefing, ...utterances] = synthesize();
  const { frames, spans } = schedule(utterances);
  const relay = await startRelay(true, LIVE_ENV);
  let socket;
  try {
    const { deviceToken } = await pairDemo(relay);
    socket = connect(relay.ws);
    await socket.opened;
    socket.send({ type: "hello", protocol: 1, deviceToken });
    await socket.waitFor(({ body }) => body.type === "snapshot", "snapshot");
    socket.send({ type: "audio_start" });
    await paced(socket, framesOf(briefing));
    socket.send({ type: "audio_stop" });
    await socket.waitFor(
      ({ body }) => body.type === "transcript" && body.final,
      "the briefing's transcript",
    );
    // The recogniser may hear the briefing in words the rules do not route, so it is typed too.
    socket.send({ type: "utterance", text: TIM });
    const brief = await socket.waitFor(({ body }) => body.type === "brief", "brief");
    socket.send({ type: "live_start", briefId: brief.body.brief.id });
    await socket.waitFor(({ body }) => body.type === "live_state", "live_state");

    const t0 = await paced(socket, frames);
    socket.send({ type: "live_stop" });
    await socket.waitFor(
      ({ body }) => body.type === "live_state" && body.state === "ended",
      "live_state ended",
    );

    const at = (ms) => Math.round(ms - t0);
    // A frame carries the 100 ms of audio before it is sent, so an utterance has ended when
    // its last frame goes out.
    const timed = spans.map((span) => ({
      ...span,
      startMs: span.first * FRAME_MS,
      endMs: (span.last + 1) * FRAME_MS,
      finals: [],
      decided: [],
      cues: [],
    }));
    // The relay sends a final as unknown, then once more with its speaker when the turn is
    // attributed. An unknown final belongs to the utterance playing when it arrived, and the
    // attributed one to the utterance whose final had its text. A cue belongs to the utterance
    // whose final arrived last before it, which is the turn end that asked for it.
    let lastHeard;
    for (const { at: arrived, body } of socket.messages) {
      const ms = at(arrived);
      if (body.type === "heard" && body.final && body.speaker === "unknown") {
        lastHeard = timed.filter((span) => span.startMs <= ms).at(-1);
        lastHeard?.finals.push({ ms, ...body });
      } else if (body.type === "heard" && body.final) {
        const owner = timed.findLast((span) =>
          span.finals.some((final) => body.text.endsWith(final.text)),
        );
        owner?.decided.push({ ms, ...body });
      }
      if (body.type === "cue") lastHeard?.cues.push({ ms, ...body.cue });
    }

    console.log(
      `\nvoices: me ${VOICES.me}, them ${VOICES.them}; voiceprint ${voiceprintModel === null ? "off" : "on"}. Times in ms from the first frame.`,
    );
    console.log(" utt  said by  audio end   final heard          labels      first cue after it");
    for (const [index, span] of timed.entries()) {
      const last = span.finals.at(-1);
      const heard = last === undefined ? "none" : `${last.ms} (+${last.ms - span.endMs})`;
      const labels = [...new Set(span.decided.map((final) => final.speaker))].join(",") || "-";
      const cue = span.cues[0];
      const cueAt = cue === undefined ? "-" : `${cue.ms} (+${cue.ms - span.endMs})`;
      console.log(
        `${String(index + 1).padStart(4)}  ${span.speaker.padEnd(7)} ${String(span.endMs).padStart(9)}   ${heard.padEnd(20)} ${labels.padEnd(11)} ${cueAt}`,
      );
      console.log(`        said:  ${span.text}`);
      for (const final of span.finals) console.log(`        heard: ${final.text}`);
      for (const final of span.decided) {
        console.log(`        decided: [${final.speaker}] +${final.ms - span.endMs} ms`);
      }
      for (const extra of span.cues) {
        console.log(`        cue:   ${extra.kind.toUpperCase()}: ${extra.text}`);
      }
    }

    const them = timed.filter((span) => span.speaker === "them");
    const heardLatency = them.flatMap((span) => {
      const last = span.finals.at(-1);
      return last === undefined ? [] : [last.ms - span.endMs];
    });
    const cueLatency = them.flatMap((span) =>
      span.cues.length === 0 ? [] : [span.cues[0].ms - span.endMs],
    );
    const mislabelled = timed.filter(
      (span) =>
        span.decided.length === 0 || span.decided.some((final) => final.speaker !== span.speaker),
    ).length;
    console.log(
      `\nsummary over ${them.length} turns from them: audio end to final heard ${stat(heardLatency)}; audio end to cue ${stat(cueLatency)}, ${cueLatency.length} of ${them.length} turns cued; ${mislabelled} of ${timed.length} utterances were not attributed to the right speaker`,
    );
  } finally {
    socket?.close();
    await relay.stop();
  }
}

await run();
