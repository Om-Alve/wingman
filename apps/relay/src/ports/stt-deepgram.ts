import { type RawData, WebSocket } from "ws";
import { z } from "zod";
import type { LiveOptions, LiveSegment, LiveStream, SegmentSpan, SttPort, SttStream } from "./stt";

export const DEEPGRAM_LISTEN_URL = "wss://api.deepgram.com/v1/listen";

export type DeepgramOptions = {
  apiKey: string;
  model: string;
  url?: string;
  finishTimeoutMs?: number;
  closeTimeoutMs?: number;
  keepAliveMs?: number;
};

const FINISH_TIMEOUT_MS = 5_000;
const CLOSE_TIMEOUT_MS = 3_000;
// Deepgram closes a stream that gets neither audio nor KeepAlive for 10 seconds.
const KEEP_ALIVE_MS = 4_000;
const KEYWORD_LIMIT = 100;

const CLOSE_STREAM = JSON.stringify({ type: "CloseStream" });
const KEEP_ALIVE = JSON.stringify({ type: "KeepAlive" });

type HintParameter = "keyterm" | "keywords";

// Nova-3 takes keyterm prompting; Nova-2, Nova, Enhanced, and Base take keywords.
function hintParameter(model: string): HintParameter | null {
  if (model.startsWith("nova-3")) return "keyterm";
  if (/^(nova|enhanced|base)(-|$)/.test(model)) return "keywords";
  return null;
}

// Keywords work best as single uncommon words, at most 100 per request.
function keywordsFrom(hints: readonly string[]): string[] {
  const words = hints.flatMap((hint) => hint.split(/\s+/)).filter((word) => word.length > 0);
  return [...new Set(words)].slice(0, KEYWORD_LIMIT);
}

// Measured on two synthetic voices: speakers labelled per word, finals 0.5 to 0.7 s after speech.
const LIVE_PARAMETERS: ReadonlyArray<readonly [string, string]> = [
  ["diarize", "true"],
  ["endpointing", "300"],
  ["utterance_end_ms", "1000"],
  ["smart_format", "true"],
  // Deepgram's default, stated so the live coach can rely on it: no "uh" or "um" in any result.
  ["filler_words", "false"],
];

export function listenUrl(base: string, model: string, hints: readonly string[]): string {
  return buildListenUrl(base, model, [], hints);
}

export function liveListenUrl(base: string, model: string, hints: readonly string[]): string {
  return buildListenUrl(base, model, LIVE_PARAMETERS, hints);
}

function buildListenUrl(
  base: string,
  model: string,
  extra: ReadonlyArray<readonly [string, string]>,
  hints: readonly string[],
): string {
  const url = new URL(base);
  const params = url.searchParams;
  params.set("model", model);
  params.set("encoding", "linear16");
  params.set("sample_rate", "16000");
  params.set("channels", "1");
  params.set("interim_results", "true");
  for (const [name, value] of extra) params.set(name, value);
  const parameter = hintParameter(model);
  if (parameter === null) return url.toString();
  const values = parameter === "keyterm" ? hints : keywordsFrom(hints);
  if (values.length === 0) return url.toString();
  for (const value of values) params.append(parameter, value);
  // Hints are contact names, so keep them out of Deepgram's usage records.
  params.set("redact_usage", "true");
  return url.toString();
}

const WordSchema = z.object({
  word: z.string(),
  punctuated_word: z.string().optional(),
  speaker: z.number().int().optional(),
  start: z.number().optional(),
  end: z.number().optional(),
});
type Word = z.infer<typeof WordSchema>;

const UpstreamMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("Results"),
    is_final: z.boolean().optional(),
    speech_final: z.boolean().optional(),
    channel: z.object({
      alternatives: z.array(
        z.object({ transcript: z.string(), words: z.array(WordSchema).optional() }),
      ),
    }),
  }),
  z.object({ type: z.literal("UtteranceEnd"), last_word_end: z.number().optional() }),
  z.object({ type: z.literal("Error"), description: z.string() }),
]);
type UpstreamMessage = z.infer<typeof UpstreamMessageSchema>;

function parseUpstream(data: RawData): UpstreamMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(data.toString());
  } catch {
    return null;
  }
  const parsed = UpstreamMessageSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

type Outcome = { ok: true } | { ok: false; error: Error };

type Phase =
  | { kind: "connecting"; pending: Uint8Array[]; finishRequested: boolean }
  | { kind: "streaming" }
  | { kind: "finishing" }
  | { kind: "ended"; outcome: Outcome };

function joinSegments(segments: readonly string[]): string {
  return segments.join(" ").replace(/\s+/g, " ").trim();
}

function openDeepgramStream(
  options: Required<DeepgramOptions>,
  hints: readonly string[],
  onInterim: (text: string) => void,
): SttStream {
  const socket = new WebSocket(listenUrl(options.url, options.model, hints), {
    headers: { Authorization: `Token ${options.apiKey}` },
  });
  let phase: Phase = { kind: "connecting", pending: [], finishRequested: false };
  const finals: string[] = [];
  let lastInterim = "";
  let audioSinceKeepAlive = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let resolveEnded: (outcome: Outcome) => void = () => undefined;
  const ended = new Promise<Outcome>((resolve) => {
    resolveEnded = resolve;
  });

  function end(outcome: Outcome): void {
    if (phase.kind === "ended") return;
    phase = { kind: "ended", outcome };
    clearInterval(keepAlive);
    resolveEnded(outcome);
  }

  function closeStream(): void {
    socket.send(CLOSE_STREAM);
    phase = { kind: "finishing" };
  }

  function receive(message: UpstreamMessage): void {
    if (message.type === "Error") {
      end({ ok: false, error: new Error(`Deepgram: ${message.description}`) });
      socket.close();
      return;
    }
    if (message.type === "UtteranceEnd") return;
    const transcript = message.channel.alternatives[0]?.transcript ?? "";
    if (message.is_final === true) {
      finals.push(transcript);
      return;
    }
    const text = joinSegments([...finals, transcript]);
    if (text === "" || text === lastInterim) return;
    lastInterim = text;
    onInterim(text);
  }

  socket.on("open", () => {
    if (phase.kind !== "connecting") return;
    const { pending, finishRequested } = phase;
    for (const pcm of pending) socket.send(pcm);
    phase = { kind: "streaming" };
    keepAlive = setInterval(() => {
      if (phase.kind === "streaming" && !audioSinceKeepAlive) socket.send(KEEP_ALIVE);
      audioSinceKeepAlive = false;
    }, options.keepAliveMs);
    if (finishRequested) closeStream();
  });
  socket.on("message", (data, isBinary) => {
    if (isBinary || phase.kind === "ended") return;
    const message = parseUpstream(data);
    if (message !== null) receive(message);
  });
  socket.on("error", (error) => end({ ok: false, error: new Error(`Deepgram: ${error.message}`) }));
  socket.on("close", () => end({ ok: true }));

  return {
    write(pcm) {
      if (phase.kind === "connecting") {
        if (!phase.finishRequested) phase.pending.push(pcm);
      } else if (phase.kind === "streaming") {
        socket.send(pcm);
        audioSinceKeepAlive = true;
      }
    },

    async finish() {
      if (phase.kind === "connecting") phase.finishRequested = true;
      if (phase.kind === "streaming") closeStream();
      const timer = setTimeout(() => {
        end({ ok: true });
        socket.terminate();
      }, options.finishTimeoutMs);
      const outcome = await ended;
      clearTimeout(timer);
      if (!outcome.ok) throw outcome.error;
      return joinSegments(finals);
    },

    abort() {
      end({ ok: true });
      socket.close();
    },
  };
}

type Run = { speaker: number | null; text: string; span?: SegmentSpan };

function spanOf(words: readonly Word[]): SegmentSpan | null {
  const startSec = words[0]?.start;
  const endSec = words.at(-1)?.end;
  return startSec === undefined || endSec === undefined ? null : { startSec, endSec };
}

// Consecutive words from one speaker form one run, in the punctuated form when diarized
// results carry it.
function runsOf(transcript: string, words: readonly Word[]): Run[] {
  if (words.length === 0) {
    const text = transcript.trim();
    return text === "" ? [] : [{ speaker: null, text }];
  }
  const runs: Array<{ speaker: number | null; words: Word[] }> = [];
  for (const word of words) {
    const speaker = word.speaker ?? null;
    const last = runs.at(-1);
    if (last !== undefined && last.speaker === speaker) last.words.push(word);
    else runs.push({ speaker, words: [word] });
  }
  return runs.map(({ speaker, words: spoken }) => {
    const text = spoken.map((word) => word.punctuated_word ?? word.word).join(" ");
    const span = spanOf(spoken);
    return span === null ? { speaker, text } : { speaker, text, span };
  });
}

type LivePhase =
  | { kind: "connecting"; pending: Uint8Array[]; closeRequested: boolean }
  | { kind: "streaming" }
  | { kind: "closing" }
  | { kind: "ended" };

function openDeepgramLive(options: Required<DeepgramOptions>, live: LiveOptions): LiveStream {
  const { onSegment, onError } = live;
  const socket = new WebSocket(liveListenUrl(options.url, options.model, live.hints), {
    headers: { Authorization: `Token ${options.apiKey}` },
  });
  let phase: LivePhase = { kind: "connecting", pending: [], closeRequested: false };
  // The speaker of the last final segment, while its turn has not ended.
  let unfinishedTurn: { speaker: number | null } | null = null;
  let audioSinceKeepAlive = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));

  function closeStream(): void {
    socket.send(CLOSE_STREAM);
    phase = { kind: "closing" };
  }

  function fail(error: Error): void {
    const expected =
      phase.kind === "closing" ||
      phase.kind === "ended" ||
      (phase.kind === "connecting" && phase.closeRequested);
    phase = { kind: "ended" };
    clearInterval(keepAlive);
    if (!expected) onError(error);
  }

  function endTurn(): void {
    if (unfinishedTurn === null) return;
    onSegment({ speaker: unfinishedTurn.speaker, text: "", final: true, turnEnd: true });
    unfinishedTurn = null;
  }

  function receiveResults(final: boolean, speechFinal: boolean, runs: readonly Run[]): void {
    if (!final) {
      for (const run of runs) onSegment({ ...run, final: false, turnEnd: false });
      return;
    }
    const last = runs.at(-1);
    if (last === undefined) {
      if (speechFinal) endTurn();
      return;
    }
    const segments: LiveSegment[] = runs.map((run) => ({
      ...run,
      final: true,
      turnEnd: speechFinal && run === last,
    }));
    unfinishedTurn = speechFinal ? null : { speaker: last.speaker };
    for (const segment of segments) onSegment(segment);
  }

  function receive(message: UpstreamMessage): void {
    switch (message.type) {
      case "Error":
        fail(new Error(`Deepgram: ${message.description}`));
        socket.close();
        return;
      // A last_word_end of -1 means the result was already finalized before the gap.
      case "UtteranceEnd":
        if (message.last_word_end !== -1) endTurn();
        return;
      case "Results": {
        const alternative = message.channel.alternatives[0];
        if (alternative === undefined) return;
        receiveResults(
          message.is_final === true,
          message.speech_final === true,
          runsOf(alternative.transcript, alternative.words ?? []),
        );
        return;
      }
    }
  }

  socket.on("open", () => {
    if (phase.kind !== "connecting") return;
    const { pending, closeRequested } = phase;
    for (const pcm of pending) socket.send(pcm);
    phase = { kind: "streaming" };
    keepAlive = setInterval(() => {
      if (phase.kind === "streaming" && !audioSinceKeepAlive) socket.send(KEEP_ALIVE);
      audioSinceKeepAlive = false;
    }, options.keepAliveMs);
    if (closeRequested) closeStream();
  });
  socket.on("message", (data, isBinary) => {
    if (isBinary || phase.kind === "ended") return;
    const message = parseUpstream(data);
    if (message !== null) receive(message);
  });
  socket.on("error", (error) => fail(new Error(`Deepgram: ${error.message}`)));
  socket.on("close", (code) => fail(new Error(`Deepgram: connection closed (${code})`)));

  return {
    write(pcm) {
      if (phase.kind === "connecting") {
        if (!phase.closeRequested) phase.pending.push(pcm);
      } else if (phase.kind === "streaming") {
        socket.send(pcm);
        audioSinceKeepAlive = true;
      }
    },

    async close() {
      if (phase.kind === "connecting") phase.closeRequested = true;
      if (phase.kind === "streaming") closeStream();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), options.closeTimeoutMs);
      });
      const late = await Promise.race([closed.then(() => false), timedOut]);
      clearTimeout(timer);
      clearInterval(keepAlive);
      if (late) socket.terminate();
    },
  };
}

export function createDeepgramStt(options: DeepgramOptions): SttPort {
  const resolved: Required<DeepgramOptions> = {
    apiKey: options.apiKey,
    model: options.model,
    url: options.url ?? DEEPGRAM_LISTEN_URL,
    finishTimeoutMs: options.finishTimeoutMs ?? FINISH_TIMEOUT_MS,
    closeTimeoutMs: options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS,
    keepAliveMs: options.keepAliveMs ?? KEEP_ALIVE_MS,
  };
  return {
    open: ({ hints, onInterim }) => openDeepgramStream(resolved, hints, onInterim),
    openLive: (live) => openDeepgramLive(resolved, live),
  };
}
